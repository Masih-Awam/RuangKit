// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import type { Device } from '@ruangkit/contracts';
import {
  formatRawTelemetry,
  getDeviceConnectivity,
  isIrRemoteDevice,
  matchesConnectivityFilter,
} from '../../../src/features/devices/deviceCardHelpers.ts';

function makeDevice(overrides: Partial<Device> = {}): Device {
  return {
    id: 'dev-1',
    name: 'Test Device',
    roomId: 'room-1',
    category: 'switches',
    protocol: 'tuya_local',
    isOn: false,
    isFavorite: false,
    online: true,
    lastSeen: '2027-01-01T20:00:00.000Z',
    ...overrides,
  };
}

describe('deviceCardHelpers connectivity & telemetry', () => {
  it('classifies live Online, Offline, Unknown, and Cloud Cached states truthfully', () => {
    expect(getDeviceConnectivity(makeDevice({ online: true, isOn: false })).kind).toBe('online');
    expect(getDeviceConnectivity(makeDevice({ online: false, isOn: true })).kind).toBe('offline');
    expect(getDeviceConnectivity(makeDevice({ online: false, lastSeen: '' })).kind).toBe('unknown');

    expect(
      getDeviceConnectivity(
        makeDevice({ protocol: 'tuya_cloud', tuyaDeviceId: 't-1', tuyaMode: 'cloud', online: true })
      )
    ).toMatchObject({ kind: 'cached_online', label: 'Cached: Online', isCached: true });

    expect(
      getDeviceConnectivity(
        makeDevice({ protocol: 'tuya_cloud', tuyaDeviceId: 't-2', tuyaMode: 'cloud', online: false })
      )
    ).toMatchObject({ kind: 'cached_offline', label: 'Cached: Offline', isCached: true });

    expect(
      getDeviceConnectivity(
        makeDevice({ protocol: 'tuya_cloud', tuyaDeviceId: 't-3', tuyaMode: 'cloud', online: false, lastSeen: '' })
      )
    ).toMatchObject({ kind: 'unknown', label: 'Unknown', isCached: true });

    // F05: Cloud online=true without lastSeen must NOT claim Cached: Online
    expect(
      getDeviceConnectivity(
        makeDevice({ protocol: 'tuya_cloud', tuyaDeviceId: 't-4', tuyaMode: 'cloud', online: true, lastSeen: '' })
      )
    ).toMatchObject({ kind: 'unknown', label: 'Unknown', isCached: true });
  });

  it('keeps IR Ready state separate from connectivity and aligns status filters', () => {
    const ir = makeDevice({
      protocol: 'tuya_local',
      tuyaMode: 'local',
      tuyaIrProfile: 'wifi_system_dp201_202_v1',
      online: true,
      isOn: false,
    });
    expect(getDeviceConnectivity(ir).label).toBe('Online');
    expect(isIrRemoteDevice(ir)).toBe(true);
    expect(formatRawTelemetry(makeDevice({ metrics: { co2: 500, watt: 0 }, wattage: 0 }))).toBe(
      'co2: 500 · watt: 0'
    );

    const unknown = makeDevice({ protocol: 'mqtt', online: false, lastSeen: '' });
    const cached = makeDevice({ protocol: 'tuya_cloud', tuyaDeviceId: 't-c', tuyaMode: 'cloud', online: true });

    expect(matchesConnectivityFilter(ir, 'online')).toBe(true);
    expect(matchesConnectivityFilter(cached, 'online')).toBe(false);
    expect(matchesConnectivityFilter(cached, 'cached_online')).toBe(true);
    expect(matchesConnectivityFilter(cached, 'cached')).toBe(true);
    expect(matchesConnectivityFilter(ir, 'cached')).toBe(false);
    expect(matchesConnectivityFilter(unknown, 'unknown')).toBe(true);
    expect(matchesConnectivityFilter(unknown, 'offline')).toBe(false);
  });
});
