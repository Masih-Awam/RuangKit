import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError, badGatewayError } from '../../../src/domain/errors.ts';
import { CoreHttpTransportError } from '../../../src/infrastructure/coreClient/http.ts';
import { RuangKitCoreClient } from '../../../src/infrastructure/RuangKitCoreClient.ts';
import {
  classifyCoreRequestFailure,
  isCloudMqttHeartbeatStale,
} from '../../../src/infrastructure/coreClient/health.ts';

describe('server/infrastructure/coreClient/health', () => {
  afterEach(() => {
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
    expect(client.getStatus().error).toMatch(/identity mismatch/i);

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
});
