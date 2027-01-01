import { describe, it, expect, vi, afterEach } from 'vitest';
import type { CoreStateSnapshot, CoreTuyaLocalSnapshot, IRuangKitCoreClient, TuyaCloudDeviceSnapshot } from '../../../src/domain/ports.ts';
import type { AppState } from '@ruangkit/contracts';
import { makeMockCoreClient, setupWorkspace } from '../../helpers/workspaceUseCases.ts';

function snapshot(over: Partial<CoreStateSnapshot>): CoreStateSnapshot {
  return {
    version: '1.3.0',
    uptimeSec: 1,
    tuyaLocalOnline: 0,
    discoveredLan: [],
    tuyaDevices: [],
    zigbeeOnline: false,
    zigbeePermitJoinSeconds: 0,
    zigbeeDevices: [],
    logs: [],
    ...over,
  };
}

function local(over: Partial<CoreTuyaLocalSnapshot>): CoreTuyaLocalSnapshot {
  return {
    deviceId: 'local-native',
    version: '3.3',
    online: true,
    dps: {},
    ...over,
  };
}

function cloud(over: Partial<TuyaCloudDeviceSnapshot>): TuyaCloudDeviceSnapshot {
  return {
    id: 'cloud-native',
    name: 'Cloud Plug',
    category: 'cz',
    online: true,
    status: [],
    ...over,
  };
}

function zeroWrites(core: IRuangKitCoreClient): void {
  expect(core.sendDeviceCommand).not.toHaveBeenCalled();
  expect(core.setTuyaLocalDps).not.toHaveBeenCalled();
  expect(core.sendTuyaCloudCommands).not.toHaveBeenCalled();
  expect(core.sendZigbeeCommand).not.toHaveBeenCalled();
  expect(core.publishMqtt).not.toHaveBeenCalled();
}

describe('server/application/WorkspaceUseCases - canonical Tuya control', () => {
  afterEach(() => vi.restoreAllMocks());

  it('writes nothing for empty, unknown, read-only, IR-only or observed-only snapshots', async () => {
    const core = makeMockCoreClient();
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');
    const canonical = 'd_111111111111111111111111';
    await uc.handleCoreSnapshot('core-1', snapshot({
      tuyaDevices: [
        local({ deviceId: 'empty-native' }),
        local({
          deviceId: 'readonly-native',
          canonicalDeviceId: canonical,
          capabilities: [
            { id: 'power', kind: 'property', access: 'read_only', valueType: 'boolean', deviceClass: 'switch' },
            { id: 'ir_power', kind: 'action', access: 'read_write', valueType: 'string' },
          ],
        }),
        local({ deviceId: 'observed-native', dps: { '1': true, '19': 100 } }),
      ],
      tuyaCloudDevices: [
        cloud({ id: 'empty-cloud' }),
        cloud({ id: 'readonly-cloud', canonicalDeviceId: canonical, capabilities: [
          { id: 'power', kind: 'property', access: 'read_only', valueType: 'boolean', deviceClass: 'switch' },
        ] }),
        cloud({ id: 'observed-cloud', status: [{ code: 'switch_1', value: true }] }),
      ],
    }));
    const state = await uc.getOrCreateWorkspace('u1');
    for (const device of state.devices.filter((d) => d.tuyaDeviceId)) {
      expect(device.tuyaDpCode).toBeUndefined();
      expect(device.tuyaLocalDpIndex).toBeUndefined();
    }
    for (const device of state.devices.filter((d) => d.tuyaDeviceId)) {
      await expect(uc.executeCommand('u1', 'device:toggle', { deviceId: device.id })).rejects.toMatchObject({ status: 409 });
      await expect(uc.executeCommand('u1', 'device:level', { deviceId: device.id, level: 50 })).rejects.toMatchObject({ status: 409 });
    }
    zeroWrites(core);
    db.close();
  });

  it('connect omits synthesized DP defaults and refuses control without Core capabilities', async () => {
    const core = makeMockCoreClient();
    vi.mocked(core.connectTuyaLocal).mockResolvedValueOnce({
      deviceId: 'new-local',
      canonicalDeviceId: 'd_cccccccccccccccccccccccc',
      dps: { '1': true },
    });
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');
    await uc.executeCommand('u1', 'tuya:local:connect', {
      deviceId: 'new-local',
      localKey: '0123456789abcdef',
      ip: '192.168.10.50',
      version: '3.3',
      name: 'No Guess Local',
    });
    const arg = vi.mocked(core.connectTuyaLocal).mock.calls[0]![0];
    expect(arg).not.toHaveProperty('dpIndex');
    expect(arg).not.toHaveProperty('dpCode');
    const state = await uc.getOrCreateWorkspace('u1');
    const device = state.devices.find((d) => d.tuyaDeviceId === 'new-local')!;
    expect(device.tuyaDpCode).toBeUndefined();
    expect(device.tuyaLocalDpIndex).toBeUndefined();
    expect(device.tuyaCapabilities).toEqual([]);
    await expect(uc.executeCommand('u1', 'device:toggle', { deviceId: device.id })).rejects.toMatchObject({ status: 409 });
    zeroWrites(core);
    db.close();
  });

  it('routes mapped Local and Cloud switches and levels through canonical commands', async () => {
    const core = makeMockCoreClient();
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');
    const localCanonical = 'd_222222222222222222222222';
    const cloudCanonical = 'd_333333333333333333333333';
    const capabilities = [
      { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
      { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100 },
    ];
    await uc.handleCoreSnapshot('core-1', snapshot({
      tuyaDevices: [local({ deviceId: 'local-map', canonicalDeviceId: localCanonical, capabilities, dps: { '1': true } })],
      tuyaCloudDevices: [cloud({ id: 'cloud-map', canonicalDeviceId: cloudCanonical, capabilities, status: [{ code: 'switch_1', value: false }] })],
    }));
    const state = await uc.getOrCreateWorkspace('u1');
    const localDev = state.devices.find((d) => d.tuyaDeviceId === 'local-map')!;
    const cloudDev = state.devices.find((d) => d.tuyaDeviceId === 'cloud-map')!;
    await uc.executeCommand('u1', 'device:toggle', { deviceId: localDev.id });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: cloudDev.id });
    await uc.executeCommand('u1', 'device:level', { deviceId: localDev.id, level: 40 });
    await uc.executeCommand('u1', 'device:level', { deviceId: cloudDev.id, level: 70 });
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(1, localCanonical, 'power', false, expect.any(String));
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(2, cloudCanonical, 'power', true, expect.any(String));
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(3, localCanonical, 'brightness', 40, expect.any(String));
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(4, cloudCanonical, 'brightness', 70, expect.any(String));
    expect(core.setTuyaLocalDps).not.toHaveBeenCalled();
    expect(core.sendTuyaCloudCommands).not.toHaveBeenCalled();
    db.close();
  });

  it('keeps same native ID Local/Cloud rows independent and preserves legacy conflicts and non-Tuya paths', async () => {
    const core = makeMockCoreClient();
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const seeded = await uc.getOrCreateWorkspace('u1');
    const legacy: AppState['devices'][number] = {
      ...seeded.devices[0]!,
      id: 'core-1-tuya-local-same-native',
      name: 'Legacy User Row',
      protocol: 'mqtt',
      commandTopic: 'legacy/user/set',
      tuyaDeviceId: 'same-native',
      isFavorite: false,
    };
    await wsRepo.set('u1', { ...seeded, devices: [legacy] });
    const localCanonical = 'd_aaaaaaaaaaaaaaaaaaaaaaaa';
    const cloudCanonical = 'd_bbbbbbbbbbbbbbbbbbbbbbbb';
    const power = [{ id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' }];
    await uc.handleCoreSnapshot('core-1', snapshot({
      tuyaDevices: [local({ deviceId: 'same-native', canonicalDeviceId: localCanonical, capabilities: power, name: 'Snapshot Local' })],
      tuyaCloudDevices: [cloud({ id: 'same-native', canonicalDeviceId: cloudCanonical, capabilities: power })],
      zigbeeDevices: [{ coreId: 'core-1', ieeeAddress: '0xabc', friendlyName: 'ZB', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:00:00Z' }],
    }));
    const state = await uc.getOrCreateWorkspace('u1');
    const legacyAfter = state.devices.find((d) => d.id === legacy.id)!;
    expect(legacyAfter.name).toBe('Legacy User Row');
    expect(legacyAfter.isFavorite).toBe(false);
    expect(legacyAfter.protocol).toBe('mqtt');
    expect(legacyAfter.tuyaCapabilities).toBeUndefined();
    const localDev = state.devices.find((d) => d.protocol === 'tuya_local' && d.tuyaDeviceId === 'same-native')!;
    const cloudDev = state.devices.find((d) => d.protocol === 'tuya_cloud' && d.tuyaDeviceId === 'same-native')!;
    expect(localDev.id).toBe('core-1-tuya-local-same-native-local');
    expect(localDev.name).toBe('Snapshot Local');
    expect(cloudDev.id).toBe('core-1-tuya-same-native');
    await uc.executeCommand('u1', 'device:toggle', { deviceId: localDev.id });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: cloudDev.id });
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(1, localCanonical, 'power', true, expect.any(String));
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(2, cloudCanonical, 'power', true, expect.any(String));
    const zb = state.devices.find((d) => d.protocol === 'zigbee2mqtt')!;
    await wsRepo.set('u1', {
      ...state,
      devices: state.devices.map((d) => d.id === zb.id
        ? { ...d, capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean', mapping: { property: 'state' } }] }
        : d),
    });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: zb.id });
    expect(core.sendZigbeeCommand).toHaveBeenCalledWith('0xabc', { state: 'OFF' }, expect.any(String));
    await expect(uc.executeCommand('u1', 'device:toggle', { deviceId: legacy.id })).rejects.toMatchObject({ status: 409 });
    db.close();
  });
});

describe('server/application/WorkspaceUseCases - I1 observed state authority', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not optimistically change Tuya observation state or timestamps on toggle, level, group or rule', async () => {
    const core = makeMockCoreClient();
    const { uc, wsRepo, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');
    const localCanonical = 'd_dddddddddddddddddddddddd';
    const cloudCanonical = 'd_eeeeeeeeeeeeeeeeeeeeeeee';
    const commands = [
      { id: 'cmd_1', requestId: 'req_1', status: 'accepted', createdAt: '2026-01-01T00:00:05.000Z' },
      { id: 'cmd_2', requestId: 'req_2', status: 'failed', errorCode: 'TUYA_COMMAND_REJECTED', errorKind: 'rejected', createdAt: '2026-01-01T00:00:06.000Z' },
      { id: 'cmd_3', requestId: 'req_3', status: 'unknown', errorCode: 'TUYA_UNKNOWN_OUTCOME', errorKind: 'unknown_outcome', createdAt: '2026-01-01T00:00:07.000Z' },
      { id: 'cmd_4', requestId: 'req_4', status: 'accepted', createdAt: '2026-01-01T00:00:08.000Z' },
      { id: 'cmd_5', requestId: 'req_5', status: 'accepted', createdAt: '2026-01-01T00:00:09.000Z' },
    ];
    vi.mocked(core.sendDeviceCommand).mockImplementation(async () => commands.shift() ?? { status: 'accepted' });
    const caps = [
      { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
      { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100 },
    ];
    const observedLocalAt = '2026-01-01T00:00:01.000Z';
    const observedCloudAt = '2026-01-01T00:00:02.000Z';
    await uc.handleCoreSnapshot('core-1', snapshot({
      tuyaDevices: [local({
        deviceId: 'local-observed',
        canonicalDeviceId: localCanonical,
        capabilities: caps,
        dps: { '1': false },
        lastSuccessAt: observedLocalAt,
      })],
      tuyaCloudDevices: [cloud({
        id: 'cloud-observed',
        canonicalDeviceId: cloudCanonical,
        capabilities: caps,
        status: [{ code: 'switch_1', value: false }],
        updatedAtIso: observedCloudAt,
      })],
    }));
    let state = await uc.getOrCreateWorkspace('u1');
    const localId = state.devices.find((d) => d.tuyaDeviceId === 'local-observed')!.id;
    const cloudId = state.devices.find((d) => d.tuyaDeviceId === 'cloud-observed')!.id;
    const observable = async () => {
      const current = await uc.getOrCreateWorkspace('u1');
      const local = current.devices.find((d) => d.id === localId)!;
      const cloud = current.devices.find((d) => d.id === cloudId)!;
      return {
        local: { isOn: local.isOn, level: local.level, lastSeen: local.lastSeen, metrics: local.metrics, command: local.tuyaCommand },
        cloud: { isOn: cloud.isOn, level: cloud.level, lastSeen: cloud.lastSeen, metrics: cloud.metrics, command: cloud.tuyaCommand },
      };
    };
    const initial = await observable();
    expect(initial.local.lastSeen).toBe(observedLocalAt);
    expect(initial.cloud.lastSeen).toBe(observedCloudAt);

    await uc.executeCommand('u1', 'device:toggle', { deviceId: localId });
    let current = await observable();
    expect(current.local.isOn).toBe(false);
    expect(current.local.lastSeen).toBe(observedLocalAt);
    expect(current.local.command).toMatchObject({ status: 'accepted', pending: true, desiredValue: true, kind: 'switch', capability: 'power', requestId: 'req_1' });

    await uc.executeCommand('u1', 'device:toggle', { deviceId: cloudId });
    current = await observable();
    expect(current.cloud.isOn).toBe(false);
    expect(current.cloud.lastSeen).toBe(observedCloudAt);
    expect(current.cloud.command).toMatchObject({ status: 'failed', pending: false, desiredValue: true, errorCode: 'TUYA_COMMAND_REJECTED' });

    await uc.executeCommand('u1', 'device:level', { deviceId: localId, level: 60 });
    current = await observable();
    expect(current.local.isOn).toBe(false);
    expect(current.local.level).toBeUndefined();
    expect(current.local.lastSeen).toBe(observedLocalAt);
    expect(current.local.command).toMatchObject({ status: 'unknown', pending: false, kind: 'level', desiredValue: 60, capability: 'brightness' });

    // Group: Tuya observation remains unchanged while the non-Tuya contract still updates.
    const mqttId = 'mqtt-in-group';
    const withGroup = await uc.getOrCreateWorkspace('u1');
    await wsRepo.set('u1', {
      ...withGroup,
      devices: [...withGroup.devices, {
        id: mqttId, name: 'Plain MQTT', roomId: withGroup.rooms[0]?.id ?? '', category: 'switches',
        protocol: 'mqtt', isOn: false, isFavorite: false, online: true, wattage: 0,
        signalStrength: -40, lastSeen: '2026-01-01T00:00:03.000Z', commandTopic: 'plain/set',
        commandMapping: { power: 'state' },
        coreId: 'core-1', coreManaged: true,
      }],
      deviceGroups: [{ id: 'grp-1', name: 'Mixed', roomId: 'all', icon: 'lightbulb', deviceIds: [localId, mqttId] }],
    });
    await uc.executeCommand('u1', 'group:toggle', { groupId: 'grp-1' });
    current = await observable();
    expect(current.local.isOn).toBe(false);
    expect(current.local.lastSeen).toBe(observedLocalAt);
    expect(current.local.command?.status).toBe('accepted');
    const repeated = await uc.getOrCreateWorkspace('u1');
    expect(repeated.devices.find((d) => d.id === mqttId)?.isOn).toBe(false);
    expect(core.publishMqtt).toHaveBeenCalledWith('plain/set', { state: true }, expect.any(String));

    // Rule/test automation path shares the same non-optimistic Tuya behavior.
    const ruleState = await uc.getOrCreateWorkspace('u1');
    await wsRepo.set('u1', {
      ...ruleState,
      automations: [{
        id: 'rule-1', name: 'Cloud On', enabled: true, icon: 'zap',
        trigger: { type: 'device', sourceId: localId, sourceLabel: 'Local', property: 'power', operator: 'is', threshold: false },
        action: { type: 'device', targetId: cloudId, targetLabel: 'Cloud', capabilityId: 'power', value: true },
      }],
    });
    await uc.executeCommand('u1', 'automation:test', { ruleId: 'rule-1' });
    current = await observable();
    expect(current.cloud.isOn).toBe(false);
    expect(current.cloud.lastSeen).toBe(observedCloudAt);
    expect(current.cloud.command?.status).toBe('accepted');

    // A genuine subsequent Core observation changes actual state and timestamp.
    const nextObserved = '2026-01-01T00:00:20.000Z';
    await uc.handleCoreSnapshot('core-1', snapshot({
      tuyaDevices: [local({
        deviceId: 'local-observed',
        canonicalDeviceId: localCanonical,
        capabilities: caps,
        dps: { '1': true },
        lastSuccessAt: nextObserved,
      })],
      tuyaCloudDevices: [cloud({
        id: 'cloud-observed',
        canonicalDeviceId: cloudCanonical,
        capabilities: caps,
        status: [{ code: 'switch_1', value: true }],
        updatedAtIso: nextObserved,
      })],
    }));
    current = await observable();
    expect(current.local.isOn).toBe(true);
    expect(current.local.lastSeen).toBe(nextObserved);
    expect(current.cloud.isOn).toBe(true);
    expect(current.cloud.lastSeen).toBe(nextObserved);
    db.close();
  });
});

