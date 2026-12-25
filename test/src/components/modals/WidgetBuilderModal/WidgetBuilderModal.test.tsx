// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WidgetBuilderModal } from '../../../../../src/components/modals/WidgetBuilderModal';
import { createMockAppState } from '../../../../fixtures/mockAppState';

describe('src/components/modals/WidgetBuilderModal', () => {
  it('validates title and missing MCU, updates pin options on MCU switch, and submits widget', () => {
    const onClose = vi.fn();
    const onAddWidget = vi.fn();
    const onNotifyError = vi.fn();

    const baseState = createMockAppState();
    baseState.microcontrollers.push({
      ...baseState.microcontrollers[0],
      id: 'mcu-2',
      name: 'ESP8266 Kitchen',
      pins: [{ pin: 'V9', label: 'Kitchen Fan', dataType: 'boolean', direction: 'output', value: false, lastUpdated: '2026-01-10T10:00:00Z' }],
    });

    const { rerender } = render(
      <WidgetBuilderModal
        open={false}
        state={baseState}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <WidgetBuilderModal
        open={true}
        state={baseState}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
      />
    );

    fireEvent.keyDown(window, { key: 'Space' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    const form = screen.getByRole('button', { name: 'Add to Dashboard' }).closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText('Enter a widget title.')).toBeInTheDocument();
    expect(onNotifyError).toHaveBeenCalledWith('Invalid widget', 'Enter a widget title.');

    // Switch MCU, pin, type, room, accent
    fireEvent.change(screen.getByLabelText('Smart Hub'), { target: { value: 'mcu-2' } });
    fireEvent.change(screen.getByLabelText('Control / Sensor'), { target: { value: 'V9' } });
    fireEvent.change(screen.getByLabelText('Widget Control Type'), { target: { value: 'toggle' } });
    fireEvent.change(screen.getByLabelText('Room Visibility'), { target: { value: 'room-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select amber accent' }));
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'Kitchen Switch' } });
    fireEvent.submit(form);

    expect(onAddWidget).toHaveBeenCalledWith({
      title: 'Kitchen Switch',
      type: 'toggle',
      mcuId: 'mcu-2',
      virtualPin: 'V9',
      roomId: 'room-2',
      accent: 'amber',
      unit: undefined,
      min: undefined,
      max: undefined,
    });

    // Empty microcontrollers fallback + submit without active node
    rerender(
      <WidgetBuilderModal
        open={true}
        state={createMockAppState({ microcontrollers: [] })}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByText(/No live telemetry nodes yet/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'Orphan' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add to Dashboard' }).closest('form')!);
    expect(screen.getByText('No active node available.')).toBeInTheDocument();

    // MCU with no pins
    const noPinState = createMockAppState();
    noPinState.microcontrollers[0].pins = [];
    rerender(
      <WidgetBuilderModal
        open={true}
        state={noPinState}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
      />
    );
    fireEvent.change(screen.getByLabelText('Smart Hub'), { target: { value: 'mcu-1' } });
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'No pin widget' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add to Dashboard' }).closest('form')!);
    expect(screen.getByText('Select a valid virtual pin.')).toBeInTheDocument();
    expect(onAddWidget).toHaveBeenCalledTimes(1);

    rerender(
      <WidgetBuilderModal
        open={false}
        state={baseState}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
      />
    );
    rerender(
      <WidgetBuilderModal
        open={true}
        state={baseState}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByLabelText('Control Name')).toHaveValue('');
  });
});
