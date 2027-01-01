// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RuangKitWsClient } from '../../../src/shared/infrastructure/wsClient.ts';
import type { AppState } from '@ruangkit/contracts';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closeCalls: Array<{ code?: number; reason?: string }> = [];

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    if (this.readyState !== MockWebSocket.OPEN) throw new Error('socket not open');
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closeCalls.push({ code, reason });
    this.readyState = MockWebSocket.CLOSED;
  }

  triggerOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  triggerMessage(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
  }

  triggerClose(code = 1006, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

function makeClient() {
  const onStatus = vi.fn();
  const onState = vi.fn();
  const onProblem = vi.fn();
  const onCommandOk = vi.fn();
  const onUnauthorized = vi.fn();
  const client = new RuangKitWsClient({ onStatus, onState, onProblem, onCommandOk, onUnauthorized });
  return { client, onStatus, onState, onProblem, onCommandOk, onUnauthorized };
}

describe('src/infrastructure/wsClient', () => {
  afterEach(() => {
    MockWebSocket.instances = [];
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects commands when not connected (no stale offline queue replay)', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client, onProblem, onCommandOk } = makeClient();

    const trace = client.sendCommand('device:toggle', { deviceId: 'd1' });
    expect(trace).toMatch(/^00-/);
    expect(onProblem).toHaveBeenCalledTimes(1);
    expect(onProblem.mock.calls[0][0]).toMatchObject({ status: 401, errorCode: 'ws-not-authenticated' });
    expect(onProblem.mock.calls[0][1]).toBe(trace);
    expect(onProblem.mock.calls[0][2]).toBe('device:toggle');
    expect(onCommandOk).not.toHaveBeenCalled();

    client.connect('jwt-1');
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();
    ws.triggerMessage({ type: 'auth:ok', timestamp: '2026', traceparent: 'tp', payload: {} });
    // No queued replay happened.
    expect(ws.sent.filter((s) => s.includes('device:toggle'))).toHaveLength(0);
    client.disconnect();
  });

  it('tracks commands by traceparent and ignores unknown/duplicate acks', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client, onCommandOk, onProblem } = makeClient();
    client.connect('jwt');
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();
    ws.triggerMessage({ type: 'auth:ok', payload: {} });

    const trace = client.sendCommand('device:toggle', { deviceId: 'd1' });
    ws.triggerMessage({ type: 'command:ok', traceparent: 'unknown', payload: { action: 'core:add' } });
    expect(onCommandOk).not.toHaveBeenCalled();
    expect(onProblem).not.toHaveBeenCalled();

    ws.triggerMessage({ type: 'command:ok', traceparent: trace, payload: { action: 'core:add' } });
    expect(onCommandOk).toHaveBeenCalledTimes(1);
    expect(onCommandOk).toHaveBeenCalledWith('device:toggle', trace); // uses pending action, not server payload

    ws.triggerMessage({ type: 'command:ok', traceparent: trace, payload: { action: 'device:toggle' } });
    expect(onCommandOk).toHaveBeenCalledTimes(1); // duplicate ignored
    client.disconnect();
  });

  it('times out pending commands and rejects pending on disconnect', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client, onProblem } = makeClient();
    client.connect('jwt');
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();
    ws.triggerMessage({ type: 'auth:ok', payload: {} });

    const trace = client.sendCommand('device:toggle', { deviceId: 'd1' });
    vi.advanceTimersByTime(30_000);
    expect(onProblem).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'ws-command-timeout', status: 504 }),
      trace,
      'device:toggle'
    );

    const trace2 = client.sendCommand('device:level', { deviceId: 'd1', level: 2 });
    client.disconnect();
    expect(onProblem).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'ws-disconnected' }),
      trace2,
      'device:level'
    );
  });

  it('does not reconnect on revoked session close but reconnects after rate-limit close', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);

    const a = makeClient();
    a.client.connect('jwt-a');
    const wsA = MockWebSocket.instances[0];
    wsA.triggerOpen();
    wsA.triggerMessage({ type: 'auth:ok', payload: {} });
    wsA.triggerClose(1008, 'Session revoked');
    expect(a.onUnauthorized).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(MockWebSocket.instances).toHaveLength(1);

    const b = makeClient();
    b.client.connect('jwt-b');
    const wsB = MockWebSocket.instances[1];
    wsB.triggerOpen();
    wsB.triggerMessage({ type: 'auth:ok', payload: {} });
    wsB.triggerClose(1008, 'Message rate exceeded');
    expect(b.onUnauthorized).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(MockWebSocket.instances).toHaveLength(3);
    b.client.disconnect();
  });

  it('treats 401 problem as unauthorized and stops reconnecting', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client, onUnauthorized, onProblem } = makeClient();
    client.connect('jwt');
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();
    ws.triggerMessage({ type: 'auth:ok', payload: {} });
    const trace = client.sendCommand('device:toggle', { deviceId: 'd1' });
    ws.triggerMessage({ type: 'problem', traceparent: trace, payload: { status: 401, title: 'Unauthorized', detail: 'expired' } });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    // pending command should not also be surfaced as a normal command problem after unauthorized handling
    expect(onProblem).not.toHaveBeenCalled();
  });

  it('resets backoff after auth:ok and resyncs state on reconnect', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { client, onState } = makeClient();
    Object.defineProperty(window, 'location', { configurable: true, value: { protocol: 'https:', host: 'app.ruangkit.io' } });

    client.connect('jwt');
    const ws1 = MockWebSocket.instances[0];
    ws1.triggerOpen();
    // close before auth:ok should increase backoff attempt
    ws1.triggerClose(1006);
    vi.advanceTimersByTime(999);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(MockWebSocket.instances).toHaveLength(2);

    const ws2 = MockWebSocket.instances[1];
    ws2.triggerOpen();
    ws2.triggerMessage({ type: 'auth:ok', payload: { state: { activeCoreId: 'c1' } as AppState } });
    expect(onState).toHaveBeenCalled();
    // auth:ok should request state sync
    expect(ws2.sent.some((s) => s.includes('"type":"state:sync"'))).toBe(true);

    // next disconnect after successful auth should reconnect from base delay again
    ws2.triggerClose(1006);
    vi.advanceTimersByTime(1000);
    expect(MockWebSocket.instances).toHaveLength(3);
    client.disconnect();
  });

  it('ignores stale socket messages and snapshots before auth', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client, onState, onCommandOk } = makeClient();
    client.connect('jwt-1');
    const ws1 = MockWebSocket.instances[0];
    ws1.triggerOpen();

    // snapshot before auth must be ignored
    ws1.triggerMessage({ type: 'state:snapshot', payload: { state: { activeCoreId: 'stale' } as AppState } });
    expect(onState).not.toHaveBeenCalled();

    // reconnect with a new socket
    client.connect('jwt-2');
    const ws2 = MockWebSocket.instances[1];
    ws2.triggerOpen();
    ws2.triggerMessage({ type: 'auth:ok', payload: { state: { activeCoreId: 'current' } as AppState } });
    const trace = client.sendCommand('core:sync', {});
    // stale old socket message must not confirm command
    ws1.triggerMessage({ type: 'command:ok', traceparent: trace, payload: { action: 'core:sync' } });
    expect(onCommandOk).not.toHaveBeenCalled();
    ws2.triggerMessage({ type: 'command:ok', traceparent: trace, payload: { action: 'core:sync' } });
    expect(onCommandOk).toHaveBeenCalledTimes(1);
    client.disconnect();
  });

  it('bounds pending commands and rejects overflow', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client, onProblem } = makeClient();
    client.connect('jwt');
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();
    ws.triggerMessage({ type: 'auth:ok', payload: {} });
    for (let i = 0; i < 100; i += 1) client.sendCommand('room:add', { name: `r${i}` });
    expect(onProblem).not.toHaveBeenCalled();
    client.sendCommand('room:add', { name: 'overflow' });
    expect(onProblem).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'ws-command-overflow', status: 429 }),
      expect.any(String),
      'room:add'
    );
    client.disconnect();
  });

  it('closes the previous socket when connect is called again', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client } = makeClient();
    client.connect('jwt-1');
    const first = MockWebSocket.instances[0];
    first.triggerOpen();
    first.triggerMessage({ type: 'auth:ok', payload: {} });

    client.connect('jwt-2');
    expect(first.closeCalls).toContainEqual({ code: 1000, reason: 'Reconnecting' });
    const second = MockWebSocket.instances[1];
    expect(second).toBeTruthy();
    expect(second.url).toBe(first.url);
    client.disconnect();
  });

  it('closes authenticated sockets that miss the application pong deadline', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const { client } = makeClient();
    client.connect('token');
    const socket = MockWebSocket.instances[0];
    socket.triggerOpen();
    socket.triggerMessage({ type: 'auth:ok', payload: {} });
    vi.advanceTimersByTime(25_000);
    vi.advanceTimersByTime(10_000);
    expect(socket.closeCalls).toContainEqual({ code: 4000, reason: 'Pong timeout' });
    client.disconnect();
  });
});
