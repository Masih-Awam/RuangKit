import { describe, expect, it } from 'vitest';
import { createMockAppState, createMockCoreNode } from '../../fixtures/mockAppState.ts';
import {
  getCorePrerequisite,
  isValidIPv4,
  tuyaCloudGuard,
} from '../../../src/features/devices/provisionModalHelpers.ts';

describe('provisionModalHelpers', () => {
  it('derives direct HTTP, Cloud MQTT and offline prerequisites without requiring Broker for direct Core', () => {
    const direct = createMockCoreNode();
    const state = createMockAppState({
      cloudMqtt: { ...createMockAppState().cloudMqtt, status: 'disconnected', connectedCoreKeys: [] },
    });
    expect(getCorePrerequisite(direct, state)).toBeNull();
    expect(getCorePrerequisite({ ...direct, status: 'disconnected' }, state)).toMatchObject({
      message: expect.stringContaining('is disconnected'),
    });
    expect(
      getCorePrerequisite(
        { ...direct, transportMode: 'cloud-mqtt', urlSet: false, tokenSet: false },
        state
      )
    ).toMatchObject({
      message: expect.stringContaining('uses Cloud MQTT'),
      showBroker: true,
    });
    expect(
      getCorePrerequisite({ ...direct, urlSet: false, tokenSet: false, coreKey: undefined }, state)
    ).toMatchObject({ message: expect.stringContaining('no direct connection') });
  });

  it('validates IPv4 and cloud guard states', () => {
    expect(isValidIPv4('192.168.1.50')).toBe(true);
    expect(isValidIPv4('999.1.1.1')).toBe(false);
    expect(isValidIPv4('not-an-ip')).toBe(false);
    expect(tuyaCloudGuard(undefined)).toEqual({ blocked: false, reason: '' });
    expect(
      tuyaCloudGuard({
        manualOnly: true,
        localEstimate: true,
        note: 'test',
        budget: { dailyLimit: 10, used: 10, remaining: 0, exhausted: true },
      })
    ).toMatchObject({ blocked: true, reason: 'Daily budget exhausted' });
    expect(
      tuyaCloudGuard({
        manualOnly: true,
        localEstimate: true,
        note: 'test',
        exhaustedCode: 'EXPIRED',
        retryAfterUntil: new Date(Date.now() + 60_000).toISOString(),
      })
    ).toMatchObject({ blocked: true, reason: expect.stringContaining('EXPIRED') });
  });
});
