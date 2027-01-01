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

describe('server/application/WorkspaceUseCases - telemetry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requires the automation source topic and observes the cooldown', async () => {
    const core = makeMockCoreClient();
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const state = await uc.getOrCreateWorkspace('u1');
    const target = {
      ...state.devices[0]!, id: 'target-device', coreId: 'core-1', protocol: 'mqtt' as const,
      isOn: false, commandTopic: 'target/set', commandMapping: { power: 'state' },
    };
    const mcu = {
      id: 'core-1-mcu-shelly', name: 'Source', boardModel: 'Gateway MQTT', roomId: 'all',
      firmware: '1', ipAddress: 'mqtt', macAddress: 'source', authToken: 'tls', online: true,
      rssi: -40, uptime: 'Live', freeHeapKb: 10, mqttTopic: 'gw/expected/shelly/data',
      commandTopic: '', mapX: 1, mapY: 1,
      pins: [{ pin: 'W', label: 'Power', dataType: 'float', direction: 'input', value: 50, lastUpdated: 'now' }],
      coreId: 'core-1',
    } as AppState['microcontrollers'][number];
    const rule = {
      id: 'source-rule', name: 'Source only', enabled: true,
      trigger: { type: 'virtualPin', sourceId: mcu.id, sourceLabel: mcu.name, pin: 'W', property: 'W', operator: '>', threshold: 1 },
      action: { type: 'device', targetId: target.id, targetLabel: target.name, capabilityId: 'power', value: true },
    } as AppState['automations'][number];
    await wsRepo.set('u1', { ...state, devices: [target], microcontrollers: [mcu], automations: [rule] });

    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'gw/unrelated/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 50 }), receivedAtIso: '2026-01-01T00:00:00Z',
    });
    expect((await wsRepo.get('u1'))?.automations[0].lastRun).toBeUndefined();

    await wsRepo.set('u1', { ...(await wsRepo.get('u1'))!, microcontrollers: [mcu], devices: [target] });
    // First fresh observation establishes baseline (0 <= 1) without actuation.
    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'gw/expected/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 0 }), receivedAtIso: '2026-01-01T00:00:01Z',
    });
    expect((await wsRepo.get('u1'))?.automations[0].lastRun).toBeUndefined();
    // Crossing 0 -> 50 fires once; repeated true beyond cooldown must not re-fire.
    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'gw/expected/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 50 }), receivedAtIso: '2026-01-01T00:00:02Z',
    });
    const firstRun = (await wsRepo.get('u1'))?.automations[0].lastRun;
    expect(firstRun).toBeTruthy();
    await uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'gw/expected/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 50 }), receivedAtIso: '2026-01-01T00:00:01Z',
    });
    expect((await wsRepo.get('u1'))?.automations[0].lastRun).toBe(firstRun);
    db.close();
  });

  it('rejects wildcard, null-byte, system, and reserved Cloud MQTT publish topics', async () => {
    const { uc, db } = setupWorkspace();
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
    const { uc, wsRepo, db } = setupWorkspace();
    const state = await uc.getOrCreateWorkspace('u1');
    const room = state.rooms[0];
    const device = state.devices[0];
    const log = {
      id: 'old', timestamp: '2026-01-01T00:00:00Z', deviceOrPlace: 'x', roomName: 'x',
      source: 'test', sourceDetail: 'test', statusLabel: 'test', badgeTone: 'blue' as const,
    };
    await wsRepo.set('u1', {
      ...state,
      rooms: Array.from({ length: 501 }, (_, index) => ({ ...room, id: `room-${index}` })),
      devices: Array.from({ length: 5001 }, (_, index) => ({ ...device, id: `device-${index}` })),
      activityLogs: Array.from({ length: 61 }, (_, index) => ({ ...log, id: `log-${index}` })),
    });
    await uc.executeCommand('u1', 'unknown:action' as never, {});
    const bounded = (await wsRepo.get('u1'))!;
    expect(bounded.rooms).toHaveLength(500);
    expect(bounded.devices).toHaveLength(5000);
    expect(bounded.activityLogs).toHaveLength(60);
    db.close();
  });

  it('prunes legacy seeds on existing workspace and returns clean existing workspace unchanged', async () => {
    const { uc, wsRepo, db } = setupWorkspace();
    const initial = await uc.getOrCreateWorkspace('u1');
    expect(await uc.getOrCreateWorkspace('u1')).toEqual(initial);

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
    await wsRepo.set('u1', legacy);
    const pruned = await uc.getOrCreateWorkspace('u1');
    expect(pruned.rooms.map((r) => r.id)).toEqual(['room-custom']);
    expect(pruned.widgets).toHaveLength(0);
    expect(pruned.scenes).toHaveLength(0);
    expect(pruned.automations).toHaveLength(0);
    expect(pruned.activityLogs).toHaveLength(0);
    expect(pruned.thermostat.mcuId).toBe('');
    db.close();
  });
});
