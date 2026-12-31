import { describe, it, expect } from 'vitest';
import {
  authoritativeCapabilities,
  deviceRemovalKey,
  deviceSupportsLevel,
  deviceSupportsPower,
  findMatchingRemovedKey,
  isDeviceRemoved,
  normalizeRemovedDeviceKey,
  parseDeviceRemovalKey,
} from '../src/iot.ts';
import type { Device } from '../src/iot.ts';

const base: Device = {
  id: 'dev-1', name: 'Device', roomId: 'room-1', category: 'switches', protocol: 'mqtt',
  isOn: false, isFavorite: false, online: true, signalStrength: -50, lastSeen: '2026-01-01T00:00:00Z',
};

describe('device capability and identity helpers', () => {
  it('does not infer power/level from category, protocol, Tuya ID, or bare topic', () => {
    expect(deviceSupportsPower({ ...base, category: 'switches', protocol: 'zigbee2mqtt', ieeeAddress: '0xabc', commandTopic: 'zb/set' })).toBe(false);
    expect(deviceSupportsLevel({ ...base, category: 'lighting', protocol: 'zigbee2mqtt', commandTopic: 'zb/set', metrics: { brightness: 200 } })).toBe(false);
    expect(deviceSupportsPower({ ...base, tuyaDeviceId: 't1', tuyaCapabilities: [] })).toBe(false);
    expect(deviceSupportsLevel({ ...base, commandTopic: 'topic/set', commandMapping: { power: 'state' } })).toBe(false);
    expect(deviceSupportsPower({ ...base, commandTopic: 'topic/set' })).toBe(false);
  });

  it('authorizes only writable Core-catalog power/brightness properties', () => {
    expect(deviceSupportsPower({ ...base, capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean' }] })).toBe(true);
    expect(deviceSupportsLevel({ ...base, capabilities: [{ id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100 }] })).toBe(true);
    expect(deviceSupportsPower({ ...base, capabilities: [{ id: 'temperature', access: 'read_write', valueType: 'number' }] })).toBe(false);
    expect(deviceSupportsLevel({ ...base, capabilities: [{ id: 'brightness', access: 'read_only', valueType: 'number' }] })).toBe(false);
    expect(deviceSupportsPower({ ...base, capabilities: [{ id: 'power', kind: 'action', access: 'read_write', valueType: 'boolean' }] })).toBe(false);
  });

  it('treats explicit empty capabilities as no advertised capability despite stale legacy arrays', () => {
    const stale = [{ id: 'power', access: 'read_write', valueType: 'boolean' }];
    const device: Device = { ...base, capabilities: [], tuyaCapabilities: stale };
    expect(authoritativeCapabilities(device)).toEqual([]);
    expect(deviceSupportsPower(device)).toBe(false);
    expect(deviceSupportsLevel(device)).toBe(false);
  });

  it('separates legacy MQTT power and level through explicit command-specific mapping', () => {
    const powerOnly = { ...base, commandTopic: 'home/plug/set', commandMapping: { power: 'state' } };
    expect(deviceSupportsPower(powerOnly)).toBe(true);
    expect(deviceSupportsLevel(powerOnly)).toBe(false);
    const levelOnly = { ...base, commandTopic: 'home/dimmer/set', commandMapping: { level: 'brightness' } };
    expect(deviceSupportsPower(levelOnly)).toBe(false);
    expect(deviceSupportsLevel(levelOnly)).toBe(true);
    expect(deviceSupportsLevel({ ...base, commandTopic: 'home/plug/set', commandKey: 'relay' })).toBe(false);
    expect(deviceSupportsPower({ ...base, commandTopic: 'home/plug/set', commandKey: 'relay' })).toBe(true);
  });

  it('creates parseable, collision-free scoped removal keys', () => {
    const key = deviceRemovalKey({ coreId: 'c1', protocol: 'zigbee2mqtt', ieeeAddress: '0xabc' });
    expect(parseDeviceRemovalKey(key)).toEqual({ coreId: 'c1', protocol: 'zigbee2mqtt', mode: '', nativeId: '0xabc' });
    expect(deviceRemovalKey({ coreId: 'c2', protocol: 'zigbee2mqtt', ieeeAddress: '0xabc' })).not.toBe(key);
    expect(deviceRemovalKey({ coreId: 'c1', protocol: 'tuya_local', tuyaMode: 'local', tuyaDeviceId: '0xabc' })).not.toBe(key);
    expect(deviceRemovalKey({ coreId: 'c1', protocol: 'mqtt', mqttTopic: 'a\u001fb' })).not.toBe(
      deviceRemovalKey({ coreId: 'c1', protocol: 'mqtt', mqttTopic: 'a' })
    );
    expect(parseDeviceRemovalKey('legacy-unseparated-key')).toBeNull();
  });

  it('normalizes legacy separator and colon tombstones consistently for rediscovery guards', () => {
    const canonical = deviceRemovalKey({ coreId: 'c1', protocol: 'tuya_local', tuyaMode: 'local', tuyaDeviceId: 'native-1' });
    const legacyUnit = ['c1', 'tuya_local', 'local', 'native-1'].join('\u001f');
    const legacyColon = 'c1:tuya_local:native-1';
    expect(normalizeRemovedDeviceKey(legacyUnit)).toBe(canonical);
    expect(normalizeRemovedDeviceKey(legacyColon)).not.toBe(canonical); // colon omitted mode; matched mode-agnostically
    expect(findMatchingRemovedKey([legacyUnit], canonical)).toBe(legacyUnit);
    expect(findMatchingRemovedKey([legacyColon], canonical)).toBe(legacyColon);
    expect(isDeviceRemoved([legacyColon], canonical)).toBe(true);
    expect(isDeviceRemoved(['c2:tuya_local:native-1'], canonical)).toBe(false);
  });
});
