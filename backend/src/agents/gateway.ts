import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { ActionName, CommandFrame, ResultFrame } from '@aiops/shared';
import { verifyAgent } from '../auth/jwt.js';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';
import { markSeen, isCredentialActive } from '../servers/service.js';
import { HttpError } from '../lib/errors.js';
import { RedisCommandBus } from './redisBus.js';

interface PendingCommand {
  resolve: (value: { ok: boolean; data: unknown; chunks: string[] }) => void;
  reject: (err: Error) => void;
  chunks: string[];
  timer: NodeJS.Timeout;
}

/**
 * Tracks live Remote Agent sockets and dispatches commands to them.
 *
 * With REDIS_URL set, the gateway also joins a cluster-wide command bus: an
 * instance that does not hold a server's socket looks up the instance that
 * does and routes the command there (docs/ARCHITECTURE.md §2.5). Without it, the gateway is
 * single-instance and every dispatch must find a local socket.
 */
class AgentGateway {
  private sockets = new Map<string, WebSocket>(); // server_id -> socket
  private pending = new Map<string, PendingCommand>(); // command id -> waiter
  private bus: RedisCommandBus | null = null;

  attach(server: HttpServer): void {
    const wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/agents/connect')) return; // let other WS paths through
      const url = new URL(req.url, 'http://localhost');
      const token = url.searchParams.get('token') ?? req.headers['authorization']?.toString().replace('Bearer ', '');
      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      let claims: ReturnType<typeof verifyAgent>;
      try {
        claims = verifyAgent(token);
      } catch {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const serverId = claims.sub;
      // Enterprise enrollment: the JWT proves which server this is; the client
      // certificate proves the machine is one the operator's CA vouched for.
      if (env.AGENT_MTLS_REQUIRED && !hasVerifiedClientCert(socket)) {
        logger.warn({ serverId }, 'agent upgrade refused: no valid client certificate');
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      // A signed JWT outlives revocation; the credential it was minted for must
      // still be live.
      isCredentialActive(claims.client_id, serverId)
        .then((active) => {
          if (!active) {
            logger.warn({ serverId }, 'agent upgrade refused: credential revoked');
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
          }
          wss.handleUpgrade(req, socket, head, (ws) => {
            this.register(serverId, ws);
          });
        })
        .catch((err) => {
          logger.error({ err }, 'credential check failed; refusing agent upgrade');
          socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
          socket.destroy();
        });
    });

    logger.info('agent WebSocket gateway attached at /agents/connect');

    if (env.REDIS_URL) {
      const bus = new RedisCommandBus(env.REDIS_URL, (serverId, action, args, timeoutMs) =>
        this.dispatchLocal(serverId, action, args, timeoutMs),
      );
      bus
        .start()
        .then(() => {
          this.bus = bus;
          // Sockets that connected during startup still need announcing.
          for (const serverId of this.sockets.keys()) void bus.claim(serverId);
        })
        .catch((err) => {
          // A dead Redis must not take the command channel with it: the
          // gateway keeps working for the agents attached to this instance.
          logger.error({ err }, 'redis command routing unavailable; staying single-instance');
        });
    }
  }

  /** Cut a live agent off (credential revoked or rotated). */
  disconnect(serverId: string, reason: string): void {
    this.sockets.get(serverId)?.close(4003, reason);
  }

  private register(serverId: string, ws: WebSocket): void {
    this.sockets.get(serverId)?.close(4001, 'replaced by new connection');
    this.sockets.set(serverId, ws);
    void markSeen(serverId, 'healthy');
    void this.bus?.claim(serverId);
    logger.info({ serverId }, 'remote agent connected');

    ws.on('message', (raw) => this.onMessage(serverId, raw.toString()));
    ws.on('close', () => {
      if (this.sockets.get(serverId) === ws) {
        this.sockets.delete(serverId);
        void this.bus?.release(serverId);
        void markSeen(serverId, 'offline');
        logger.info({ serverId }, 'remote agent disconnected');
      }
    });
    ws.on('error', (err) => logger.warn({ serverId, err }, 'agent socket error'));
  }

  private onMessage(serverId: string, raw: string): void {
    let frame: ResultFrame | { type: 'ping' } | { type: 'pong' };
    try {
      frame = JSON.parse(raw);
    } catch {
      logger.warn({ serverId }, 'unparseable agent frame');
      return;
    }
    if (frame.type === 'ping') {
      this.sockets.get(serverId)?.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    if (frame.type === 'pong') return;

    const waiter = this.pending.get(frame.id);
    if (!waiter) return; // stale / unknown correlation id

    switch (frame.type) {
      case 'chunk':
        waiter.chunks.push(frame.data);
        break;
      case 'result':
        this.settle(frame.id, () => waiter.resolve({ ok: frame.ok, data: frame.data, chunks: waiter.chunks }));
        break;
      case 'done':
        this.settle(frame.id, () => waiter.resolve({ ok: true, data: null, chunks: waiter.chunks }));
        break;
      case 'error':
        this.settle(frame.id, () => waiter.reject(new HttpError(502, 'agent_error', frame.message)));
        break;
    }
  }

  private settle(id: string, fn: () => void): void {
    const waiter = this.pending.get(id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.pending.delete(id);
    fn();
  }

  isOnline(serverId: string): boolean {
    return this.sockets.has(serverId);
  }

  /**
   * Send a structured command to a server and await its result. Prefers the
   * local socket; falls back to the instance that owns it when the command bus
   * is running.
   */
  async dispatch(
    serverId: string,
    action: ActionName,
    args: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<{ ok: boolean; data: unknown; chunks: string[] }> {
    const local = this.sockets.get(serverId);
    if (local && local.readyState === WebSocket.OPEN) {
      return this.dispatchLocal(serverId, action, args, timeoutMs);
    }
    if (this.bus) {
      const owner = await this.bus.ownerOf(serverId);
      if (owner && owner !== this.bus.instanceId) {
        return this.bus.dispatchVia(owner, serverId, action, args, timeoutMs);
      }
    }
    throw new HttpError(409, 'agent_offline', 'Remote agent is not connected');
  }

  /** Dispatch over a socket this instance holds. */
  private dispatchLocal(
    serverId: string,
    action: ActionName,
    args: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<{ ok: boolean; data: unknown; chunks: string[] }> {
    const ws = this.sockets.get(serverId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new HttpError(409, 'agent_offline', 'Remote agent is not connected'));
    }
    const id = randomUUID();
    const frame: CommandFrame = { type: 'command', id, action, args };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HttpError(504, 'agent_timeout', 'Remote agent did not respond in time'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, chunks: [], timer });
      ws.send(JSON.stringify(frame));
    });
  }
}

/**
 * True when the connection is TLS and presented a certificate our configured
 * CA actually signed. Node reports the failure reason on the socket rather
 * than closing it, because the listener is created with
 * `rejectUnauthorized: false` so that non-agent clients can still connect.
 */
function hasVerifiedClientCert(socket: unknown): boolean {
  const tls = socket as {
    authorized?: boolean;
    getPeerCertificate?: (detailed?: boolean) => { subject?: unknown } | null;
  };
  if (typeof tls.getPeerCertificate !== 'function') return false; // plain TCP
  if (!tls.authorized) return false;
  const cert = tls.getPeerCertificate();
  return !!cert && Object.keys(cert).length > 0;
}

export const agentGateway = new AgentGateway();
