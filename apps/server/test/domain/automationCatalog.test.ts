import { describe, expect, it } from 'vitest';
import {
  findAutomationFunction,
  findAutomationSource,
  isValidTimeZone,
  listAutomationFunctions,
  listAutomationSources,
  observeAutomationSource,
  validateFunctionValue,
  validateSchedule,
  validateTrigger,
} from '../../src/domain/automationCatalog.ts';
import { fullAutomationState } from '../fixtures/automationFixtures.ts';

describe('domain/automationCatalog - verified descriptors and validation', () => {
  it('exposes readable device metrics and MCU pins with actual types and units', () => {
    const state = fullAutomationState();
    const sources = listAutomationSources(state);
    const temp = sources.find((s) => s.targetId === 'mcu-esp' && s.property === 'V1');
    expect(temp).toMatchObject({ targetType: 'virtualPin', propertyLabel: 'Temperature', valueType: 'number', unit: '°C' });
    expect(observeAutomationSource(state, temp!)).toBe(24.5);

    const water = sources.find((s) => s.targetId === 'mcu-esp' && s.property === 'V0');
    expect(water).toMatchObject({ valueType: 'number', unit: '%' });
    const sensor = sources.find((s) => s.targetId === 'dev-dual' && s.property === 'temperature');
    expect(sensor).toMatchObject({ targetType: 'device', valueType: 'number', unit: '°C' });
    expect(observeAutomationSource(state, sensor!)).toBe(29.5);
    // Write-only MCU pins are not readable sources.
    expect(sources.some((s) => s.targetId === 'mcu-esp' && s.property === 'D1')).toBe(false);
  });

  it('keeps distinct endpoints for the same capability ID and excludes read-only / IR action capabilities', () => {
    const state = fullAutomationState();
    const functions = listAutomationFunctions(state);
    const gangs = functions.filter((f) => f.targetId === 'dev-dual' && f.capabilityId === 'power');
    expect(gangs.map((g) => g.endpoint)).toEqual(['1', '2']);
    expect(gangs.map((g) => g.functionLabel)).toEqual(['Gang 1 Power', 'Gang 2 Power']);
    expect(gangs.every((g) => g.route === 'core' && g.valueType === 'boolean')).toBe(true);
    expect(functions.some((f) => f.capabilityId === 'temperature' && f.targetId === 'dev-dual')).toBe(false);
    expect(functions.some((f) => f.capabilityId.startsWith('ir_'))).toBe(false);
    expect(functions.find((f) => f.targetId === 'mcu-esp' && f.capabilityId === 'D1'))
      .toMatchObject({ route: 'mcu-pin', valueType: 'boolean' });
  });

  it('validates typed values against capability enum, range, step and verified route', () => {
    const state = fullAutomationState();
    const mode = findAutomationFunction(state, 'device', 'dev-dual', 'mode', '1')!;
    expect(validateFunctionValue(mode, 'cool')).toBe('cool');
    expect(() => validateFunctionValue(mode, 'turbo')).toThrow(/unsupported value/i);
    expect(() => validateFunctionValue(mode, true)).toThrow(/unsupported value/i);

    const brightness = findAutomationFunction(state, 'device', 'dev-dual', 'brightness', '1')!;
    expect(validateFunctionValue(brightness, 30)).toBe(30);
    expect(() => validateFunctionValue(brightness, 25)).toThrow(/step/i);
    expect(() => validateFunctionValue(brightness, 110)).toThrow(/above/i);
    expect(() => validateFunctionValue(brightness, Number.NaN)).toThrow(/finite/i);

    const readOnly = { ...mode, capabilityId: 'temperature', route: undefined, unsupportedReason: 'Read only.' };
    expect(() => validateFunctionValue(readOnly, 'cool')).toThrow(/Read only/);
  });

  it('rejects missing or mismatched sources without retargeting to another Core', () => {
    const state = fullAutomationState();
    expect(findAutomationSource(state, 'virtualPin', 'other-mcu', 'V1')).toBeUndefined();
    expect(() => validateTrigger(state, {
      type: 'virtualPin', sourceId: 'other-mcu', sourceLabel: 'Other', pin: 'V1', operator: '>', threshold: 10,
    })).toThrow(/source or property/);
    expect(() => validateTrigger(state, {
      type: 'virtualPin', sourceId: 'mcu-esp', sourceLabel: 'ESP', property: 'V1', operator: '>', threshold: 'NaN',
    })).toThrow(/finite threshold/);
    expect(() => validateTrigger(state, {
      type: 'virtualPin', sourceId: 'mcu-esp', sourceLabel: 'ESP', property: 'D1', operator: 'is', threshold: true,
    })).toThrow(/source or property/);
    expect(validateTrigger(state, {
      type: 'virtualPin', sourceId: 'mcu-esp', sourceLabel: 'ESP', property: 'V1', pin: 'V1', operator: '>', threshold: 20,
    })).toMatchObject({ type: 'virtualPin', sourceId: 'mcu-esp', pin: 'V1', threshold: 20 });
  });

  it('validates explicit IANA timezone, HH:mm and weekdays', () => {
    expect(isValidTimeZone('Asia/Jakarta')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(validateSchedule({ time: '18:00', days: [1, 3, 5], timeZone: 'Asia/Jakarta' }))
      .toEqual({ time: '18:00', days: [1, 3, 5], timeZone: 'Asia/Jakarta' });
    expect(() => validateSchedule({ time: '25:00', days: [1], timeZone: 'Asia/Jakarta' })).toThrow(/local time/);
    expect(() => validateSchedule({ time: '18:00', days: [], timeZone: 'Asia/Jakarta' })).toThrow(/at least one day/);
  });
});
