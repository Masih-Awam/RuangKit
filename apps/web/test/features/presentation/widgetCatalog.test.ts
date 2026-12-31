import { describe, expect, it } from 'vitest';
import { createMockAppState } from '../../fixtures/mockAppState.ts';
import {
  formatPinCapability,
  getCompatibleWidgetSources,
  isPinCompatibleWithWidgetType,
  matchesCatalogSearch,
  parseRangeOverrides,
} from '../../../src/features/presentation/widgetCatalog.ts';

describe('widgetCatalog', () => {
  it('filters compatible sources by direction and dataType without offering read-only pins as controls', () => {
    const state = createMockAppState();
    const toggles = getCompatibleWidgetSources(state, 'toggle');
    expect(toggles.map((s) => `${s.mcuId}:${s.pin}`)).toEqual(['mcu-1:V0']);

    const sliders = getCompatibleWidgetSources(state, 'slider');
    expect(sliders.map((s) => `${s.mcuId}:${s.pin}`)).toEqual(['mcu-1:V1']);

    const buttons = getCompatibleWidgetSources(state, 'button');
    expect(buttons.map((s) => `${s.mcuId}:${s.pin}`)).toEqual(['mcu-1:V0', 'mcu-1:V1']);

    const gauges = getCompatibleWidgetSources(state, 'gauge');
    expect(gauges.map((s) => `${s.mcuId}:${s.pin}`)).toEqual(['mcu-1:V1', 'mcu-1:V2']);

    const values = getCompatibleWidgetSources(state, 'value');
    expect(values).toHaveLength(3);

    const readOnlyTemp = state.microcontrollers[0].pins[2];
    expect(isPinCompatibleWithWidgetType(readOnlyTemp, 'toggle')).toBe(false);
    expect(isPinCompatibleWithWidgetType(readOnlyTemp, 'slider')).toBe(false);
    expect(isPinCompatibleWithWidgetType(readOnlyTemp, 'button')).toBe(false);
    expect(isPinCompatibleWithWidgetType(readOnlyTemp, 'gauge')).toBe(true);
    expect(isPinCompatibleWithWidgetType(readOnlyTemp, 'value')).toBe(true);
  });

  it('formats human-readable capability labels and matches catalog search queries', () => {
    const state = createMockAppState();
    expect(formatPinCapability(state.microcontrollers[0].pins[0])).toBe('Writable · On/Off');
    expect(formatPinCapability(state.microcontrollers[0].pins[1])).toBe('Read & write · Number');
    expect(formatPinCapability(state.microcontrollers[0].pins[2])).toBe('Read-only · Number');

    expect(matchesCatalogSearch('', 'Toggle')).toBe(true);
    expect(matchesCatalogSearch('dimmer', 'Range Slider', 'Adjust dimmer level')).toBe(true);
    expect(matchesCatalogSearch('solar', 'Range Slider', 'Adjust dimmer level')).toBe(false);
  });

  it('validates optional min/max range overrides', () => {
    expect(parseRangeOverrides('', '')).toEqual({ ok: true, min: undefined, max: undefined });
    expect(parseRangeOverrides('10', '90')).toEqual({ ok: true, min: 10, max: 90 });
    expect(parseRangeOverrides('50', '10').ok).toBe(false);
    expect(parseRangeOverrides('abc', '10').ok).toBe(false);
    expect(parseRangeOverrides('0', 'NaN').ok).toBe(false);
  });
});
