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
      // Unrelated workspace or unrelated requestId must be ignored.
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
});
