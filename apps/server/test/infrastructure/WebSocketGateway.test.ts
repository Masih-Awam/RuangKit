import { EventEmitter } from 'node:events';
import http from 'node:http';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteCoreRepository,
  SqliteSessionRepository,
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from '../../src/infrastructure/repositories.ts';
import { RuangKitCoreRegistry } from '../../src/infrastructure/RuangKitCoreRegistry.ts';
import { WebSocketGateway } from '../../src/infrastructure/WebSocketGateway.ts';
import { AuthUseCases } from '../../src/features/auth/AuthUseCases.ts';
import { WorkspaceUseCases } from '../../src/features/workspace/WorkspaceUseCases.ts';
import { JwksService } from '../../src/infrastructure/JwksService.ts';
import { TraceErrorLogger } from '../../src/infrastructure/TraceErrorLogger.ts';
import { AppError } from '../../src/domain/errors.ts';
import { createTraceparent } from '@ruangkit/contracts';

interface FakeWsSocket extends EventEmitter {
  readyState: number;
  bufferedAmount: number;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
}

function makeFakeWs(readyState: number = WebSocket.OPEN): FakeWsSocket {
  const ee = new EventEmitter() as FakeWsSocket;
  ee.readyState = readyState;
  ee.bufferedAmount = 0;
  ee.send = vi.fn();
  ee.close = vi.fn();
  ee.ping = vi.fn();
  ee.terminate = vi.fn();
  return ee;
}

describe('server/infrastructure/WebSocketGateway', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('covers upgrade, auth timeout, invalid JSON, ping/pong, commands, broadcasts, and heartbeat', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessRepo = new SqliteSessionRepository(db);
    const wsRepo = new SqliteWorkspaceRepository(db);
    const coreRepo = new SqliteCoreRepository(db);
    const jwks = new JwksService(undefined, db);
    const auth = new AuthUseCases(userRepo, sessRepo, jwks);
    const coreRegistry = new RuangKitCoreRegistry({ coreRepo, allowLoopbackForTest: true });
    const useCases = new WorkspaceUseCases(wsRepo, userRepo, coreRegistry);
    const traceLogger = new TraceErrorLogger(db);

    const regRes = await auth.register({
      name: 'WS User',
      email: 'ws@test.io',
      password: 'password1234',
    });
    if (!regRes.ok) throw new Error('register failed');
    const token = regRes.token;

    const httpServer = http.createServer();
    const gw = new WebSocketGateway(httpServer, auth, useCases, traceLogger, []);
    const gatewayTimer = (gw as unknown as { heartbeatTimer: NodeJS.Timeout | null }).heartbeatTimer;
    expect(gatewayTimer?.hasRef()).toBe(false);

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as { port: number }).port;

    const connectWs = async (
      reqPath = '/ws',
      origin?: string
    ): Promise<{ ws: WebSocket; frames: Array<Record<string, unknown>> }> => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${reqPath}`, origin ? { headers: { origin } } : {});
      const frames: Array<Record<string, unknown>> = [];
      ws.on('message', (buf) => {
        frames.push(JSON.parse(buf.toString('utf8')) as Record<string, unknown>);
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      return { ws, frames };
    };

    const waitFor = async (pred: () => boolean, timeoutMs = 1500) => {
      const start = Date.now();
      while (!pred()) {
        if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for WS frame');
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    // Wrong upgrade path & missing req.url fallback ignored
    httpServer.emit('upgrade', { url: '' } as unknown as http.IncomingMessage, {} as never, Buffer.alloc(0));
    const badPathReq = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/other',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      },
    });
    badPathReq.on('error', () => {});
    badPathReq.end();
    await new Promise((r) => setTimeout(r, 30));
    badPathReq.destroy();

    const deniedOrigin = await connectWs('/ws', 'https://attacker.example').then(
      () => false,
      () => true
    );
    expect(deniedOrigin).toBe(true);

    // Client 1: invalid JSON, ping, unauth command, bad auth
    const c1 = await connectWs();
    c1.ws.send('null');
    c1.ws.send('[]');
    c1.ws.send('not-json');
    c1.ws.send(JSON.stringify({ id: 'p1', type: 'ping', traceparent: 'invalid' }));
    c1.ws.send(JSON.stringify({ id: 's1', type: 'state:sync', traceparent: createTraceparent() }));
    c1.ws.send(
      JSON.stringify({
        id: 'a1',
        type: 'auth',
        traceparent: createTraceparent(),
        payload: { token: 'bad' },
      })
    );
    await waitFor(
      () =>
        c1.ws.readyState === WebSocket.CLOSED ||
        c1.frames.some(
          (f) => f.type === 'problem' && (f.payload as { status?: number }).status === 401
        )
    );
    expect(c1.frames.some((f) => f.type === 'problem' && (f.payload as { title?: string }).title === 'Invalid Frame')).toBe(true);
    expect(c1.frames.filter((f) => f.type === 'problem' && (f.payload as { title?: string }).title === 'Invalid Frame')).toHaveLength(2);
    if (c1.ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>((resolve) => c1.ws.once('close', () => resolve()));
    }
    expect(c1.frames.some((f) => f.type === 'pong')).toBe(true);
    await waitFor(
      () => (gw as unknown as { clients: Map<string, unknown> }).clients.size === 0,
      5000
    );

    const idleSockets: WebSocket[] = [];
    for (let i = 0; i < 10; i += 1) idleSockets.push((await connectWs()).ws);
    const overLimit = await connectWs().then(() => false, () => true);
    expect(overLimit).toBe(true);
    for (const ws of idleSockets) ws.terminate();
    // Allow the server sockets to process the client-initiated closes before
    // opening the remaining test connections (avoids per-IP limit races).
    await new Promise((resolve) => setTimeout(resolve, 50));
    await waitFor(
      () => (gw as unknown as { clients: Map<string, unknown> }).clients.size === 0,
      5000
    );

    const cInvalidToken = await connectWs();
    cInvalidToken.ws.send(JSON.stringify({ type: 'auth', payload: { token: 123 } }));
    await waitFor(() => cInvalidToken.ws.readyState === WebSocket.CLOSED || cInvalidToken.frames.length > 0);
    expect(cInvalidToken.frames.some((f) => f.type === 'problem' && (f.payload as { status?: number }).status === 401)).toBe(true);

    // Client 2: valid auth, state:sync, unknown type, missing action, 4xx, 5xx AppError, non-AppError throw, command:ok, broadcasts
    const c2 = await connectWs();
    c2.ws.send(
      JSON.stringify({ id: 'a2', type: 'auth', traceparent: createTraceparent(), payload: { token } })
    );
    await waitFor(() => c2.frames.some((f) => f.type === 'auth:ok'));

    c2.ws.send(JSON.stringify({ id: 'sync1', type: 'state:sync', traceparent: createTraceparent() }));
    c2.ws.send(JSON.stringify({ id: 'unk1', type: 'unknown', traceparent: createTraceparent() }));
    c2.ws.send(
      JSON.stringify({ id: 'cmd-no-act', type: 'command', traceparent: createTraceparent(), payload: {} })
    );
    c2.ws.send(
      JSON.stringify({
        id: 'cmd-4xx',
        type: 'command',
        traceparent: createTraceparent(),
        payload: { action: 'room:add', data: { name: '' } },
      })
    );
    c2.ws.send(
      JSON.stringify({
        id: 'cmd-ok',
        type: 'command',
        traceparent: createTraceparent(),
        payload: { action: 'room:add', data: { name: 'Kitchen' } },
      })
    );
    c2.ws.send(
      JSON.stringify({
        id: 'cmd-nodata',
        type: 'command',
        traceparent: createTraceparent(),
        payload: { action: 'thermostat:toggle' },
      })
    );
    await waitFor(() => c2.frames.some((f) => f.replyTo === 'cmd-nodata'));

    // 503 AppError
    vi.spyOn(useCases, 'executeCommand').mockRejectedValueOnce(
      new AppError(503, 'Down', 'secret', 'down')
    );
    c2.ws.send(
      JSON.stringify({
        id: 'cmd-5xx',
        type: 'command',
        traceparent: createTraceparent(),
        payload: { action: 'thermostat:toggle', data: {} },
      })
    );
    await waitFor(() =>
      c2.frames.some(
        (f) => f.type === 'problem' && (f.payload as { status?: number }).status === 503
      )
    );

    // Unexpected plain Error (500)
    vi.spyOn(useCases, 'executeCommand').mockRejectedValueOnce(new Error('unexpected boom'));
    c2.ws.send(
      JSON.stringify({
        id: 'cmd-500',
        type: 'command',
        traceparent: createTraceparent(),
        payload: { action: 'thermostat:toggle', data: {} },
      })
    );
    await waitFor(() =>
      c2.frames.some(
        (f) => f.type === 'problem' && (f.payload as { status?: number }).status === 500
      )
    );

    const state = await useCases.getOrCreateWorkspace(regRes.user.id);
    // Test broadcastAllWorkspaces with undefined provider return AND defined provider return
    gw.broadcastAllWorkspaces(() => undefined);
    gw.broadcastAllWorkspaces((uid) => (uid === regRes.user.id ? state : undefined));
    gw.broadcastWorkspaceState('other-user', state);
    gw.broadcastTelemetryDelta(
      regRes.user.id,
      {
        id: 'p1',
        coreId: 'c1',
        topic: 't',
        deviceId: 'd1',
        summary: 's',
        metrics: {},
        traceparent: createTraceparent(),
        timestamp: '2026-01-01T00:00:00Z',
      },
      state
    );
    gw.sendProblem('missing-client', { type: 't', title: 't', status: 400, detail: 'd' });
    await waitFor(() => c2.frames.some((f) => f.type === 'telemetry:delta'));

    const rateSocket = await connectWs();
    rateSocket.ws.send(JSON.stringify({ id: 'rate-auth', type: 'auth', payload: { token } }));
    await waitFor(() => rateSocket.frames.some((f) => f.type === 'auth:ok'));
    for (let i = 0; i < 61; i += 1) {
      rateSocket.ws.send(JSON.stringify({ id: `rate-${i}`, type: 'ping' }));
    }
    await new Promise<void>((resolve) => rateSocket.ws.once('close', () => resolve()));
    expect(rateSocket.ws.readyState).toBe(WebSocket.CLOSED);

    auth.logout(token);
    c2.ws.send(JSON.stringify({ id: 'after-logout', type: 'state:sync', traceparent: createTraceparent() }));
    await waitFor(() => c2.frames.some((f) => f.type === 'problem' && (f.payload as { status?: number }).status === 401));

    c1.ws.terminate();
    c2.ws.terminate();
    gw.close();
    httpServer.close();
    httpServer.closeAllConnections();

    // Fake timers & fake sockets for heartbeat, authTimeout, closed socket branches, and close() without timer
    vi.useFakeTimers();
    const gwTimed = new WebSocketGateway(http.createServer(), auth, useCases);
    const internal = gwTimed as unknown as {
      handleConnection: (ws: WebSocket) => void;
      sendFrame: (ws: WebSocket, frame: unknown) => void;
      heartbeatTimer: NodeJS.Timeout | null;
      clients: Map<string, { id: string; socket: WebSocket; userId: string | null; alive: boolean }>;
    };

    const fakeWs = makeFakeWs(WebSocket.OPEN);
    internal.handleConnection(fakeWs as unknown as WebSocket);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fakeWs.close).toHaveBeenCalledWith(1008, 'Authentication timeout');

    // Closed socket branch in sendFrame, sendToUser, heartbeat, & broadcastAllWorkspaces skip
    const fakeWsClosed = makeFakeWs(WebSocket.CLOSED);
    internal.handleConnection(fakeWsClosed as unknown as WebSocket);
    for (const c of internal.clients.values()) {
      if (c.socket === (fakeWsClosed as unknown as WebSocket)) c.userId = regRes.user.id;
    }
    internal.sendFrame(fakeWsClosed as unknown as WebSocket, { type: 'pong' });
    gwTimed.broadcastWorkspaceState(regRes.user.id, state);
    gwTimed.broadcastAllWorkspaces(() => state);

    const fakeWsSlow = makeFakeWs(WebSocket.OPEN);
    fakeWsSlow.bufferedAmount = 1_048_577;
    internal.handleConnection(fakeWsSlow as unknown as WebSocket);
    for (const client of internal.clients.values()) {
      if (client.socket === (fakeWsSlow as unknown as WebSocket)) client.userId = regRes.user.id;
    }
    gwTimed.broadcastWorkspaceState(regRes.user.id, state);
    expect(fakeWsSlow.close).toHaveBeenCalledWith(1013, 'Client is too slow');
    expect([...internal.clients.values()].some((client) => client.socket === (fakeWsSlow as unknown as WebSocket))).toBe(false);

    const fakeWs2 = makeFakeWs(WebSocket.OPEN);
    internal.handleConnection(fakeWs2 as unknown as WebSocket);
    fakeWs2.emit('pong');
    await vi.advanceTimersByTimeAsync(25000);
    expect(fakeWs2.ping).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(25000);
    expect(fakeWs2.terminate).toHaveBeenCalled();

    const fakeWs3 = makeFakeWs(WebSocket.OPEN);
    internal.handleConnection(fakeWs3 as unknown as WebSocket);
    const timedHeartbeat = internal.heartbeatTimer;
    gwTimed.close();
    expect(timedHeartbeat).toBeTruthy();
    expect(internal.heartbeatTimer).toBeNull();
    expect(fakeWs3.close).toHaveBeenCalledWith(1001, 'Server shutting down');
    expect(fakeWs3.terminate).toHaveBeenCalled();
    expect(internal.clients.size).toBe(0);

    // Null heartbeat timer remains safe during idempotent shutdown.
    const gwNoTimer = new WebSocketGateway(http.createServer(), auth, useCases);
    const noTimerState = gwNoTimer as unknown as { heartbeatTimer: NodeJS.Timeout | null };
    noTimerState.heartbeatTimer = null;
    gwNoTimer.close();
    vi.useRealTimers();
    db.close();
  });
});
