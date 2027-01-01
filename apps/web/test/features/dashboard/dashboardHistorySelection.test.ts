import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { deriveHistorySelectionFromVisibleCards } from '../../../src/features/dashboard/dashboardHistorySelection.ts';
import { useDashboardLayout } from '../../../src/features/dashboard/useDashboardLayout.ts';
import type { AppState } from '@ruangkit/contracts';

describe('dashboardHistorySelection & saveEditAndSync', () => {
  it('derives readable numeric sources only from committed visibleCards', () => {
    const state = {
      devices: [
        { id: 'd-meter', name: 'Meter', roomId: 'r1', category: 'meters', protocol: 'mqtt', isOn: true, isFavorite: false, online: true, wattage: 150, lastSeen: '', metrics: { volt: 230 } },
        { id: 'd-air', name: 'Air', roomId: 'r1', category: 'sensors', protocol: 'zigbee2mqtt', isOn: true, isFavorite: false, online: true, lastSeen: '', metrics: { temperature: 24, humidity: 55, co2: 600 } },
      ],
      microcontrollers: [
        {
          id: 'mcu-1',
          name: 'MCU',
          boardModel: 'ESP32-S3',
          roomId: 'r1',
          firmware: '1',
          ipAddress: '10.0.0.1',
          macAddress: 'AA',
          authToken: 't',
          online: true,
          rssi: -50,
          uptime: '1h',
          freeHeapKb: 100,
          mapX: 0,
          mapY: 0,
          pins: [
            { pin: 'V1', label: 'Temp', dataType: 'float', direction: 'input', value: 25, lastUpdated: '' },
            { pin: 'V2', label: 'Switch', dataType: 'boolean', direction: 'output', value: false, lastUpdated: '' },
          ],
        },
      ],
      widgets: [
        { id: 'w-gauge', title: 'Temp', type: 'gauge', mcuId: 'mcu-1', virtualPin: 'V1', roomId: 'all', accent: 'blue' },
        { id: 'w-toggle', title: 'Switch', type: 'toggle', mcuId: 'mcu-1', virtualPin: 'V2', roomId: 'all', accent: 'blue' },
      ],
      thermostat: { isOn: false, targetTemp: 24, currentTemp: 24, mode: 'Cooling', mcuId: '', virtualPin: '' },
    } as unknown as AppState;

    const selected = deriveHistorySelectionFromVisibleCards(
      ['power_load', 'indoor_climate', 'widget:w-gauge', 'widget:w-toggle', 'hero'],
      state
    );
    expect(selected).toEqual([
      { targetType: 'device', targetId: 'd-meter', propertyKey: 'wattage' },
      { targetType: 'device', targetId: 'd-air', propertyKey: 'temperature' },
      { targetType: 'virtualPin', targetId: 'mcu-1', propertyKey: 'V1' },
    ]);
  });

  it('retains previous committed selection on server sync failure and commits on retry', async () => {
    window.localStorage.clear();
    const onCommitVisibleCards = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Server sync failed' })
      .mockResolvedValueOnce({ ok: true });

    const { result } = renderHook(() =>
      useDashboardLayout({
        accountId: 'acc-1',
        homeId: 'home-1',
        onCommitVisibleCards,
      })
    );

    act(() => result.current.beginEdit());
    act(() => result.current.showCard('power_load'));

    let firstTry: { ok: boolean; error?: string } = { ok: true };
    await act(async () => {
      firstTry = await result.current.saveEditAndSync();
    });
    expect(firstTry).toEqual({ ok: false, error: 'Server sync failed' });
    expect(result.current.isEditing).toBe(true);
    expect(result.current.saveError).toBe('Server sync failed');

    let secondTry: { ok: boolean; error?: string } = { ok: false };
    await act(async () => {
      secondTry = await result.current.saveEditAndSync();
    });
    expect(secondTry).toEqual({ ok: true });
    expect(result.current.isEditing).toBe(false);
    expect(result.current.visibleCards).toContain('power_load');
  });
});
