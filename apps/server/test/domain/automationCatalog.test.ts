import { describe, expect, it } from 'vitest';
import {
  findAutomationFunction,
  findAutomationSource,
  isValidTimeZone,
  listAutomationFunctions,
  listAutomationSources,
  observeAutomationSource,
  validateAutomationAction,
  validateFunctionValue,
  validateSchedule,
  validateTrigger,
} from '../../src/domain/automationCatalog.ts';
import { fullAutomationState } from '../fixtures/automationFixtures.ts';

describe('domain/automationCatalog - verified descriptors and validation', () => {
  it('exposes readable device metrics and MCU pins with actual types and units', async () => {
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

  it('keeps distinct endpoints for the same capability ID and excludes read-only / IR action capabilities', async () => {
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

  it('rejects missing or mismatched sources without retargeting to another Core', async () => {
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

  it('reads endpoint-specific observed properties without aggregate fallback or raw metric shortcuts', async () => {
    const state = fullAutomationState();
    const gang1 = findAutomationSource(state, 'device', 'dev-dual', 'power', '1');
    const gang2 = findAutomationSource(state, 'device', 'dev-dual', 'power', '2');
    expect(gang1?.observedKey).toBe('switch_1');
    expect(gang2?.observedKey).toBe('switch_2');
    expect(observeAutomationSource(state, gang1!)).toBe(false);
    expect(observeAutomationSource(state, gang2!)).toBe(true);
    // Omitting endpoint on a multi-endpoint source is ambiguous and must be rejected.
    expect(findAutomationSource(state, 'device', 'dev-dual', 'power')).toBeUndefined();
    expect(() => validateTrigger(state, {
      type: 'device', sourceId: 'dev-dual', sourceLabel: 'Dual Relay',
      property: 'power', operator: 'is', threshold: true,
    })).toThrow(/source or property/);

    // Raw metrics that are not verified catalog properties never become sources.
    const withRawMetric = { ...state, devices: state.devices.map((d) => d.id === 'dev-dual'
      ? { ...d, metrics: { ...d.metrics, undeclared_metric: 5 } } : d) };
    expect(findAutomationSource(withRawMetric, 'device', 'dev-dual', 'undeclared_metric')).toBeUndefined();
    // Offline devices yield unknown, never a cached/fake baseline.
    const offline = { ...state, devices: state.devices.map((d) => d.id === 'dev-dual' ? { ...d, online: false } : d) };
    expect(observeAutomationSource(offline, findAutomationSource(offline, 'device', 'dev-dual', 'power', '1')!)).toBeUndefined();

    // Native ON/OFF and custom verified mapping labels normalize to boolean; unknown strings stay unknown.
    const nativeState = {
      ...state,
      devices: state.devices.map((d) => d.id === 'dev-dual' ? {
        ...d,
        metrics: { ...d.metrics, switch_1: 'ON', switch_2: 'CLOSED' },
        capabilities: d.capabilities?.map((c) => c.endpoint === '2'
          ? { ...c, mapping: { property: 'switch_2', onValue: 'OPEN', offValue: 'CLOSED' } }
          : c),
      } : d),
    };
    expect(observeAutomationSource(nativeState, findAutomationSource(nativeState, 'device', 'dev-dual', 'power', '1')!)).toBe(true);
    expect(observeAutomationSource(nativeState, findAutomationSource(nativeState, 'device', 'dev-dual', 'power', '2')!)).toBe(false);
    const unknownNative = {
      ...nativeState,
      devices: nativeState.devices.map((d) => d.id === 'dev-dual' ? { ...d, metrics: { ...d.metrics, switch_1: 'FAULT' } } : d),
    };
    expect(observeAutomationSource(unknownNative, findAutomationSource(unknownNative, 'device', 'dev-dual', 'power', '1')!)).toBeUndefined();
  });

  it('rejects same-native-property multi-endpoint collisions and hides unsupported/structured functions', async () => {
    const state = fullAutomationState();
    const collisionDevice = {
      ...state.devices.find((d) => d.id === 'dev-zb-dual')!,
      capabilities: [
        { id: 'power', endpoint: 'l1', access: 'read_write', valueType: 'boolean', mapping: { property: 'state' } },
        { id: 'power', endpoint: 'l2', access: 'read_write', valueType: 'boolean', mapping: { property: 'state' } },
        { id: 'color', endpoint: 'l1', access: 'read_write', valueType: 'object', fields: ['hue', 'saturation'] },
        { id: 'custom', endpoint: 'l1', access: 'write_only', valueType: 'string' },
      ],
    };
    const collisionState = {
      ...state,
      devices: state.devices.map((d) => d.id === 'dev-zb-dual' ? collisionDevice : d),
    };
    expect(findAutomationFunction(collisionState, 'device', 'dev-zb-dual', 'power', 'l1')?.route).toBeUndefined();
    expect(findAutomationFunction(collisionState, 'device', 'dev-zb-dual', 'power', 'l2')?.route).toBeUndefined();
    expect(() => validateAutomationAction(collisionState, {
      type: 'device', targetId: 'dev-zb-dual', targetLabel: 'Zigbee Dual',
      capabilityId: 'power', endpoint: 'l1', value: true,
    })).toThrow(/not supported/);
    const eligible = listAutomationFunctions(collisionState).filter((f) => f.targetId === 'dev-zb-dual');
    expect(eligible.every((f) => f.valueType === 'boolean' || f.valueType === 'number' || f.valueType === 'enum')).toBe(true);
    expect(eligible.some((f) => f.capabilityId === 'color' || f.capabilityId === 'custom')).toBe(false);
    // Strict enum scalar equality preserves numeric/boolean choices (no stringification collisions).
    expect(validateFunctionValue(
      { ...findAutomationFunction(state, 'device', 'dev-dual', 'mode', '1')!, valueType: 'enum', enumValues: [1, 2, true, false] },
      2
    )).toBe(2);
    expect(() => validateFunctionValue(
      { ...findAutomationFunction(state, 'device', 'dev-dual', 'mode', '1')!, valueType: 'enum', enumValues: [1, 2, true, false] },
      '2'
    )).toThrow(/unsupported value/i);
  });
});
