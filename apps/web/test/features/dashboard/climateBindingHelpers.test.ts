import { describe, expect, it } from 'vitest';
import { TUYA_IR_PROFILE_WIFI_SYSTEM, type CoreNode, type Device } from '@ruangkit/contracts';
import {
  buildClimateControlCandidates,
  classifyClimateControlDevice,
} from '../../../src/features/dashboard/climateBindingHelpers.ts';
import { createMockCoreNode } from '../../fixtures/mockAppState.ts';

const CORES: CoreNode[] = [
  createMockCoreNode({ id: 'core-1', name: 'WSL2 Core', coreKey: 'c1' }),
  createMockCoreNode({ id: 'core-2', name: 'Windows Core', coreKey: 'c2' }),
];

function dev(overrides: Partial<Device>): Device {
  return {
    id: 'd-1',
    name: 'Device',
    roomId: 'room-1',
    category: 'switches',
    protocol: 'tuya_local',
    isOn: false,
    isFavorite: false,
    online: true,
    wattage: 0,
    lastSeen: '2027-01-02T00:00:00Z',
    ...overrides,
  };
}

describe('climateBindingHelpers - device-first classification', () => {
  it('derives Local IR vs Native Climate automatically across all Cores', () => {
    const irBlaster = dev({
      id: 'd-ir',
      name: 'Tuya bgnl',
      coreId: 'core-1',
      tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
      tuyaMode: 'local',
      tuyaIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      tuyaCanonicalDeviceId: 'd_ef0e0ddcf58e96ef21785fd0',
    });
    const nativeAc = dev({
      id: 'd-native',
      name: 'Living Room AC',
      coreId: 'core-2',
      category: 'climate',
      protocol: 'zigbee2mqtt',
    });

    const irRes = classifyClimateControlDevice(irBlaster, CORES)!;
    expect(irRes.supported).toBe(true);
    expect(irRes.sourceKind).toBe('ir');
    expect(irRes.coreName).toBe('WSL2 Core');
    expect(irRes.integrationLabel).toBe('Local');

    const nativeRes = classifyClimateControlDevice(nativeAc, CORES)!;
    expect(nativeRes.supported).toBe(true);
    expect(nativeRes.sourceKind).toBe('native');
    expect(nativeRes.coreName).toBe('Windows Core');
    expect(nativeRes.integrationLabel).toBe('Zigbee');
  });

  it('surfaces relevant unsupported devices with explicit reasons instead of hiding them', () => {
    const cloudIr = dev({
      id: 'd-cloud-ir',
      name: 'IR AC Rumah',
      coreId: 'core-1',
      category: 'climate',
      protocol: 'tuya_cloud',
      tuyaMode: 'cloud',
      capabilities: [],
    });
    const unconfiguredLocal = dev({
      id: 'd-local-no-ir',
      name: 'Tuya bgnl',
      coreId: 'core-1',
      category: 'switches',
      protocol: 'tuya_local',
      tuyaMode: 'local',
    });
    const plainPlug = dev({
      id: 'd-plug',
      name: 'Hall Plug',
      coreId: 'core-1',
      category: 'switches',
      protocol: 'zigbee2mqtt',
    });

    const list = buildClimateControlCandidates([cloudIr, unconfiguredLocal, plainPlug], CORES);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      supported: false,
      reason: expect.stringContaining('Cloud IR is unsupported'),
    });
    expect(list[1]).toMatchObject({
      supported: false,
      reason: expect.stringContaining('No verified Local IR profile assigned'),
    });
  });
});
