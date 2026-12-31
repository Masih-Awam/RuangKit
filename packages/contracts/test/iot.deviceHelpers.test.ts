import { describe, it, expect } from 'vitest';
import { deviceSupportsPower, deviceSupportsLevel, deviceRemovalKey } from '../src/iot.ts';

describe('device capability and removal helpers', () => {
  it('does not infer power/level from category, protocol, or Tuya ID', () => {
    expect(deviceSupportsPower({ category: 'switches', protocol: 'zigbee2mqtt' } as any)).toBe(false);
    expect(deviceSupportsLevel({ category: 'lighting', protocol: 'mqtt' } as any)).toBe(false);
    expect(deviceSupportsPower({ tuyaDeviceId: 't1', tuyaCapabilities: [] } as any)).toBe(false);
  });

  it('supports explicit writable capabilities and command topics', () => {
    expect(deviceSupportsPower({ capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean' }] } as any)).toBe(true);
    expect(deviceSupportsLevel({ commandTopic: 'topic/set' } as any)).toBe(true);
    expect(deviceSupportsLevel({ capabilities: [{ id: 'brightness', access: 'read_only', valueType: 'number' }] } as any)).toBe(false);
  });

  it('creates stable scoped removal keys', () => {
    const key = deviceRemovalKey({ coreId: 'c1', protocol: 'zigbee2mqtt', ieeeAddress: '0xabc' });
    expect(key).toContain('c1');
    expect(key).toContain('0xabc');
    expect(deviceRemovalKey({ coreId: 'c2', protocol: 'zigbee2mqtt', ieeeAddress: '0xabc' })).not.toBe(key);
  });
});
