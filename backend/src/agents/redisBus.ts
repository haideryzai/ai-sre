import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { ActionName } from '@aiops/shared';
import { logger } from '../config/logger.js';
import { HttpError } from '../lib/errors.js';

/**
 * Multi-instance command routing (docs/ARCHITECTURE.md §2.5, phase 4).
 *
 * A Remote Agent holds exactly one outbound WebSocket, to exactly one backend
 * instance. Any instance may need to run a command on it. Redis carries two
 * things to close that gap:
 *
 *   1. presence — `aiops:agent:loc:<server_id>` names the instance holding the
 *      socket, with a TTL so a crashed instance's claim expires on its own;
 *   2. request/reply — the caller publishes to the owner's command channel and
 *      waits on its own reply channel.
 *
 * With no REDIS_URL the whole thing is inert and the gateway is single-instance,
 * exactly as before.
 */

const PRESENCE_PREFIX = 'aiops:agent:loc:';
const CMD_CHANNEL = (instanceId: string) => `aiops:agent:cmd:${instanceId}`;
const REPLY_CHANNEL = (instanceId: string) => `aiops:agent:reply:${instanceId}`;

// Presence is refreshed at a third of its lifetime, so one missed refresh does
// not make a live agent look gone.
const PRESENCE_TTL_SECONDS = 45;
const PRESENCE_REFRESH_MS = 15_000;

export interface DispatchResult {
  ok: boolean;
  data: unknown;
  chunks: string[];
}

interface CommandMessage {
  id: string;
  server_id: string;
  action: ActionName;
  args: Record<string, unknown>;
  reply_to: string;
  timeout_ms: number;
}

interface ReplyMessage {
  id: string;
  ok?: boolean;
  data?: unknown;
  chunks?: string[];
  error?: { status: number; code: string; message: string };
}

type LocalDispatch = (
  serverId: string,
  action: ActionName,
  args: Record<string, unknown>,
  timeoutMs: number,
) => Promise<DispatchResult>;

export class RedisCommandBus {
  readonly instanceId = randomUUID();
  private pub: Redis;
  private sub: Redis;
  private localDispatch: LocalDispatch;
  private waiting = new Map<string, { resolve: (r: DispatchResult) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private claimed = new Set<string>();
  private refreshTimer?: NodeJS.Timeout;

  constructor(url: string, localDispatch: LocalDispatch) {
    this.localDispatch = localDispatch;
    this.pub = new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true });
    this.sub = new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true });
  }

  async start(): Promise<void> {
    await Promise.all([this.pub.connect(), this.sub.connect()]);
    this.pub.on('error', (err: unknown) => logger.warn({ err }, 'redis command bus (pub) error'));
    this.sub.on('error', (err: unknown) => logger.warn({ err }, 'redis command bus (sub) error'));

    await this.sub.subscribe(CMD_CHANNEL(this.instanceId), REPLY_CHANNEL(this.instanceId));
    this.sub.on('message', (channel: string, raw: string) => {
      if (channel === CMD_CHANNEL(this.instanceId)) void this.onCommand(raw);
      else if (channel === REPLY_CHANNEL(this.instanceId)) this.onReply(raw);
    });

    // Re-assert presence periodically; a claim outlives one missed beat, not many.
    this.refreshTimer = setInterval(() => {
      for (const serverId of this.claimed) {
        this.pub.set(PRESENCE_PREFIX + serverId, this.instanceId, 'EX', PRESENCE_TTL_SECONDS).catch(() => undefined);
      }
    }, PRESENCE_REFRESH_MS);
    this.refreshTimer.unref?.();

    logger.info({ instanceId: this.instanceId }, 'redis command routing enabled');
  }

  /** This instance now holds the socket for a server. */
  async claim(serverId: string): Promise<void> {
    this.claimed.add(serverId);
    await this.pub.set(PRESENCE_PREFIX + serverId, this.instanceId, 'EX', PRESENCE_TTL_SECONDS).catch((err: unknown) => {
      logger.warn({ err, serverId }, 'could not publish agent presence');
    });
  }

  /** The socket closed here. Only drop the claim if it is still ours. */
  async release(serverId: string): Promise<void> {
    this.claimed.delete(serverId);
    try {
      const owner = await this.pub.get(PRESENCE_PREFIX + serverId);
      if (owner === this.instanceId) await this.pub.del(PRESENCE_PREFIX + serverId);
    } catch (err) {
      logger.warn({ err, serverId }, 'could not clear agent presence');
    }
  }

  /** Which instance holds the socket, or null when nobody does. */
  async ownerOf(serverId: string): Promise<string | null> {
    try {
      return await this.pub.get(PRESENCE_PREFIX + serverId);
    } catch (err) {
      logger.warn({ err, serverId }, 'presence lookup failed');
      return null;
    }
  }

  /** Ask the instance that holds the socket to run the command for us. */
  dispatchVia(
    ownerInstance: string,
    serverId: string,
    action: ActionName,
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<DispatchResult> {
    const id = randomUUID();
    const message: CommandMessage = {
      id,
      server_id: serverId,
      action,
      args,
      reply_to: this.instanceId,
      timeout_ms: timeoutMs,
    };
    return new Promise<DispatchResult>((resolve, reject) => {
      // Slightly longer than the owner's own timeout, so a real agent timeout
      // surfaces as the agent's error rather than as a routing timeout.
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new HttpError(504, 'agent_timeout', 'No reply from the instance holding the agent socket'));
      }, timeoutMs + 5_000);
      this.waiting.set(id, { resolve, reject, timer });
      this.pub.publish(CMD_CHANNEL(ownerInstance), JSON.stringify(message)).catch((err: unknown) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        reject(new HttpError(502, 'routing_failed', `Could not route command: ${String(err)}`));
      });
    });
  }

  private async onCommand(raw: string): Promise<void> {
    let msg: CommandMessage;
    try {
      msg = JSON.parse(raw) as CommandMessage;
    } catch {
      logger.warn('unparseable routed command');
      return;
    }
    const reply: ReplyMessage = { id: msg.id };
    try {
      const result = await this.localDispatch(msg.server_id, msg.action, msg.args, msg.timeout_ms);
      Object.assign(reply, result);
    } catch (err) {
      reply.error =
        err instanceof HttpError
          ? { status: err.status, code: err.code, message: err.message }
          : { status: 502, code: 'agent_error', message: String(err) };
    }
    await this.pub.publish(REPLY_CHANNEL(msg.reply_to), JSON.stringify(reply)).catch((err: unknown) => {
      logger.warn({ err, id: msg.id }, 'could not publish routed reply');
    });
  }

  private onReply(raw: string): void {
    let msg: ReplyMessage;
    try {
      msg = JSON.parse(raw) as ReplyMessage;
    } catch {
      return;
    }
    const waiter = this.waiting.get(msg.id);
    if (!waiter) return; // timed out already
    clearTimeout(waiter.timer);
    this.waiting.delete(msg.id);
    if (msg.error) {
      waiter.reject(new HttpError(msg.error.status, msg.error.code, msg.error.message));
      return;
    }
    waiter.resolve({ ok: msg.ok ?? false, data: msg.data ?? null, chunks: msg.chunks ?? [] });
  }

  async stop(): Promise<void> {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    await Promise.all([...this.claimed].map((id) => this.release(id)));
    this.pub.disconnect();
    this.sub.disconnect();
  }
}
