import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, badGatewayError } from '../../../src/domain/errors.ts';
import { CoreHttpTransportError } from '../../../src/infrastructure/coreClient/http.ts';
import type { ICloudMqttBridge, ICoreRepository } from '../../../src/domain/ports.ts';
import { RuangKitCoreClient } from '../../../src/infrastructure/RuangKitCoreClient.ts';
import { RuangKitCoreRegistry } from '../../../src/infrastructure/RuangKitCoreRegistry.ts';
import {
  CORE_HEALTH_INTERVAL_MS,
  CORE_HEALTH_TICK_MS,
  CORE_HEALTH_TIMEOUT_MS,
  classifyCoreRequestFailure,
  classifyHealthProbeFailure,
  isCloudMqttHeartbeatStale,
  validateIncomingCoreIdentity,
} from '../../../src/infrastructure/coreClient/health.ts';
import { summarizeUpstreamError } from '../../../src/infrastructure/coreClient/http.ts';

describe('server/infrastructure/coreClient/health', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('classifies transport, auth, and identity errors as Core connectivity failures while ignoring device/vendor 500s', () => {
    expect(classifyCoreRequestFailure(new CoreHttpTransportError('timeout'))).toEqual({
      status: 'disconnected',
      error: 'timeout',
    });
    expect(
      classifyCoreRequestFailure(new AppError(401, 'Unauthorized', 'bad token', 'core-client-error'))
    ).toEqual({
      status: 'error',
      error: 'Core authentication failed (HTTP 401). Check Bearer token.',
    });
    expect(
      classifyCoreRequestFailure(new AppError(403, 'Forbidden', 'denied', 'core-client-error'))
    ).toEqual({
      status: 'error',
      error: 'Core authentication failed (HTTP 403). Check Bearer token.',
    });
    expect(
      classifyCoreRequestFailure(
        new AppError(409, 'Identity Mismatch', 'wrong key', 'core-identity-mismatch')
      )
    ).toEqual({
      status: 'error',
      error: 'wrong key',
    });
    expect(classifyCoreRequestFailure(badGatewayError('Tuya vendor HTTP 500'))).toBeNull();
    expect(
      classifyCoreRequestFailure(new AppError(400, 'Bad Request', 'invalid dp', 'core-client-error'))
    ).toBeNull();
  });

  it('detects stale or missing Cloud MQTT heartbeats against TTL', () => {
    const now = Date.parse('2027-01-02T09:00:00.000Z');
    expect(isCloudMqttHeartbeatStale(undefined, 90_000, now)).toBe(true);
    expect(isCloudMqttHeartbeatStale('not-a-date', 90_000, now)).toBe(true);
    expect(isCloudMqttHeartbeatStale('2027-01-02T08:59:00.000Z', 90_000, now)).toBe(false);
    expect(isCloudMqttHeartbeatStale('2027-01-02T08:58:00.000Z', 90_000, now)).toBe(true);
  });

  it('monitors health with bounded probes, skips redundant checks, rejects identity mismatch, and checks Cloud MQTT TTL', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const okSnap = (coreKey = 'core_key_a') => ({
      version: '1.3.0',
      coreKey,
      coreName: 'Core A',
      uptimeSec: 12,
      tuyaLocalOnline: 0,
      discoveredLan: [],
      tuyaDevices: [],
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [],
      logs: [],
    });

    fetchSpy.mockResolvedValueOnce(json(okSnap('core_key_a')));
    const client = new RuangKitCoreClient({ allowLoopbackForTest: true });
    await client.configure({ url: 'http://127.0.0.1:8080', token: 'tok', coreKey: 'core_key_a', transportMode: 'http' });
    expect(client.getStatus().status).toBe('connected');

    await client.checkHealth({ intervalMs: 30_000, timeoutMs: 3_000 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('disconnected');

    fetchSpy.mockResolvedValueOnce(json({ title: 'Unauthorized', detail: 'bad token' }, 401));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('error');
    expect(client.getStatus().error).toMatch(/authentication failed/i);

    fetchSpy.mockResolvedValueOnce(json(okSnap('core_key_rogue')));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('error');
    expect(client.getCoreKey()).toBe('core_key_a');
    expect(client.getStatus().error).toMatch(/identity does not match/i);

    fetchSpy.mockResolvedValueOnce(json(okSnap('core_key_a')));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('connected');

    const mqttClient = new RuangKitCoreClient({
      id: 'c-mqtt',
      coreKey: 'mqtt_key_1',
      transportMode: 'cloud-mqtt',
    });
    mqttClient.ingestCloudMqttState({
      coreKey: 'mqtt_key_1',
      online: true,
      timestamp: '2020-01-01T00:00:00.000Z',
    });
    expect(mqttClient.getStatus().status).toBe('connected');
    await mqttClient.checkHealth({ mqttTtlMs: 90_000 });
    expect(mqttClient.getStatus().status).toBe('disconnected');
    expect(mqttClient.getStatus().error).toMatch(/heartbeat timed out/i);
  });

  it('F01: detects an idle Core going offline within <= 33s bound via fake timers and cleans up timers on closeAll', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    let coreAOnline = true;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('http://127.0.0.1:18081')) {
        if (!coreAOnline) {
          return Promise.reject(new TypeError('connect ECONNREFUSED'));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ coreKey: 'key_a', version: '1.3.0', devices: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ coreKey: 'key_b', version: '1.3.0', devices: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    });

    const coreRepo = {
      list: async () => [
        {
          id: 'core-a',
          name: 'Core A',
          coreKey: 'key_a',
          url: 'http://127.0.0.1:18081',
          token: 'tok-a',
          transportMode: 'http' as const,
        },
        {
          id: 'core-b',
          name: 'Core B',
          coreKey: 'key_b',
          url: 'http://127.0.0.1:18082',
          token: 'tok-b',
          transportMode: 'http' as const,
        },
      ],
    } as unknown as ICoreRepository;

    const registry = new RuangKitCoreRegistry({
      coreRepo,
      allowLoopbackForTest: true,
    });
    await registry.init();
    const clientA = registry.getClient('core-a') as RuangKitCoreClient;
    const clientB = registry.getClient('core-b') as RuangKitCoreClient;
    await clientA.checkHealth({ intervalMs: 0, timeoutMs: CORE_HEALTH_TIMEOUT_MS });
    await clientB.checkHealth({ intervalMs: 0, timeoutMs: CORE_HEALTH_TIMEOUT_MS });
    expect(clientA.getStatus().status).toBe('connected');
    expect(clientB.getStatus().status).toBe('connected');

    coreAOnline = false;
    const offlineAt = Date.now();
    // Advance in 10s ticks up to the 33s worst-case detection bound (20s skip + 10s tick + 3s timeout)
    await vi.advanceTimersByTimeAsync(CORE_HEALTH_TICK_MS);
    await vi.advanceTimersByTimeAsync(CORE_HEALTH_TICK_MS);
    await vi.advanceTimersByTimeAsync(CORE_HEALTH_TICK_MS + CORE_HEALTH_TIMEOUT_MS);

    expect(Date.now() - offlineAt).toBeLessThanOrEqual(
      CORE_HEALTH_INTERVAL_MS + CORE_HEALTH_TICK_MS + CORE_HEALTH_TIMEOUT_MS
    );
    expect(Date.now() - offlineAt).toBeLessThanOrEqual(33_000);
    expect(clientA.getStatus().status).toBe('disconnected');
    expect(clientB.getStatus().status).toBe('connected');
    expect(fetchSpy).toHaveBeenCalled();

    await registry.closeAll();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('F02: classifies health-probe gateway 502/503/504 and invalid snapshots as Core failures while preserving vendor 500 isolation', async () => {
    expect(classifyHealthProbeFailure(badGatewayError('upstream 502'))).toEqual({
      status: 'disconnected',
      error: 'upstream 502',
    });
    expect(
      classifyHealthProbeFailure(new AppError(503, 'Service Unavailable', 'down', 'core-client-error'))
    ).toEqual({
      status: 'disconnected',
      error: 'down',
    });
    expect(
      classifyHealthProbeFailure(new AppError(504, 'Gateway Timeout', 'timed out', 'core-client-error'))
    ).toEqual({
      status: 'disconnected',
      error: 'timed out',
    });
    expect(
      classifyHealthProbeFailure(new AppError(500, 'Internal Server Error', 'boom', 'core-client-error'))
    ).toEqual({
      status: 'error',
      error: 'boom',
    });
    expect(classifyCoreRequestFailure(badGatewayError('Tuya vendor HTTP 500'))).toBeNull();

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = new RuangKitCoreClient({
      id: 'c-probe',
      coreKey: 'key_probe',
      url: 'http://127.0.0.1:18083',
      token: 'tok',
      transportMode: 'http',
      allowLoopbackForTest: true,
    });

    fetchSpy.mockResolvedValueOnce(json({ coreKey: 'key_probe', version: '1.3.0', devices: [] }));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('connected');

    fetchSpy.mockResolvedValueOnce(json({ error: 'proxy 502' }, 502));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('disconnected');

    fetchSpy.mockResolvedValueOnce(json({ invalid: true }, 200));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('disconnected');
    expect(client.getStatus().error).toMatch(/Core health response is invalid/i);
  });

  it('F03-F04: fails closed on identity mismatch or missing coreKey when established, and blocks commands', async () => {
    expect(() => validateIncomingCoreIdentity('key_1', undefined, true)).toThrow(
      /omitted its registered Core Key/i
    );

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = new RuangKitCoreClient({
      id: 'c-id',
      coreKey: 'key_expected',
      url: 'http://127.0.0.1:18084',
      token: 'tok',
      transportMode: 'http',
      allowLoopbackForTest: true,
    });

    // Mismatched identity sets fail-closed state
    fetchSpy.mockResolvedValueOnce(json({ coreKey: 'key_rogue', version: '1.3.0', devices: [] }));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('error');
    expect(client.getStatus().error).toMatch(/identity does not match/i);

    // Subsequent ordinary HTTP command is blocked without hitting fetch
    const callsBeforeCommand = fetchSpy.mock.calls.length;
    await expect(client.sendDeviceCommand('dev-1', 'switch', true)).rejects.toMatchObject({
      status: 409,
      slug: 'core-identity-mismatch',
    });
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeCommand);

    // Missing coreKey in snapshot also fails closed when coreKey is established
    fetchSpy.mockResolvedValueOnce(json({ version: '1.3.0', devices: [] }));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('error');
    expect(client.getStatus().error).toMatch(/omitted its registered Core Key/i);

    // Verified matching coreKey via checkHealth clears mismatch and re-enables commands
    fetchSpy.mockResolvedValueOnce(json({ coreKey: 'key_expected', version: '1.3.0', devices: [] }));
    await client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(client.getStatus().status).toBe('connected');
    fetchSpy.mockResolvedValueOnce(json({ ok: true }));
    await expect(client.sendDeviceCommand('dev-1', 'switch', true)).resolves.toBeDefined();
  });

  it('F05-F06: discards stale probe/syncState responses and handles hybrid MQTT recovery', async () => {
    let resolveSlowProbe: ((res: Response) => void) | undefined;
    const slowPromise = new Promise<Response>((resolve) => {
      resolveSlowProbe = resolve;
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = new RuangKitCoreClient({
      id: 'c-stale',
      coreKey: 'key_stale',
      url: 'http://127.0.0.1:18085',
      token: 'tok',
      transportMode: 'hybrid',
      allowLoopbackForTest: true,
    });

    fetchSpy.mockReturnValueOnce(slowPromise);
    const inFlightHealth = client.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });

    // Newer MQTT state arrives while slow HTTP probe is in flight, advancing probeGen
    client.ingestCloudMqttState({
      coreKey: 'key_stale',
      online: false,
      timestamp: new Date().toISOString(),
    });
    expect(client.getStatus().status).toBe('disconnected');

    // Slow probe finally resolves with 200 OK — must be discarded as stale
    resolveSlowProbe?.(json({ coreKey: 'key_stale', version: '1.3.0', devices: [] }));
    await inFlightHealth;
    expect(client.getStatus().status).toBe('disconnected');

    // Fresh MQTT heartbeat recovers hybrid client back to connected
    client.ingestCloudMqttState({
      coreKey: 'key_stale',
      online: true,
      timestamp: new Date().toISOString(),
    });
    expect(client.getStatus().status).toBe('connected');
  });

  it('prevents same-generation HTTP response races, rejects stale syncState snapshots, and handles probe timeouts', async () => {
    vi.useFakeTimers();
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = new RuangKitCoreClient({
      id: 'c-race',
      coreKey: 'key_race',
      url: 'http://127.0.0.1:18086',
      token: 'tok',
      transportMode: 'http',
      allowLoopbackForTest: true,
    });

    // 1. Same-generation race: older slow HTTP command starts before a newer failing command
    let resolveOlderCmd: ((res: Response) => void) | undefined;
    fetchSpy.mockReturnValueOnce(new Promise<Response>((r) => { resolveOlderCmd = r; }));
    const olderCmd = client.sendDeviceCommand('dev-1', 'switch', true);

    fetchSpy.mockRejectedValueOnce(new TypeError('connect ECONNREFUSED'));
    await expect(client.sendDeviceCommand('dev-1', 'switch', false)).rejects.toThrow();
    expect(client.getStatus().status).toBe('disconnected');

    // Older same-generation command resolves 200 OK — must NOT overwrite newer 'disconnected' status
    resolveOlderCmd?.(json({ ok: true }));
    await olderCmd;
    expect(client.getStatus().status).toBe('disconnected');

    // 2. Stale syncState: probeGen changes while syncState is in-flight -> rejects instead of returning stale snapshot
    let resolveSync: ((res: Response) => void) | undefined;
    fetchSpy.mockReturnValueOnce(new Promise<Response>((r) => { resolveSync = r; }));
    const inFlightSync = client.syncState();
    client.disconnect();
    resolveSync?.(json({ coreKey: 'key_race', version: '1.3.0', devices: [] }));
    await expect(inFlightSync).rejects.toMatchObject({
      status: 409,
      slug: 'stale-core-response',
    });

    // 3. Actual timeout-based detection test via AbortSignal
    const clientTimeout = new RuangKitCoreClient({
      id: 'c-timeout',
      allowLoopbackForTest: true,
    });
    fetchSpy.mockResolvedValueOnce(json({ coreKey: 'key_to', version: '1.3.0', devices: [] }));
    await clientTimeout.configure({
      url: 'http://127.0.0.1:18087',
      token: 'tok',
      coreKey: 'key_to',
      transportMode: 'http',
    });
    expect(clientTimeout.getStatus().status).toBe('connected');

    fetchSpy.mockImplementationOnce((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal as AbortSignal | undefined;
        sig?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
        });
      });
    });
    const probePromise = clientTimeout.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    await vi.advanceTimersByTimeAsync(3_000);
    await probePromise;
    expect(clientTimeout.getStatus().status).toBe('disconnected');
  });

  it('F21-F22: sanitizes actionable upstream errors and verifies hybrid HTTP/MQTT availability transitions', async () => {
    // F21: HTML proxy body is never leaked; tokens/query secrets and private hosts/IPs are redacted
    const htmlSummary = summarizeUpstreamError(
      { status: 502, headers: new Headers({ 'content-type': 'text/html' }) },
      '<html><body><h1>502 Bad Gateway</h1><p>10.0.0.42:8080 secret=abc</p></body></html>',
      {}
    );
    expect(htmlSummary.isHtmlProxyError).toBe(true);
    expect(htmlSummary.detail).not.toContain('10.0.0.42');
    expect(htmlSummary.detail).not.toContain('<html>');

    const jsonSummary = summarizeUpstreamError(
      { status: 502, headers: new Headers({ 'content-type': 'application/json' }) },
      '{"detail":"Failed calling https://192.168.1.50:8080/api?token=supersecret or orangepi.local with Bearer my-jwt-token"}',
      { detail: 'Failed calling https://192.168.1.50:8080/api?token=supersecret or orangepi.local with Bearer my-jwt-token' }
    );
    expect(jsonSummary.isHtmlProxyError).toBe(false);
    expect(jsonSummary.detail).not.toContain('supersecret');
    expect(jsonSummary.detail).not.toContain('my-jwt-token');
    expect(jsonSummary.detail).not.toContain('192.168.1.50');
    expect(jsonSummary.detail).not.toContain('orangepi.local');
    expect(jsonSummary.detail).toContain('[REDACTED_PRIVATE_HOST]');
    expect(jsonSummary.detail).toContain('[REDACTED]');

    // F22: Hybrid HTTP/MQTT availability: repeated HTTP probe failures keep connected while Cloud MQTT is healthy
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const mockBridge = {
      getStatus: () => ({
        status: 'connected' as const,
        brokerUrl: 'mqtts://broker.test',
        usernameSet: true,
        clientGroup: 'g1',
        useSharedSub: true,
        connectedCoreKeys: ['key_hyb'],
        messageCount: 1,
      }),
      publishCoreCommand: vi.fn(async () => undefined),
    };
    const hybrid = new RuangKitCoreClient({
      id: 'c-hybrid',
      ownerId: 'u1',
      cloudMqtt: mockBridge as unknown as ICloudMqttBridge,
      allowLoopbackForTest: true,
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ coreKey: 'key_hyb', version: '1.3.0', devices: [] }), { status: 200 })
    );
    await hybrid.configure({
      url: 'http://127.0.0.1:18088',
      token: 'tok',
      coreKey: 'key_hyb',
      transportMode: 'hybrid',
    });
    expect(hybrid.getStatus().status).toBe('connected');

    // Valid MQTT heartbeat arrives; repeated HTTP probe failures do NOT drop hybrid Core offline
    hybrid.ingestCloudMqttState({
      coreKey: 'key_hyb',
      online: true,
      timestamp: new Date().toISOString(),
    });
    fetchSpy.mockRejectedValueOnce(new TypeError('connect ECONNREFUSED'));
    await hybrid.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(hybrid.getStatus().status).toBe('connected');

    fetchSpy.mockRejectedValueOnce(new TypeError('connect ECONNREFUSED'));
    await hybrid.checkHealth({ intervalMs: 0, timeoutMs: 3_000 });
    expect(hybrid.getStatus().status).toBe('connected');

    // Once MQTT goes offline, HTTP probe failure marks hybrid Core disconnected
    hybrid.ingestCloudMqttState({
      coreKey: 'key_hyb',
      online: false,
      timestamp: new Date().toISOString(),
    });
    expect(hybrid.getStatus().status).toBe('disconnected');
  });
});
