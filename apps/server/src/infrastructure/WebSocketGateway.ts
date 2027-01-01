import type { Server as HttpServer, IncomingMessage } from 'node:http';
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {
  createProblem,
  createTraceparent,
  isValidTraceparent,
  nowIso,
  type ProblemDetail,
  type WsClientFrame,
  type WsServerFrame,
} from '@ruangkit/contracts';
import type { AppState, MqttPacketLog } from '@ruangkit/contracts';
import type { AuthUseCases } from '../features/auth/AuthUseCases.ts';
import type { WorkspaceUseCases } from '../features/workspace/WorkspaceUseCases.ts';
import { AppError } from '../domain/errors.ts';
import type { IRealtimeHub } from '../domain/ports.ts';
import { TraceErrorLogger } from './TraceErrorLogger.ts';

interface ClientSession {
  id: string;
  socket: WebSocket;
  userId: string | null;
  token: string | null;
  alive: boolean;
  ip: string;
  messageTimes: number[];
}

export class WebSocketGateway implements IRealtimeHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<string, ClientSession>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly authUseCases: AuthUseCases;
  private readonly workspaceUseCases: WorkspaceUseCases;
  private readonly traceLogger: TraceErrorLogger;
  private closed = false;

  constructor(
    private readonly httpServer: HttpServer,
    authUseCases: AuthUseCases,
    workspaceUseCases: WorkspaceUseCases,
    traceLogger: TraceErrorLogger = new TraceErrorLogger(),
    private readonly allowedOrigins: string[] = []
  ) {
    this.authUseCases = authUseCases;
    this.workspaceUseCases = workspaceUseCases;
    this.traceLogger = traceLogger;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.wss.on('error', () => {});
    this.workspaceUseCases.attachRealtimeHub(this);

    this.httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
      if (this.closed) { socket.destroy?.(); return; }
      let url: URL;
      try { url = new URL(req.url || '/', 'http://localhost'); } catch { socket.destroy(); return; }
      if (url.pathname !== '/ws') { socket.destroy?.(); return; }
      const origin = req.headers.origin;
      if (origin && !this.allowedOrigins.includes(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const ip = req.socket.remoteAddress || 'unknown';
      const sameIp = [...this.clients.values()].filter((client) => client.ip === ip).length;
      if (this.clients.size >= 200 || sameIp >= 10) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    });

    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req.socket.remoteAddress || 'unknown'));

    // RFC 6455 Ping/Pong keepalive every 25s
    this.heartbeatTimer = setInterval(() => {
      for (const [id, client] of this.clients.entries()) {
        if (!client.alive) {
          client.socket.terminate();
          this.clients.delete(id);
          continue;
        }
        client.alive = false;
        if (client.socket.readyState === WebSocket.OPEN) {
          client.socket.ping();
        }
      }
    }, 25000);
    this.heartbeatTimer.unref?.();
  }

  private handleConnection(ws: WebSocket, ip: string): void {
    const clientId = crypto.randomBytes(6).toString('hex');
    const session: ClientSession = {
      id: clientId,
      socket: ws,
      userId: null,
      token: null,
      alive: true,
      ip,
      messageTimes: [],
    };
    this.clients.set(clientId, session);

    const authTimeout = setTimeout(() => {
      if (!session.userId && ws.readyState === WebSocket.OPEN) {
        this.sendFrame(ws, {
          type: 'problem',
          timestamp: nowIso(),
          traceparent: createTraceparent(),
          payload: createProblem(401, 'Auth Timeout', 'Send auth frame within 5s.', 'auth-timeout'),
        });
        ws.close(1008, 'Authentication timeout');
      }
    }, 5000);

    ws.on('pong', () => {
      session.alive = true;
    });
    ws.on('error', () => {});

    let messageChain = Promise.resolve();
    ws.on('message', (raw) => {
      messageChain = messageChain
        .then(async () => {
      try {
      const now = Date.now();
      session.messageTimes = session.messageTimes.filter((time) => now - time < 10_000);
      session.messageTimes.push(now);
      if (session.messageTimes.length > 60) { ws.close(1008, 'Message rate exceeded'); return; }
      let frame: WsClientFrame;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString('utf8'));
      } catch {
        this.sendProblem(
          clientId,
          createProblem(400, 'Invalid JSON', 'WebSocket payload must be valid JSON (RFC 8259).', 'invalid-json')
        );
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== 'string') {
        this.sendProblem(
          clientId,
          createProblem(400, 'Invalid Frame', 'WebSocket payload must be an object with a string type.', 'invalid-frame')
        );
        return;
      }
      frame = parsed as WsClientFrame;

      const traceparent = isValidTraceparent(frame.traceparent)
        ? frame.traceparent
        : createTraceparent();

      if (frame.type === 'ping') {
        this.sendFrame(ws, {
          type: 'pong',
          timestamp: nowIso(),
          traceparent,
          replyTo: frame.id,
          payload: {},
        });
        return;
      }

      if (frame.type === 'auth') {
        const token = frame.payload && typeof frame.payload === 'object'
          ? (frame.payload as { token?: unknown }).token
          : undefined;
        const user = typeof token === 'string' ? await this.authUseCases.authenticateBearer(token) : null;
        if (!user) {
          this.sendProblem(
            clientId,
            createProblem(401, 'Unauthorized', 'Invalid session token.', 'unauthorized', '/ws', traceparent),
            traceparent
          );
          ws.close(1008, 'Unauthorized');
          return;
        }
        clearTimeout(authTimeout);
        session.userId = user.id;
        session.token = token as string;
        const state = (await this.workspaceUseCases.reconcilePendingTuyaCommands(user.id, undefined, traceparent)
          .catch(() => null)) ?? (await this.workspaceUseCases.getOrCreateWorkspace(user.id));
        this.sendFrame(ws, {
          type: 'auth:ok',
          timestamp: nowIso(),
          traceparent,
          replyTo: frame.id,
          payload: { user, state },
        });
        return;
      }

      if (!session.userId) {
        this.sendProblem(
          clientId,
          createProblem(401, 'Unauthorized', 'Authenticate before sending commands.', 'unauthorized', '/ws', traceparent),
          traceparent
        );
        return;
      }

      if (!session.token || !(await this.authUseCases.authenticateBearer(session.token))) {
        session.userId = null;
        session.token = null;
        this.sendProblem(clientId, createProblem(401, 'Unauthorized', 'Session expired or revoked.', 'unauthorized', '/ws', traceparent), traceparent);
        ws.close(1008, 'Session expired');
        return;
      }

      if (frame.type === 'state:sync') {
        const state = (await this.workspaceUseCases.reconcilePendingTuyaCommands(session.userId, undefined, traceparent)
          .catch(() => null)) ?? (await this.workspaceUseCases.getOrCreateWorkspace(session.userId));
        this.sendFrame(ws, {
          type: 'state:snapshot',
          timestamp: nowIso(),
          traceparent,
          replyTo: frame.id,
          payload: { state },
        });
        return;
      }

      if (frame.type === 'command') {
        const action = frame.payload?.action;
        const data = frame.payload?.data ?? {};
        if (!action) {
          this.sendProblem(
            clientId,
            createProblem(400, 'Missing Action', 'Command action is required.', 'missing-action', '/ws', traceparent),
            traceparent
          );
          return;
        }
        try {
          await this.workspaceUseCases.executeCommand(session.userId, action, data, traceparent);
          this.sendFrame(ws, {
            type: 'command:ok',
            timestamp: nowIso(),
            traceparent,
            replyTo: frame.id,
            payload: { action },
          });
        } catch (err) {
          const detailed =
            err instanceof AppError &&
            (err.status < 500 || err.slug === 'upstream-core-error' || err.slug === 'core-client-error');
          if (detailed && err instanceof AppError) {
            this.sendProblem(
              clientId,
              createProblem(
                err.status,
                err.title,
                err.detail,
                err.slug,
                `/ws#${action}`,
                traceparent,
                err.fieldErrors
              ),
              traceparent
            );
            if (err.status >= 500) {
              this.traceLogger.record({
                status: err.status,
                traceparent,
                source: 'ws',
                location: `/ws#${action}`,
                error: err,
              });
            }
            return;
          }

          const status = err instanceof AppError && err.status >= 500 ? err.status : 500;
          this.traceLogger.record({
            status,
            traceparent,
            source: 'ws',
            location: `/ws#${action}`,
            error: err,
          });
          this.sendProblem(
            clientId,
            createProblem(status, 'Server Error', '', 'internal-error', `/ws#${action}`, traceparent),
            traceparent
          );
        }
      }
      } catch {
        this.sendProblem(
          clientId,
          createProblem(400, 'Invalid Frame', 'WebSocket frame could not be processed.', 'invalid-frame')
        );
      }
        })
        .catch(() => {});
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      this.clients.delete(clientId);
    });
  }

  broadcastWorkspaceState(
    userId: string,
    state: AppState,
    traceparent = createTraceparent()
  ): void {
    const frame: WsServerFrame = {
      type: 'state:snapshot',
      timestamp: nowIso(),
      traceparent,
      payload: { state },
    };
    this.sendToUser(userId, frame);
  }

  broadcastAllWorkspaces(
    provider: (userId: string) => AppState | undefined,
    traceparent = createTraceparent()
  ): void {
    for (const client of this.clients.values()) {
      if (!client.userId || client.socket.readyState !== WebSocket.OPEN) continue;
      const state = provider(client.userId);
      if (state) {
        this.sendFrame(client.socket, {
          type: 'state:snapshot',
          timestamp: nowIso(),
          traceparent,
          payload: { state },
        });
      }
    }
  }

  broadcastTelemetryDelta(
    userId: string,
    packet: MqttPacketLog,
    state: AppState
  ): void {
    this.sendToUser(userId, {
      type: 'telemetry:delta',
      timestamp: packet.timestamp as WsServerFrame['timestamp'],
      traceparent: packet.traceparent,
      payload: { packet, state },
    });
  }

  sendProblem(
    clientId: string,
    problem: ProblemDetail,
    traceparent = createTraceparent()
  ): void {
    const session = this.clients.get(clientId);
    if (!session || session.socket.readyState !== WebSocket.OPEN) return;
    this.sendFrame(session.socket, {
      type: 'problem',
      timestamp: nowIso(),
      traceparent,
      payload: problem,
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.httpServer.removeAllListeners('upgrade');
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const session of this.clients.values()) {
      try {
        session.socket.close(1001, 'Server shutting down');
        session.socket.terminate();
      } catch {
        // A socket may already be closed while shutdown is in progress.
      }
    }
    this.clients.clear();
    this.wss.close();
  }

  revokeToken(token: string): void {
    for (const [id, session] of this.clients) {
      if (session.token !== token) continue;
      session.token = null;
      session.userId = null;
      session.socket.close(1008, 'Session revoked');
      this.clients.delete(id);
    }
  }

  private sendToUser(userId: string, frame: WsServerFrame): void {
    const serialized = JSON.stringify(frame);
    for (const client of this.clients.values()) {
      if (client.userId === userId && client.socket.readyState === WebSocket.OPEN) {
        if (client.socket.bufferedAmount > 1_048_576) {
          client.socket.close(1013, 'Client is too slow');
          this.clients.delete(client.id);
          continue;
        }
        client.socket.send(serialized);
      }
    }
  }

  private sendFrame(ws: WebSocket, frame: WsServerFrame): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  }
}
