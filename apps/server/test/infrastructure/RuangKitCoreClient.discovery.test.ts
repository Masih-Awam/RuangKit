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

  it('rejects late discovery telemetry after completion and preserves TCP-only unverified candidates', async () => {
    const { applyTuyaDiscoveryTelemetry } = await import(
      '../../src/features/telemetry/tuyaDiscoveryTelemetry.ts'
    );
    const { createInitialAppState, DEFAULT_CORE_STATUS, DEFAULT_TUYA_STATUS } = await import(
      '../../src/domain/workspaceFactory.ts'
    );
    let state = createInitialAppState({ name: 'Tester', email: 'tester@ruangkit.local' });
    state = {
      ...state,
      activeCoreId: 'core-1',
      cores: [
        {
          id: 'core-1',
          name: 'Core 1',
          transportMode: 'cloud-mqtt',
          status: 'connected',
          urlSet: false,
          tokenSet: false,
          mqttStatus: state.mqttStatus,
          tuyaStatus: { ...DEFAULT_TUYA_STATUS },
          zigbeeOnline: false,
          zigbeePermitJoinSeconds: 0,
          deviceCount: 0,
        },
      ],
      coreStatus: { ...DEFAULT_CORE_STATUS, status: 'connected' },
    };

    const tcpOnly = applyTuyaDiscoveryTelemetry(
      state,
      'core-1',
      {
        kind: 'tuya_local_discovery',
        requestId: 'req-done',
        device: {
          id: '',
          ip: '10.10.1.60',
          version: '3.3',
          source: 'force_scan',
          verified: false,
          identityConfidence: 'open_port_only_unverified',
          tcpOpen: true,
        },
        receivedAtIso: '2027-01-01T00:00:01Z',
      },
      '2027-01-01T00:00:01Z'
    )!;
    expect(tcpOnly.cores[0]?.tuyaStatus.discoveredLan).toHaveLength(1);
    expect(tcpOnly.cores[0]?.tuyaStatus.discoveredLan[0]?.identityConfidence).toBe(
      'open_port_only_unverified'
    );

    const completed = applyTuyaDiscoveryTelemetry(
      tcpOnly,
      'core-1',
      {
        kind: 'tuya_local_discovery_complete',
        requestId: 'req-done',
        subnets: ['10.10.1.0/24'],
        partialErrors: [],
        portDiagnostics: [],
        candidateCount: 1,
        receivedAtIso: '2027-01-01T00:00:02Z',
      },
      '2027-01-01T00:00:02Z'
    )!;

    // Late packet for req-done must be ignored.
    const late = applyTuyaDiscoveryTelemetry(
      completed,
      'core-1',
      {
        kind: 'tuya_local_discovery',
        requestId: 'req-done',
        device: { id: 'late-dev', ip: '10.10.1.61', version: '3.3' },
        receivedAtIso: '2027-01-01T00:00:05Z',
      },
      '2027-01-01T00:00:05Z'
    );
    expect(late).toBeNull();
  });
});
