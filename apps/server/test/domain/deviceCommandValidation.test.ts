import { describe, it, expect } from 'vitest';
import {
  requireCommandCore,
  resolveLevelCommand,
  resolvePowerCommand,
  validateLevelPercent,
  validatePowerValue,
} from '../../src/domain/deviceCommandValidation.ts';
import { makeMockCoreClient } from '../helpers/workspaceUseCases.ts';
import type { Device } from '@ruangkit/contracts';

const base: Device = {
  id: 'd1', name: 'Lamp', roomId: 'r1', category: 'lighting', protocol: 'mqtt',
  isOn: false, isFavorite: false, online: true, signalStrength: -50, lastSeen: '2026-01-01T00:00:00Z',
};

describe('server/devices/deviceCommandValidation - value and path boundaries', () => {
  it('rejects non-boolean power values and invalid level types/ranges', async () => {
    expect(validatePowerValue(true)).toBe(true);
    expect(() => validatePowerValue('true')).toThrow(/boolean/);
    expect(() => validatePowerValue(1)).toThrow(/boolean/);
    expect(validateLevelPercent(0)).toBe(0);
    expect(validateLevelPercent('80')).toBe(80);
    for (const bad of [NaN, Infinity, -1, 101, null, undefined, '', true, {}, []]) {
      expect(() => validateLevelPercent(bad)).toThrow(/0\.\.100/);
    }
  });

  it('rejects capability-present commands when the command path is missing', async () => {
    const noPath: Device = {
      ...base,
      capabilities: [
        { id: 'power', access: 'read_write', valueType: 'boolean' },
        { id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100 },
      ],
    };
    expect(() => resolvePowerCommand(noPath)).toThrow(/command path|IEEE binding/);
    expect(() => resolveLevelCommand(noPath, 50)).toThrow(/command path|IEEE binding/);
  });

  it('enforces range, step and enum from the capability or explicit mapping', () => {
    const stepped: Device = {
      ...base,
      commandTopic: 'home/dimmer/set',
      commandMapping: { level: 'brightness', step: 10, min: 0, max: 90 },
    };
    expect(resolveLevelCommand(stepped, 30)).toMatchObject({ topic: 'home/dimmer/set', payload: { brightness: 30 } });
    expect(() => resolveLevelCommand(stepped, 25)).toThrow(/step/);
    expect(() => resolveLevelCommand(stepped, 100)).toThrow(/above 90/);

    const scaled: Device = {
      ...base,
      commandTopic: 'zb/dimmer/set',
      commandMapping: { level: 'brightness', levelScale: 254 },
    };
    expect(resolveLevelCommand(scaled, 50)).toMatchObject({ payload: { brightness: 127 } });

    const enumCap: Device = {
      ...base,
      capabilities: [{ id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100, enum: [0, 50, 100] }],
      commandTopic: 'home/dimmer/set',
      commandMapping: { level: 'brightness' },
    };
    expect(() => resolveLevelCommand(enumCap, 40)).toThrow(/not supported/);
    expect(resolveLevelCommand(enumCap, 50)).toMatchObject({ payload: { brightness: 50 } });
  });

  it('rejects an explicitly bound device commanded via a different Core', async () => {
    const core1 = makeMockCoreClient('core-1');
    const core2 = makeMockCoreClient('core-2');
    const bound: Device = { ...base, coreId: 'core-1', commandTopic: 'home/lamp/set', commandMapping: { power: 'state' } };
    expect(() => requireCommandCore(bound, core1)).not.toThrow();
    expect(() => requireCommandCore(bound, core2)).toThrow(/different Core/);
  });

  it('routes Zigbee endpoint-specific exposes through verified native property/mapping and rejects ambiguity', async () => {
    const zigbee: Device = {
      ...base, id: 'd-zb', protocol: 'zigbee2mqtt', ieeeAddress: '0x1234',
      capabilities: [
        {
          id: 'power', access: 'read_write', valueType: 'boolean', endpoint: 'l1',
          mapping: { property: 'state_l1', onValue: 'ON', offValue: 'OFF' },
        },
        {
          id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100, endpoint: 'l1',
          mapping: { property: 'brightness_l1', conversion: 'percent', deviceMin: 0, deviceMax: 254 },
        },
      ],
    };
    expect(resolvePowerCommand(zigbee)).toMatchObject({
      kind: 'zigbee', target: '0x1234', property: 'state_l1', endpoint: 'l1', onValue: 'ON', offValue: 'OFF',
    });
    expect(resolveLevelCommand(zigbee, 50)).toMatchObject({
      kind: 'zigbee', target: '0x1234', property: 'brightness_l1', endpoint: 'l1', payload: { brightness_l1: 127 },
    });

    const ambiguous: Device = {
      ...zigbee,
      capabilities: [
        { id: 'power', access: 'read_write', valueType: 'boolean', endpoint: 'l1', mapping: { property: 'state_l1' } },
        { id: 'power', access: 'read_write', valueType: 'boolean', endpoint: 'l2', mapping: { property: 'state_l2' } },
      ],
    };
    expect(() => resolvePowerCommand(ambiguous)).toThrow(/Ambiguous multi-endpoint/);

    const unmapped: Device = {
      ...zigbee,
      capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean', endpoint: 'l1' }],
    };
    expect(() => resolvePowerCommand(unmapped)).toThrow(/no verified native property mapping/);
  });

  it('does not invent temperature or enum commands from writable non-power capabilities', async () => {
    const thermostat: Device = {
      ...base,
      capabilities: [{ id: 'temperature', access: 'read_write', valueType: 'number', min: 10, max: 30 }],
      commandTopic: 'home/thermostat/set',
    };
    expect(() => resolvePowerCommand(thermostat)).toThrow(/does not support remote switching/);
    expect(() => resolveLevelCommand(thermostat, 50)).toThrow(/does not support level control/);
  });
});
