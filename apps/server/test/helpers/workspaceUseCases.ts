import { vi } from 'vitest';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from '../../src/infrastructure/repositories.ts';
import { WorkspaceUseCases } from '../../src/features/workspace/WorkspaceUseCases.ts';
import {
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
} from '../../src/domain/workspaceFactory.ts';
import type {
  CoreStateSnapshot,
  ICloudMqttBridge,
  ICoreRegistry,
  IRealtimeHub,
  IRuangKitCoreClient,
} from '../../src/domain/ports.ts';
import type { AppState, CoreNode } from '@ruangkit/contracts';
import { createTraceparent } from '@ruangkit/contracts';

export function makeMockCoreClient(id = 'core-1', coreKey = 'core_one', urlSet = true): IRuangKitCoreClient {
  return {
    id,
    getName: vi.fn(() => `Name ${id}`),
    setName: vi.fn(),
    getCoreKey: vi.fn(() => coreKey),
    setCoreKey: vi.fn(),
    getTransportMode: vi.fn(() => (urlSet ? 'hybrid' : 'cloud-mqtt')),
    getStatus: vi.fn(() => ({
      status: 'connected' as const,
      transportMode: urlSet ? ('hybrid' as const) : ('cloud-mqtt' as const),
      coreKey,
      urlSet,
      urlDisplay: urlSet ? 'https://core.example.com' : `mqtt:${coreKey}`,
      tokenSet: urlSet,
      tuyaLocalOnline: 1,
      zigbeeOnline: true,
    })),
    getNodeSummary: vi.fn(
      (deviceCount = 0): CoreNode => ({
        id,
        name: `Name ${id}`,
        coreKey,
        transportMode: urlSet ? 'hybrid' : 'cloud-mqtt',
        status: 'connected',
        urlSet,
        urlDisplay: urlSet ? 'https://core.example.com' : `mqtt:${coreKey}`,
        tokenSet: urlSet,
        mqttStatus: { ...DEFAULT_MQTT_STATUS, status: 'connected', brokerUrl: 'mqtts://b.test' },
        tuyaStatus: { ...DEFAULT_TUYA_STATUS, localDevicesOnline: 1 },
        zigbeeOnline: true,
        zigbeePermitJoinSeconds: 0,
        deviceCount,
      })
    ),
    getCachedLogs: vi.fn(() => []),
    clearCachedLogs: vi.fn(),
    configure: vi.fn(async (_config: unknown, _traceparent?: string): Promise<CoreStateSnapshot | undefined> => undefined),
    disconnect: vi.fn(),
    ingestCloudMqttState: vi.fn((env) => env.snapshot),
    markCloudMqttPresence: vi.fn(),
    syncState: vi.fn(
      async (): Promise<CoreStateSnapshot> => ({
        version: '1.3.0',
        coreKey,
        coreName: `Name ${id}`,
        uptimeSec: 100,
        mqttStatus: { ...DEFAULT_MQTT_STATUS, status: 'connected', topicsSeen: [] },
        tuyaLocalOnline: 0,
        discoveredLan: [],
        tuyaDevices: [],
        zigbeeOnline: true,
        zigbeePermitJoinSeconds: 0,
        zigbeeDevices: [],
        logs: [
          {
            id: 'snap-log-1',
            timestamp: '2026-01-01T00:00:00Z',
            level: 'info',
            module: 'system',
            message: 'synced',
          },
        ],
      })
    ),
    fetchLogs: vi.fn(async () => []),
    inspectDatabase: vi.fn(),
    runConsoleCommand: vi.fn(),
    configureCloudMqtt: vi.fn(async () => ({
      status: 'connected' as const,
      brokerUrl: 'mqtts://b.test',
      coreKey,
      usernameSet: true,
      coalesceMs: 120,
      bridgedCount: 0,
      droppedCount: 0,
      commandsCount: 0,
    })),
    publishMqtt: vi.fn(async () => {}),
    configureTuyaCloud: vi.fn(async () => [
      {
        id: 'tc-1',
        canonicalDeviceId: 'd_cloud000000000000000001',
        capabilities: [
          { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
          { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100 },
        ],
        name: 'Cloud Plug',
        category: 'cz',
        online: true,
        status: [{ code: 'switch_1', value: true }],
      },
    ]),
    syncTuyaCloud: vi.fn(async () => [
      {
        id: 'tc-1',
        canonicalDeviceId: 'd_cloud000000000000000001',
        capabilities: [
          { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
          { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100 },
        ],
        name: 'Cloud Plug',
        category: 'cz',
        online: true,
        status: [{ code: 'switch_1', value: false }],
      },
    ]),
    sendTuyaCloudCommands: vi.fn(async () => {}),
    discoverTuyaLan: vi.fn(async () => ({
      devices: [{ id: 'lan1', ip: '192.168.1.40', version: '3.3' as const }],
      diagnostics: { subnets: ['192.168.1.0/24'], partialErrors: [], portDiagnostics: [] },
    })),
    connectTuyaLocal: vi.fn(async () => ({
      deviceId: 'd1',
      canonicalDeviceId: 'd_0123456789abcdef01234567',
      capabilities: [
        { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
        { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100 },
      ],
      dps: { '1': true },
    })),
    disconnectTuyaLocal: vi.fn(async () => {}),
    setTuyaLocalDps: vi.fn(async () => {}),
    sendDeviceCommand: vi.fn(async () => ({
      id: 'cmd_mock_accept',
      requestId: 'devcmd_mock',
      status: 'accepted',
      createdAt: '2026-01-01T00:00:00.000Z',
    })),
    getCommandStatus: vi.fn(async (commandId: string) => ({
      id: commandId,
      status: 'accepted',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })),
    refreshTuyaCloudDevice: vi.fn(async () => ({ ok: true })),
    verifyTuyaCloud: vi.fn(async () => ({ ok: true })),
    tuyaCloudRequest: vi.fn(async () => ({ status: 200, data: {} })) as unknown as IRuangKitCoreClient['tuyaCloudRequest'],
    tuyaIrRequest: vi.fn(async () => ({})) as unknown as IRuangKitCoreClient['tuyaIrRequest'],
    permitZigbeeJoin: vi.fn(async () => {}),
    sendZigbeeCommand: vi.fn(async () => {}),
    onStatus: vi.fn(() => () => {}),
    onLog: vi.fn(() => () => {}),
    onMqttPacket: vi.fn(() => () => {}),
    onMqttStatus: vi.fn(() => () => {}),
    onTuyaLocalData: vi.fn(() => () => {}),
    onTuyaLocalConnection: vi.fn(() => () => {}),
    onZigbeeData: vi.fn(() => () => {}),
    onSnapshot: vi.fn(() => () => {}),
  };
}

export function makeRegistry(clients: IRuangKitCoreClient[] = []): ICoreRegistry {
  const map = new Map<string, IRuangKitCoreClient>(clients.map((c) => [c.id, c]));
  const owners = new Map<string, string>(clients.map((c) => [c.id, 'u1']));
  return {
    listNodes: vi.fn((counts = new Map<string, number>()) =>
      Array.from(map.values()).map((c) => c.getNodeSummary(counts.get(c.id) ?? 0))
    ),
    getClient: vi.fn((id) => map.get(id)),
    getOwnerId: vi.fn((id) => owners.get(id)),
    listNodesForOwner: vi.fn(async (ownerId, counts = new Map<string, number>()) =>
      Array.from(map.values())
        .filter((c) => owners.get(c.id) === ownerId)
        .map((c) => c.getNodeSummary(counts.get(c.id) ?? 0))
    ),
    findClientByCoreKey: vi.fn((key) =>
      Array.from(map.values()).find((c) => c.getCoreKey() === key)
    ),
    getDefaultCoreId: vi.fn(() => map.keys().next().value || ''),
    addOrConfigureCore: vi.fn(async (input) => {
      const id = input.id || 'core-new';
      let client = map.get(id);
      if (!client) {
        client = makeMockCoreClient(id, input.coreKey || 'core_new', Boolean(input.url));
        map.set(id, client);
      }
      if (input.ownerId) owners.set(id, input.ownerId);
      const snapshot = input.url ? await client.syncState(createTraceparent()) : undefined;
      return { client, snapshot };
    }),
    removeCore: vi.fn(async (id) => {
      owners.delete(id);
      return map.delete(id);
    }),
    getAllCachedLogs: vi.fn(async () => []),
    clearAllCachedLogs: vi.fn(async () => {}),
    onStatus: vi.fn(() => () => {}),
    onLog: vi.fn(() => () => {}),
    onMqttPacket: vi.fn(() => () => {}),
    onMqttStatus: vi.fn(() => () => {}),
    onTuyaLocalData: vi.fn(() => () => {}),
    onTuyaLocalConnection: vi.fn(() => () => {}),
    onZigbeeData: vi.fn(() => () => {}),
    onSnapshot: vi.fn(() => () => {}),
  };
}

export function makeBridge(): ICloudMqttBridge {
  return {
    getStatus: vi.fn(() => ({
      status: 'connected' as const,
      brokerUrl: 'mqtts://b.test:8883',
      usernameSet: true,
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      connectedCoreKeys: ['core_one'],
      messageCount: 1,
    })),
    getPersistedConfig: vi.fn(() => ({
      ownerId: 'u1',
      brokerUrl: 'mqtts://b.test:8883',
      username: 'u',
      password: 'p',
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
      updatedAt: '2026-01-01',
    })),
    configure: vi.fn(async (cfg) => ({
      status: 'connected' as const,
      brokerUrl: cfg.brokerUrl,
      usernameSet: Boolean(cfg.username),
      clientGroup: cfg.clientGroup || 'ruangkit-cloud',
      useSharedSub: cfg.useSharedSub !== false,
      connectedCoreKeys: [],
      messageCount: 0,
    })),
    publishCoreCommand: vi.fn(async () => {}),
    onStatus: vi.fn(() => () => {}),
    onTelemetry: vi.fn(() => () => {}),
    onCoreState: vi.fn(() => () => {}),
    onAck: vi.fn(() => () => {}),
    close: vi.fn(),
  };
}

export function setupWorkspace(clients: IRuangKitCoreClient[] = [makeMockCoreClient()], withBridge = true) {
  const db = openSqliteDatabase(':memory:');
  const userRepo = new SqliteUserRepository(db);
  const wsRepo = new SqliteWorkspaceRepository(db);
  userRepo.save({
    id: 'u1',
    name: 'Raka',
    email: 'raka@ruangkit.io',
    passwordHash: 'h',
    role: 'Administrator',
  });
  const registry = makeRegistry(clients);
  const bridge = withBridge ? makeBridge() : undefined;
  const uc = new WorkspaceUseCases(wsRepo, userRepo, registry, bridge);
  const hub: IRealtimeHub = {
    broadcastWorkspaceState: vi.fn(),
    broadcastAllWorkspaces: vi.fn(),
    broadcastTelemetryDelta: vi.fn(),
    sendProblem: vi.fn(),
  };
  uc.attachRealtimeHub(hub);
  return { uc, wsRepo, userRepo, registry, bridge, hub, db };
}
