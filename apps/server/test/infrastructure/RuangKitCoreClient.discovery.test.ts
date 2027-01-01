import { describe, expect, it, vi } from 'vitest';
import { RuangKitCoreClient } from '../../src/infrastructure/RuangKitCoreClient.ts';
import type {
  CloudTelemetryBatchEnvelope,
  ICloudMqttBridge,
} from '../../src/domain/ports.ts';

function makeCloudBridge() {
  const telemetryListeners = new Set<
    (coreKey: string, batch: CloudTelemetryBatchEnvelope, workspaceId?: string) => void
  >();
  const ackListeners = new Set<
    (coreKey: string, ack: { traceId: string; ok: boolean; error?: string }, workspaceId?: string) => void
  >();
  const published: Array<{ coreKey: string; action: string; payload: Record<string, unknown>; workspaceId?: string }> = [];

  const bridge: ICloudMqttBridge = {
    configure: vi.fn(async () => ({
      status: 'connected' as const,
      brokerUrl: 'mqtts://broker.test:8883',
      usernameSet: true,
      clientGroup: 'home',
      useSharedSub: true,
      connectedCoreKeys: ['core-a'],
      messageCount: 0,
    })),
    getStatus: vi.fn(() => ({
      status: 'connected' as const,
      brokerUrl: 'mqtts://broker.test:8883',
      usernameSet: true,
      clientGroup: 'home',
      useSharedSub: true,
      connectedCoreKeys: ['core-a'],
      messageCount: 0,
    })),
    getPersistedConfig: vi.fn(() => undefined),
    publishCoreCommand: vi.fn(async (coreKey, action, payload, _tp, workspaceId) => {
      published.push({ coreKey, action, payload, workspaceId });
    }),
    onStatus: vi.fn(() => () => {}),
    onTelemetry: vi.fn((listener) => {
      telemetryListeners.add(listener);
      return () => telemetryListeners.delete(listener);
    }),
    onCoreState: vi.fn(() => () => {}),
    onAck: vi.fn((listener) => {
      ackListeners.add(listener);
      return () => ackListeners.delete(listener);
    }),
    close: vi.fn(),
  };

  return { bridge, telemetryListeners, ackListeners, published };
}

describe('RuangKitCoreClient.discoverTuyaLan Cloud MQTT correlation & isolation', () => {
  it('correlates discovery candidates and completion by requestId while isolating concurrent scans and workspaces', async () => {
    const { bridge, telemetryListeners, published } = makeCloudBridge();
    const client = new RuangKitCoreClient({
      id: 'core-1',
      name: 'Home Core',
      cloudMqtt: bridge,
      coreKey: 'core-a',
      transportMode: 'cloud-mqtt',
      ownerId: 'ws-1',
    });

    const promise = client.discoverTuyaLan('00-0123456789abcdef0123456789abcdef-0123456789abcdef-01', {
      subnet: '10.10.1.0/24',
      timeoutMs: 30_000, // should clamp to 25_000
    });

    const discoverPublish = published.find((entry) => entry.action === 'tuya:local:discover');
    expect(discoverPublish).toBeDefined();
    expect(discoverPublish?.payload.subnet).toBe('10.10.1.0/24');
    expect(discoverPublish?.payload.timeoutMs).toBe(25_000);
    const requestId = String(discoverPublish?.payload.requestId);

    for (const listener of telemetryListeners) {
      // Unrelated workspace, missing workspaceId, or unrelated requestId must be ignored.
      listener(
        'core-a',
        {
          coreKey: 'core-a',
          sentAtIso: '2027-01-01T00:00:01Z',
          packets: [
            {
              kind: 'tuya_local_discovery',
              requestId,
              device: { id: 'missing-ws', ip: '10.10.1.87', version: '3.3' },
              receivedAtIso: '2027-01-01T00:00:01Z',
            },
          ],
        }
      );
      listener(
        'core-a',
        {
          coreKey: 'core-a',
          sentAtIso: '2027-01-01T00:00:01Z',
          packets: [
            {
              kind: 'tuya_local_discovery',
              requestId: 'other-req',
              device: { id: 'wrong-req', ip: '10.10.1.99', version: '3.3' },
              receivedAtIso: '2027-01-01T00:00:01Z',
            },
          ],
        },
        'ws-1'
      );
      listener(
        'core-a',
        {
          coreKey: 'core-a',
          sentAtIso: '2027-01-01T00:00:01Z',
          packets: [
            {
              kind: 'tuya_local_discovery',
              requestId,
              device: { id: 'wrong-ws', ip: '10.10.1.88', version: '3.3' },
              receivedAtIso: '2027-01-01T00:00:01Z',
            },
          ],
        },
        'ws-2'
      );
      // Matching scan candidate + completion.
      listener(
        'core-a',
        {
          coreKey: 'core-a',
          sentAtIso: '2027-01-01T00:00:02Z',
          packets: [
            {
              kind: 'tuya_local_discovery',
              requestId,
              device: { id: 'wifi-dev-1', ip: '10.10.1.45', version: '3.3' },
              receivedAtIso: '2027-01-01T00:00:02Z',
            },
            {
              kind: 'tuya_local_discovery_complete',
              requestId,
              subnets: ['10.10.1.0/24'],
              partialErrors: [],
              portDiagnostics: [{ port: 6667, bound: true, errorCode: null }],
              candidateCount: 1,
              receivedAtIso: '2027-01-01T00:00:02Z',
            },
          ],
        },
        'ws-1'
      );
    }

    const result = await promise;
    expect(result.devices).toEqual([
      { id: 'wifi-dev-1', ip: '10.10.1.45', version: '3.3' },
    ]);
    expect(result.diagnostics.subnets).toEqual(['10.10.1.0/24']);
  });

  it('does not mutate discoveredLan via stray telemetry and enforces one overall deadline across HTTP and MQTT fallback', async () => {
    vi.useFakeTimers();
    try {
      const { bridge, published } = makeCloudBridge();
      const hybridClient = new RuangKitCoreClient({
        id: 'core-h',
        name: 'Hybrid Core',
        url: 'http://198.51.100.10:3001',
        token: 'tok',
        cloudMqtt: bridge,
        coreKey: 'core-a',
        transportMode: 'hybrid',
        ownerId: 'ws-1',
      });
      const { CoreHttpTransportError } = await import(
        '../../src/infrastructure/coreClient/http.ts'
      );
      vi.spyOn(
        hybridClient as unknown as { request: (...args: unknown[]) => Promise<unknown> },
        'request'
      ).mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(new CoreHttpTransportError('fetch failed')), 5_000);
          })
      );

      // Total budget for timeoutMs=1000 is 8000ms. HTTP consumes 5000ms, leaving only 3000ms for MQTT fallback.
      const promise = hybridClient.discoverTuyaLan(
        '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
        { timeoutMs: 1_000 }
      );
      const rejection = expect(promise).rejects.toMatchObject({
        status: 504,
        title: 'Tuya LAN Discovery Timeout',
      });

      await vi.advanceTimersByTimeAsync(5_000);
      expect(published.some((p) => p.action === 'tuya:local:discover')).toBe(true);

      // Advancing only 3_100ms (total 8_100ms) must time out without restarting another 8_000ms budget!
      await vi.advanceTimersByTimeAsync(3_100);
      await rejection;

      // Maximum-duration scan (25_000ms) gets a 32_000ms budget (< 35_000ms CLI/UI, > 30_000ms Core Axum).
      const maxClient = new RuangKitCoreClient({
        id: 'core-max',
        name: 'Max Core',
        url: 'http://198.51.100.11:3001',
        token: 'tok',
        transportMode: 'http',
        ownerId: 'ws-1',
      });
      const reqSpy = vi
        .spyOn(
          maxClient as unknown as {
            request: (
              m: string,
              p: string,
              tp: string,
              b: unknown,
              timeoutMs: number
            ) => Promise<{ data: unknown; latencyMs: number }>;
          },
          'request'
        )
        .mockResolvedValueOnce({
          data: { devices: [], subnets: ['10.10.1.0/24'], partialErrors: [], portDiagnostics: [] },
          latencyMs: 25_000,
        });
      await maxClient.discoverTuyaLan('00-0123456789abcdef0123456789abcdef-0123456789abcdef-01', {
        timeoutMs: 25_000,
      });
      expect(reqSpy.mock.calls[0]?.[4]).toBeGreaterThanOrEqual(31_900);
      expect(reqSpy.mock.calls[0]?.[4]).toBeLessThanOrEqual(32_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not mix untagged legacy packets into correlated scans and rejects unsupported legacy completion explicitly', async () => {
    vi.useFakeTimers();
    try {
      const { bridge, telemetryListeners } = makeCloudBridge();
      const client = new RuangKitCoreClient({
        id: 'core-1',
        name: 'Legacy Core',
        cloudMqtt: bridge,
        coreKey: 'core-a',
        transportMode: 'cloud-mqtt',
        ownerId: 'ws-1',
      });

      const promise = client.discoverTuyaLan('00-0123456789abcdef0123456789abcdef-0123456789abcdef-01', {
        timeoutMs: 1_000,
      });
      const rejection = expect(promise).rejects.toMatchObject({
        status: 501,
        title: 'Legacy Core Discovery Unsupported',
      });

      for (const listener of telemetryListeners) {
        listener(
          'core-a',
          {
            coreKey: 'core-a',
            sentAtIso: '2027-01-01T00:00:01Z',
            packets: [
              {
                kind: 'tuya_local_discovery',
                device: { id: 'legacy-untagged', ip: '10.10.1.70', version: '3.3' },
                receivedAtIso: '2027-01-01T00:00:01Z',
              },
            ],
          },
          'ws-1'
        );
      }

      await vi.advanceTimersByTimeAsync(9_000);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects with 504 on timeout and resolves cleanly with zero results when completion has 0 candidates', async () => {
    const { bridge, telemetryListeners, published } = makeCloudBridge();
    const client = new RuangKitCoreClient({
      id: 'core-1',
      name: 'Home Core',
      cloudMqtt: bridge,
      coreKey: 'core-a',
      transportMode: 'cloud-mqtt',
      ownerId: 'ws-1',
    });

    const zeroPromise = client.discoverTuyaLan('00-0123456789abcdef0123456789abcdef-0123456789abcdef-01');
    const reqId = String(published.find((p) => p.action === 'tuya:local:discover')?.payload.requestId);
    for (const listener of telemetryListeners) {
      listener(
        'core-a',
        {
          coreKey: 'core-a',
          sentAtIso: '2027-01-01T00:00:01Z',
          packets: [
            {
              kind: 'tuya_local_discovery_complete',
              requestId: reqId,
              subnets: ['10.10.1.0/24'],
              partialErrors: [],
              portDiagnostics: [{ port: 6667, bound: true, errorCode: null }],
              candidateCount: 0,
              receivedAtIso: '2027-01-01T00:00:01Z',
            },
          ],
        },
        'ws-1'
      );
    }
    const zeroResult = await zeroPromise;
    expect(zeroResult.devices).toEqual([]);
    expect(zeroResult.diagnostics.subnets).toEqual(['10.10.1.0/24']);

    vi.useFakeTimers();
    try {
      const timeoutPromise = client.discoverTuyaLan('00-0123456789abcdef0123456789abcdef-0123456789abcdef-01', {
        timeoutMs: 1_000,
      });
      const timeoutRejection = expect(timeoutPromise).rejects.toMatchObject({
        status: 504,
        title: 'Tuya LAN Discovery Timeout',
      });
      await vi.advanceTimersByTimeAsync(9_000);
      await timeoutRejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents overlapping older scan or pre-await state from overwriting newer workspace state, and waits on HTTP-to-MQTT fallback', async () => {
    const { discoverWorkspaceTuyaLocal } = await import(
      '../../src/features/integrations/WorkspaceTuyaCommands.ts'
    );
    const { createInitialAppState, DEFAULT_TUYA_STATUS } = await import(
      '../../src/domain/workspaceFactory.ts'
    );
    const base = createInitialAppState({ name: 'Tester', email: 'tester@ruangkit.local' });
    const preAwaitState = {
      ...base,
      activeCoreId: 'core-1',
      cores: [
        {
          id: 'core-1',
          name: 'Core 1',
          transportMode: 'hybrid' as const,
          status: 'connected' as const,
          urlSet: true,
          tokenSet: true,
          mqttStatus: base.mqttStatus,
          tuyaStatus: { ...DEFAULT_TUYA_STATUS },
          zigbeeOnline: false,
          zigbeePermitJoinSeconds: 0,
          deviceCount: 0,
        },
      ],
    };
    const newerLatestState = {
      ...preAwaitState,
      rooms: [...preAwaitState.rooms, { id: 'room-new', homeId: 'home-1', name: 'Office', floor: '2F', targetTemp: 23, icon: 'laptop' as const, mapX: 10, mapY: 10 }],
    };

    let resolveFirst!: (val: { devices: Array<{ id: string; ip: string; version: '3.3' }>; diagnostics: { subnets: string[]; partialErrors: string[]; portDiagnostics: [] } }) => void;
    let call = 0;
    const fakeClient = {
      discoverTuyaLan: vi.fn(() => {
        call += 1;
        if (call === 1) {
          return new Promise<{ devices: Array<{ id: string; ip: string; version: '3.3' }>; diagnostics: { subnets: string[]; partialErrors: string[]; portDiagnostics: [] } }>((r) => {
            resolveFirst = r;
          });
        }
        return Promise.resolve({
          devices: [{ id: 'newer-dev', ip: '10.10.1.20', version: '3.3' as const }],
          diagnostics: { subnets: ['10.10.1.0/24'], partialErrors: [], portDiagnostics: [] },
        });
      }),
    };

    const p1 = discoverWorkspaceTuyaLocal(
      preAwaitState,
      'u1',
      'core-1',
      'tp-1',
      () => fakeClient as never,
      undefined,
      async () => newerLatestState
    );
    const s2 = await discoverWorkspaceTuyaLocal(
      preAwaitState,
      'u1',
      'core-1',
      'tp-2',
      () => fakeClient as never,
      undefined,
      async () => newerLatestState
    );
    expect(s2.rooms.some((r) => r.id === 'room-new')).toBe(true);
    expect(s2.cores[0]?.tuyaStatus.discoveredLan[0]?.id).toBe('newer-dev');

    resolveFirst({
      devices: [{ id: 'older-dev', ip: '10.10.1.10', version: '3.3' }],
      diagnostics: { subnets: ['192.168.10.0/24'], partialErrors: [], portDiagnostics: [] },
    });
    const s1 = await p1;
    // Scan 1 must NOT overwrite Scan 2 or drop room-new.
    expect(s1.rooms.some((r) => r.id === 'room-new')).toBe(true);
    expect(s1.cores[0]?.tuyaStatus.discoveredLan).toEqual([]);

    // HTTP-to-MQTT transport fallback must await correlated Cloud MQTT completion instead of returning cached stale results.
    const { bridge, telemetryListeners, published } = makeCloudBridge();
    const hybridClient = new RuangKitCoreClient({
      id: 'core-h',
      name: 'Hybrid Core',
      url: 'http://198.51.100.10:3001',
      token: 'tok',
      cloudMqtt: bridge,
      coreKey: 'core-a',
      transportMode: 'hybrid',
      ownerId: 'ws-1',
    });
    vi.spyOn(
      hybridClient as unknown as { request: (...args: unknown[]) => Promise<unknown> },
      'request'
    ).mockRejectedValueOnce(
      new (await import('../../src/infrastructure/coreClient/http.ts')).CoreHttpTransportError(
        'fetch failed'
      )
    );
    const fallbackPromise = hybridClient.discoverTuyaLan('00-0123456789abcdef0123456789abcdef-0123456789abcdef-01');
    await vi.waitFor(() =>
      expect(published.some((p) => p.action === 'tuya:local:discover')).toBe(true)
    );
    const fbReqId = String(
      published.find((p) => p.action === 'tuya:local:discover')?.payload.requestId
    );
    for (const listener of telemetryListeners) {
      listener(
        'core-a',
        {
          coreKey: 'core-a',
          sentAtIso: '2027-01-01T00:00:02Z',
          packets: [
            {
              kind: 'tuya_local_discovery',
              requestId: fbReqId,
              device: { id: 'fb-dev-1', ip: '10.10.1.91', version: '3.3' },
              receivedAtIso: '2027-01-01T00:00:02Z',
            },
            {
              kind: 'tuya_local_discovery_complete',
              requestId: fbReqId,
              subnets: ['10.10.1.0/24'],
              partialErrors: [],
              portDiagnostics: [],
              candidateCount: 1,
              receivedAtIso: '2027-01-01T00:00:02Z',
            },
          ],
        },
        'ws-1'
      );
    }
    const fbResult = await fallbackPromise;
    expect(fbResult.devices).toEqual([{ id: 'fb-dev-1', ip: '10.10.1.91', version: '3.3' }]);
  });
});
