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

describe('climateBindingHelpers - device-first classification (CP01-CP03)', () => {
  it('derives Local IR vs authoritative Native Climate automatically across all Cores', () => {
    const irBlaster = dev({
      id: 'd-ir',
      name: 'Tuya bgnl',
      coreId: 'core-1',
      tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
      tuyaMode: 'local',
      tuyaIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      tuyaCanonicalDeviceId: 'd_ef0e0ddcf58e96ef21785fd0',
      tuyaCanonicalCoreId: 'core-1',
    });
    const nativeAc = dev({
      id: 'd-native',
      name: 'Living Room AC',
      coreId: 'core-2',
      category: 'climate',
      protocol: 'zigbee2mqtt',
      capabilities: [
        { id: 'target_temperature', kind: 'property', access: 'read_write', valueType: 'number', deviceClass: 'thermostat' },
      ],
    });

    const irRes = classifyClimateControlDevice(irBlaster, CORES, [irBlaster, nativeAc])!;
    expect(irRes.supported).toBe(true);
    expect(irRes.sourceKind).toBe('ir');
    expect(irRes.coreName).toBe('WSL2 Core');
    expect(irRes.integrationLabel).toBe('Local');

    const nativeRes = classifyClimateControlDevice(nativeAc, CORES, [irBlaster, nativeAc])!;
    expect(nativeRes.supported).toBe(true);
    expect(nativeRes.sourceKind).toBe('native');
    expect(nativeRes.coreName).toBe('Windows Core');
    expect(nativeRes.integrationLabel).toBe('Zigbee');
  });

  it('CP01-CP03: keeps #62 Cloud IR AC Rumah unsupported, rejects category-only climate, and ignores standard Tuya Local switches', () => {
    // Actual #62 runtime IR AC Rumah: category 'switches' (wnykq fallback), empty capabilities, missing irProfile
    const cloudIrByCategory = dev({
      id: 'd-cloud-ir-meta',
      name: 'IR AC Rumah',
      coreId: 'core-1',
      category: 'switches',
      protocol: 'tuya_cloud',
      tuyaMode: 'cloud',
      tuyaCategory: 'wnykq',
      tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
      capabilities: [],
    });
    // Also works via exact native ID correlation even without tuyaCategory
    const cloudIrLegacy = dev({
      id: 'd-cloud-ir-corr',
      name: 'Device 1',
      coreId: 'core-1',
      category: 'switches',
      protocol: 'tuya_cloud',
      tuyaMode: 'cloud',
      tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
      capabilities: [],
    });
    const localBgnlConfigured = dev({
      id: 'd-local-bgnl',
      name: 'Tuya bgnl',
      coreId: 'core-1',
      category: 'switches',
      protocol: 'tuya_local',
      tuyaMode: 'local',
      tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
      tuyaIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      tuyaCanonicalDeviceId: 'd_ef0e0ddcf58e96ef21785fd0',
      tuyaCanonicalCoreId: 'core-1',
    });
    // CP02: category 'climate' without writable climate capabilities is unsupported
    const categoryOnlyClimate = dev({
      id: 'd-cat-only',
      name: 'Read-only Climate',
      coreId: 'core-1',
      category: 'climate',
      protocol: 'zigbee2mqtt',
      capabilities: [{ id: 'temperature', kind: 'property', access: 'read_only', valueType: 'number' }],
    });
    // CP03: standard Tuya Local switch must NOT appear as an IR candidate
    const standardLocalSwitch = dev({
      id: 'd-local-switch',
      name: 'Kitchen Switch',
      coreId: 'core-1',
      category: 'switches',
      protocol: 'tuya_local',
      tuyaMode: 'local',
      tuyaDeviceId: 'a3standardlocal000001',
    });

    const list = buildClimateControlCandidates(
      [cloudIrByCategory, cloudIrLegacy, localBgnlConfigured, categoryOnlyClimate, standardLocalSwitch],
      CORES
    );
    expect(list.map((c) => c.device.id)).toEqual([
      'd-local-bgnl',
      'd-cloud-ir-meta',
      'd-cloud-ir-corr',
      'd-cat-only',
    ]);
    expect(list[0].supported).toBe(true);
    expect(list[1]).toMatchObject({ supported: false, reason: expect.stringContaining('Cloud IR is unsupported') });
    expect(list[2]).toMatchObject({ supported: false, reason: expect.stringContaining('Cloud IR is unsupported') });
    expect(list[3]).toMatchObject({ supported: false, reason: expect.stringContaining('no authoritative native climate control capabilities') });
  });

  it('CP06-CP07: rejects non-climate fans/generic mode and enforces canonical Core ownership on IR blasters', () => {
    const smartFan = dev({
      id: 'd-fan',
      name: 'Standing Fan',
      coreId: 'core-1',
      category: 'climate',
      protocol: 'zigbee2mqtt',
      capabilities: [
        { id: 'fan_speed', kind: 'property', access: 'read_write', valueType: 'integer' },
        { id: 'mode', kind: 'property', access: 'read_write', valueType: 'enum' },
      ],
    });
    const mismatchedIr = dev({
      id: 'd-ir-mismatch',
      name: 'Mismatched IR',
      coreId: 'core-1',
      tuyaMode: 'local',
      tuyaIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      tuyaCanonicalDeviceId: 'd_ef0e0ddcf58e96ef21785fd0',
      tuyaCanonicalCoreId: 'core-2',
    });
    const missingCanonicalCoreIr = dev({
      id: 'd-ir-nocore',
      name: 'Unbound Core IR',
      coreId: 'core-1',
      tuyaMode: 'local',
      tuyaIrProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      tuyaCanonicalDeviceId: 'd_ef0e0ddcf58e96ef21785fd1',
    });

    const list = buildClimateControlCandidates(
      [smartFan, mismatchedIr, missingCanonicalCoreIr],
      CORES
    );
    expect(list.every((c) => !c.supported)).toBe(true);
    expect(list[0]).toMatchObject({
      supported: false,
      reason: expect.stringContaining('no authoritative native climate control capabilities'),
    });
    expect(list[1]).toMatchObject({
      supported: false,
      reason: expect.stringContaining('canonical Core owner mismatch'),
    });
    expect(list[2]).toMatchObject({
      supported: false,
      reason: expect.stringContaining('canonical Core owner mismatch'),
    });
  });
});
