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
} from '../../src/domain/standards.ts';
import type { AppState, MqttPacketLog } from '../../src/types/iot.ts';
import type { AuthUseCases } from '../application/AuthUseCases.ts';
import type { WorkspaceUseCases } from '../application/WorkspaceUseCases.ts';
import { AppError } from '../domain/errors.ts';
import type { IRealtimeHub } from '../domain/ports.ts';
import { TraceErrorLogger } from './TraceErrorLogger.ts';

interface ClientSession {
  id: string;
  socket: WebSocket;
  userId: string | null;
  alive: boolean;
}

export class WebSocketGateway implements IRealtimeHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<string, ClientSession>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly authUseCases: AuthUseCases;
  private readonly workspaceUseCases: WorkspaceUseCases;
  private readonly traceLogger: TraceErrorLogger;

  constructor(
    httpServer: HttpServer,
    authUseCases: AuthUseCases,
    workspaceUseCases: WorkspaceUseCases,
    traceLogger: TraceErrorLogger = new TraceErrorLogger()
  ) {
    this.authUseCases = authUseCases;
    this.workspaceUseCases = workspaceUseCases;
    this.traceLogger = traceLogger;
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on('error', () => {});
    this.workspaceUseCases.attachRealtimeHub(this);

    httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== '/ws') return;

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    });

    this.wss.on('connection', (ws) => this.handleConnection(ws));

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
  }

  private handleConnection(ws: WebSocket): void {
    const clientId = crypto.randomBytes(6).toString('hex');
    const session: ClientSession = {
      id: clientId,
      socket: ws,
      userId: null,
      alive: true,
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

    ws.on('message', async (raw) => {
      try {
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
        const user = typeof token === 'string' ? this.authUseCases.authenticateBearer(token) : null;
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
        const state = this.workspaceUseCases.getOrCreateWorkspace(user.id);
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

      if (frame.type === 'state:sync') {
        const state = this.workspaceUseCases.getOrCreateWorkspace(session.userId);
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
          if (err instanceof AppError && err.status < 500) {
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
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.wss.close();
  }

  private sendToUser(userId: string, frame: WsServerFrame): void {
    const serialized = JSON.stringify(frame);
    for (const client of this.clients.values()) {
      if (client.userId === userId && client.socket.readyState === WebSocket.OPEN) {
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
