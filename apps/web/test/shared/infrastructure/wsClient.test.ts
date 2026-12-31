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
  onclose: ((ev: { code: number }) => void) | null = null;
  closeCalls: Array<{ code?: number; reason?: string }> = [];

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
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

  triggerClose(code = 1006) {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code });
  }
}

describe('src/infrastructure/wsClient', () => {
  afterEach(() => {
    MockWebSocket.instances = [];
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('closes authenticated sockets that miss the application pong deadline', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    const client = new RuangKitWsClient({ onStatus: vi.fn(), onState: vi.fn(), onProblem: vi.fn(), onUnauthorized: vi.fn() });
    client.connect('token');
    const socket = MockWebSocket.instances[0];
    socket.triggerOpen();
    socket.triggerMessage({ type: 'auth:ok', payload: {} });
    vi.advanceTimersByTime(25_000);
    vi.advanceTimersByTime(10_000);
    expect(socket.closeCalls).toContainEqual({ code: 4000, reason: 'Pong timeout' });
    client.disconnect();
  });

  it('covers connect, auth, queued commands, heartbeat ping, frames, reconnect, unauthorized, and disconnect', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);

    const onStatus = vi.fn();
    const onState = vi.fn();
    const onProblem = vi.fn();
    const onCommandOk = vi.fn();
    const onUnauthorized = vi.fn();

    const client = new RuangKitWsClient({
      onStatus,
      onState,
      onProblem,
      onCommandOk,
      onUnauthorized,
    });

    // Disconnect before connecting is a safe no-op
    client.disconnect();
    expect(onStatus).toHaveBeenCalledWith('closed');

    // Queue command before socket is open
    client.sendCommand('device:toggle', { deviceId: 'd1' });

    // Connect under https -> wss
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { protocol: 'https:', host: 'app.ruangkit.io' },
    });
    client.connect('jwt-1');
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws1 = MockWebSocket.instances[0];
    expect(ws1.url).toBe('wss://app.ruangkit.io/ws');

    ws1.triggerOpen();
    expect(JSON.parse(ws1.sent[0])).toMatchObject({ type: 'auth', payload: { token: 'jwt-1' } });

    // Trigger auth:ok without state first, flushing queued command
    ws1.triggerMessage({ type: 'auth:ok', timestamp: '2026', traceparent: 'tp', payload: {} });
    expect(onStatus).toHaveBeenCalledWith('open');
    expect(ws1.sent.some((s) => s.includes('device:toggle'))).toBe(true);

    // Send command while open (with default data = {})
    client.sendCommand('thermostat:toggle');
    expect(ws1.sent.some((s) => s.includes('thermostat:toggle'))).toBe(true);

    // Trigger ping interval while OPEN, and when not OPEN
    vi.advanceTimersByTime(25000);
    expect(ws1.sent.some((s) => s.includes('"ping"'))).toBe(true);
    ws1.triggerMessage({ type: 'pong', payload: {} });
    const pingCountBefore = ws1.sent.length;
    ws1.readyState = MockWebSocket.CONNECTING;
    vi.advanceTimersByTime(25000);
    expect(ws1.sent.length).toBe(pingCountBefore);

    // auth:ok while ws.readyState !== OPEN skips queue flush, with state updates state
    const fakeState = { activeCoreId: 'c1' } as AppState;
    client.sendCommand('room:add', { name: 'R' });
    ws1.triggerMessage({ type: 'auth:ok', timestamp: '2026', traceparent: 'tp', payload: { state: fakeState } });
    expect(onState).toHaveBeenCalledWith(fakeState);

    // state:snapshot & telemetry:delta (with & without state)
    ws1.triggerMessage({ type: 'state:snapshot', payload: { state: fakeState } });
    ws1.triggerMessage({ type: 'telemetry:delta', payload: {} });
    expect(onState).toHaveBeenCalledTimes(2);

    // command:ok with & without action, plus client without onCommandOk callback
    ws1.triggerMessage({ type: 'command:ok', traceparent: 'tp-1', payload: { action: 'room:add' } });
    ws1.triggerMessage({ type: 'command:ok', traceparent: 'tp-2', payload: {} });
    expect(onCommandOk).toHaveBeenCalledWith('room:add', 'tp-1');

    // problem 401 vs 422, command-linked problem, unknown type, malformed JSON
    ws1.triggerMessage({ type: 'problem', payload: { status: 401, title: 'U', detail: 'no' } });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    ws1.triggerMessage({ type: 'problem', payload: { status: 422, title: 'V', detail: 'bad' } });
    expect(onProblem).toHaveBeenCalledWith({ status: 422, title: 'V', detail: 'bad' });
    const commandTraceparent = client.sendCommand('widget:update', { widgetId: 'w1' });
    ws1.triggerMessage({
      type: 'problem',
      traceparent: commandTraceparent,
      payload: { status: 422, title: 'Widget', detail: 'invalid' },
    });
    expect(onProblem).toHaveBeenLastCalledWith(
      { status: 422, title: 'Widget', detail: 'invalid' },
      commandTraceparent,
      'widget:update'
    );
    ws1.triggerMessage({ type: 'pong', payload: {} });
    ws1.triggerMessage('{not-json');

    // Unexpected close triggers reconnect backoff
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { protocol: 'http:', host: 'localhost:3000' },
    });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    ws1.triggerClose(1006);
    vi.advanceTimersByTime(1000);
    expect(MockWebSocket.instances).toHaveLength(1);
    client.connect('jwt-retry');
    expect(MockWebSocket.instances).toHaveLength(2);
    const ws2 = MockWebSocket.instances[1];
    expect(ws2.url).toBe('ws://localhost:3000/ws');

    // Close 1008 triggers unauthorized and no reconnect
    ws2.triggerClose(1008);
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000);
    expect(MockWebSocket.instances).toHaveLength(2);

    // Explicit disconnect clears timers and skips reconnect on subsequent close
    client.connect('jwt-2');
    const ws3 = MockWebSocket.instances[2];
    (client as unknown as { token: string | null }).token = null;
    ws3.triggerOpen(); // covers this.token ?? undefined fallback
    client.connect('jwt-3');
    const ws4 = MockWebSocket.instances[3];
    ws4.triggerClose(1006); // schedules reconnectTimer
    client.disconnect(); // clears reconnectTimer and closes ws4
    ws4.triggerClose(1006); // closedByClient === true -> no reconnect
    expect(MockWebSocket.instances).toHaveLength(4);

    // Minimal client without optional onCommandOk
    const minClient = new RuangKitWsClient({
      onStatus: vi.fn(),
      onState: vi.fn(),
      onProblem: vi.fn(),
      onUnauthorized: vi.fn(),
    });
    minClient.connect('jwt-min');
    const wsMin = MockWebSocket.instances[4];
    wsMin.triggerOpen();
    wsMin.triggerMessage({ type: 'command:ok', traceparent: 'tp', payload: { action: 'core:sync' } });
    // Guard when openSocket called with no token
    (minClient as unknown as { token: string | null }).token = null;
    (minClient as unknown as { openSocket: () => void }).openSocket();
    minClient.disconnect();
  });
});
