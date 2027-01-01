import { describe, it, expect, vi, afterEach } from 'vitest';
import type { CoreStateSnapshot, CoreTuyaLocalSnapshot, TuyaCloudDeviceSnapshot } from '../../../src/domain/ports.ts';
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

const LOCAL_COMMAND_ID = 'cmd_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CLOUD_COMMAND_ID = 'cmd_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const OTHER_COMMAND_ID = 'cmd_cccccccccccccccccccccccccccccccc';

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

describe('server/application/WorkspaceUseCases - I1 Core journal reconciliation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not synthesize accepted metadata when the submit receipt is missing or malformed', async () => {
    const core = makeMockCoreClient();
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');
    const canonical = 'd_111111111111111111111111';
    const caps = [{ id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' }];
    await uc.handleCoreSnapshot('core-1', snapshot({
      tuyaDevices: [local({ deviceId: 'receipt-local', canonicalDeviceId: canonical, capabilities: caps, dps: { '1': false } })],
    }));
    let state = await uc.getOrCreateWorkspace('u1');
    const device = state.devices.find((d) => d.tuyaDeviceId === 'receipt-local')!;
    for (const receipt of [{ requestId: 'missing-status' }, { status: 'unexpected' }, {}]) {
      vi.mocked(core.sendDeviceCommand).mockResolvedValueOnce(receipt as never);
      await uc.executeCommand('u1', 'device:toggle', { deviceId: device.id });
      state = await uc.getOrCreateWorkspace('u1');
      const next = state.devices.find((d) => d.id === device.id)!;
      expect(next.tuyaCommand).toBeUndefined();
      expect(next.isOn).toBe(false);
    }
    db.close();
  });

  it('reconciles accepted -> dispatched -> confirmed and accepted -> dispatched -> unknown from the Core local journal without changing observed state', async () => {
    const core = makeMockCoreClient();
    const { uc, db } = setupWorkspace([core]);
    await uc.getOrCreateWorkspace('u1');
    const caps = [
      { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
      { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100 },
    ];
    const localCanonical = 'd_222222222222222222222222';
    const cloudCanonical = 'd_333333333333333333333333';
    const localObservedAt = '2026-01-01T00:00:01.000Z';
    const cloudObservedAt = '2026-01-01T00:00:02.000Z';
    await uc.handleCoreSnapshot('core-1', snapshot({
      tuyaDevices: [local({
        deviceId: 'journal-local',
        canonicalDeviceId: localCanonical,
        capabilities: caps,
        dps: { '1': false },
        lastSuccessAt: localObservedAt,
      })],
      tuyaCloudDevices: [cloud({
        id: 'journal-cloud',
        canonicalDeviceId: cloudCanonical,
        capabilities: caps,
        status: [{ code: 'switch_1', value: false }],
        updatedAtIso: cloudObservedAt,
      })],
    }));
    const state = await uc.getOrCreateWorkspace('u1');
    const localId = state.devices.find((d) => d.tuyaDeviceId === 'journal-local')!.id;
    const cloudId = state.devices.find((d) => d.tuyaDeviceId === 'journal-cloud')!.id;
    vi.mocked(core.sendDeviceCommand)
      .mockResolvedValueOnce({ id: LOCAL_COMMAND_ID, requestId: 'req-local', status: 'accepted', createdAt: '2026-01-01T00:00:05.000Z' })
      .mockResolvedValueOnce({ id: CLOUD_COMMAND_ID, requestId: 'req-cloud', status: 'accepted', createdAt: '2026-01-01T00:00:06.000Z' });
    let localJournal = { id: LOCAL_COMMAND_ID, status: 'accepted', updatedAt: '2026-01-01T00:00:05.000Z' } as Record<string, unknown>;
    let cloudJournal = { id: CLOUD_COMMAND_ID, status: 'accepted', updatedAt: '2026-01-01T00:00:06.000Z' } as Record<string, unknown>;
    const journalRead = vi.mocked(core.getCommandStatus);
    journalRead.mockImplementation(async (commandId: string) => {
      if (commandId === LOCAL_COMMAND_ID) return { ...localJournal } as never;
      if (commandId === CLOUD_COMMAND_ID) return { ...cloudJournal } as never;
      return { id: commandId, status: 'accepted', updatedAt: '2026-01-01T00:00:00.000Z' };
    });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: localId });
    await uc.executeCommand('u1', 'device:toggle', { deviceId: cloudId });
    let current = await uc.getOrCreateWorkspace('u1');
    expect(current.devices.find((d) => d.id === localId)!.tuyaCommand).toMatchObject({
      id: LOCAL_COMMAND_ID,
      status: 'accepted',
      pending: true,
      desiredValue: true,
    });
    expect(current.devices.find((d) => d.id === cloudId)!.tuyaCommand).toMatchObject({
      id: CLOUD_COMMAND_ID,
      status: 'accepted',
      pending: true,
    });

    // Local device: accepted -> dispatched -> confirmed through Core local journal reads.
    localJournal = { id: LOCAL_COMMAND_ID, status: 'dispatched', updatedAt: '2026-01-01T00:00:07.000Z' };
    await uc.reconcilePendingTuyaCommands('u1', 'core-1');
    current = await uc.getOrCreateWorkspace('u1');
    let localDevice = current.devices.find((d) => d.id === localId)!;
    expect(localDevice.tuyaCommand).toMatchObject({ status: 'dispatched', pending: true });
    expect(localDevice.isOn).toBe(false);
    expect(localDevice.lastSeen).toBe(localObservedAt);
    localJournal = { id: LOCAL_COMMAND_ID, status: 'confirmed', updatedAt: '2026-01-01T00:00:08.000Z' };
    await uc.reconcilePendingTuyaCommands('u1', 'core-1');
    current = await uc.getOrCreateWorkspace('u1');
    localDevice = current.devices.find((d) => d.id === localId)!;
    expect(localDevice.tuyaCommand).toMatchObject({ status: 'confirmed', pending: false });
    expect(localDevice.isOn).toBe(false);
    expect(localDevice.lastSeen).toBe(localObservedAt);

    // Cloud device: accepted -> dispatched -> unknown outcome; observed state is untouched.
    cloudJournal = { id: CLOUD_COMMAND_ID, status: 'dispatched', updatedAt: '2026-01-01T00:00:09.000Z' };
    await uc.reconcilePendingTuyaCommands('u1', 'core-1');
    current = await uc.getOrCreateWorkspace('u1');
    let cloudDevice = current.devices.find((d) => d.id === cloudId)!;
    expect(cloudDevice.tuyaCommand).toMatchObject({ status: 'dispatched', pending: true });
    expect(cloudDevice.isOn).toBe(false);
    expect(cloudDevice.lastSeen).toBe(cloudObservedAt);
    cloudJournal = {
      id: CLOUD_COMMAND_ID,
      status: 'unknown',
      errorCode: 'TUYA_UNKNOWN_OUTCOME',
      errorStage: 'write_ack',
      errorKind: 'unknown_outcome',
      error: 'Command outcome could not be determined; no replay attempted',
      updatedAt: '2026-01-01T00:00:10.000Z',
    };
    await uc.reconcilePendingTuyaCommands('u1', 'core-1');
    current = await uc.getOrCreateWorkspace('u1');
    cloudDevice = current.devices.find((d) => d.id === cloudId)!;
    expect(cloudDevice.tuyaCommand).toMatchObject({
      status: 'unknown',
      pending: false,
      errorCode: 'TUYA_UNKNOWN_OUTCOME',
      errorStage: 'write_ack',
      errorKind: 'unknown_outcome',
    });
    expect(cloudDevice.isOn).toBe(false);
    expect(cloudDevice.lastSeen).toBe(cloudObservedAt);
    // Journal reconciliation is local-only: no vendor polling/commands were issued.
    expect(core.sendTuyaCloudCommands).not.toHaveBeenCalled();
    expect(core.refreshTuyaCloudDevice).not.toHaveBeenCalled();
    expect(core.tuyaCloudRequest).not.toHaveBeenCalled();
    // A mismatched journal ID cannot overwrite newer command metadata.
    await uc.executeCommand('u1', 'device:toggle', { deviceId: cloudId });
    const submitted = (await uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === cloudId)!.tuyaCommand;
    expect(submitted).toMatchObject({ status: 'accepted', pending: true });
    journalRead.mockResolvedValueOnce({ id: OTHER_COMMAND_ID, status: 'confirmed' });
    await uc.reconcilePendingTuyaCommands('u1', 'core-1');
    expect((await uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === cloudId)!.tuyaCommand).toEqual(submitted);
    db.close();
  });
});
