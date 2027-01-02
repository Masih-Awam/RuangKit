import type { Server as HttpServer, IncomingMessage } from 'node:http';
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {
  createProblem,
  createTraceparent,
  extractFullTraceId,
  extractSpanId,
  isValidTraceparent,
  nowIso,
  type ProblemDetail,
  type WsClientFrame,
  type WsServerFrame,
} from '@ruangkit/contracts';
import { recordContextSpan, runWithTraceContext } from './observability/ObservabilityContext.ts';
import { sanitizeClientErrorDetail } from './observability/redaction.ts';
import type { AppState, AuthUser, MqttPacketLog } from '@ruangkit/contracts';
import { hasUnsafeJsonShape } from '../app/http.ts';
import type { AuthUseCases } from '../features/auth/AuthUseCases.ts';
import type { WorkspaceUseCases } from '../features/workspace/WorkspaceUseCases.ts';
import { AppError } from '../domain/errors.ts';
import type { IRealtimeHub } from '../domain/ports.ts';
import { TraceErrorLogger } from './TraceErrorLogger.ts';

interface ClientSession {
  id: string;
  socket: WebSocket;
  userId: string | null;
  workspaceId: string | null;
  role: AuthUser['role'] | null;
  token: string | null;
  authGeneration: number;
  expiresAt: number;
  lastValidatedAt: number;
  closed: boolean;
  alive: boolean;
  ip: string;
  messageTimes: number[];
}

function decodeJwtExpMs(token: string): number {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return Date.now() + 15 * 60 * 1000;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : Date.now() + 15 * 60 * 1000;
  } catch {
    return Date.now() + 15 * 60 * 1000;
  }
}

export class WebSocketGateway implements IRealtimeHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<string, ClientSession>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly authUseCases: AuthUseCases;
  private readonly workspaceUseCases: WorkspaceUseCases;
  private readonly traceLogger: TraceErrorLogger;
  private readonly upgradeHandler: (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void;
  private closed = false;

  constructor(
    private readonly httpServer: HttpServer,
    authUseCases: AuthUseCases,
    workspaceUseCases: WorkspaceUseCases,
    traceLogger: TraceErrorLogger = new TraceErrorLogger(),
    private readonly allowedOrigins: string[] = [],
    private readonly workspaceRepo?: import('../domain/ports.ts').IWorkspaceRepository,
    private readonly ignoredUpgradePaths: string[] = []
  ) {
    this.authUseCases = authUseCases;
    this.workspaceUseCases = workspaceUseCases;
    this.traceLogger = traceLogger;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.wss.on('error', () => {});
    this.workspaceUseCases.attachRealtimeHub(this);

    this.upgradeHandler = (req: IncomingMessage, socket, head) => {
      if (this.closed) { socket.destroy?.(); return; }
      let url: URL;
      try { url = new URL(req.url || '/', 'http://localhost'); } catch { socket.destroy(); return; }
      if (this.ignoredUpgradePaths.includes(url.pathname)) { return; }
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
    };
    this.httpServer.on('upgrade', this.upgradeHandler);

    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req.socket.remoteAddress || 'unknown'));

    // RFC 6455 Ping/Pong keepalive every 25s + bounded idle session/role revalidation
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, client] of this.clients.entries()) {
        if (!client.alive) {
          client.closed = true;
          client.socket.terminate();
          this.clients.delete(id);
          continue;
        }
        if (client.userId && client.expiresAt > 0 && client.expiresAt <= now) {
          this.expireClient(id, client, 'Session expired');
          continue;
        }
        if (client.userId && client.token && now - client.lastValidatedAt >= 30_000) {
          const token = client.token;
          const expectedRole = client.role;
          const gen = client.authGeneration;
          void this.authUseCases.authenticateBearer(token)
            .then((user) => {
              if (client.closed || client.authGeneration !== gen || client.token !== token) return;
              if (!user || user.role !== expectedRole) {
                this.expireClient(id, client, 'Session expired or role changed');
              } else {
                client.lastValidatedAt = Date.now();
              }
            })
            .catch(() => {
              if (client.closed || client.authGeneration !== gen || client.token !== token) return;
              this.expireClient(id, client, 'Session validation unavailable');
            });
        }
        client.alive = false;
        if (client.socket.readyState === WebSocket.OPEN) {
          client.socket.ping();
        }
      }
    }, 25000);
    this.heartbeatTimer.unref?.();
  }

  private expireClient(id: string, client: ClientSession, reason: string, traceparent = createTraceparent()): void {
    if (client.closed) return;
    client.closed = true;
    if (client.socket.readyState === WebSocket.OPEN) {
      this.sendFrame(client.socket, {
        type: 'problem',
        timestamp: nowIso(),
        traceparent,
        payload: createProblem(401, 'Unauthorized', reason, 'unauthorized', '/ws', traceparent),
      });
      client.socket.close(1008, reason);
    }
    client.userId = null;
    client.role = null;
    client.token = null;
    this.clients.delete(id);
  }

  private handleConnection(ws: WebSocket, ip: string): void {
    const clientId = crypto.randomBytes(6).toString('hex');
    const session: ClientSession = {
      id: clientId,
      socket: ws,
      userId: null,
      workspaceId: null,
      role: null,
      token: null,
      authGeneration: 0,
      expiresAt: 0,
      lastValidatedAt: 0,
      closed: false,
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
    let pendingFrames = 0;
    ws.on('message', (raw) => {
      if (session.closed || ws.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      session.messageTimes = session.messageTimes.filter((time) => now - time < 10_000);
      session.messageTimes.push(now);
      if (session.messageTimes.length > 60) {
        session.closed = true;
        ws.close(1008, 'Message rate exceeded');
        return;
      }
      if (pendingFrames >= 32) {
        session.closed = true;
        ws.close(1008, 'Too many pending frames');
        return;
      }
      pendingFrames += 1;
      messageChain = messageChain
        .then(async () => {
      if (session.closed || ws.readyState !== WebSocket.OPEN) return;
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
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== 'string' || hasUnsafeJsonShape(parsed)) {
        this.sendProblem(
          clientId,
          createProblem(400, 'Invalid Frame', 'WebSocket payload must be a valid object with a string type.', 'invalid-frame')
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
        if (session.closed || ws.readyState !== WebSocket.OPEN) return;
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
        const gen = ++session.authGeneration;
        session.userId = user.id;
        session.workspaceId = user.id;
        session.role = user.role;
        session.token = token as string;
        session.expiresAt = decodeJwtExpMs(token as string);
        session.lastValidatedAt = Date.now();
        const state = (await this.workspaceUseCases.reconcilePendingTuyaCommands(user.id, undefined, traceparent)
          .catch(() => null)) ?? (await this.workspaceUseCases.getOrCreateWorkspace(user.id));
        if (session.closed || ws.readyState !== WebSocket.OPEN || session.authGeneration !== gen || session.token !== token) {
          return;
        }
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

      const tokenBefore = session.token;
      const genBefore = session.authGeneration;
      const userIdBefore = session.userId;
      const currentUser = tokenBefore ? await this.authUseCases.authenticateBearer(tokenBefore) : null;
      if (session.closed || ws.readyState !== WebSocket.OPEN || session.authGeneration !== genBefore || session.token !== tokenBefore || session.userId !== userIdBefore) {
        return;
      }
      if (!currentUser || currentUser.id !== userIdBefore || (session.role && currentUser.role !== session.role)) {
        this.expireClient(clientId, session, currentUser ? 'Role changed' : 'Session expired or revoked.', traceparent);
        return;
      }
      session.lastValidatedAt = Date.now();

      const activeWorkspaceId = session.workspaceId ?? session.userId;
      if (this.workspaceRepo?.getMemberRole) {
        const memberRole = await this.workspaceRepo.getMemberRole(activeWorkspaceId, session.userId);
        if (!memberRole) {
          this.expireClient(clientId, session, 'Workspace access revoked', traceparent);
          return;
        }
      }

      if (frame.type === 'state:sync') {
        const state = (await this.workspaceUseCases.reconcilePendingTuyaCommands(activeWorkspaceId, undefined, traceparent)
          .catch(() => null)) ?? (await this.workspaceUseCases.getOrCreateWorkspace(activeWorkspaceId));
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
        if (action === 'workspace:select') {
          const targetId = typeof data.workspaceId === 'string' ? data.workspaceId.trim() : '';
          const role = targetId
            ? (this.workspaceRepo?.getMemberRole ? await this.workspaceRepo.getMemberRole(targetId, session.userId) : (targetId === session.userId ? 'owner' : null))
            : null;
          if (!role) {
            this.sendProblem(
              clientId,
              createProblem(403, 'Forbidden', 'Workspace membership required.', 'forbidden', '/ws#workspace:select', traceparent),
              traceparent
            );
            return;
          }
          session.workspaceId = targetId;
          const state = await this.workspaceUseCases.getOrCreateWorkspace(targetId);
          this.sendFrame(ws, {
            type: 'state:snapshot',
            timestamp: nowIso(),
            traceparent,
            replyTo: frame.id,
            payload: { state },
          });
          this.sendFrame(ws, {
            type: 'command:ok',
            timestamp: nowIso(),
            traceparent,
            replyTo: frame.id,
            payload: { action },
          });
          return;
        }
        const wsTraceId = extractFullTraceId(traceparent) || crypto.randomBytes(16).toString('hex');
        const wsParentSpanId = extractSpanId(traceparent) || undefined;
        const wsSpanId = crypto.randomBytes(8).toString('hex');
        const wsChildTp = `00-${wsTraceId}-${wsSpanId}-01`;
        const wsStartedAt = nowIso();
        const wsT0 = Date.now();
        let wsStatus: 'ok' | 'error' = 'ok';
        let wsErrType: string | undefined;
        let wsErrMsg: string | undefined;
        try {
          await runWithTraceContext(
            {
              traceId: wsTraceId,
              traceparent: wsChildTp,
              spanId: wsSpanId,
              workspaceId: activeWorkspaceId,
              actorUserId: session.userId,
              scope: 'workspace',
            },
            () => this.workspaceUseCases.executeCommand(activeWorkspaceId, action, data, wsChildTp, session.userId!)
          );
          this.sendFrame(ws, {
            type: 'command:ok',
            timestamp: nowIso(),
            traceparent,
            replyTo: frame.id,
            payload: { action },
          });
        } catch (err) {
          wsStatus = 'error';
          wsErrType = err instanceof Error ? err.name : 'Error';
          wsErrMsg = err instanceof Error ? err.message : String(err);
          const detailed =
            err instanceof AppError &&
            (err.status < 500 || err.slug === 'upstream-core-error' || err.slug === 'core-client-error');
          if (detailed && err instanceof AppError) {
            const safeDetail = err.status >= 500
              ? sanitizeClientErrorDetail(err.detail, 300)
              : err.detail;
            const problem = createProblem(
              err.status,
              err.title,
              safeDetail,
              err.slug,
              `/ws#${action}`,
              traceparent,
              err.fieldErrors
            );
            problem.errorCode = err.errorCode ?? err.slug;
            this.sendProblem(clientId, problem, traceparent);
            if (err.status >= 500) {
              this.traceLogger.record({
                status: err.status,
                traceparent,
                source: 'ws',
                location: `/ws#${action}`,
                error: err,
                userId: session.userId,
                workspaceId: session.workspaceId ?? session.userId,
                scope: 'workspace',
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
            userId: session.userId,
            workspaceId: session.workspaceId ?? session.userId,
            scope: 'workspace',
          });
          this.sendProblem(
            clientId,
            createProblem(status, 'Server Error', '', 'internal-error', `/ws#${action}`, traceparent),
            traceparent
          );
        } finally {
          recordContextSpan({
            spanId: wsSpanId,
            ...(wsParentSpanId ? { parentSpanId: wsParentSpanId } : {}),
            traceId: wsTraceId,
            traceparent: wsChildTp,
            workspaceId: activeWorkspaceId,
            actorUserId: session.userId,
            scope: 'workspace',
            kind: 'ws',
            name: `ws:${action}`,
            status: wsStatus,
            startedAt: wsStartedAt,
            endedAt: nowIso(),
            durationMs: Math.max(0, Date.now() - wsT0),
            ...(wsErrType ? { errorType: wsErrType } : {}),
            ...(wsErrMsg ? { errorMessage: wsErrMsg } : {}),
          });
        }
      }
      } catch {
        this.sendProblem(
          clientId,
          createProblem(400, 'Invalid Frame', 'WebSocket frame could not be processed.', 'invalid-frame')
        );
      } finally {
        pendingFrames = Math.max(0, pendingFrames - 1);
      }
        })
        .catch(() => {
          pendingFrames = Math.max(0, pendingFrames - 1);
        });
    });

    ws.on('close', () => {
      session.closed = true;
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
    const now = Date.now();
    for (const [id, client] of this.clients.entries()) {
      if (!client.userId || client.closed || client.socket.readyState !== WebSocket.OPEN) continue;
      if (client.expiresAt > 0 && client.expiresAt <= now) {
        this.expireClient(id, client, 'Session expired');
        continue;
      }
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
    this.httpServer.off('upgrade', this.upgradeHandler);
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const session of this.clients.values()) {
      session.closed = true;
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
      this.expireClient(id, session, 'Session revoked');
    }
  }

  revokeUser(userId: string, onlyToken?: string): void {
    for (const [id, session] of this.clients) {
      if (session.userId !== userId) continue;
      if (onlyToken && session.token !== onlyToken) continue;
      this.expireClient(id, session, 'Session revoked');
    }
  }

  revokeWorkspaceMember(workspaceId: string, userId: string): void {
    for (const [id, session] of this.clients) {
      if (session.userId !== userId) continue;
      if ((session.workspaceId ?? session.userId) !== workspaceId) continue;
      this.expireClient(id, session, 'Workspace access revoked');
    }
  }

  private sendToUser(workspaceId: string, frame: WsServerFrame): void {
    const serialized = JSON.stringify(frame);
    const now = Date.now();
    for (const [id, client] of this.clients.entries()) {
      const activeWs = client.workspaceId ?? client.userId;
      if (activeWs !== workspaceId || client.closed || client.socket.readyState !== WebSocket.OPEN) continue;
      if (client.expiresAt > 0 && client.expiresAt <= now) {
        this.expireClient(id, client, 'Session expired');
        continue;
      }
      if (client.socket.bufferedAmount > 1_048_576) {
        client.closed = true;
        client.socket.close(1013, 'Client is too slow');
        this.clients.delete(id);
        continue;
      }
      client.socket.send(serialized);
    }
  }

  private sendFrame(ws: WebSocket, frame: WsServerFrame): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  }
}
