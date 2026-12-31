import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import { SqliteUserRepository, SqliteWorkspaceRepository } from '../../../src/infrastructure/repositories.ts';
import { makeMockCoreClient, setupWorkspace } from '../../helpers/workspaceUseCases.ts';
import { deviceRemovalKey } from '@ruangkit/contracts';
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
    const base = ctx.uc.getOrCreateWorkspace('u1');
    const mqtt = baseDevice('mqtt-1');
    const zigbee = baseDevice('zb-1', { protocol: 'zigbee2mqtt', ieeeAddress: '0xaabb', mqttTopic: 'zigbee/0xaabb', commandTopic: '' });
    const tuyaLocal = baseDevice('tl-1', { protocol: 'tuya_local', tuyaDeviceId: 'native-1', tuyaMode: 'local', tuyaSource: 'local' });
    const tuyaCloud = baseDevice('tc-1', { protocol: 'tuya_cloud', tuyaDeviceId: 'native-1', tuyaMode: 'cloud', tuyaSource: 'cloud' });
    ctx.wsRepo.set('u1', { ...base, devices: [mqtt, zigbee, tuyaLocal, tuyaCloud] });
    const keys = [mqtt, zigbee, tuyaLocal, tuyaCloud].map((d) => deviceRemovalKey(d));
    for (const d of [mqtt, zigbee, tuyaLocal, tuyaCloud]) {
      await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: d.id });
    }
    expect(ctx.uc.getOrCreateWorkspace('u1').removedDeviceKeys).toEqual(expect.arrayContaining(keys));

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
    expect(ctx.uc.getOrCreateWorkspace('u1').devices).toEqual([]);

    // Persist/restart roundtrip through the actual SQLite repository.
    const db2 = openSqliteDatabase(':memory:');
    new SqliteUserRepository(db2).save({ id: 'u1', name: 'Raka', email: 'raka@ruangkit.io', passwordHash: 'h', role: 'Administrator' });
    const repo2 = new SqliteWorkspaceRepository(db2);
    repo2.set('u1', ctx.uc.getOrCreateWorkspace('u1'));
    expect(repo2.get('u1')?.removedDeviceKeys).toEqual(expect.arrayContaining(keys));
    db2.close();
    ctx.db.close();
  });

  it('keeps identical native IDs on different Cores or adapters independent', async () => {
    const coreA = makeMockCoreClient('core-a', 'core_a');
    const coreB = makeMockCoreClient('core-b', 'core_b');
    const ctx = setupWorkspace([coreA, coreB]);
    const base = ctx.uc.getOrCreateWorkspace('u1');
    const aDevice = baseDevice('a-zb', { coreId: 'core-a', protocol: 'zigbee2mqtt', ieeeAddress: '0xdead', mqttTopic: '', commandTopic: '' });
    const bDevice = baseDevice('b-zb', { coreId: 'core-b', protocol: 'zigbee2mqtt', ieeeAddress: '0xdead', mqttTopic: '', commandTopic: '' });
    const bCloud = baseDevice('b-cloud', { coreId: 'core-b', protocol: 'tuya_cloud', tuyaDeviceId: 'same-native', tuyaMode: 'cloud', tuyaSource: 'cloud' });
    const aLocal = baseDevice('a-local', { coreId: 'core-a', protocol: 'tuya_local', tuyaDeviceId: 'same-native', tuyaMode: 'local', tuyaSource: 'local' });
    ctx.wsRepo.set('u1', { ...base, devices: [aDevice, bDevice, bCloud, aLocal] });
    await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: aDevice.id });
    ctx.uc.handleCoreZigbeeData('core-b', { coreId: 'core-b', ieeeAddress: '0xdead', friendlyName: 'Core B Lamp', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:11:00Z' });
    ctx.uc.handleCoreZigbeeData('core-a', { coreId: 'core-a', ieeeAddress: '0xdead', friendlyName: 'Core A Lamp', online: true, metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:11:00Z' });
    const state = ctx.uc.getOrCreateWorkspace('u1');
    expect(state.devices.some((d) => d.id === aDevice.id)).toBe(false);
    expect(state.devices.some((d) => d.id === bDevice.id)).toBe(true);
    expect(state.devices.some((d) => d.id === bCloud.id)).toBe(true);
    expect(state.devices.some((d) => d.id === aLocal.id)).toBe(true);
    ctx.db.close();
  });

  it('reimports an explicit MQTT binding and clears only its matching tombstone', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = ctx.uc.getOrCreateWorkspace('u1');
    const mqtt = baseDevice('mqtt-1');
    const other = baseDevice('mqtt-2');
    ctx.wsRepo.set('u1', { ...base, devices: [mqtt, other] });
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
    const base = ctx.uc.getOrCreateWorkspace('u1');
    const zb = baseDevice('zb-1', { protocol: 'zigbee2mqtt', ieeeAddress: '0xbeef', mqttTopic: '', commandTopic: '' });
    const cloud = baseDevice('tc-1', { protocol: 'tuya_cloud', tuyaDeviceId: 'cloud-native', tuyaMode: 'cloud', tuyaSource: 'cloud' });
    const missingLocal = baseDevice('tl-missing', { protocol: 'tuya_local', tuyaDeviceId: 'no-cache', tuyaMode: 'local', tuyaSource: 'local' });
    ctx.wsRepo.set('u1', { ...base, devices: [zb, cloud, missingLocal] });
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
    expect(ctx.uc.getOrCreateWorkspace('u1').removedDeviceKeys).toContain(localKey);

    const afterZb = await ctx.uc.executeCommand('u1', 'device:reimport', { key: zbKey, forceReimport: true });
    expect(afterZb.removedDeviceKeys).not.toContain(zbKey);
    expect(afterZb.devices.some((d) => d.ieeeAddress === '0xbeef')).toBe(true);
    const afterCloud = await ctx.uc.executeCommand('u1', 'device:reimport', { key: cloudKey, forceReimport: true });
    expect(afterCloud.removedDeviceKeys).not.toContain(cloudKey);
    expect(afterCloud.devices.some((d) => d.tuyaDeviceId === 'cloud-native')).toBe(true);
    expect(afterCloud.removedDeviceKeys).toContain(localKey);
    ctx.db.close();
  });
});
