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

describe('server/application/WorkspaceUseCases - edgeFallbacks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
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

    const s1 = setupWorkspace([bareClient], false);
    // Trigger userRepo.findById returning undefined for existing FK user 'u1'
    const findUserSpy = vi.spyOn(s1.userRepo, 'findById').mockResolvedValue(undefined);
    const missingUserWs = await s1.uc.getOrCreateWorkspace('u1');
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
    const keptSeed = await s1.uc.getOrCreateWorkspace('u1');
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
    const s2 = setupWorkspace([cHttp], true);
    vi.mocked(s2.bridge!.publishCoreCommand).mockRejectedValueOnce(new Error('sync-pub-fail'));
    vi.mocked(s2.registry.findClientByCoreKey).mockImplementation((k) => (k === 'key_http' ? cHttp : undefined));

    await s2.uc.getOrCreateWorkspace('u1');
    // Pre-populate core-add with HTTP only (no persisted broker), plus persisted broker rejecting configureCloudMqtt
    vi.mocked(s2.bridge!.getPersistedConfig).mockResolvedValueOnce(undefined);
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
    vi.mocked(s2.bridge!.getPersistedConfig).mockResolvedValueOnce(undefined);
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
    const curS2 = await s2.uc.getOrCreateWorkspace('u1');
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
          commandTopic: 'zigbee2mqtt/ZB Fallback/set',
          ieeeAddress: '0xzbnoname',
          capabilities: [
            { id: 'power', access: 'read_write', valueType: 'boolean', mapping: { property: 'state' } },
            { id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100, mapping: { property: 'brightness' } },
          ],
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
      powerContract: 'state',
    });
    const autoErrId = (await s2.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.name === 'AutoErrDev')!.id;
    const errAutoRes = await s2.uc.executeCommand('u1', 'automation:add', {
      name: 'Trigger Dispatch Fail',
      enabled: true,
      trigger: {
        type: 'virtualPin', sourceId: 'mcu-nopins', sourceLabel: 'Empty MCU',
        pin: 'OTHER', property: 'OTHER', operator: '>', threshold: 0,
      },
      action: { type: 'device', targetId: autoErrId, targetLabel: 'AutoErrDev', capabilityId: 'power', value: true },
    });
    await s2.uc.executeCommand('u1', 'automation:test', {
      ruleId: errAutoRes.automations[errAutoRes.automations.length - 1].id,
    });
    await expect(s2.uc.executeCommand('u1', 'automation:test', { ruleId: 'missing-rule' })).rejects.toThrow(/not found/i);
    await expect(s2.uc.executeCommand('u1', 'automation:add', {
      name: 'Missing Source',
      enabled: true,
      trigger: { type: 'virtualPin', sourceId: 'm', sourceLabel: 'm', pin: 'P', operator: '>', threshold: 1 },
      action: { type: 'device', targetId: autoErrId, targetLabel: 'AutoErrDev', capabilityId: 'power', value: true },
    })).rejects.toThrow(/source or property/);
    await s2.uc.executeCommand('u1', 'automation:test', { ruleId: 'a-non-dev' });
    await s2.uc.executeCommand('u1', 'automation:test', { ruleId: 'a-no-core' });

    // Trigger toggle & level & pin defaults on bare devices + failed disconnectTuyaLocal
    await s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-zb-noname' });
    await expect(s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-mqtt-bare' })).rejects.toThrow(/does not support remote switching/);
    await expect(s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-tc-nodefault' })).rejects.toThrow(/Tuya (Local |Cloud )?control requires|Ambiguous Tuya/);
    await expect(s2.uc.executeCommand('u1', 'device:toggle', { deviceId: 'dev-tl-nodefault' })).rejects.toThrow(/Tuya (Local |Cloud )?control requires|Ambiguous Tuya/);
    await s2.uc.executeCommand('u1', 'device:level', { deviceId: 'dev-zb-noname', level: 50 });
    await expect(s2.uc.executeCommand('u1', 'device:level', { deviceId: 'dev-mqtt-bare', level: 50 })).rejects.toThrow(/does not support level control/);
    await s2.uc.executeCommand('u1', 'device:delete', { deviceId: 'dev-tl-nodefault' });
    await s2.uc.executeCommand('u1', 'device:delete', { deviceId: 'dev-missing' });
    await s2.uc.executeCommand('u1', 'mcu:pin:set', { mcuId: 'mcu-nopins', pinName: 'OTHER', value: 99 });
    // Link device to mcu-nopins OTHER pin & set non-boolean value
    const curPinWs = await s2.uc.getOrCreateWorkspace('u1');
    s2.wsRepo.set('u1', {
      ...curPinWs,
      devices: curPinWs.devices.map((d) =>
        d.id === 'dev-mqtt-bare' ? { ...d, mcuId: 'mcu-nopins', virtualPin: 'OTHER', commandTopic: 'c/t', commandMapping: { power: 'state' } } : d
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
    await expect(s2.uc.executeCommand('u1', 'scene:add', {
      name: 'InvalidStyleScene',
      accent: 'bad',
      icon: 'bad',
      actions: [null, { targetType: 'virtualPin', targetId: 'm1', value: {} }],
    })).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'scene:delete', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'scene:add', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'widget:add', {})).rejects.toThrow();
    await s2.uc.executeCommand('u1', 'widget:add', { title: 'DefaultWidget' });
    await s2.uc.executeCommand('u1', 'widget:delete', {});
    await expect(s2.uc.executeCommand('u1', 'automation:toggle', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'automation:test', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'automation:add', {})).rejects.toThrow();
    await expect(s2.uc.executeCommand('u1', 'automation:delete', {})).rejects.toThrow();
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
    await expect(s2.uc.executeCommand('u1', 'tuya:mode:switch', { deviceId: 'dev-tc-nodefault', mode: 'local' })).rejects.toThrow(/cannot be switched/i);

    // Remove remaining rooms so rooms=[] fallback branches trigger on provision, tuya:local:connect, security:set, member:add
    const preEmptyRooms = await s2.uc.getOrCreateWorkspace('u1');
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
    const preCoreRem = await s2.uc.getOrCreateWorkspace('u1');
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
    const s3 = setupWorkspace([edgeClient], false);
    const base3 = await s3.uc.getOrCreateWorkspace('u1');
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
          category: 'lighting',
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
          commandTopic: 'nocore/set',
          commandMapping: { power: 'state' },
          coreId: 'missing-core-id',
        },
      ],
      microcontrollers: [
        {
          id: 'mcu-edge', name: 'Edge MCU', boardModel: 'ESP32-S3', roomId: 'rm-keep',
          firmware: '1', ipAddress: '10.0.0.1', macAddress: 'aa', authToken: 't', online: true,
          rssi: -50, uptime: '1h', freeHeapKb: 100, commandTopic: '', mapX: 1, mapY: 1,
          coreId: 'core-edge',
          pins: [{ pin: 'T', label: 'Temp', dataType: 'float', direction: 'input', value: 10, lastUpdated: '2026' }],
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
          icon: 'sun',
          trigger: { type: 'virtualPin', sourceId: 'mcu-edge', sourceLabel: 'Edge MCU', pin: 'T', property: 'T', operator: '>', threshold: 1 },
          action: { type: 'device', targetId: 'dev-auto-nocore', targetLabel: 'AutoNoCore', capabilityId: 'power', value: true },
        },
      ],
    });
    await s3.uc.executeCommand('u1', 'device:delete', { deviceId: 'dev-tl-del' });
    await s3.uc.executeCommand('u1', 'scene:run', { sceneId: 'sc-edge' });
    await expect(s3.uc.executeCommand('u1', 'scene:add', { name: 'NoActionsScene' })).rejects.toThrow();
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
    const cur3 = await s3.uc.getOrCreateWorkspace('u1');
    s3.wsRepo.set('u1', {
      ...cur3,
      homes: [{ id: 'h-v', name: 'Villa', address: 'Addr' }],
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
          boardModel: 'ESP32-S3',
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
          boardModel: 'ESP32-S3',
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
