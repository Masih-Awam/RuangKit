import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../../server/infrastructure/SqliteDatabase.ts';
import {
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from '../../../../server/infrastructure/repositories.ts';
import { WorkspaceUseCases } from '../../../../server/application/WorkspaceUseCases.ts';
import {
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
} from '../../../../server/domain/workspaceFactory.ts';
import type {
  CoreStateSnapshot,
  ICloudMqttBridge,
  ICoreRegistry,
  IRealtimeHub,
  IRuangKitCoreClient,
} from '../../../../server/domain/ports.ts';
import type { AppState, CoreNode } from '../../../../src/types/iot.ts';
import { createTraceparent } from '../../../../src/domain/standards.ts';

function makeMockCoreClient(id = 'core-1', coreKey = 'core_one', urlSet = true): IRuangKitCoreClient {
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
    configure: vi.fn(async () => {}),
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
        name: 'Cloud Plug',
        category: 'cz',
        online: true,
        status: [{ code: 'switch_1', value: true }],
      },
    ]),
    syncTuyaCloud: vi.fn(async () => [
      {
        id: 'tc-1',
        name: 'Cloud Plug',
        category: 'cz',
        online: true,
        status: [{ code: 'switch_1', value: false }],
      },
    ]),
    sendTuyaCloudCommands: vi.fn(async () => {}),
    discoverTuyaLan: vi.fn(async () => [{ id: 'lan1', ip: '192.168.1.40', version: '3.3' as const }]),
    connectTuyaLocal: vi.fn(async () => ({ '1': true })),
    disconnectTuyaLocal: vi.fn(async () => {}),
    setTuyaLocalDps: vi.fn(async () => {}),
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

function makeRegistry(clients: IRuangKitCoreClient[] = []): ICoreRegistry {
  const map = new Map<string, IRuangKitCoreClient>(clients.map((c) => [c.id, c]));
  const owners = new Map<string, string>(clients.map((c) => [c.id, 'u1']));
  return {
    listNodes: vi.fn((counts = new Map<string, number>()) =>
      Array.from(map.values()).map((c) => c.getNodeSummary(counts.get(c.id) ?? 0))
    ),
    getClient: vi.fn((id) => map.get(id)),
    getOwnerId: vi.fn((id) => owners.get(id)),
    listNodesForOwner: vi.fn((ownerId, counts = new Map<string, number>()) =>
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
    removeCore: vi.fn((id) => {
      owners.delete(id);
      return map.delete(id);
    }),
    getAllCachedLogs: vi.fn(() => []),
    clearAllCachedLogs: vi.fn(),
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

function makeBridge(): ICloudMqttBridge {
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

describe('server/application/WorkspaceUseCases', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(clients: IRuangKitCoreClient[] = [makeMockCoreClient()], withBridge = true) {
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

  it('serializes concurrent network and profile mutations for one user', async () => {
    const core = makeMockCoreClient();
    const { uc, wsRepo, userRepo, db } = setup([core]);
    uc.getOrCreateWorkspace('u1');
    let releasePublish!: () => void;
    vi.mocked(core.publishMqtt).mockImplementation(
      () => new Promise<void>((resolve) => { releasePublish = resolve; })
    );

    const publish = uc.executeCommand('u1', 'mqtt:publish', {
      topic: 'sensors/allowed',
      payload: { state: true },
    });
    const profileUpdate = uc.executeCommand('u1', 'profile:update', { name: 'Updated Name' });
    const coreLog = uc.handleCoreLog('core-1', {
      id: 'queued-core-log',
      timestamp: '2026-01-01T00:00:01Z',
      level: 'info',
      module: 'system',
      message: 'arrived during publish',
    });
    await Promise.resolve();
    expect(wsRepo.get('u1')?.profile.name).not.toBe('Updated Name');
    releasePublish();
    await Promise.all([publish, profileUpdate, coreLog]);
    expect(wsRepo.get('u1')?.profile.name).toBe('Updated Name');
    expect(userRepo.findById('u1')?.name).toBe('Updated Name');
    expect(wsRepo.get('u1')?.activityLogs).toHaveLength(1);
    expect(wsRepo.get('u1')?.coreLogs.some((entry) => entry.id === 'queued-core-log')).toBe(true);
    db.close();
  });

  it('counts devices with prototype-like Core IDs through a Map', () => {
    const { uc, wsRepo, registry, db } = setup([makeMockCoreClient()]);
    const state = uc.getOrCreateWorkspace('u1');
    wsRepo.set('u1', {
      ...state,
      devices: [{ ...state.devices[0], coreId: '__proto__' }],
    });
    uc.getOrCreateWorkspace('u1');
    const counts = vi.mocked(registry.listNodesForOwner).mock.calls.at(-1)?.[1];
    expect(counts).toBeInstanceOf(Map);
    expect(counts?.get('__proto__')).toBe(1);
    db.close();
  });

  it('bounds pending per-user mutation work with a retryable 429', async () => {
    const core = makeMockCoreClient();
    const { uc, db } = setup([core]);
    let releasePublish!: () => void;
    vi.mocked(core.publishMqtt).mockImplementation(
      () => new Promise<void>((resolve) => { releasePublish = resolve; })
    );
    const active = uc.executeCommand('u1', 'mqtt:publish', {
      topic: 'sensors/allowed', payload: { state: true },
    });
    const queued = Array.from({ length: 99 }, (_, index) =>
      uc.executeCommand('u1', 'profile:update', { name: `Queued User ${index}` })
    );
    await expect(uc.executeCommand('u1', 'profile:update', { name: 'Overflow User' }))
      .rejects.toMatchObject({ status: 429, slug: 'workspace-busy' });
    releasePublish();
    await Promise.all([active, ...queued]);
    db.close();
  });

  it('requires the automation source topic and observes the cooldown', async () => {
    const core = makeMockCoreClient();
    const { uc, wsRepo, db } = setup([core]);
    const state = uc.getOrCreateWorkspace('u1');
    const target = { ...state.devices[0], id: 'target-device', coreId: 'core-1', protocol: 'mqtt', isOn: false };
    const mcu = {
      id: 'core-1-mcu-shelly', name: 'Source', boardModel: 'MQTT', roomId: 'all',
      firmware: '1', ipAddress: 'mqtt', macAddress: 'source', authToken: 'tls', online: true,
      rssi: -40, uptime: 'Live', freeHeapKb: 10, mqttTopic: 'gw/expected/shelly/data',
      commandTopic: '', mapX: 1, mapY: 1,
      pins: [{ pin: 'W', label: 'Power', dataType: 'float', direction: 'input', value: 50, lastUpdated: 'now' }],
      coreId: 'core-1',
    } as AppState['microcontrollers'][number];
    const rule = {
      id: 'source-rule', name: 'Source only', enabled: true,
      trigger: { type: 'virtualPin', sourceId: 'mcu-shelly', sourceLabel: mcu.name, pin: 'W', operator: '>', threshold: 1 },
      action: { type: 'device', targetId: target.id, targetLabel: target.name, value: true },
    } as AppState['automations'][number];
    wsRepo.set('u1', { ...state, devices: [target], microcontrollers: [mcu], automations: [rule] });

    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'gw/unrelated/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 50 }),
    });
    expect(wsRepo.get('u1')?.automations[0].lastRun).toBeUndefined();

    wsRepo.set('u1', { ...wsRepo.get('u1')!, microcontrollers: [mcu], devices: [target] });
    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'gw/expected/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 50 }),
    });
    const firstRun = wsRepo.get('u1')?.automations[0].lastRun;
    expect(firstRun).toBeTruthy();
    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'gw/expected/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 50 }),
    });
    expect(wsRepo.get('u1')?.automations[0].lastRun).toBe(firstRun);
    db.close();
  });

  it('rejects wildcard, null-byte, system, and reserved Cloud MQTT publish topics', async () => {
    const { uc, db } = setup();
    for (const topic of [
      'sensors/+',
      'sensors/#',
      'sensors/\u0000value',
      '$SYS',
      '$SYS/broker/clients/connected',
      'ruangkit/v1/cores',
      'ruangkit/v1/cores/core_one/cmd',
    ]) {
      await expect(uc.executeCommand('u1', 'mqtt:publish', { topic, payload: { ok: true } }))
        .rejects.toMatchObject({ status: 422 });
    }
    db.close();
  });

  it('bounds persisted activity logs and workspace entity collections', async () => {
    const { uc, wsRepo, db } = setup();
    const state = uc.getOrCreateWorkspace('u1');
    const room = state.rooms[0];
    const device = state.devices[0];
    const log = {
      id: 'old', timestamp: '2026-01-01T00:00:00Z', deviceOrPlace: 'x', roomName: 'x',
      source: 'test', sourceDetail: 'test', statusLabel: 'test', badgeTone: 'blue' as const,
    };
    wsRepo.set('u1', {
      ...state,
      rooms: Array.from({ length: 501 }, (_, index) => ({ ...room, id: `room-${index}` })),
      devices: Array.from({ length: 5001 }, (_, index) => ({ ...device, id: `device-${index}` })),
      activityLogs: Array.from({ length: 61 }, (_, index) => ({ ...log, id: `log-${index}` })),
    });
    await uc.executeCommand('u1', 'unknown:action' as never, {});
    const bounded = wsRepo.get('u1')!;
    expect(bounded.rooms).toHaveLength(500);
    expect(bounded.devices).toHaveLength(5000);
    expect(bounded.activityLogs).toHaveLength(60);
    db.close();
  });

  it('prunes legacy seeds on existing workspace and returns clean existing workspace unchanged', () => {
    const { uc, wsRepo, db } = setup();
    const initial = uc.getOrCreateWorkspace('u1');
    expect(uc.getOrCreateWorkspace('u1')).toEqual(initial);

    const legacy: AppState = {
      ...initial,
      rooms: [
        {
          id: 'room-living',
          homeId: 'home-main',
          name: 'Living',
          floor: 'F1',
          targetTemp: 24,
          icon: 'sofa',
          mapX: 10,
          mapY: 10,
        },
        {
          id: 'room-custom',
          homeId: 'home-main',
          name: 'Study',
          floor: 'F1',
          targetTemp: 24,
          icon: 'cpu',
          mapX: 20,
          mapY: 20,
        },
      ],
      widgets: [
        {
          id: 'wgt-shelly-watt',
          title: 'Old',
          type: 'value',
          mcuId: 'm',
          virtualPin: 'W',
          roomId: 'room-custom',
          accent: 'blue',
        },
      ],
      scenes: [{ id: 'scene-all-off', name: 'Old', accent: 'blue', icon: 'sun', actions: [] }],
      automations: [
        {
          id: 'auto-co2-alert',
          name: 'Old',
          enabled: true,
          icon: 'sun',
          trigger: {
            type: 'virtualPin',
            sourceId: 'm',
            sourceLabel: 'm',
            pin: 'CO2',
            operator: '>',
            threshold: 1000,
          },
          action: { type: 'device', targetId: 'd', targetLabel: 'd', value: false },
        },
      ],
      activityLogs: [
        {
          id: 'log-boot-1',
          timestamp: '2026',
          deviceOrPlace: 'Workspace',
          roomName: 'Main',
          source: 'Web',
          sourceDetail: 'Session Ready',
          statusLabel: 'OK',
          badgeTone: 'green',
        },
      ],
      thermostat: {
        ...initial.thermostat,
        mcuId: 'mcu-zigbee-0xa4c13831da1c823c',
        virtualPin: 'TEMP',
      },
    };
    wsRepo.set('u1', legacy);
    const pruned = uc.getOrCreateWorkspace('u1');
    expect(pruned.rooms.map((r) => r.id)).toEqual(['room-custom']);
    expect(pruned.widgets).toHaveLength(0);
    expect(pruned.scenes).toHaveLength(0);
    expect(pruned.automations).toHaveLength(0);
    expect(pruned.activityLogs).toHaveLength(0);
    expect(pruned.thermostat.mcuId).toBe('');
    db.close();
  });

  it('covers all event handler methods, cloud telemetry batches, and automation evaluation rules', async () => {
    const { uc, hub, registry, userRepo, db } = setup();
    uc.getOrCreateWorkspace('u1');

    uc.handleCoreStatusUpdate('core-1', {
      status: 'connected',
      transportMode: 'hybrid',
      urlSet: true,
      tokenSet: true,
      tuyaLocalOnline: 0,
      zigbeeOnline: false,
    });
    uc.handleCoreLog('core-1', {
      id: 'cl-1',
      timestamp: '2026-01-01T00:00:00Z',
      level: 'info',
      module: 'system',
      message: 'boot',
    });
    uc.handleCoreSnapshot('core-1', {
      version: '1.3.0',
      coreKey: 'core_one',
      coreName: 'Name core-1',
      uptimeSec: 10,
      tuyaLocalOnline: 0,
      discoveredLan: [],
      tuyaDevices: [],
      zigbeeOnline: true,
      zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [],
      logs: [],
    });
    uc.handleCoreZigbeeData('core-1', {
      coreId: 'core-1',
      ieeeAddress: '0x1122',
      friendlyName: 'Plug',
      online: true,
      metrics: { state: 'ON' },
      receivedAtIso: '2026-01-01T00:00:00Z',
    });
    uc.handleTuyaLocalData('core-1', {
      coreId: 'core-1',
      deviceId: 'tl-1',
      dps: { '1': true },
      online: true,
      receivedAtIso: '2026-01-01T00:00:00Z',
    });
    uc.handleTuyaLocalConnectionChange('core-1', 'tl-1', false);
    uc.handleMqttStatusUpdate('core-1');
    uc.handleCloudMqttStatus();
    uc.handleCloudCoreState('unknown_key', {
      coreKey: 'unknown_key',
      online: false,
      timestamp: '2026-01-01T00:00:00Z',
    });
    uc.handleCloudCoreState('core_one', {
      coreKey: 'core_one',
      online: true,
      timestamp: '2026-01-01T00:00:00Z',
      snapshot: {
        version: '1.3.0',
        coreKey: 'core_one',
        coreName: 'Name core-1',
        uptimeSec: 20,
        tuyaLocalOnline: 0,
        discoveredLan: [],
        tuyaDevices: [],
        zigbeeOnline: true,
        zigbeePermitJoinSeconds: 0,
        zigbeeDevices: [],
        logs: [],
      },
    });

    await uc.handleCloudTelemetryBatch('unknown', {
      coreKey: 'unknown',
      sentAtIso: '2026-01-01T00:00:00Z',
      packets: [],
    });
    await uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one',
      sentAtIso: '2026-01-01T00:00:00Z',
      packets: [],
    });

    await uc.executeCommand('u1', 'device:provision', {
      name: 'Alarm Fan',
      commandTopic: 'gw/fan/set',
    });
    const fanId = uc.getOrCreateWorkspace('u1').devices.find((d) => d.name === 'Alarm Fan')!.id;

    await uc.executeCommand('u1', 'automation:add', {
      name: 'High Volt',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: 'mcu-shelly',
        sourceLabel: 'Shelly',
        pin: 'V',
        operator: '>',
        threshold: 200,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', value: true },
    });
    await uc.executeCommand('u1', 'automation:add', {
      name: 'Low Volt',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: 'mcu-shelly',
        sourceLabel: 'Shelly',
        pin: 'V',
        operator: '<',
        threshold: 250,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', value: false },
    });
    await uc.executeCommand('u1', 'automation:add', {
      name: 'Exact Watt',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: 'mcu-shelly',
        sourceLabel: 'Shelly',
        pin: 'W',
        operator: '==',
        threshold: 150,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', value: true },
    });
    await uc.executeCommand('u1', 'automation:add', {
      name: 'Disabled Rule',
      enabled: false,
      trigger: {
        type: 'virtualPin',
        sourceId: 'mcu-shelly',
        sourceLabel: 'Shelly',
        pin: 'W',
        operator: '>',
        threshold: 0,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', value: false },
    });
    await uc.executeCommand('u1', 'automation:add', {
      name: 'Missing Pin Rule',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: 'mcu-shelly',
        sourceLabel: 'Shelly',
        pin: 'MISSING_PIN',
        operator: '>',
        threshold: 0,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', value: false },
    });

    await uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one',
      sentAtIso: '2026-01-01T00:00:00Z',
      packets: [
        {
          kind: 'mqtt',
          topic: 'gw/shelly/data',
          payloadText: '{invalid',
          receivedAtIso: '2026-01-01T00:00:00Z',
        },
        {
          kind: 'mqtt',
          topic: 'gw/shelly/data',
          payloadText: JSON.stringify({ Voltage_A: 230, total_act_power: 150 }),
          receivedAtIso: '2026-01-01T00:00:00Z',
        },
        {
          kind: 'zigbee',
          ieeeAddress: '0x1122',
          friendlyName: 'Plug',
          online: true,
          metrics: { state: 'OFF' },
          receivedAtIso: '2026-01-01T00:00:00Z',
        },
        {
          kind: 'tuya_local',
          deviceId: 'tl-1',
          dps: { '1': false },
          online: true,
          receivedAtIso: '2026-01-01T00:00:00Z',
        },
        {
          kind: 'tuya_conn',
          deviceId: 'tl-1',
          online: false,
          receivedAtIso: '2026-01-01T00:00:00Z',
        },
        {
          kind: 'log',
          log: {
            id: 'l-batch',
            timestamp: '2026-01-01T00:01:00Z',
            level: 'info',
            module: 'mqtt',
            message: 'hi',
          },
          receivedAtIso: '2026-01-01T00:01:00Z',
        },
      ],
    });

    await uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one',
      sentAtIso: '2026-01-01T00:02:00Z',
      packets: [
        {
          kind: 'log',
          log: {
            id: 'l-only',
            timestamp: '2026-01-01T00:02:00Z',
            level: 'info',
            module: 'mqtt',
            message: 'logonly',
          },
          receivedAtIso: '2026-01-01T00:02:00Z',
        },
      ],
    });
    await uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one',
      sentAtIso: '2026-01-01T00:03:00Z',
      packets: [
        {
          kind: 'mqtt',
          topic: 'a/b',
          payloadText: '{bad',
          receivedAtIso: '2026-01-01T00:03:00Z',
        },
      ],
    });

    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1',
      topic: 'bad',
      payloadText: '{bad',
      receivedAtIso: '2026-01-01T00:03:00Z',
    });
    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1',
      topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ Voltage_A: 225, total_act_power: 150 }),
      receivedAtIso: '2026-01-01T00:03:01Z',
    });
    expect(hub.broadcastTelemetryDelta).toHaveBeenCalled();

    const emptyWs = setup([makeMockCoreClient()], true);
    await emptyWs.uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one',
      sentAtIso: '2026-01-01T00:04:00Z',
      packets: [
        {
          kind: 'tuya_conn',
          deviceId: 'tl-1',
          online: true,
          receivedAtIso: '2026-01-01T00:04:00Z',
        },
      ],
    });
    expect(registry.findClientByCoreKey).toHaveBeenCalled();
    emptyWs.db.close();
    db.close();
  });

  it('applies Tuya LAN discovery telemetry for cloud-only cores', async () => {
    const core = makeMockCoreClient('core-cloud-only', 'key-cloud-only', false);
    const { uc, db } = setup([core]);
    uc.getOrCreateWorkspace('u1');

    await uc.handleCloudTelemetryBatch('key-cloud-only', {
      coreKey: 'key-cloud-only',
      sentAtIso: '2026-01-02T03:04:05.000Z',
      packets: [
        {
          kind: 'tuya_local_discovery',
          device: { id: 'device-lan-1', ip: '192.168.1.44', version: '3.5' },
          receivedAtIso: '2026-01-02T03:04:05.000Z',
        },
      ],
    });

    expect(uc.getOrCreateWorkspace('u1').tuyaStatus.discoveredLan).toEqual([
      { id: 'device-lan-1', ip: '192.168.1.44', version: '3.5' },
    ]);
    expect(core.markCloudMqttPresence).toHaveBeenCalledWith(true);
    db.close();
  });

  it('covers every executeCommand action, MCU pin sync, group cleanup, and notifications', async () => {
    const { uc, wsRepo, userRepo, db } = setup();
    uc.getOrCreateWorkspace('u1');

    const noCore = setup([], false);
    await expect(noCore.uc.executeCommand('u1', 'core:sync', {})).rejects.toThrow(
      'Add a RuangKitCore node first.'
    );
    await expect(noCore.uc.executeCommand('u1', 'cloud-mqtt:configure', {})).rejects.toThrow(
      'Cloud MQTT bridge is not initialized.'
    );
    await noCore.uc.executeCommand('u1', 'cloud-mqtt:sync', {});
    noCore.db.close();

    await uc.executeCommand('u1', 'home:select', { homeId: 'home-main' });
    await uc.executeCommand('u1', 'home:select', { homeId: 'missing' });

    await expect(uc.executeCommand('u1', 'core:select', { coreId: 'missing' })).rejects.toThrow();
    await uc.executeCommand('u1', 'core:select', { coreId: 'core-1' });

    await expect(uc.executeCommand('u1', 'core:add', { name: 'A' })).rejects.toThrow();
    await expect(
      uc.executeCommand('u1', 'core:add', {
        name: 'Bad Key',
        coreKey: 'x',
        url: 'https://c.test',
        token: '',
      })
    ).rejects.toThrow();

    await uc.executeCommand('u1', 'core:add', {
      name: 'Cloud MQTT Core',
      coreKey: 'core_mqtt_only',
    });
    await uc.executeCommand('u1', 'core:add', {
      name: 'Hybrid Core',
      url: 'https://hybrid.example.com',
      token: 'secret-tok',
      coreKey: 'core_hybrid',
    });

    await expect(uc.executeCommand('u1', 'core:configure', {})).rejects.toThrow();
    await expect(uc.executeCommand('u1', 'core:configure', { coreKey: 'x' })).rejects.toThrow();
    await uc.executeCommand('u1', 'core:configure', {
      coreId: 'core-1',
      name: 'Renamed Core',
      url: 'https://c1.example.com',
      token: 'tok',
      coreKey: 'core_one',
    });
    await uc.executeCommand('u1', 'core:sync', {});
    await uc.executeCommand('u1', 'core:logs:clear', { coreId: 'core-1' });
    await uc.executeCommand('u1', 'core:logs:clear', {});

    await expect(uc.executeCommand('u1', 'room:add', { name: '' })).rejects.toThrow();
    const sRoom = await uc.executeCommand('u1', 'room:add', { name: 'Studio', floor: 'F2' });
    const studioId = sRoom.rooms.find((room) => room.name === 'Studio')!.id;
    expect(studioId).toMatch(/^room-[0-9a-f-]{36}$/i);
    await uc.executeCommand('u1', 'room:add', { name: 'Hall' });

    await expect(uc.executeCommand('u1', 'device:provision', { name: 'A' })).rejects.toThrow();
    await expect(
      uc.executeCommand('u1', 'device:toggle', { deviceId: 'missing' })
    ).rejects.toThrow();
    await expect(
      uc.executeCommand('u1', 'device:level', { deviceId: 'missing', level: 50 })
    ).rejects.toThrow();
    await expect(
      uc.executeCommand('u1', 'device:level', { deviceId: 'x', level: 150 })
    ).rejects.toThrow();

    const provisioned = await uc.executeCommand('u1', 'device:provision', {
      name: 'MQTT Switch',
      roomId: studioId,
      protocol: 'mqtt',
    });
    expect(provisioned.devices.find((device) => device.name === 'MQTT Switch')?.id)
      .toMatch(/^dev-core-1-[0-9a-f-]{36}$/i);
    await uc.executeCommand('u1', 'device:provision', {
      name: 'Zigbee Bulb',
      roomId: studioId,
      protocol: 'zigbee2mqtt',
      mqttTopic: 'zb/bulb',
      commandTopic: 'zb/bulb/set',
    });
    await uc.executeCommand('u1', 'tuya:cloud:configure', {
      region: 'sg',
      clientId: 'id',
      clientSecret: 'sec',
    });
    await uc.executeCommand('u1', 'tuya:cloud:sync', {});
    await uc.executeCommand('u1', 'tuya:local:discover', {});
    await uc.executeCommand('u1', 'tuya:local:connect', {
      deviceId: 'tl-99',
      localKey: '1234567890abcdef',
      ip: '192.168.1.50',
      version: '3.3',
      name: 'Tuya Local Dimmer',
      roomId: studioId,
    });
    await expect(
      uc.executeCommand('u1', 'tuya:cloud:configure', { clientId: '', clientSecret: '' })
    ).rejects.toThrow();
    await expect(uc.executeCommand('u1', 'tuya:local:connect', { deviceId: '' })).rejects.toThrow();

    // Also ingest PLC packet so we have mqtt-plc-p1 linked to mcu-plc-control + pin P1
    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1',
      topic: 'gw/plc-control/data',
      payloadText: JSON.stringify({ 'P1 Coil': false }),
      receivedAtIso: '2026-01-01T00:05:00Z',
    });

    const cur = uc.getOrCreateWorkspace('u1');
    const mqttDev = cur.devices.find((d) => d.name === 'MQTT Switch')!;
    const zbDev = cur.devices.find((d) => d.name === 'Zigbee Bulb')!;
    const tuyaCloudDev = cur.devices.find((d) => d.tuyaDeviceId === 'tc-1')!;
    const tuyaLocalDev = cur.devices.find((d) => d.tuyaDeviceId === 'tl-99')!;
    const plcP1 = cur.devices.find((d) => d.id === 'core-1-mqtt-plc-p1')!;

    await uc.executeCommand('u1', 'device:toggle', { deviceId: mqttDev.id, source: 'UI' });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: zbDev.id });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: tuyaCloudDev.id });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: tuyaLocalDev.id });
    // Toggle PLC P1 to cover applyDevicePower updating matching mcu pin
    await uc.executeCommand('u1', 'device:toggle', { deviceId: plcP1.id });

    await uc.executeCommand('u1', 'device:level', { deviceId: mqttDev.id, level: 70 });
    await uc.executeCommand('u1', 'device:level', { deviceId: zbDev.id, level: 80 });
    await uc.executeCommand('u1', 'device:level', { deviceId: tuyaCloudDev.id, level: 60 });
    await uc.executeCommand('u1', 'device:level', { deviceId: tuyaLocalDev.id, level: 0 });
    await uc.executeCommand('u1', 'device:favorite', { deviceId: mqttDev.id });

    await expect(
      uc.executeCommand('u1', 'tuya:mode:switch', { deviceId: 'missing', mode: 'local' })
    ).rejects.toThrow();
    await uc.executeCommand('u1', 'tuya:mode:switch', {
      deviceId: tuyaCloudDev.id,
      mode: 'local',
      localKey: 'lk',
    });
    await uc.executeCommand('u1', 'tuya:mode:switch', {
      deviceId: tuyaCloudDev.id,
      mode: 'cloud',
    });

    await expect(
      uc.executeCommand('u1', 'mcu:pin:set', { mcuId: 'missing', pinName: 'P1' })
    ).rejects.toThrow();
    await uc.executeCommand('u1', 'mcu:pin:set', {
      mcuId: 'core-1-mcu-plc-control',
      pinName: 'P1',
      value: true,
    });

    await expect(
      uc.executeCommand('u1', 'mqtt:publish', { topic: '', payload: '{}' })
    ).rejects.toThrow();
    await expect(
      uc.executeCommand('u1', 'mqtt:publish', { topic: 't/1', payload: '[]' })
    ).rejects.toThrow();
    await expect(
      uc.executeCommand('u1', 'mqtt:publish', { topic: 't/1', payload: 123 })
    ).rejects.toThrow();
    await uc.executeCommand('u1', 'mqtt:publish', { topic: 't/1', payload: '{"ok":true}' });
    await uc.executeCommand('u1', 'mqtt:publish', { topic: 't/1', payload: { ok: true } });

    await uc.executeCommand('u1', 'cloud-mqtt:configure', {
      brokerUrl: 'mqtts://b2.example.com:8883',
      username: 'u',
      password: 'p',
      clientGroup: 'grp',
      useSharedSub: true,
    });
    await uc.executeCommand('u1', 'cloud-mqtt:sync', { coreKey: 'core_one' });
    await uc.executeCommand('u1', 'cloud-mqtt:sync', {});

    await expect(
      uc.executeCommand('u1', 'thermostat:set', { deltaOrValue: 'nan' })
    ).rejects.toThrow();
    await uc.executeCommand('u1', 'thermostat:set', { deltaOrValue: 22, isAbsolute: true });
    await uc.executeCommand('u1', 'thermostat:set', { deltaOrValue: 2 });
    await uc.executeCommand('u1', 'thermostat:toggle', {});

    await expect(
      uc.executeCommand('u1', 'security:set', { mode: 'Invalid' })
    ).rejects.toThrow();
    await uc.executeCommand('u1', 'security:set', { mode: 'Armed Away' });
    await uc.executeCommand('u1', 'security:set', { mode: 'Disarmed' });

    await expect(uc.executeCommand('u1', 'scene:add', { name: '' })).rejects.toThrow();
    await expect(uc.executeCommand('u1', 'scene:run', { sceneId: 'missing' })).rejects.toThrow();
    const sScene = await uc.executeCommand('u1', 'scene:add', {
      name: 'Night',
      accent: 'purple',
      icon: 'moon',
      actions: [
        { targetType: 'device', targetId: mqttDev.id, value: true },
        { targetType: 'virtualPin', targetId: 'core-1-mcu-plc-control', virtualPin: 'P1' },
      ],
    });
    const sceneId = sScene.scenes[0].id;
    await uc.executeCommand('u1', 'scene:run', { sceneId });
    await uc.executeCommand('u1', 'scene:delete', { sceneId });

    await expect(uc.executeCommand('u1', 'widget:add', { title: '' })).rejects.toThrow();
    const sWgt = await uc.executeCommand('u1', 'widget:add', {
      title: 'Power',
      mcuId: 'core-1-mcu-plc-control',
      virtualPin: 'P1',
      roomId: studioId,
      unit: 'W',
      min: 0,
      max: 1000,
    });
    const widgetId = sWgt.widgets[0].id;

    await expect(uc.executeCommand('u1', 'automation:add', { name: '' })).rejects.toThrow();
    const sAuto = await uc.executeCommand('u1', 'automation:add', {
      name: 'Test Rule',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: 'm',
        sourceLabel: 'm',
        pin: 'P1',
        operator: '>',
        threshold: 1,
      },
      action: { type: 'device', targetId: mqttDev.id, targetLabel: 'MQTT Switch', value: false },
    });
    const ruleId = sAuto.automations[0].id;
    await uc.executeCommand('u1', 'automation:toggle', { ruleId });
    await uc.executeCommand('u1', 'automation:test', { ruleId });
    await uc.executeCommand('u1', 'automation:delete', { ruleId });

    await expect(uc.executeCommand('u1', 'group:add', { name: '' })).rejects.toThrow();
    const sGrp = await uc.executeCommand('u1', 'group:add', {
      name: 'Living Group',
      roomId: studioId,
      deviceIds: [mqttDev.id, tuyaLocalDev.id],
    });
    const groupId = sGrp.deviceGroups[0].id;
    await uc.executeCommand('u1', 'group:toggle', { groupId: 'missing' });
    await uc.executeCommand('u1', 'group:toggle', { groupId });

    // Delete tuyaLocalDev while it is referenced by deviceGroups to cover deviceGroups filter callback
    const afterDevDel = await uc.executeCommand('u1', 'device:delete', {
      deviceId: tuyaLocalDev.id,
    });
    expect(afterDevDel.deviceGroups[0].deviceIds).not.toContain(tuyaLocalDev.id);

    await uc.executeCommand('u1', 'room:delete', { roomId: studioId });
    await uc.executeCommand('u1', 'widget:delete', { widgetId });
    await uc.executeCommand('u1', 'group:delete', { groupId });

    await expect(uc.executeCommand('u1', 'member:add', { name: '' })).rejects.toThrow();
    const sMem = await uc.executeCommand('u1', 'member:add', { name: 'Nadia', role: 'Guest' });
    const memId = sMem.members[sMem.members.length - 1].id;
    await uc.executeCommand('u1', 'member:delete', { memberId: memId });

    await expect(uc.executeCommand('u1', 'profile:update', { name: 'A' })).rejects.toThrow();
    await expect(uc.executeCommand('u1', 'profile:update', { email: 'bad' })).rejects.toThrow();
    await uc.executeCommand('u1', 'profile:update', {
      name: 'Raka Updated',
      email: 'raka2@ruangkit.io',
      mqttBrokerHost: 'mqtts://b.test',
      twoFactorEnabled: true,
    });
    expect(userRepo.findById('u1')).toMatchObject({
      name: 'Raka Updated',
      email: 'raka2@ruangkit.io',
    });

    // Inject unread notification so notifications:read-all covers map callback
    const curWithNotif = uc.getOrCreateWorkspace('u1');
    wsRepo.set('u1', {
      ...curWithNotif,
      notifications: [
        {
          id: 'notif-1',
          title: 'Alert',
          message: 'Sample notification',
          timestamp: '2026-01-01T00:00:00Z',
          read: false,
          tone: 'info',
        },
      ],
    });
    const readRes = await uc.executeCommand('u1', 'notifications:read-all', {});
    expect(readRes.notifications[0].read).toBe(true);

    await uc.executeCommand('u1', 'zigbee:permit-join', {});

    await expect(uc.executeCommand('u1', 'core:remove', { coreId: 'missing' })).rejects.toThrow();
    await uc.executeCommand('u1', 'core:remove', { coreId: 'core-1' });
    await uc.executeCommand('u1', 'unknown:action' as never, {});
    const resetState = await uc.executeCommand('u1', 'workspace:reset', {});
    expect(resetState.devices).toEqual([]);
    db.close();
  });

  it('keeps Core data out of Member workspaces and rejects their infrastructure commands', async () => {
    const { uc, userRepo, db } = setup();
    userRepo.save({
      id: 'member-1',
      name: 'Member',
      email: 'member@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Member',
    });
    const state = uc.getOrCreateWorkspace('member-1');
    expect(state.cores).toEqual([]);
    expect(state.coreLogs).toEqual([]);
    await expect(uc.executeCommand('member-1', 'core:remove', { coreId: 'core-1' })).rejects.toMatchObject({
      status: 403,
      slug: 'forbidden',
    });
    uc.handleCoreLog('core-1', {
      id: 'private-core-log',
      timestamp: '2026-01-01T00:00:00Z',
      level: 'info',
      module: 'system',
      message: 'private',
    });
    expect(uc.getOrCreateWorkspace('member-1').coreLogs).toEqual([]);
    db.close();
  });

  it('uses persisted user identity when a Member changes their profile email to an Admin email', async () => {
    const { uc, userRepo, wsRepo, db } = setup();
    userRepo.save({
      id: 'member-1',
      name: 'Member',
      email: 'member@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Member',
    });
    const state = uc.getOrCreateWorkspace('member-1');
    wsRepo.set('member-1', {
      ...state,
      profile: { ...state.profile, email: 'raka@ruangkit.io' },
      coreLogs: [{
        id: 'forged-admin-log',
        timestamp: '2026-01-01T00:00:00Z',
        level: 'info',
        module: 'system',
        message: 'must stay private',
        coreId: 'core-1',
      }],
      cloudMqtt: { ...state.cloudMqtt, brokerUrl: 'mqtts://private.example' },
    });

    const refreshed = uc.getOrCreateWorkspace('member-1');
    expect(refreshed.cores).toEqual([]);
    expect(refreshed.coreLogs).toEqual([]);
    expect(refreshed.cloudMqtt.brokerUrl).not.toBe('mqtts://private.example');
    db.close();
  });

  it('skips malformed legacy persisted automation rules in Cloud and local MQTT telemetry', async () => {
    const { uc, wsRepo, db } = setup();
    const initial = uc.getOrCreateWorkspace('u1');
    const malformed = { id: 'legacy-broken', name: 'broken', enabled: true };
    wsRepo.set('u1', {
      ...initial,
      automations: [malformed as unknown as AppState['automations'][number]],
    });

    await expect(uc.handleIncomingMqttPacket('core-1', {
      topic: 'gw/fan/data',
      payloadText: '{"state":true}',
      receivedAtIso: '2026-01-01T00:00:00Z',
    })).resolves.toBeUndefined();
    await expect(uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one',
      sentAtIso: '2026-01-01T00:00:01Z',
      packets: [{
        kind: 'mqtt',
        topic: 'gw/fan/data',
        payloadText: '{"state":false}',
      }],
    })).resolves.toBeUndefined();
    expect(wsRepo.get('u1')?.automations).toEqual([malformed]);
    db.close();
  });

  it('isolates Core nodes between Administrator accounts', async () => {
    const { uc, userRepo, registry, db } = setup();
    userRepo.save({
      id: 'admin-2',
      name: 'Second Admin',
      email: 'admin2@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Administrator',
    });
    expect(uc.getOrCreateWorkspace('admin-2').cores).toEqual([]);
    await expect(uc.executeCommand('admin-2', 'core:remove', { coreId: 'core-1' })).rejects.toMatchObject({
      status: 404,
      slug: 'core-not-found',
    });
    uc.handleCoreLog('core-1', {
      id: 'owner-only-log',
      timestamp: '2026-01-01T00:00:00Z',
      level: 'info',
      module: 'system',
      message: 'owner only',
    });
    expect(uc.getOrCreateWorkspace('admin-2').coreLogs).toEqual([]);
    expect(registry.removeCore).not.toHaveBeenCalled();
    db.close();
  });

  it('prevents an Administrator from reconfiguring another account’s Cloud MQTT broker', async () => {
    const { uc, userRepo, bridge, db } = setup();
    userRepo.save({
      id: 'admin-2',
      name: 'Second Admin',
      email: 'admin2@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Administrator',
    });
    vi.spyOn(bridge!, 'getPersistedConfig').mockReturnValue({
      ownerId: 'u1',
      brokerUrl: 'mqtts://owned.example',
      username: 'u',
      password: 'p',
      clientGroup: 'group',
      useSharedSub: true,
      updatedAt: '2026-01-01',
    });
    await expect(
      uc.executeCommand('admin-2', 'cloud-mqtt:configure', { brokerUrl: 'mqtts://other.example' })
    ).rejects.toMatchObject({ status: 403, slug: 'forbidden' });
    expect(bridge?.configure).not.toHaveBeenCalled();
    db.close();
  });

  it('rejects malformed automation rules before they can be persisted', async () => {
    const { uc, wsRepo, db } = setup();
    uc.getOrCreateWorkspace('u1');
    await expect(
      uc.executeCommand('u1', 'automation:add', { name: 'missing trigger', enabled: true })
    ).rejects.toMatchObject({ status: 422, slug: 'validation-error' });
    expect(wsRepo.get('u1')?.automations.some((rule) => rule.name === 'missing trigger')).toBe(false);
    db.close();
  });

  it('covers edge fallbacks across pruning, telemetry batches, core add/configure/remove, and device protocols', async () => {
    // Missing user, no cloudMqttBridge, empty core name/url/brokerHost, empty coreKey, & thermostat kept when MCU exists
    const bareClient = makeMockCoreClient('core-bare', '', false);
    vi.mocked(bareClient.getName).mockReturnValue('');
    vi.mocked(bareClient.getStatus).mockReturnValue({
      status: 'disconnected',
      transportMode: 'cloud-mqtt',
      urlSet: false,
      tokenSet: false,
      tuyaLocalOnline: 0,
      zigbeeOnline: false,
    });
    vi.mocked(bareClient.getNodeSummary).mockReturnValue({
      id: 'core-bare',
      name: '',
      transportMode: 'cloud-mqtt',
      status: 'disconnected',
      urlSet: false,
      tokenSet: false,
      mqttStatus: { ...DEFAULT_MQTT_STATUS, brokerUrl: '' },
      tuyaStatus: { ...DEFAULT_TUYA_STATUS },
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      deviceCount: 1,
    });
    vi.mocked(bareClient.configureCloudMqtt).mockRejectedValue(new Error('cloud-cfg-fail'));
    vi.mocked(bareClient.disconnectTuyaLocal).mockRejectedValue(new Error('disc-fail'));

    const s1 = setup([bareClient], false);
    // Trigger userRepo.findById returning undefined for existing FK user 'u1'
    const findUserSpy = vi.spyOn(s1.userRepo, 'findById').mockReturnValue(undefined);
    const missingUserWs = s1.uc.getOrCreateWorkspace('u1');
    expect(missingUserWs.profile.name).toBe('User');
    expect(missingUserWs.profile.mqttBrokerHost).toBe('');

    const withoutCloudMqtt: AppState = {
      ...missingUserWs,
      cloudMqtt: undefined as unknown as AppState['cloudMqtt'],
      devices: [
        {
          id: 'dev-nocore',
          name: 'NoCore',
          roomId: 'room-keep',
          category: 'switches',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 5,
          signalStrength: -50,
          lastSeen: '2026',
          mqttTopic: 't/d',
          commandTopic: '',
        },
        {
          id: 'dev-othercore',
          name: 'OtherCore',
          roomId: 'room-keep',
          category: 'switches',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 5,
          signalStrength: -50,
          lastSeen: '2026',
          mqttTopic: '',
          commandTopic: '',
          coreId: 'core-other',
          tuyaDeviceId: 't-other',
        },
      ],
      microcontrollers: [
        {
          id: 'mcu-zigbee-0xa4c13831da1c823c',
          name: 'ZB Temp',
          boardModel: 'Zigbee2MQTT',
          roomId: 'room-keep',
          firmware: '1.0',
          ipAddress: '0.0.0.0',
          macAddress: 'AA:BB:CC:DD:EE:FF',
          authToken: 'tok',
          online: true,
          rssi: -50,
          uptime: '1d',
          freeHeapKb: 120,
          mqttTopic: '',
          commandTopic: '',
          coreId: 'core-bare',
          mapX: 10,
          mapY: 10,
          pins: [{ pin: 'TEMP', label: 'Temp', direction: 'input', dataType: 'float', value: 24, lastUpdated: '2026' }],
        },
      ],
      deviceGroups: [{ id: 'g-mix', name: 'Mix', roomId: 'room-keep', deviceIds: ['dev-nocore', 'dev-othercore'], icon: 'cpu' }],
      rooms: [
        { id: 'room-living', homeId: 'home-main', name: 'Keep Living', floor: 'F1', targetTemp: 24, icon: 'sofa', mapX: 1, mapY: 1 },
        { id: 'room-keep', homeId: 'home-main', name: 'Keep Room', floor: 'F1', targetTemp: 24, icon: 'cpu', mapX: 2, mapY: 2 },
      ],
      widgets: [{ id: 'w-keep', title: 'W', type: 'value', mcuId: 'm', virtualPin: 'P', roomId: 'room-living', accent: 'blue' }],
      thermostat: { ...missingUserWs.thermostat, mcuId: 'mcu-zigbee-0xa4c13831da1c823c', virtualPin: 'TEMP' },
    };
    s1.wsRepo.set('u1', withoutCloudMqtt);
    const keptSeed = s1.uc.getOrCreateWorkspace('u1');
    // room-living kept because widget references it; thermostat kept because mcu exists
    expect(keptSeed.thermostat.mcuId).toBe('mcu-zigbee-0xa4c13831da1c823c');

    await s1.uc.executeCommand('u1', 'workspace:reset', {});
    findUserSpy.mockRestore();
    s1.db.close();

    // Full bridge edge cases: rejected configureCloudMqtt, rejected publishCoreCommand, & batch branches
    const cHttp = makeMockCoreClient('core-http', 'key_http', true);
    vi.mocked(cHttp.configureCloudMqtt).mockRejectedValue(new Error('http-cfg-fail'));
    vi.mocked(cHttp.getCoreKey).mockReturnValue('');
    vi.mocked(cHttp.getStatus).mockReturnValue({
      status: 'disconnected',
      transportMode: 'http',
      urlSet: false,
      tokenSet: true,
      tuyaLocalOnline: 0,
      zigbeeOnline: false,
    });
    const s2 = setup([cHttp], true);
    vi.mocked(s2.bridge!.publishCoreCommand).mockRejectedValueOnce(new Error('sync-pub-fail'));
    vi.mocked(s2.registry.findClientByCoreKey).mockImplementation((k) => (k === 'key_http' ? cHttp : undefined));

    s2.uc.getOrCreateWorkspace('u1');
    // Pre-populate core-add with HTTP only (no persisted broker), plus persisted broker rejecting configureCloudMqtt
    vi.mocked(s2.bridge!.getPersistedConfig).mockReturnValueOnce(undefined);
    await s2.uc.executeCommand('u1', 'core:add', {
      name: 'HTTP Plain',
      url: 'https://plain.example.com',
      token: 'tok-1',
    });
    // core:add HTTP with persisted broker rejecting configureCloudMqtt
    vi.mocked(s2.registry.addOrConfigureCore).mockResolvedValueOnce({ client: cHttp, snapshot: undefined });
    await s2.uc.executeCommand('u1', 'core:add', {
      name: 'HTTP Retry',
      url: 'https://retry.example.com',
      token: 'tok-2',
    });
    // core:add with non-string fields fails validation cleanly
    await expect(s2.uc.executeCommand('u1', 'core:add', {})).rejects.toThrow();

    // core:configure with coreKey only, non-string fields omitted, and rejecting persisted configureCloudMqtt
    await s2.uc.executeCommand('u1', 'core:configure', { coreKey: 'key_only_cfg' });
    vi.mocked(s2.bridge!.getPersistedConfig).mockReturnValueOnce(undefined);
    await s2.uc.executeCommand('u1', 'core:configure', {
      url: 'https://onlyhttp.example.com',
      token: 't',
    });
    vi.mocked(s2.registry.addOrConfigureCore).mockResolvedValueOnce({ client: cHttp, snapshot: undefined });
    await s2.uc.executeCommand('u1', 'core:configure', {
      url: 'https://errcfg.example.com',
      token: 't',
    });

    // Trigger cloud-mqtt:configure with all defaults & HTTP connected client failing configureCloudMqtt
    vi.mocked(cHttp.getNodeSummary).mockReturnValue({
      id: 'core-http',
      name: 'HTTP Node',
      coreKey: '',
      transportMode: 'http',
      status: 'connected',
      urlSet: true,
      tokenSet: true,
      mqttStatus: { ...DEFAULT_MQTT_STATUS },
      tuyaStatus: { ...DEFAULT_TUYA_STATUS },
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      deviceCount: 0,
    });
    await s2.uc.executeCommand('u1', 'cloud-mqtt:configure', { useSharedSub: false });
    await s2.uc.executeCommand('u1', 'cloud-mqtt:sync', {});

    // Trigger batch telemetry branches: non-mqtt/non-matching kinds, omitted receivedAtIso/sentAtIso, operator default, missing mcu, zigbee/tuya defaults, mismatched coreId tuya_conn
    const curS2 = s2.uc.getOrCreateWorkspace('u1');
    s2.wsRepo.set('u1', {
      ...curS2,
      devices: [
        {
          id: 'dev-tuya-mismatch',
          name: 'Mismatch',
          roomId: '',
          category: 'switches',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 10,
          signalStrength: -40,
          lastSeen: '2026',
          mqttTopic: '',
          commandTopic: '',
          tuyaDeviceId: 'tid-mix',
          coreId: 'different-core',
        },
        {
          id: 'dev-tuya-nocore',
          name: 'NoCoreTuya',
          roomId: '',
          category: 'switches',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 10,
          signalStrength: -40,
          lastSeen: '2026',
          mqttTopic: '',
          commandTopic: '',
          tuyaDeviceId: 'tid-mix',
          coreId: '',
        },
        {
          id: 'dev-zb-noname',
          name: 'ZB Fallback',
          roomId: '',
          category: 'lighting',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 8,
          signalStrength: -40,
          lastSeen: '2026',
          mqttTopic: '',
          commandTopic: '',
          coreId: '',
        },
        {
          id: 'dev-mqtt-bare',
          name: 'Bare MQTT',
          roomId: '',
          category: 'switches',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 5,
          signalStrength: -40,
          lastSeen: '2026',
          mqttTopic: '',
          commandTopic: '',
          coreId: '',
        },
        {
          id: 'dev-tc-nodefault',
          name: 'TC Bare',
          roomId: '',
          category: 'switches',
          protocol: 'tuya_cloud',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 5,
          signalStrength: -40,
          lastSeen: '2026',
          mqttTopic: '',
          commandTopic: '',
          tuyaDeviceId: 'tc-bare',
          coreId: '',
        },
        {
          id: 'dev-tl-nodefault',
          name: 'TL Bare',
          roomId: '',
          category: 'switches',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 5,
          signalStrength: -40,
          lastSeen: '2026',
          mqttTopic: '',
          commandTopic: '',
          tuyaDeviceId: 'tl-bare',
          tuyaMode: 'local',
          coreId: '',
        },
      ],
      microcontrollers: [
        {
          id: 'mcu-nopins',
          name: 'Empty MCU',
          boardModel: 'ESP32-S3',
          roomId: '',
          firmware: '1.0',
          ipAddress: '10.0.0.1',
          macAddress: '11:22:33:44:55:66',
          authToken: 'tok',
          online: true,
          rssi: -50,
          uptime: '1h',
          freeHeapKb: 100,
          mqttTopic: '',
          commandTopic: '',
          coreId: '',
          mapX: 5,
          mapY: 5,
          pins: [
            { pin: 'STR', label: 'Str', direction: 'input', dataType: 'string', value: 'hi', lastUpdated: '2026' },
            { pin: 'OTHER', label: 'Other', direction: 'bidirectional', dataType: 'float', value: 1, lastUpdated: '2026' },
          ],
        },
      ],
      automations: [
        {
          id: 'a-str',
          name: 'Non-num',
          enabled: true,
          icon: 'sun',
          trigger: { type: 'virtualPin', sourceId: 'mcu-nopins', sourceLabel: 'E', pin: 'STR', operator: '>', threshold: 10 },
          action: { type: 'device', targetId: 'dev-mqtt-bare', targetLabel: 'B', value: true },
        },
        {
          id: 'a-default-op',
          name: 'Def Op',
          enabled: true,
          icon: 'sun',
          trigger: {
            type: 'virtualPin',
            sourceId: 'mcu-shelly',
            sourceLabel: 'S',
            pin: 'V',
            threshold: 100,
          } as unknown as AppState['automations'][number]['trigger'],
          action: { type: 'device', targetId: 'dev-mqtt-bare', targetLabel: 'B', value: true },
        },
        {
          id: 'a-no-core',
          name: 'No core client',
          enabled: true,
          icon: 'sun',
          trigger: { type: 'virtualPin', sourceId: 'missing-mcu', sourceLabel: 'M', pin: 'X', operator: '>', threshold: 1 },
          action: { type: 'device', targetId: 'dev-othercore', targetLabel: 'O', value: true },
        },
        {
          id: 'a-non-dev',
          name: 'Scene Action',
          enabled: true,
          icon: 'sun',
          trigger: { type: 'virtualPin', sourceId: 'mcu-shelly', sourceLabel: 'S', pin: 'V', operator: '>', threshold: 100 },
          action: { type: 'scene', targetId: 'sc1', targetLabel: 'Sc1', value: true },
        },
      ],
    });

    await s2.uc.handleCloudTelemetryBatch('key_http', {
      coreKey: 'key_http',
      sentAtIso: '',
      packets: [
        { kind: 'zigbee', ieeeAddress: '0xaaaa', receivedAtIso: '' },
        { kind: 'tuya_local', deviceId: 'tl-batch', receivedAtIso: '' },
        { kind: 'tuya_conn', deviceId: 'tid-mix', online: true, receivedAtIso: '' },
        { kind: 'mqtt', topic: 'gw/shelly/data', payloadText: JSON.stringify({ Voltage_A: 240 }), receivedAtIso: '' },
        { kind: 'unknown' as never, receivedAtIso: '' },
      ],
    });
    // Also hit handleIncomingMqttPacket non-numeric pin skip & no-core automation dispatch error catch
    await s2.uc.handleIncomingMqttPacket('core-http', {
      coreId: 'core-http',
      topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ Voltage_A: 240 }),
      receivedAtIso: '2026-01-01T00:00:00Z',
    });
    // Trigger dispatchDeviceSwitch error catch inside executeAutomationRule
    vi.mocked(cHttp.publishMqtt).mockRejectedValueOnce(new Error('mqtt-err'));
    await s2.uc.executeCommand('u1', 'device:provision', {
      name: 'AutoErrDev',
      commandTopic: 'err/set',
    });
    const autoErrId = s2.uc.getOrCreateWorkspace('u1').devices.find((d) => d.name === 'AutoErrDev')!.id;
    const errAutoRes = await s2.uc.executeCommand('u1', 'automation:add', {
      name: 'Trigger Dispatch Fail',
      enabled: true,
      trigger: { type: 'virtualPin', sourceId: 'm', sourceLabel: 'm', pin: 'P', operator: '>', threshold: 1 },
      action: { type: 'device', targetId: autoErrId, targetLabel: 'AutoErrDev', value: true },
    });
    await s2.uc.executeCommand('u1', 'automation:test', {
      ruleId: errAutoRes.automations[errAutoRes.automations.length - 1].id,
    });
    await s2.uc.executeCommand('u1', 'automation:test', { ruleId: 'missing-rule' });
    await s2.uc.executeCommand('u1', 'automation:test', { ruleId: 'a-non-dev' });
    await s2.uc.executeCommand('u1', 'automation:test', { ruleId: 'a-no-core' });

    // Trigger toggle & level & pin defaults on bare devices + failed disconnectTuyaLocal
    await s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-zb-noname' });
    await s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-mqtt-bare' });
    await s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-tc-nodefault' });
    await s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-tl-nodefault' });
    await s2.uc.executeCommand('u1', 'device:level', { deviceId: 'dev-zb-noname', level: 50 });
    await s2.uc.executeCommand('u1', 'device:level', { deviceId: 'dev-mqtt-bare', level: 50 });
    await s2.uc.executeCommand('u1', 'device:delete', { deviceId: 'dev-tl-nodefault' });
    await s2.uc.executeCommand('u1', 'device:delete', { deviceId: 'dev-missing' });
    await s2.uc.executeCommand('u1', 'mcu:pin:set', { mcuId: 'mcu-nopins', pinName: 'OTHER', value: 99 });
    // Link device to mcu-nopins OTHER pin & set non-boolean value
    const curPinWs = s2.uc.getOrCreateWorkspace('u1');
    s2.wsRepo.set('u1', {
      ...curPinWs,
      devices: curPinWs.devices.map((d) =>
        d.id === 'dev-mqtt-bare' ? { ...d, mcuId: 'mcu-nopins', virtualPin: 'OTHER', commandTopic: 'c/t' } : d
      ),
    });
    await s2.uc.executeCommand('u1', 'mcu:pin:set', { mcuId: 'mcu-nopins', pinName: 'OTHER', value: 'warm' });
    await s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-mqtt-bare' });

    // Check remaining executeCommand omitted/empty defaults & validation branches
    await s2.uc.executeCommand('u1', 'home:select', {});
    await expect(s2.uc.executeCommand('u1', 'core:select', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'core:remove', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'device:toggle', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'device:level', { level: 10 })).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'device:favorite', {});
    await s2.uc.executeCommand('u1', 'device:delete', {});
    await expect(s2.uc.executeCommand('u1', 'device:provision', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'device:provision', { name: 'AllRoomDev', roomId: 'all', addAsFavorite: false });
    await expect(s2.uc.executeCommand('u1', 'mcu:pin:set', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'mqtt:publish', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'mqtt:publish', { topic: 't', payload: '{invalid' })).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'security:set', { mode: 'Armed Home' });
    await expect(s2.uc.executeCommand('u1', 'scene:run', {})).rejects.toThrow();
    const sBareScene = await s2.uc.executeCommand('u1', 'scene:add', {
      name: 'InvalidStyleScene',
      accent: 'bad',
      icon: 'bad',
      actions: [null, { targetType: 'virtualPin', targetId: 'm1', value: {} }],
    });
    await s2.uc.executeCommand('u1', 'scene:run', { sceneId: sBareScene.scenes[sBareScene.scenes.length - 1].id });
    await s2.uc.executeCommand('u1', 'scene:delete', {});
    await expect(s2.uc.executeCommand('u1', 'scene:add', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'widget:add', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'widget:add', { title: 'DefaultWidget' });
    await s2.uc.executeCommand('u1', 'widget:delete', {});
    await s2.uc.executeCommand('u1', 'automation:toggle', {});
    await s2.uc.executeCommand('u1', 'automation:test', {});
    await expect(s2.uc.executeCommand('u1', 'automation:add', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'automation:delete', {});
    await expect(s2.uc.executeCommand('u1', 'room:add', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'room:delete', {});
    await expect(s2.uc.executeCommand('u1', 'group:add', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'group:add', { name: 'EmptyIdsGrp', deviceIds: 'not-arr' });
    await s2.uc.executeCommand('u1', 'group:delete', {});
    await s2.uc.executeCommand('u1', 'group:toggle', {});
    await expect(s2.uc.executeCommand('u1', 'member:add', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'member:add', { name: 'Admin Person', role: 'Administrator' });
    await s2.uc.executeCommand('u1', 'member:delete', {});
    await s2.uc.executeCommand('u1', 'profile:update', {});
    await expect(s2.uc.executeCommand('u1', 'tuya:cloud:configure', { region: 123, clientId: 'a', clientSecret: 99 })).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'tuya:local:connect', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'tuya:local:connect', { deviceId: 'tl-def' });
    await expect(s2.uc.executeCommand('u1', 'tuya:mode:switch', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'tuya:mode:switch', { deviceId: 'dev-mqtt-bare' })).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'tuya:mode:switch', { deviceId: 'dev-tc-nodefault', mode: 'local' });

    // Remove remaining rooms so rooms=[] fallback branches trigger on provision, tuya:local:connect, security:set, member:add
    const preEmptyRooms = s2.uc.getOrCreateWorkspace('u1');
    s2.wsRepo.set('u1', {
      ...preEmptyRooms,
      homes: [],
      rooms: [{ id: 'last-rm', homeId: 'h', name: 'Last', floor: 'F1', targetTemp: 24, icon: 'cpu', mapX: 1, mapY: 1 }],
      deviceGroups: [{ id: 'grp-r', name: 'G', roomId: 'last-rm', deviceIds: ['dev-mqtt-bare'], icon: 'cpu' }],
      widgets: [{ id: 'w-r', title: 'W', type: 'value', mcuId: 'm', virtualPin: 'P', roomId: 'last-rm', accent: 'blue' }],
    });
    await s2.uc.executeCommand('u1', 'room:delete', { roomId: 'last-rm' });
    await s2.uc.executeCommand('u1', 'device:provision', { name: 'NoRoomsDev' });
    await s2.uc.executeCommand('u1', 'tuya:local:connect', { deviceId: 'tl-noroom' });
    await s2.uc.executeCommand('u1', 'security:set', { mode: 'Disarmed' });
    await s2.uc.executeCommand('u1', 'member:add', { name: 'NoHomeMember' });

    // core:remove on non-active core when devices/groups/mcus/logs exist
    const preCoreRem = s2.uc.getOrCreateWorkspace('u1');
    s2.wsRepo.set('u1', {
      ...preCoreRem,
      activeCoreId: 'other-active',
      coreLogs: [
        { id: 'cl-a', timestamp: '2026', level: 'info', module: 'system', message: 'a', coreId: 'core-http' },
      ],
    });
    await s2.uc.executeCommand('u1', 'core:remove', { coreId: 'core-http' });

    // Cover remaining branch edge cases:
    // - device:delete with rejecting disconnectTuyaLocal
    // - device:toggle zigbee OFF without ieeeAddress
    // - scene:run with non-matching scene & missing/non-bool actions
    // - scene:add without actions array
    // - room:delete with unrelated deviceGroup and widget
    // - group:toggle with missing deviceId
    // - tuya:cloud:configure with non-string clientId/uid & missing clientSecret
    // - tuya:local:connect with non-string dpCode
    // - executeAutomationRule when core client is missing
    const edgeClient = makeMockCoreClient('core-edge', 'key_edge', true);
    vi.mocked(edgeClient.disconnectTuyaLocal).mockRejectedValue(new Error('disc-fail'));
    vi.mocked(edgeClient.getNodeSummary).mockReturnValue({
      id: 'core-edge',
      name: '',
      coreKey: 'key_edge',
      transportMode: 'http',
      status: 'connected',
      urlSet: true,
      tokenSet: true,
      mqttStatus: { ...DEFAULT_MQTT_STATUS },
      tuyaStatus: { ...DEFAULT_TUYA_STATUS },
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      deviceCount: 0,
    });
    const s3 = setup([edgeClient], false);
    const base3 = s3.uc.getOrCreateWorkspace('u1');
    s3.wsRepo.set('u1', {
      ...base3,
      homes: [],
      rooms: [
        { id: 'rm-del', homeId: 'h', name: 'Del', floor: 'F1', targetTemp: 24, icon: 'cpu', mapX: 1, mapY: 1 },
        { id: 'rm-keep', homeId: 'h', name: 'Keep', floor: 'F1', targetTemp: 24, icon: 'cpu', mapX: 2, mapY: 2 },
      ],
      devices: [
        {
          id: 'dev-tl-del',
          name: 'TL Del',
          roomId: 'rm-keep',
          category: 'switches',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 5,
          signalStrength: -50,
          lastSeen: '2026',
          tuyaDeviceId: 'tl-1',
          tuyaMode: 'local',
          coreId: '',
        },
        {
          id: 'dev-zb-off',
          name: 'ZB Off',
          roomId: 'rm-keep',
          category: 'lights',
          protocol: 'zigbee2mqtt',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 9,
          signalStrength: -40,
          lastSeen: '2026',
          coreId: 'core-edge',
        },
        {
          id: 'dev-auto-nocore',
          name: 'AutoNoCore',
          roomId: 'rm-keep',
          category: 'switches',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: -50,
          lastSeen: '2026',
          coreId: 'missing-core-id',
        },
      ],
      deviceGroups: [
        { id: 'grp-keep', name: 'GKeep', roomId: 'rm-keep', deviceIds: ['nonexistent-dev', 'dev-zb-off'], icon: 'cpu' },
      ],
      widgets: [
        { id: 'w-keep', title: 'WKeep', type: 'value', mcuId: 'm', virtualPin: 'P', roomId: 'rm-keep', accent: 'blue' },
      ],
      scenes: [
        {
          id: 'sc-edge',
          name: 'Edge Scene',
          accent: 'blue',
          icon: 'sun',
          actions: [
            { targetType: 'virtualPin', targetId: 'm1', value: true },
            { targetType: 'device', targetId: 'missing-dev', value: true },
            { targetType: 'device', targetId: 'dev-zb-off', value: 'bad-val' as unknown as boolean },
            { targetType: 'device', targetId: 'dev-zb-off', value: false },
          ],
        },
        {
          id: 'sc-other',
          name: 'Other Scene',
          accent: 'amber',
          icon: 'moon',
          actions: [],
        },
      ],
      automations: [
        {
          id: 'auto-nocore-dev',
          name: 'Auto No Core',
          enabled: true,
          trigger: { type: 'virtualPin', sourceId: 'm', sourceLabel: 'm', pin: 'P', operator: '>', threshold: 1 },
          action: { type: 'device', targetId: 'dev-auto-nocore', targetLabel: 'AutoNoCore', value: true },
        },
      ],
    });
    await s3.uc.executeCommand('u1', 'device:delete', { deviceId: 'dev-tl-del' });
    await s3.uc.executeCommand('u1', 'scene:run', { sceneId: 'sc-edge' });
    await s3.uc.executeCommand('u1', 'scene:add', { name: 'NoActionsScene' });
    await s3.uc.executeCommand('u1', 'room:delete', { roomId: 'rm-del' });
    await s3.uc.executeCommand('u1', 'group:toggle', { groupId: 'grp-keep' });
    await s3.uc.executeCommand('u1', 'member:add', { name: 'PlainHome' });
    await s3.uc.executeCommand('u1', 'security:set', { mode: 'Disarmed' });
    await expect(s3.uc.executeCommand('u1', 'tuya:cloud:configure', { clientId: 123, clientSecret: 'sec' })).rejects.toThrow();
    await s3.uc.executeCommand('u1', 'tuya:cloud:configure', { clientId: 'id', clientSecret: 'sec', uid: 123 });
    await s3.uc.executeCommand('u1', 'tuya:cloud:configure', { clientId: 'id', clientSecret: 'sec', uid: 'uid-str' });
    await s3.uc.executeCommand('u1', 'tuya:local:connect', { deviceId: 'tl-dp', dpCode: 123 });
    await s3.uc.executeCommand('u1', 'tuya:local:connect', { deviceId: 'tl-dp2', dpCode: 'switch_2' });
    await s3.uc.executeCommand('u1', 'automation:test', { ruleId: 'auto-nocore-dev' });

    // Cover pin.commandKey truthy, security:set home name fallback, scene:run & group:toggle coreId fallback
    const cur3 = s3.uc.getOrCreateWorkspace('u1');
    s3.wsRepo.set('u1', {
      ...cur3,
      homes: [{ id: 'h-v', name: 'Villa', address: 'Addr', active: true }],
      devices: [
        ...cur3.devices,
        {
          id: 'dev-empty-core',
          name: 'EmptyCoreDev',
          roomId: 'rm-keep',
          category: 'switches',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 10,
          signalStrength: -40,
          lastSeen: '2026',
          commandTopic: 'cmd/empty',
          coreId: '',
        },
      ],
      microcontrollers: [
        ...cur3.microcontrollers,
        {
          id: 'mcu-cmdkey',
          name: 'CmdKey',
          boardModel: 'ESP32',
          roomId: 'rm-keep',
          firmware: '1.0',
          ipAddress: '10.0.0.9',
          macAddress: 'AA:BB:CC:DD:EE:09',
          authToken: 't',
          online: true,
          rssi: -45,
          uptime: '1d',
          freeHeapKb: 100,
          mqttTopic: 'm/t',
          commandTopic: 'm/cmd',
          coreId: 'core-edge',
          mapX: 1,
          mapY: 1,
          pins: [
            {
              pin: 'V1',
              label: 'V1',
              direction: 'output',
              dataType: 'boolean',
              value: false,
              commandTopic: 'pin/cmd',
              commandKey: 'relay1',
              lastUpdated: '2026',
            },
            {
              pin: 'V3',
              label: 'V3',
              direction: 'output',
              dataType: 'boolean',
              value: false,
              commandTopic: 'pin/cmd3',
              lastUpdated: '2026',
            },
          ],
        },
        {
          id: 'mcu-notopic',
          name: 'NoTopic',
          boardModel: 'ESP32',
          roomId: 'rm-keep',
          firmware: '1.0',
          ipAddress: '10.0.0.10',
          macAddress: 'AA:BB:CC:DD:EE:10',
          authToken: 't',
          online: true,
          rssi: -45,
          uptime: '1d',
          freeHeapKb: 100,
          mqttTopic: '',
          commandTopic: '',
          coreId: 'core-edge',
          mapX: 1,
          mapY: 1,
          pins: [
            {
              pin: 'V2',
              label: 'V2',
              direction: 'output',
              dataType: 'boolean',
              value: false,
              lastUpdated: '2026',
            },
          ],
        },
      ],
      scenes: [
        ...cur3.scenes,
        {
          id: 'sc-empty-core',
          name: 'EmptyCoreScene',
          accent: 'blue',
          icon: 'sun',
          actions: [{ targetType: 'device', targetId: 'dev-empty-core', value: true }],
        },
      ],
      deviceGroups: [
        ...cur3.deviceGroups,
        { id: 'grp-empty-core', name: 'EmptyCoreGrp', roomId: 'rm-keep', deviceIds: ['dev-empty-core'], icon: 'cpu' },
      ],
    });
    await s3.uc.executeCommand('u1', 'security:set', { mode: 'Armed Away' });
    await s3.uc.executeCommand('u1', 'mcu:pin:set', { mcuId: 'mcu-cmdkey', pinName: 'V1', value: true });
    await s3.uc.executeCommand('u1', 'mcu:pin:set', { mcuId: 'mcu-cmdkey', pinName: 'V3', value: true });
    await s3.uc.executeCommand('u1', 'mcu:pin:set', { mcuId: 'mcu-notopic', pinName: 'V2', value: true });
    await s3.uc.executeCommand('u1', 'scene:run', { sceneId: 'sc-empty-core' });
    await s3.uc.executeCommand('u1', 'group:toggle', { groupId: 'grp-empty-core' });

    s3.db.close();
    s2.db.close();
  });
});
