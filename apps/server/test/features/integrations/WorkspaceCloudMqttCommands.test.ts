import { describe, expect, it, vi } from 'vitest';
import { configureWorkspaceCloudMqtt } from '../../../src/features/integrations/WorkspaceCloudMqttCommands.ts';
import type { ICloudMqttBridge, ICoreRegistry, StoredCloudMqttConfig } from '../../../src/domain/ports.ts';
import type { AppState } from '@ruangkit/contracts';

function makeBridge(initial?: Omit<StoredCloudMqttConfig, 'updatedAt'> & { updatedAt?: string }) {
  let persisted: StoredCloudMqttConfig | undefined = initial
    ? { updatedAt: '2026-12-31T10:00:00.000Z', ...initial }
    : undefined;
  const configure = vi.fn(async (cfg: Omit<StoredCloudMqttConfig, 'updatedAt'>) => {
    persisted = { updatedAt: '2026-12-31T10:00:00.000Z', ...cfg };
    return {
      status: 'connected' as const,
      brokerUrl: cfg.brokerUrl,
      usernameSet: Boolean(cfg.username),
      clientGroup: cfg.clientGroup ?? 'ruangkit-cloud',
      useSharedSub: cfg.useSharedSub ?? true,
      connectedCoreKeys: [],
      messageCount: 0,
    };
  });
  const bridge = {
    configure,
    getStatus: vi.fn(),
    getPersistedConfig: vi.fn(() => persisted),
    publishCoreCommand: vi.fn(),
    onStatus: vi.fn(() => () => {}),
    onTelemetry: vi.fn(() => () => {}),
    disconnect: vi.fn(),
  } as unknown as ICloudMqttBridge;
  return { bridge, configure };
}

function makeRegistry(configureCoreMqtt: ReturnType<typeof vi.fn>) {
  const node = {
    id: 'core-1',
    name: 'Home Core',
    urlSet: true,
    status: 'connected' as const,
  };
  const client = {
    getCoreKey: () => 'rkc-1',
    configureCloudMqtt: configureCoreMqtt,
  };
  const registry = {
    listNodesForOwner: () => [node],
    listNodes: () => [node],
    getClient: () => client,
  } as unknown as ICoreRegistry;
  return { registry, client };
}

const makeLog = (params: Record<string, unknown>) => ({
  id: 'log-1',
  timestamp: '2026-12-31T10:00:00.000Z',
  ...params,
}) as AppState['activityLogs'][number];

const baseState = { activityLogs: [] } as unknown as AppState;

describe('WorkspaceCloudMqttCommands.configureWorkspaceCloudMqtt', () => {
  it('preserves saved credentials when omitted on the same broker endpoint', async () => {
    const { bridge, configure } = makeBridge({
      brokerUrl: 'mqtts://broker.example.com:8883',
      username: 'alice',
      password: 'secret',
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      ownerId: 'u1',
    });
    const coreConfigure = vi.fn(async () => {});
    const { registry, client } = makeRegistry(coreConfigure);

    const next = await configureWorkspaceCloudMqtt(
      baseState,
      'u1',
      { brokerUrl: 'mqtts://broker.example.com:8883' },
      '00-trace-01',
      bridge,
      registry,
      () => client as never,
      makeLog as never
    );

    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'alice', password: 'secret' }),
      '00-trace-01'
    );
    expect(coreConfigure).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'alice', password: 'secret' }),
      '00-trace-01'
    );
    expect(next.activityLogs[0].statusLabel).toBe('Connected');
  });

  it('does not silently copy saved credentials to a different broker host', async () => {
    const { bridge, configure } = makeBridge({
      brokerUrl: 'mqtts://broker-a.example.com:8883',
      username: 'alice',
      password: 'secret',
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      ownerId: 'u1',
    });
    const coreConfigure = vi.fn(async () => {});
    const { registry, client } = makeRegistry(coreConfigure);

    await configureWorkspaceCloudMqtt(
      baseState,
      'u1',
      { brokerUrl: 'mqtts://broker-b.example.com:8883' },
      '00-trace-02',
      bridge,
      registry,
      () => client as never,
      makeLog as never
    );

    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({ brokerUrl: 'mqtts://broker-b.example.com:8883', username: '', password: '' }),
      '00-trace-02'
    );
    expect(coreConfigure).toHaveBeenCalledWith(
      expect.objectContaining({ username: '', password: '' }),
      '00-trace-02'
    );
  });

  it('supports explicit clearCredentials and reports Core propagation failures honestly', async () => {
    const { bridge, configure } = makeBridge({
      brokerUrl: 'mqtts://broker.example.com:8883',
      username: 'alice',
      password: 'secret',
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      ownerId: 'u1',
    });
    const coreConfigure = vi.fn(async () => {
      throw new Error('core offline');
    });
    const { registry, client } = makeRegistry(coreConfigure);

    const next = await configureWorkspaceCloudMqtt(
      baseState,
      'u1',
      { brokerUrl: 'mqtts://broker.example.com:8883', clearCredentials: true },
      '00-trace-03',
      bridge,
      registry,
      () => client as never,
      makeLog as never
    );

    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({ username: '', password: '' }),
      '00-trace-03'
    );
    expect(next.activityLogs[0].statusLabel).toBe('Configured (1 Core sync failed)');
    expect(next.activityLogs[0].badgeTone).toBe('yellow');
  });
});
