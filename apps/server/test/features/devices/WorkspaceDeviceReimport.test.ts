import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import { SqliteUserRepository, SqliteWorkspaceRepository } from '../../../src/infrastructure/repositories.ts';
import { makeMockCoreClient, setupWorkspace } from '../../helpers/workspaceUseCases.ts';
import { deviceRemovalKey, parseDeviceRemovalKey } from '@ruangkit/contracts';
import { restoreWorkspaceDevice } from '../../../src/features/devices/WorkspaceDeviceReimport.ts';
import type { Device } from '@ruangkit/contracts';

function baseDevice(id: string, overrides: Partial<Device> = {}): Device {
  return {
    id, name: `Device ${id}`, roomId: '', category: 'switches', protocol: 'mqtt',
    isOn: false, isFavorite: true, online: true, signalStrength: -50,
    lastSeen: '2026-01-01T00:00:00.000Z', mqttTopic: `home/${id}/data`,
    commandTopic: `home/${id}/set`, commandMapping: { power: 'state' },
    coreId: 'core-1', coreManaged: true, ...overrides,
  };
}

const EMPTY_SNAPSHOT = {
  version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 0, discoveredLan: [],
  tuyaDevices: [], zigbeeOnline: true, zigbeePermitJoinSeconds: 0,
  zigbeeDevices: [], logs: [],
};

describe('server/devices/WorkspaceDeviceReimport - tombstones and explicit restore', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prevents MQTT, Zigbee, Tuya Local and Tuya Cloud resurrection via telemetry and sync, and persists tombstones across restart', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const mqtt = baseDevice('mqtt-1');
    const zigbee = baseDevice('zb-1', { protocol: 'zigbee2mqtt', ieeeAddress: '0xaabb', mqttTopic: 'zigbee/0xaabb', commandTopic: '' });
    const tuyaLocal = baseDevice('tl-1', { protocol: 'tuya_local', tuyaDeviceId: 'native-1', tuyaMode: 'local', tuyaSource: 'local' });
    const tuyaCloud = baseDevice('tc-1', { protocol: 'tuya_cloud', tuyaDeviceId: 'native-1', tuyaMode: 'cloud', tuyaSource: 'cloud' });
    await ctx.wsRepo.set('u1', { ...base, devices: [mqtt, zigbee, tuyaLocal, tuyaCloud] });
    const keys = [mqtt, zigbee, tuyaLocal, tuyaCloud].map((d) => deviceRemovalKey(d));
    for (const d of [mqtt, zigbee, tuyaLocal, tuyaCloud]) {
      await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: d.id });
    }
    expect((await ctx.uc.getOrCreateWorkspace('u1')).removedDeviceKeys).toEqual(expect.arrayContaining(keys));

    // Background telemetry / Core snapshot must not resurrect tombstoned devices.
    await ctx.uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'home/mqtt-1/data', payloadText: JSON.stringify({ state: 'ON' }),
      receivedAtIso: '2026-01-01T00:10:00Z',
    });
    ctx.uc.handleCoreSnapshot('core-1', {
      ...EMPTY_SNAPSHOT,
      zigbeeDevices: [{ coreId: 'core-1', ieeeAddress: '0xaabb', friendlyName: 'Hall', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:10:00Z' }],
      tuyaDevices: [{ deviceId: 'native-1', version: '3.3', online: true, dps: { '1': true }, lastSuccessAt: '2026-01-01T00:10:00Z' }],
      tuyaCloudDevices: [{ id: 'native-1', name: 'Cloud', category: 'cz', online: true, status: [{ code: 'switch_1', value: true }], updatedAtIso: '2026-01-01T00:10:00Z' }],
    });
    expect((await ctx.uc.getOrCreateWorkspace('u1')).devices).toEqual([]);

    // Persist/restart roundtrip through the actual SQLite repository.
    const db2 = openSqliteDatabase(':memory:');
    await new SqliteUserRepository(db2).save({ id: 'u1', name: 'Raka', email: 'raka@ruangkit.io', passwordHash: 'h', role: 'Administrator' });
    const repo2 = new SqliteWorkspaceRepository(db2);
    await repo2.set('u1', await ctx.uc.getOrCreateWorkspace('u1'));
    expect((await repo2.get('u1'))?.removedDeviceKeys).toEqual(expect.arrayContaining(keys));
    expect((await repo2.get('u1'))?.removedDeviceBindings?.[keys[0]!]).toMatchObject({ commandTopic: 'home/mqtt-1/set' });
    db2.close();
    ctx.db.close();
  });

  it('keeps identical native IDs on different Cores or adapters independent', async () => {
    const coreA = makeMockCoreClient('core-a', 'core_a');
    const coreB = makeMockCoreClient('core-b', 'core_b');
    const ctx = setupWorkspace([coreA, coreB]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const aDevice = baseDevice('a-zb', { coreId: 'core-a', protocol: 'zigbee2mqtt', ieeeAddress: '0xdead', mqttTopic: '', commandTopic: '' });
    const bDevice = baseDevice('b-zb', { coreId: 'core-b', protocol: 'zigbee2mqtt', ieeeAddress: '0xdead', mqttTopic: '', commandTopic: '' });
    const bCloud = baseDevice('b-cloud', { coreId: 'core-b', protocol: 'tuya_cloud', tuyaDeviceId: 'same-native', tuyaMode: 'cloud', tuyaSource: 'cloud' });
    const aLocal = baseDevice('a-local', { coreId: 'core-a', protocol: 'tuya_local', tuyaDeviceId: 'same-native', tuyaMode: 'local', tuyaSource: 'local' });
    await ctx.wsRepo.set('u1', { ...base, devices: [aDevice, bDevice, bCloud, aLocal] });
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: aDevice.id });
    ctx.uc.handleCoreZigbeeData('core-b', { coreId: 'core-b', ieeeAddress: '0xdead', friendlyName: 'Core B Lamp', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:11:00Z' });
    ctx.uc.handleCoreZigbeeData('core-a', { coreId: 'core-a', ieeeAddress: '0xdead', friendlyName: 'Core A Lamp', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:11:00Z' });
    const state = await ctx.uc.getOrCreateWorkspace('u1');
    expect(state.devices.some((d) => d.id === aDevice.id)).toBe(false);
    expect(state.devices.some((d) => d.id === bDevice.id)).toBe(true);
    expect(state.devices.some((d) => d.id === bCloud.id)).toBe(true);
    expect(state.devices.some((d) => d.id === aLocal.id)).toBe(true);
    ctx.db.close();
  });

  it('reimports an explicit MQTT binding and clears only its matching tombstone', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const mqtt = baseDevice('mqtt-1');
    const other = baseDevice('mqtt-2');
    await ctx.wsRepo.set('u1', { ...base, devices: [mqtt, other] });
    const key = deviceRemovalKey(mqtt);
    const otherKey = deviceRemovalKey(other);
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: mqtt.id });
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: other.id });

    // Ordinary provision without explicit reimport must remain blocked.
    await expect(ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Restored MQTT', mqttTopic: mqtt.mqttTopic, commandTopic: mqtt.commandTopic,
    })).rejects.toThrow(/previously removed/);
    await expect(ctx.uc.executeCommand('u1', 'device:reimport', { key })).rejects.toThrow(/Explicit restore confirmation/);

    const restored = await ctx.uc.executeCommand('u1', 'device:reimport', {
      key, forceReimport: true, name: 'Restored MQTT', roomId: base.rooms[0]?.id,
    });
    expect(restored.removedDeviceKeys).not.toContain(key);
    expect(restored.removedDeviceKeys).toContain(otherKey);
    const added = restored.devices.find((d) => d.mqttTopic === mqtt.mqttTopic);
    expect(added).toBeDefined();
    expect(added?.id).not.toBe(mqtt.id);
    expect(added?.name).toBe('Restored MQTT');
    // Re-imported MQTT binding is immediately usable via its configured power key.
    await ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: added!.id });
    expect(core.publishMqtt).toHaveBeenCalledWith(mqtt.commandTopic, { state: true }, expect.any(String));
    ctx.db.close();
  });

  it('restores Tuya/Zigbee only from cached Core inventory on explicit reimport and keeps tombstone on failure', async () => {
    const core = makeMockCoreClient('core-1');
    vi.mocked(core.syncState).mockResolvedValue({
      ...EMPTY_SNAPSHOT,
      zigbeeDevices: [{ coreId: 'core-1', ieeeAddress: '0xbeef', friendlyName: 'Zigbee Plug', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:12:00Z' }],
      tuyaCloudDevices: [{ id: 'cloud-native', name: 'Cloud Plug', category: 'cz', online: true, status: [{ code: 'switch_1', value: true }], updatedAtIso: '2026-01-01T00:12:00Z' }],
    });
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const zb = baseDevice('zb-1', { protocol: 'zigbee2mqtt', ieeeAddress: '0xbeef', mqttTopic: '', commandTopic: '' });
    const cloud = baseDevice('tc-1', { protocol: 'tuya_cloud', tuyaDeviceId: 'cloud-native', tuyaMode: 'cloud', tuyaSource: 'cloud' });
    const missingLocal = baseDevice('tl-missing', { protocol: 'tuya_local', tuyaDeviceId: 'no-cache', tuyaMode: 'local', tuyaSource: 'local' });
    await ctx.wsRepo.set('u1', { ...base, devices: [zb, cloud, missingLocal] });
    const zbKey = deviceRemovalKey(zb);
    const cloudKey = deviceRemovalKey(cloud);
    const localKey = deviceRemovalKey(missingLocal);
    for (const d of [zb, cloud, missingLocal]) {
      await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: d.id });
    }
    vi.mocked(core.syncState).mockClear();
    ctx.uc.handleCoreSnapshot('core-1', EMPTY_SNAPSHOT);
    expect(core.syncState).not.toHaveBeenCalled();

    await expect(ctx.uc.executeCommand('u1', 'device:reimport', { key: localKey, forceReimport: true }))
      .rejects.toThrow(/No cached Core inventory/);
    expect((await ctx.uc.getOrCreateWorkspace('u1')).removedDeviceKeys).toContain(localKey);

    const afterZb = await ctx.uc.executeCommand('u1', 'device:reimport', { key: zbKey, forceReimport: true });
    expect(afterZb.removedDeviceKeys).not.toContain(zbKey);
    expect(afterZb.devices.some((d) => d.ieeeAddress === '0xbeef')).toBe(true);
    const afterCloud = await ctx.uc.executeCommand('u1', 'device:reimport', { key: cloudKey, forceReimport: true });
    expect(afterCloud.removedDeviceKeys).not.toContain(cloudKey);
    expect(afterCloud.devices.some((d) => d.tuyaDeviceId === 'cloud-native')).toBe(true);
    expect(afterCloud.removedDeviceKeys).toContain(localKey);
    ctx.db.close();
  });

  it('restores MQTT exact custom command topic, custom key, level-only and read-only bindings without guessing or adding power', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const customPower = baseDevice('mqtt-custom', {
      commandTopic: 'unrelated/actuator/cmd', commandMapping: undefined, commandKey: 'relay1',
    });
    const levelOnly = baseDevice('mqtt-level', {
      name: 'Dimmer', commandTopic: 'lights/dim/cmd',
      commandMapping: { level: 'brightness', levelScale: 254 },
    });
    const readOnly = baseDevice('mqtt-ro', {
      name: 'Sensor', category: 'sensors', commandTopic: 'sensors/report/cmd', commandMapping: undefined,
    });
    await ctx.wsRepo.set('u1', { ...base, devices: [customPower, levelOnly, readOnly] });
    const keys = [customPower, levelOnly, readOnly].map((d) => deviceRemovalKey(d));
    for (const d of [customPower, levelOnly, readOnly]) {
      await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: d.id });
    }
    const withMetadata = await ctx.uc.getOrCreateWorkspace('u1');
    expect(withMetadata.removedDeviceBindings?.[keys[0]!]).toMatchObject({ commandTopic: 'unrelated/actuator/cmd', commandKey: 'relay1' });
    expect(withMetadata.removedDeviceBindings?.[keys[1]!]).toMatchObject({ commandMapping: { level: 'brightness', levelScale: 254 } });
    expect(withMetadata.removedDeviceBindings?.[keys[2]!]?.commandMapping).toBeUndefined();

    const r1 = await ctx.uc.executeCommand('u1', 'device:reimport', { key: keys[0], forceReimport: true });
    const p1 = r1.devices.find((d) => d.mqttTopic === customPower.mqttTopic)!;
    expect(p1.commandTopic).toBe('unrelated/actuator/cmd');
    expect(p1.commandKey).toBe('relay1');
    expect(p1.commandMapping).toBeUndefined();
    expect(r1.removedDeviceKeys).not.toContain(keys[0]);
    expect(r1.removedDeviceBindings?.[keys[0]!]).toBeUndefined();

    const r2 = await ctx.uc.executeCommand('u1', 'device:reimport', { key: keys[1], forceReimport: true });
    const p2 = r2.devices.find((d) => d.mqttTopic === levelOnly.mqttTopic)!;
    expect(p2.commandTopic).toBe('lights/dim/cmd');
    expect(p2.commandMapping).toEqual({ level: 'brightness', levelScale: 254 });
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: p2.id })).rejects.toThrow(/does not support remote switching/);

    const r3 = await ctx.uc.executeCommand('u1', 'device:reimport', { key: keys[2], forceReimport: true });
    const p3 = r3.devices.find((d) => d.mqttTopic === readOnly.mqttTopic)!;
    expect(p3.commandMapping).toBeUndefined();
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: p3.id })).rejects.toThrow(/does not support remote switching/);
    ctx.db.close();
  });

  it('restores captured telemetry-only MQTT bindings and authoritative empty/read-only capabilities verbatim', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const telemetryOnly = baseDevice('mqtt-tl', {
      name: 'My Custom Name', commandTopic: undefined, commandMapping: undefined,
      capabilities: [],
    });
    const readOnlyCaps = baseDevice('mqtt-ro-cap', {
      name: 'Read Only Named',
      capabilities: [{ id: 'temperature', access: 'read_only', valueType: 'number' }],
    });
    await ctx.wsRepo.set('u1', { ...base, devices: [telemetryOnly, readOnlyCaps] });
    const keyTl = deviceRemovalKey(telemetryOnly);
    const keyRo = deviceRemovalKey(readOnlyCaps);
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: telemetryOnly.id });
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: readOnlyCaps.id });
    expect((await ctx.uc.getOrCreateWorkspace('u1')).removedDeviceBindings?.[keyTl]?.name).toBe('My Custom Name');

    const r1 = await ctx.uc.executeCommand('u1', 'device:reimport', { key: keyTl, forceReimport: true });
    const p1 = r1.devices.find((d) => d.mqttTopic === telemetryOnly.mqttTopic)!;
    expect(p1.name).toBe('My Custom Name');
    expect(p1.commandTopic).toBeUndefined();
    expect(p1.commandMapping).toBeUndefined();
    expect(p1.capabilities).toEqual([]);
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: p1.id })).rejects.toThrow(/does not support remote switching/);

    const r2 = await ctx.uc.executeCommand('u1', 'device:reimport', { key: keyRo, forceReimport: true });
    const p2 = r2.devices.find((d) => d.mqttTopic === readOnlyCaps.mqttTopic)!;
    expect(p2.name).toBe('Read Only Named');
    expect(p2.capabilities).toEqual([{ id: 'temperature', access: 'read_only', valueType: 'number' }]);
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: p2.id })).rejects.toThrow(/does not support remote switching/);
    ctx.db.close();
  });

  it('supports legacy tombstone key formats for telemetry-only restore and explicit configuration recovery', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const legacyKey = ['core-1', 'mqtt', '', 'home/legacy/data'].join('\u001f');
    const colonKey = 'core-1:mqtt:home/legacy/colon';
    expect(parseDeviceRemovalKey(legacyKey)).toEqual({ coreId: 'core-1', protocol: 'mqtt', mode: '', nativeId: 'home/legacy/data' });
    expect(parseDeviceRemovalKey(colonKey)).toEqual({ coreId: 'core-1', protocol: 'mqtt', mode: '', nativeId: 'home/legacy/colon' });
    await ctx.wsRepo.set('u1', { ...base, removedDeviceKeys: [legacyKey, colonKey] });

    // Legacy telemetry-only binding restores without inventing a command topic or writable control.
    const telemetryOnly = await ctx.uc.executeCommand('u1', 'device:reimport', { key: legacyKey, forceReimport: true });
    expect(telemetryOnly.removedDeviceKeys).not.toContain(legacyKey);
    const sensor = telemetryOnly.devices.find((d) => d.mqttTopic === 'home/legacy/data')!;
    expect(sensor.commandTopic).toBeUndefined();
    expect(sensor.commandMapping).toBeUndefined();
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: sensor.id })).rejects.toThrow(/does not support remote switching/);

    // Legacy key with explicit configuration from the restore form recovers custom binding.
    const restored = await ctx.uc.executeCommand('u1', 'device:reimport', {
      key: colonKey, forceReimport: true, name: 'Legacy Restored',
      commandTopic: 'home/legacy/custom-set', commandMapping: { power: 'relay' },
    });
    expect(restored.removedDeviceKeys).not.toContain(colonKey);
    expect(restored.devices.find((d) => d.mqttTopic === 'home/legacy/colon')).toMatchObject({
      commandTopic: 'home/legacy/custom-set', commandMapping: { power: 'relay' },
    });
    ctx.db.close();
  });

  it('suppresses MQTT rediscovery for persisted colon and unit-separator tombstones before explicit restore', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.wsRepo.set('u1', {
      ...base,
      removedDeviceKeys: ['core-1:mqtt:home/legacy/colon', ['core-1', 'mqtt', '', 'home/legacy/unit'].join('\u001f')],
    });
    await ctx.uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'home/legacy/colon',
      payloadText: JSON.stringify({ temperature: 22 }),
      receivedAtIso: '2026-01-01T00:02:00Z',
    });
    await ctx.uc.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1', topic: 'home/legacy/unit',
      payloadText: JSON.stringify({ temperature: 22 }),
      receivedAtIso: '2026-01-01T00:02:00Z',
    });
    expect((await ctx.uc.getOrCreateWorkspace('u1')).devices).toEqual([]);
    ctx.db.close();
  });

  it('restores legacy colon Tuya tombstones with inferred mode while keeping Local and Cloud separate', async () => {
    const core = makeMockCoreClient('core-1');
    vi.mocked(core.syncState).mockResolvedValue({
      ...EMPTY_SNAPSHOT,
      tuyaDevices: [{ deviceId: 'native-tuya', version: '3.3', online: true, dps: { '1': true }, lastSuccessAt: '2026-01-01T00:20:00Z' }],
      tuyaCloudDevices: [{ id: 'native-tuya', name: 'Cloud', category: 'cz', online: true, status: [{ code: 'switch_1', value: false }], updatedAtIso: '2026-01-01T00:20:00Z' }],
    });
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const localKey = 'core-1:tuya_local:native-tuya';
    const cloudKey = 'core-1:tuya_cloud:native-tuya';
    await ctx.wsRepo.set('u1', { ...base, removedDeviceKeys: [localKey, cloudKey] });

    const localRestored = await ctx.uc.executeCommand('u1', 'device:reimport', { key: localKey, forceReimport: true });
    expect(localRestored.removedDeviceKeys).not.toContain(localKey);
    expect(localRestored.removedDeviceKeys).toContain(cloudKey);
    expect(localRestored.devices.find((d) => d.protocol === 'tuya_local' && d.tuyaDeviceId === 'native-tuya')?.tuyaMode).toBe('local');
    expect(localRestored.devices.some((d) => d.protocol === 'tuya_cloud')).toBe(false);

    const cloudRestored = await ctx.uc.executeCommand('u1', 'device:reimport', { key: cloudKey, forceReimport: true });
    expect(cloudRestored.removedDeviceKeys).toEqual([]);
    expect(cloudRestored.devices.find((d) => d.protocol === 'tuya_cloud' && d.tuyaDeviceId === 'native-tuya')?.tuyaMode).toBe('cloud');
    expect(cloudRestored.devices.filter((d) => d.tuyaDeviceId === 'native-tuya')).toHaveLength(2);
    ctx.db.close();
  });

  it('rejects non-MQTT restore when cached inventory matches but the mapper fails to project the exact binding', async () => {
    const core = makeMockCoreClient('core-1');
    vi.mocked(core.syncState).mockResolvedValue({
      ...EMPTY_SNAPSHOT,
      zigbeeDevices: [{ coreId: 'core-1', ieeeAddress: '0xbeef', friendlyName: 'Zigbee Plug', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:12:00Z' }],
    });
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const zb = baseDevice('zb-1', { protocol: 'zigbee2mqtt', ieeeAddress: '0xbeef', mqttTopic: '', commandTopic: '' });
    await ctx.wsRepo.set('u1', { ...base, devices: [zb] });
    const key = deviceRemovalKey(zb);
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: zb.id });
    const before = await ctx.uc.getOrCreateWorkspace('u1');

    await expect(restoreWorkspaceDevice(
      before, 'u1', { key, forceReimport: true }, '00-00000000000000000000000000000000-0000000000000000-00',
      () => core, () => true,
      (s) => s.rooms[0]?.id ?? '',
      (params) => ({ id: 'log-x', timestamp: '2026-01-01', ...params }),
      (s) => ({ ...s, devices: [] }) // mapper failure: no target projection
    )).rejects.toThrow(/did not restore the exact binding/);
    ctx.db.close();
  });

  it('recovers Tuya Local unlink through explicit connect flow when cached inventory is gone without vendor polling', async () => {
    const core = makeMockCoreClient('core-1');
    vi.mocked(core.syncState).mockResolvedValue(EMPTY_SNAPSHOT);
    vi.mocked(core.connectTuyaLocal).mockResolvedValue({
      deviceId: 'tl-recover', canonicalDeviceId: 'd_555555555555555555555555',
      capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean' }], dps: { '1': true },
    });
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const local = baseDevice('tl-recover', {
      protocol: 'tuya_local', tuyaDeviceId: 'tl-recover', tuyaMode: 'local', tuyaSource: 'local',
    });
    await ctx.wsRepo.set('u1', { ...base, devices: [local] });
    const key = deviceRemovalKey(local);
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: local.id });
    expect(core.disconnectTuyaLocal).toHaveBeenCalledWith('tl-recover', expect.any(String));
    expect((await ctx.uc.getOrCreateWorkspace('u1')).removedDeviceKeys).toContain(key);

    await expect(ctx.uc.executeCommand('u1', 'tuya:local:connect', { deviceId: 'tl-recover', localKey: 'k' }))
      .rejects.toThrow(/Confirm explicit reimport/);
    vi.mocked(core.syncState).mockClear();
    const reconnected = await ctx.uc.executeCommand('u1', 'tuya:local:connect', {
      deviceId: 'tl-recover', localKey: 'k', forceReimport: true,
    });
    expect(reconnected.removedDeviceKeys).not.toContain(key);
    expect(reconnected.devices.some((d) => d.protocol === 'tuya_local' && d.tuyaDeviceId === 'tl-recover')).toBe(true);
    expect(core.syncState).not.toHaveBeenCalled();
    ctx.db.close();
  });
});
