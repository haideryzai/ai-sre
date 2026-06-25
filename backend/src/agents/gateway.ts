import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { ActionName, CommandFrame, ResultFrame } from '@aiops/shared';
import { verifyAgent } from '../auth/jwt.js';
import { logger } from '../config/logger.js';
import { markSeen } from '../servers/service.js';
import { HttpError } from '../lib/errors.js';

interface PendingCommand {
  resolve: (value: { ok: boolean; data: unknown; chunks: string[] }) => void;
  reject: (err: Error) => void;
  chunks: string[];
  timer: NodeJS.Timeout;
}

/**
 * Tracks live Remote Agent sockets and dispatches commands to them.
 * Single-instance for MVP. For multi-instance (phase 4), route via Redis
 * pub/sub so any backend instance can reach the socket-holding instance.
 */
class AgentGateway {
  private sockets = new Map<string, WebSocket>(); // server_id -> socket
  private pending = new Map<string, PendingCommand>(); // command id -> waiter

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
      let serverId: string;
      try {
        serverId = verifyAgent(token).sub;
      } catch {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.register(serverId, ws);
      });
    });

    logger.info('agent WebSocket gateway attached at /agents/connect');
  }

  private register(serverId: string, ws: WebSocket): void {
    this.sockets.get(serverId)?.close(4001, 'replaced by new connection');
    this.sockets.set(serverId, ws);
    void markSeen(serverId, 'healthy');
    logger.info({ serverId }, 'remote agent connected');

    ws.on('message', (raw) => this.onMessage(serverId, raw.toString()));
    ws.on('close', () => {
      if (this.sockets.get(serverId) === ws) {
        this.sockets.delete(serverId);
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

  /** Send a structured command to a server and await its result. */
  dispatch(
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

export const agentGateway = new AgentGateway();
