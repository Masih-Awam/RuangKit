import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from '../../../src/infrastructure/repositories.ts';
import { WorkspaceUseCases } from '../../../src/features/workspace/WorkspaceUseCases.ts';
import {
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
} from '../../../src/domain/workspaceFactory.ts';
import type {
  CoreStateSnapshot,
  ICloudMqttBridge,
  ICoreRegistry,
  IRealtimeHub,
  IRuangKitCoreClient,
} from '../../../src/domain/ports.ts';
import type { AppState, CoreNode } from '@ruangkit/contracts';
import { createTraceparent } from '@ruangkit/contracts';
import {
  makeBridge,
  makeMockCoreClient,
  makeRegistry,
  setupWorkspace,
} from '../../helpers/workspaceUseCases.ts';

describe('server/application/WorkspaceUseCases - handlers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers all event handler methods, cloud telemetry batches, and automation evaluation rules', async () => {
    const { uc, hub, registry, userRepo, db } = setupWorkspace();
    await uc.getOrCreateWorkspace('u1');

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
      powerContract: 'state',
    });
    const fanId = (await uc.getOrCreateWorkspace('u1')).devices.find((d) => d.name === 'Alarm Fan')!.id;
    // Shelly observation creates the exact Core-scoped source and readable pins.
    await uc.handleCoreSnapshot('core-1', {
      version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 0, discoveredLan: [], tuyaDevices: [],
      zigbeeOnline: true, zigbeePermitJoinSeconds: 0,
      mqttPackets: [{
        coreId: 'core-1', topic: 'gw/shelly/data',
        payloadText: JSON.stringify({ Voltage_A: 220, total_act_power: 100 }),
        receivedAtIso: '2026-01-01T00:00:00Z',
      }],
      zigbeeDevices: [], logs: [],
    });
    const mcuId = (await uc.getOrCreateWorkspace('u1')).microcontrollers.find((m) => m.id.includes('mcu-shelly'))!.id;

    await uc.executeCommand('u1', 'automation:add', {
      name: 'High Volt',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: mcuId,
        sourceLabel: 'Shelly',
        pin: 'V',
        property: 'V',
        operator: '>',
        threshold: 200,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', capabilityId: 'power', value: true },
    });
    await uc.executeCommand('u1', 'automation:add', {
      name: 'Low Volt',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: mcuId,
        sourceLabel: 'Shelly',
        pin: 'V',
        property: 'V',
        operator: '<',
        threshold: 250,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', capabilityId: 'power', value: false },
    });
    await uc.executeCommand('u1', 'automation:add', {
      name: 'Exact Watt',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: mcuId,
        sourceLabel: 'Shelly',
        pin: 'W',
        property: 'W',
        operator: '==',
        threshold: 150,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', capabilityId: 'power', value: true },
    });
    await uc.executeCommand('u1', 'automation:add', {
      name: 'Disabled Rule',
      enabled: false,
      trigger: {
        type: 'virtualPin',
        sourceId: mcuId,
        sourceLabel: 'Shelly',
        pin: 'W',
        property: 'W',
        operator: '>',
        threshold: 0,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', capabilityId: 'power', value: false },
    });
    await expect(uc.executeCommand('u1', 'automation:add', {
      name: 'Missing Pin Rule',
      enabled: true,
      trigger: {
        type: 'virtualPin',
        sourceId: mcuId,
        sourceLabel: 'Shelly',
        pin: 'MISSING_PIN',
        operator: '>',
        threshold: 0,
      },
      action: { type: 'device', targetId: fanId, targetLabel: 'Fan', capabilityId: 'power', value: false },
    })).rejects.toThrow(/source or property/);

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

    const emptyWs = setupWorkspace([makeMockCoreClient()], true);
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

  it('ignores stray Tuya LAN discovery telemetry outside an authoritative scan while marking presence', async () => {
    const core = makeMockCoreClient('core-cloud-only', 'key-cloud-only', false);
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');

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

    expect((await uc.getOrCreateWorkspace('u1')).tuyaStatus.discoveredLan).toEqual([]);
    expect(core.markCloudMqttPresence).toHaveBeenCalledWith(true);
    db.close();
  });

  it('applies Local connection changes only to the matching Local row and Core', async () => {
    const { uc, wsRepo } = setupWorkspace([
      makeMockCoreClient('core-1', 'key_one', true),
      makeMockCoreClient('core-2', 'key_two', true),
    ]);
    const state = await uc.getOrCreateWorkspace('u1');
    const make = (id: string, coreId: string, source: 'local' | 'cloud') => ({
      id, name: id, roomId: '', category: 'switches' as const,
      protocol: source === 'local' ? 'tuya_local' as const : 'tuya_cloud' as const,
      isOn: false, isFavorite: false, online: true, wattage: 0, signalStrength: -40,
      lastSeen: '2026', tuyaDeviceId: 'shared-native', tuyaMode: source, tuyaSource: source,
      coreId, coreManaged: true,
    });
    await wsRepo.set('u1', {
      ...state,
      devices: [
        make('local-core1', 'core-1', 'local'),
        make('cloud-core1', 'core-1', 'cloud'),
        make('local-core2', 'core-2', 'local'),
      ],
    });
    await uc.handleTuyaLocalConnectionChange('core-1', 'shared-native', false);
    const updated = (await uc.getOrCreateWorkspace('u1')).devices;
    expect(updated.find((d) => d.id === 'local-core1')?.online).toBe(false);
    expect(updated.find((d) => d.id === 'cloud-core1')?.online).toBe(true);
    expect(updated.find((d) => d.id === 'local-core2')?.online).toBe(true);
  });

  it('records deduplicated Core offline and reconnected notifications in state.notifications on status transitions', async () => {
    const core = makeMockCoreClient('core-1', 'key_one', true);
    let currentStatus = core.getStatus();
    const origNodeSummary = core.getNodeSummary;
    core.getStatus = () => currentStatus;
    core.getNodeSummary = (deviceCount?: number) => ({
      ...origNodeSummary(deviceCount),
      status: currentStatus.status,
      error: currentStatus.error,
    });
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');

    // Initial hydration / connecting -> connected does not emit reconnect spam
    currentStatus = {
      status: 'connected',
      urlSet: true,
      tokenSet: true,
      tuyaLocalOnline: 0,
      zigbeeOnline: false,
      lastHeartbeatIso: '2026-01-01T00:00:00.000Z',
    };
    await uc.handleCoreStatusUpdate('core-1', currentStatus);
    expect((await uc.getOrCreateWorkspace('u1')).notifications).toHaveLength(0);

    // connected -> disconnected records Core offline notification
    currentStatus = {
      status: 'disconnected',
      urlSet: true,
      tokenSet: true,
      tuyaLocalOnline: 0,
      zigbeeOnline: false,
      error: 'timeout',
      lastHeartbeatIso: '2026-01-01T00:01:00.000Z',
    };
    await uc.handleCoreStatusUpdate('core-1', currentStatus);
    let notes = (await uc.getOrCreateWorkspace('u1')).notifications;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ title: 'Core offline', tone: 'warning', read: false });
    expect(notes[0].message).toContain('core-1');

    // Repeated disconnected updates do not duplicate the notification
    currentStatus = {
      ...currentStatus,
      lastHeartbeatIso: '2026-01-01T00:02:00.000Z',
    };
    await uc.handleCoreStatusUpdate('core-1', currentStatus);
    expect((await uc.getOrCreateWorkspace('u1')).notifications).toHaveLength(1);

    // disconnected -> connected records Core reconnected notification
    currentStatus = {
      status: 'connected',
      urlSet: true,
      tokenSet: true,
      tuyaLocalOnline: 0,
      zigbeeOnline: false,
      lastHeartbeatIso: '2026-01-01T00:03:00.000Z',
    };
    await uc.handleCoreStatusUpdate('core-1', currentStatus);
    notes = (await uc.getOrCreateWorkspace('u1')).notifications;
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatchObject({ title: 'Core reconnected', tone: 'success', read: false });
    expect(notes[0].message).toContain('core-1');
    db.close();
  });

});
