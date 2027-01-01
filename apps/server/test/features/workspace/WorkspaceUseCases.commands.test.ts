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

describe('server/application/WorkspaceUseCases - commands', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers every executeCommand action, MCU pin sync, group cleanup, and notifications', async () => {
    const { uc, wsRepo, userRepo, db } = setupWorkspace();
    uc.getOrCreateWorkspace('u1');

    const noCore = setupWorkspace([], false);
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
      mqttTopic: 'home/mqtt-switch/data',
      commandTopic: 'home/mqtt-switch/set',
      commandMapping: { power: 'state', level: 'brightness' },
    });
    expect(provisioned.devices.find((device) => device.name === 'MQTT Switch')?.id)
      .toMatch(/^dev-core-1-[0-9a-f-]{36}$/i);
    // Verified Core capabilities authorize Zigbee commands; telemetry alone never does.
    const withZigbee = await uc.getOrCreateWorkspace('u1');
    await wsRepo.set('u1', {
      ...withZigbee,
      devices: [...withZigbee.devices, {
        id: 'core-1-zb-bulb', name: 'Zigbee Bulb', roomId: studioId, category: 'lighting',
        protocol: 'zigbee2mqtt', isOn: false, isFavorite: false, online: true,
        signalStrength: -50, lastSeen: '2026-01-01T00:00:00Z',
        ieeeAddress: '0x11223344', mqttTopic: 'zb/bulb', commandTopic: 'zb/bulb/set',
        coreId: 'core-1', coreManaged: true,
        capabilities: [
          { id: 'power', access: 'read_write', valueType: 'boolean', mapping: { property: 'state' } },
          { id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100, mapping: { property: 'brightness' } },
        ],
      }],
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

    const cur = await uc.getOrCreateWorkspace('u1');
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
    await expect(uc.executeCommand('u1', 'tuya:mode:switch', {
      deviceId: tuyaCloudDev.id,
      mode: 'local',
      localKey: 'lk',
    })).rejects.toThrow(/cannot be switched/i);
    await expect(uc.executeCommand('u1', 'tuya:mode:switch', {
      deviceId: tuyaCloudDev.id,
      mode: 'cloud',
    })).rejects.toThrow(/cannot be switched/i);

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
        { targetType: 'device', targetId: mqttDev.id, capabilityId: 'power', value: true },
        { targetType: 'virtualPin', targetId: 'core-1-mcu-plc-control', virtualPin: 'P1', capabilityId: 'P1', value: true },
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
        sourceId: 'core-1-mcu-plc-control',
        sourceLabel: 'PLC',
        pin: 'P1',
        property: 'P1',
        operator: 'is',
        threshold: false,
      },
      action: { type: 'device', targetId: mqttDev.id, targetLabel: 'MQTT Switch', capabilityId: 'power', value: false },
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
    expect(await userRepo.findById('u1')).toMatchObject({
      name: 'Raka Updated',
      email: 'raka2@ruangkit.io',
    });

    // Inject unread notification so notifications:read-all covers map callback
    const curWithNotif = await uc.getOrCreateWorkspace('u1');
    await wsRepo.set('u1', {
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
});
