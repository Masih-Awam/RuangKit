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

describe('DashboardDynamicCards', () => {
  it('edits widget metadata immediately via onUpdateWidget with inline validation', () => {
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
    const onUpdateWidget = vi.fn();
    render(
      <DashboardWidgetCard
        widget={widget}
        state={state}
        interactive
        onUpdateVirtualPin={vi.fn()}
        onRemoveWidget={vi.fn()}
        onUpdateWidget={onUpdateWidget}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dimmer Slider' }));
    expect(screen.getByText('Saves immediately to server')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Widget title'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save widget' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Title is required.');
    expect(onUpdateWidget).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Widget title'), { target: { value: 'Fan Speed' } });
    fireEvent.change(screen.getByLabelText('Widget min'), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText('Widget max'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save widget' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Max must be greater than Min/i);
    expect(onUpdateWidget).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Widget min'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Widget max'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save widget' }));
    expect(onUpdateWidget).toHaveBeenCalledWith('w-slider', {
      title: 'Fan Speed',
      accent: 'emerald',
      min: 10,
      max: 90,
    });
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
        onUpdateWidget={vi.fn()}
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
});
