import { describe, it, expect, vi, afterEach } from 'vitest';
import type { CoreStateSnapshot } from '../../../src/domain/ports.ts';
import { makeMockCoreClient, setupWorkspace } from '../../helpers/workspaceUseCases.ts';

function cloudSnapshot(over: Record<string, unknown> = {}): CoreStateSnapshot {
  return {
    version: '1.3.0',
    uptimeSec: 1,
    tuyaLocalOnline: 0,
    discoveredLan: [],
    tuyaDevices: [],
    tuyaCloudDevices: [{
      id: 'tc-1',
      canonicalDeviceId: 'd_cloud000000000000000001',
      capabilities: [
        { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
      ],
      name: 'Cloud Plug',
      category: 'cz',
      online: true,
      status: [{ code: 'switch_1', value: true }],
      updatedAtIso: '2026-01-02T00:00:00.000Z',
      ...over,
    }],
    zigbeeOnline: false,
    zigbeePermitJoinSeconds: 0,
    zigbeeDevices: [],
    logs: [],
  } as CoreStateSnapshot;
}

describe('server/application/WorkspaceTuyaCommands - manual Cloud policy', () => {
  afterEach(() => vi.restoreAllMocks());

  it('configure stays offline while sync and per-device refresh are explicit Core API actions', async () => {
    const core = makeMockCoreClient();
    const { uc, userRepo, db } = setupWorkspace([core]);
    await userRepo.save({ id: 'u2', name: 'Member', email: 'member@example.com', passwordHash: 'h', role: 'Member' });
    const initial = await uc.getOrCreateWorkspace('u1');
    const withMqtt = await uc.executeCommand('u1', 'device:provision', {
      name: 'Plain MQTT',
      protocol: 'mqtt',
      roomId: initial.rooms[0]?.id ?? '',
    });
    const mqttDeviceId = withMqtt.devices.find((device) => device.protocol === 'mqtt')!.id;
    await uc.executeCommand('u1', 'tuya:cloud:configure', {
      region: 'sg',
      clientId: 'client-id',
      clientSecret: 'client-secret',
    });
    expect(core.configureTuyaCloud).toHaveBeenCalledTimes(1);
    expect(core.configureTuyaCloud).toHaveBeenCalledWith(
      expect.objectContaining({ region: 'sg', clientId: 'client-id', clientSecret: 'client-secret' }),
      expect.any(String)
    );
    expect(core.syncTuyaCloud).not.toHaveBeenCalled();
    await uc.executeCommand('u1', 'tuya:cloud:sync', {});
    expect(core.syncTuyaCloud).toHaveBeenCalledTimes(1);
    expect(core.syncState).toHaveBeenCalledTimes(1);
    let state = await uc.getOrCreateWorkspace('u1');
    const cloudDevice = state.devices.find((device) => device.tuyaDeviceId === 'tc-1' && device.tuyaMode === 'cloud')!;
    expect(cloudDevice.tuyaCanonicalDeviceId).toBe('d_cloud000000000000000001');
    expect(cloudDevice.isOn).toBe(false);
    // Refresh uses only Core's manual endpoint and then a local cached state read.
    vi.mocked(core.refreshTuyaCloudDevice).mockClear();
    vi.mocked(core.syncState).mockClear();
    vi.mocked(core.syncState).mockResolvedValueOnce(cloudSnapshot());
    await uc.executeCommand('u1', 'tuya:cloud:refresh', { deviceId: cloudDevice.id, force: true });
    expect(core.refreshTuyaCloudDevice).toHaveBeenCalledWith(
      'd_cloud000000000000000001',
      { force: true },
      expect.any(String)
    );
    expect(core.syncState).toHaveBeenCalledTimes(1);
    state = await uc.getOrCreateWorkspace('u1');
    const refreshed = state.devices.find((device) => device.id === cloudDevice.id)!;
    expect(refreshed.isOn).toBe(true);
    expect(refreshed.lastSeen).toBe('2026-01-02T00:00:00.000Z');
    expect(refreshed.tuyaCommand).toBeUndefined();
    // Guard failures and wrong sources never call Core refresh.
    vi.mocked(core.refreshTuyaCloudDevice).mockClear();
    await expect(uc.executeCommand('u1', 'tuya:cloud:refresh', { deviceId: mqttDeviceId }))
      .rejects.toMatchObject({ status: 409 });
    await expect(uc.executeCommand('u1', 'tuya:cloud:refresh', { deviceId: 'missing' }))
      .rejects.toMatchObject({ status: 404 });
    await expect(uc.executeCommand('u1', 'tuya:cloud:refresh', { deviceId: cloudDevice.id }))
      .resolves.toBeTruthy();
    expect(core.refreshTuyaCloudDevice).toHaveBeenCalledTimes(1);
    expect(core.refreshTuyaCloudDevice).toHaveBeenLastCalledWith(
      'd_cloud000000000000000001', { force: false }, expect.any(String)
    );
    await expect(uc.executeCommand('u1', 'tuya:cloud:refresh', { deviceId: cloudDevice.id }, undefined, 'u2'))
      .rejects.toMatchObject({ status: 403 });
    db.close();
  });

  it('preserves existing room, category, DP configuration, canonical identity and IR profile on tuya:local:connect reconnect', async () => {
    const core = makeMockCoreClient();
    core.connectTuyaLocal = vi.fn(async (cfg) => ({
      deviceId: cfg.deviceId,
      canonicalDeviceId: 'd_local000000000000000001',
      dps: { '1': true },
      capabilities: [],
    }));
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');

    // Initial enrollment in room-2 with climate category and DP configuration.
    await uc.executeCommand('u1', 'tuya:local:connect', {
      deviceId: 'a36d8e212f67a0ea2dbgnl',
      localKey: '0123456789abcdef',
      ip: '10.10.1.88',
      version: '3.3',
      name: 'Tuya bgnl',
      roomId: 'room-2',
      category: 'climate',
      dpIndex: 2,
      dpCode: 'temp_set',
    });

    // In-place reconnect setting irProfile without roomId/category/dpIndex/dpCode/localKey.
    vi.mocked(core.connectTuyaLocal).mockClear();
    await uc.executeCommand('u1', 'tuya:local:connect', {
      deviceId: 'a36d8e212f67a0ea2dbgnl',
      ip: '10.10.1.88',
      version: '3.3',
      irProfile: 'wifi_system_dp201_202_v1',
    });

    expect(core.connectTuyaLocal).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'a36d8e212f67a0ea2dbgnl',
        localKey: '',
        ip: '10.10.1.88',
        roomId: 'room-2',
        category: 'climate',
        dpIndex: 2,
        dpCode: 'temp_set',
        irProfile: 'wifi_system_dp201_202_v1',
      }),
      expect.any(String)
    );
    const state = await uc.getOrCreateWorkspace('u1');
    const updated = state.devices.find((d) => d.tuyaDeviceId === 'a36d8e212f67a0ea2dbgnl')!;
    expect(updated.roomId).toBe('room-2');
    expect(updated.category).toBe('climate');
    expect(updated.name).toBe('Tuya bgnl');
    expect(updated.tuyaCanonicalDeviceId).toBe('d_local000000000000000001');
    expect(updated.tuyaIrProfile).toBe('wifi_system_dp201_202_v1');
    expect(updated.tuyaIrCapable).toBe(true);
    db.close();
  });
});
