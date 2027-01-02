import { describe, expect, it, vi } from 'vitest';
import { TUYA_IR_PROFILE_WIFI_SYSTEM, type Device } from '@ruangkit/contracts';
import {
  applyEditCommandResult,
  getTuyaLocalIrEditAvailability,
  submitDeviceEdit,
} from '../../../src/features/devices/deviceEditHelpers.ts';

function tuyaLocalDevice(overrides: Partial<Device> = {}): Device {
  return {
    id: 'core-1-tuya-local-bgnl',
    name: '10.10.1.88',
    roomId: 'room-1',
    category: 'switches',
    protocol: 'tuya_local',
    isOn: false,
    isFavorite: true,
    online: true,
    wattage: 0,
    lastSeen: '2027-01-01T00:00:00Z',
    tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
    tuyaMode: 'local',
    tuyaLocalIp: '10.10.1.88',
    tuyaLocalVersion: '3.3',
    tuyaLocalKeySet: true,
    tuyaLocalDpIndex: 2,
    tuyaDpCode: 'switch_1',
    coreId: 'core-1',
    ...overrides,
  };
}

describe('deviceEditHelpers', () => {
  it('enforces online, identity, and non-clearing constraints for Tuya Local IR profile', () => {
    expect(getTuyaLocalIrEditAvailability(tuyaLocalDevice()).canConfigureIrProfile).toBe(true);
    expect(getTuyaLocalIrEditAvailability(tuyaLocalDevice({ online: false })).canConfigureIrProfile).toBe(false);
    expect(
      getTuyaLocalIrEditAvailability(tuyaLocalDevice({ tuyaIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM }))
        .canConfigureIrProfile
    ).toBe(false);
    expect(getTuyaLocalIrEditAvailability(tuyaLocalDevice({ tuyaLocalIp: undefined })).canConfigureIrProfile).toBe(false);
  });

  it('preserves DP config, category, and omits localKey when submitting IR profile update', () => {
    const onEditDevice = vi.fn(() => '00-upd');
    const onConnectTuyaLocal = vi.fn((_payload: unknown) => '00-conn');
    const outcome = submitDeviceEdit({
      device: tuyaLocalDevice(),
      editName: 'Tuya bgnl',
      editRoomId: 'room-1',
      editIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      prevSeq: 10,
      onEditDevice,
      onConnectTuyaLocal,
    });
    expect(onEditDevice).toHaveBeenCalledWith('core-1-tuya-local-bgnl', 'Tuya bgnl', 'room-1');
    expect(onConnectTuyaLocal).toHaveBeenCalledWith({
      coreId: 'core-1',
      deviceId: 'a36d8e212f67a0ea2dbgnl',
      ip: '10.10.1.88',
      version: '3.3',
      name: 'Tuya bgnl',
      roomId: 'room-1',
      category: 'switches',
      dpIndex: 2,
      dpCode: 'switch_1',
      irProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
    });
    expect(onConnectTuyaLocal.mock.calls[0]?.[0]).not.toHaveProperty('localKey');
    expect(outcome.pending?.timeoutMs).toBe(30_000);
  });

  it('tracks dual correlated command results and reports partial success clearly', () => {
    const initial = {
      prevSeq: 5,
      timeoutMs: 30_000,
      update: { traceparent: '00-upd', done: false },
      connect: { traceparent: '00-conn', done: false },
    };
    const step1 = applyEditCommandResult(initial, {
      seq: 6,
      action: 'device:update',
      traceparent: '00-upd',
      ok: true,
    });
    expect(step1.matched).toBe(true);
    expect(step1.allDone).toBe(false);

    const step2 = applyEditCommandResult(step1.nextPending, {
      seq: 7,
      action: 'tuya:local:connect',
      traceparent: '00-conn',
      ok: false,
      problem: { detail: 'Tuya LAN handshake timed out' },
    });
    expect(step2.allDone).toBe(true);
    expect(step2.allOk).toBe(false);
    expect(step2.errorMessage).toContain('Name/room saved, but Tuya Local IR profile update failed');
    expect(step2.errorMessage).toContain('Tuya LAN handshake timed out');
  });

  it('IR12: keeps modal open and preserves failed IR intent when metadata starts but IR connect fails to start', () => {
    const onEditDevice = vi.fn(() => '00-upd');
    const onConnectTuyaLocal = vi.fn(() => undefined);
    const outcome = submitDeviceEdit({
      device: tuyaLocalDevice(),
      editName: 'Renamed Tuya',
      editRoomId: 'room-2',
      editIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      prevSeq: 10,
      onEditDevice,
      onConnectTuyaLocal,
    });
    expect(outcome.pending?.update).toEqual({ traceparent: '00-upd', done: false });
    expect(outcome.pending?.connect).toMatchObject({ done: true, ok: false });

    const ack = applyEditCommandResult(outcome.pending!, {
      seq: 11,
      action: 'device:update',
      traceparent: '00-upd',
      ok: true,
    });
    expect(ack.allDone).toBe(true);
    expect(ack.allOk).toBe(false);
    expect(ack.errorMessage).toContain('Name/room saved, but Tuya Local IR profile update failed');
  });
});
