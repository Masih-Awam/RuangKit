import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DashboardWidget, Device, Scene } from '@ruangkit/contracts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';
import {
  DashboardDeviceCard,
  DashboardSceneCard,
  DashboardWidgetCard,
} from '../../../src/features/dashboard/DashboardDynamicCards.tsx';
import { resolveDeviceMetricValue } from '../../../src/shared/utils/deviceMetricHelpers.ts';

describe('DashboardDynamicCards', () => {
  it('opens the widget settings modal through a compact edit action instead of inline form', () => {
    const state = createMockAppState();
    const widget: DashboardWidget = {
      id: 'w-slider',
      title: 'Dimmer Slider',
      mcuId: 'mcu-1',
      virtualPin: 'V1',
      type: 'slider',
      accent: 'emerald',
      roomId: 'room-1',
      min: 0,
      max: 100,
    };
    const onEditWidget = vi.fn();
    render(
      <DashboardWidgetCard
        widget={widget}
        state={state}
        interactive
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
        onEditWidget={onEditWidget}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dimmer Slider' }));
    expect(onEditWidget).toHaveBeenCalledWith('w-slider');
    expect(screen.queryByLabelText('Widget title')).toBeNull();
  });

  it('disables widget commands and hides edit/delete buttons when not interactive', () => {
    const state = createMockAppState();
    const widget: DashboardWidget = {
      id: 'w-toggle',
      title: 'Relay Switch',
      mcuId: 'mcu-1',
      virtualPin: 'V0',
      type: 'toggle',
      accent: 'emerald',
      roomId: 'room-1',
    };
    const onUpdateVirtualPin = vi.fn();
    render(
      <DashboardWidgetCard
        widget={widget}
        state={state}
        interactive={false}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onRemoveWidget={vi.fn()}
        onEditWidget={vi.fn()}
      />
    );

    expect(screen.getByRole('switch', { name: 'Relay Switch' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Edit Relay Switch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Relay Switch' })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Relay Switch' }));
    expect(onUpdateVirtualPin).not.toHaveBeenCalled();
  });

  it('runs scene shortcut only when interactive', () => {
    const scene: Scene = {
      id: 's-1',
      name: 'Night Mode',
      icon: 'moon',
      accent: 'purple',
      actions: [],
    };
    const onRunScene = vi.fn();
    const { rerender } = render(
      <DashboardSceneCard scene={scene} interactive={false} onRunScene={onRunScene} />
    );
    expect(screen.getByRole('button', { name: 'Run Night Mode' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Run Night Mode' }));
    expect(onRunScene).not.toHaveBeenCalled();

    rerender(<DashboardSceneCard scene={scene} interactive onRunScene={onRunScene} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run Night Mode' }));
    expect(onRunScene).toHaveBeenCalledWith('s-1');
  });

  it('toggles device shortcut only when interactive', () => {
    const device: Device = {
      id: 'd-1',
      name: 'Desk Lamp',
      category: 'lighting',
      roomId: 'room-1',
      isOn: false,
      online: true,
      protocol: 'mqtt',
      isFavorite: false,
      wattage: 0,
      signalStrength: 90,
      lastSeen: new Date().toISOString(),
      capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean' }],
    };
    const onToggleDevice = vi.fn();
    const { rerender } = render(
      <DashboardDeviceCard device={device} interactive={false} onToggleDevice={onToggleDevice} />
    );
    expect(screen.getByRole('switch', { name: 'Toggle Desk Lamp' })).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Desk Lamp' }));
    expect(onToggleDevice).not.toHaveBeenCalled();

    rerender(<DashboardDeviceCard device={device} interactive onToggleDevice={onToggleDevice} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Desk Lamp' }));
    expect(onToggleDevice).toHaveBeenCalledWith('d-1', 'Dashboard');
  });

  it('renders non-microcontroller device metric widgets with correct units and offline/unavailable states', () => {
    const base = createMockAppState();
    const state = createMockAppState({
      devices: [
        {
          ...base.devices[0],
          id: 'dev-sensor-1',
          name: 'Living Room Sensor',
          online: true,
          capabilities: [
            { id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C', min: 0, max: 50 },
          ],
          metrics: { temperature: 24.5 },
        },
      ],
    });

    const widget = {
      id: 'wgt-dev-1',
      title: 'Room Temp',
      type: 'gauge' as const,
      mcuId: 'device:dev-sensor-1',
      virtualPin: 'metric:temperature',
      roomId: 'all',
      accent: 'emerald' as const,
      unit: '°C',
      min: 0,
      max: 50,
    };

    const { rerender } = render(
      <DashboardWidgetCard
        widget={widget}
        state={state}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('24.5 °C')).toBeInTheDocument();
    expect(screen.queryByText('Source unavailable')).toBeNull();

    // Missing device -> Source unavailable
    rerender(
      <DashboardWidgetCard
        widget={widget}
        state={createMockAppState({ devices: [] })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('Source unavailable')).toBeInTheDocument();

    // Removed metric (not in capabilities or metrics) -> Source unavailable
    rerender(
      <DashboardWidgetCard
        widget={widget}
        state={createMockAppState({
          devices: [
            {
              ...base.devices[0],
              id: 'dev-sensor-1',
              name: 'Living Room Sensor',
              online: true,
              capabilities: [],
              metrics: {},
            },
          ],
        })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('Source unavailable')).toBeInTheDocument();

    // Incompatible capability (write_only) -> Incompatible
    rerender(
      <DashboardWidgetCard
        widget={widget}
        state={createMockAppState({
          devices: [
            {
              ...base.devices[0],
              id: 'dev-sensor-1',
              name: 'Living Room Sensor',
              online: true,
              capabilities: [{ id: 'temperature', access: 'write_only', valueType: 'number', unit: '°C' }],
              metrics: { temperature: 24.5 },
            },
          ],
        })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('Incompatible')).toBeInTheDocument();
    expect(screen.getByText('--')).toBeInTheDocument();

    // Invalid NaN metric value -> '--'
    rerender(
      <DashboardWidgetCard
        widget={widget}
        state={createMockAppState({
          devices: [
            {
              ...base.devices[0],
              id: 'dev-sensor-1',
              name: 'Living Room Sensor',
              online: true,
              capabilities: [{ id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C' }],
              metrics: { temperature: Number.NaN },
            },
          ],
        })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('--')).toBeInTheDocument();

    // Offline local device -> Offline badge
    rerender(
      <DashboardWidgetCard
        widget={widget}
        state={createMockAppState({
          devices: [
            {
              ...base.devices[0],
              id: 'dev-sensor-1',
              name: 'Living Room Sensor',
              online: false,
              capabilities: [{ id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C' }],
              metrics: { temperature: 21.0 },
            },
          ],
        })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('Offline')).toBeInTheDocument();

    // Cached Tuya Cloud observation -> Cached: Online (never treated as live)
    rerender(
      <DashboardWidgetCard
        widget={widget}
        state={createMockAppState({
          devices: [
            {
              ...base.devices[0],
              id: 'dev-sensor-1',
              name: 'Cloud Sensor',
              protocol: 'tuya_cloud',
              tuyaDeviceId: 'tc-1',
              tuyaMode: 'cloud',
              online: true,
              lastSeen: '2027-01-02T10:00:00.000Z',
              capabilities: [{ id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C' }],
              metrics: { temperature: 22.3 },
            },
          ],
        })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('Cached: Online')).toBeInTheDocument();
    expect(screen.getByText('22.3 °C')).toBeInTheDocument();
  });

  it('enforces runtime value compatibility for finite numbers, strings, booleans, NaN, and Infinity', () => {
    const base = createMockAppState();
    const makeDevice = (
      capabilities: Device['capabilities'],
      metrics: Record<string, unknown>
    ): Device => ({
      ...base.devices[0],
      id: 'dev-runtime-1',
      name: 'Runtime Sensor',
      online: true,
      capabilities,
      metrics: metrics as Device['metrics'],
    });

    const numCaps: Device['capabilities'] = [
      { id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C', min: 0, max: 50 },
    ];
    expect(resolveDeviceMetricValue(makeDevice(numCaps, { temperature: 24.5 }), 'temperature', 'gauge')).toMatchObject({
      available: true,
      incompatible: undefined,
      value: 24.5,
      unit: '°C',
    });
    expect(resolveDeviceMetricValue(makeDevice(numCaps, { temperature: '24.5' }), 'temperature', 'gauge')).toMatchObject({
      available: true,
      incompatible: true,
      value: undefined,
    });
    expect(resolveDeviceMetricValue(makeDevice(numCaps, { temperature: true }), 'temperature', 'gauge')).toMatchObject({
      available: true,
      incompatible: true,
      value: undefined,
    });
    expect(resolveDeviceMetricValue(makeDevice(numCaps, { temperature: Number.NaN }), 'temperature', 'gauge')).toMatchObject({
      available: true,
      value: undefined,
    });
    expect(
      resolveDeviceMetricValue(makeDevice(numCaps, { temperature: Number.POSITIVE_INFINITY }), 'temperature', 'gauge')
    ).toMatchObject({
      available: true,
      value: undefined,
    });

    // Value widget supports matching string/boolean capabilities, while rejecting mismatched types.
    const strCaps: Device['capabilities'] = [{ id: 'mode', access: 'read_only', valueType: 'string' }];
    const boolCaps: Device['capabilities'] = [{ id: 'alarm', access: 'read_only', valueType: 'boolean' }];
    expect(resolveDeviceMetricValue(makeDevice(strCaps, { mode: 'eco' }), 'mode', 'value').value).toBe('eco');
    expect(resolveDeviceMetricValue(makeDevice(boolCaps, { alarm: true }), 'alarm', 'value').value).toBe(true);
    expect(resolveDeviceMetricValue(makeDevice(numCaps, { temperature: '24.5' }), 'temperature', 'value')).toMatchObject({
      available: true,
      incompatible: true,
      value: undefined,
    });

    // Gauge card must not render misleading numeric readings for string/boolean/Infinity on a numeric capability.
    const gaugeWidget: DashboardWidget = {
      id: 'wgt-runtime-1',
      title: 'Runtime Gauge',
      type: 'gauge',
      mcuId: 'device:dev-runtime-1',
      virtualPin: 'metric:temperature',
      roomId: 'all',
      accent: 'emerald',
      unit: '°C',
      min: 0,
      max: 50,
    };
    const { rerender } = render(
      <DashboardWidgetCard
        widget={gaugeWidget}
        state={createMockAppState({ devices: [makeDevice(numCaps, { temperature: '24.5' })] })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('Incompatible')).toBeInTheDocument();
    expect(screen.getByText('--')).toBeInTheDocument();
    expect(screen.queryByText('24.5 °C')).toBeNull();

    rerender(
      <DashboardWidgetCard
        widget={gaugeWidget}
        state={createMockAppState({ devices: [makeDevice(numCaps, { temperature: true })] })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('Incompatible')).toBeInTheDocument();
    expect(screen.getByText('--')).toBeInTheDocument();

    rerender(
      <DashboardWidgetCard
        widget={gaugeWidget}
        state={createMockAppState({ devices: [makeDevice(numCaps, { temperature: Number.POSITIVE_INFINITY })] })}
        interactive={false}
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
      />
    );
    expect(screen.getByText('--')).toBeInTheDocument();
    expect(screen.queryByText('Infinity °C')).toBeNull();
  });
});
