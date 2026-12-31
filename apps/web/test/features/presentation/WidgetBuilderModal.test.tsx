// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WidgetBuilderModal } from '../../../src/features/presentation/WidgetBuilderModal.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('WidgetBuilderModal unified catalog', () => {
  it('browses categories, searches, filters compatible sources, and submits a toggle widget', () => {
    const onClose = vi.fn();
    const onAddWidget = vi.fn();
    const onNotifyError = vi.fn();
    const onNavigate = vi.fn();

    const baseState = createMockAppState();
    baseState.microcontrollers.push({
      ...baseState.microcontrollers[0],
      id: 'mcu-2',
      name: 'ESP8266 Kitchen',
      pins: [
        {
          pin: 'V9',
          label: 'Kitchen Fan',
          dataType: 'boolean',
          direction: 'output',
          value: false,
          lastUpdated: '2026-01-10T10:00:00Z',
        },
      ],
    });

    const { rerender } = render(
      <WidgetBuilderModal
        open={false}
        state={baseState}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        onNavigate={onNavigate}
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
        onNavigate={onNavigate}
      />
    );

    // Escape closes modal
    fireEvent.keyDown(window, { key: 'Space' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Categories & overview/scenes visibility
    expect(screen.getByText('Home Climate Hero')).toBeInTheDocument();
    expect(screen.getByText('Morning')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Scenes' }));
    expect(screen.getByText('Movie Night')).toBeInTheDocument();
    expect(screen.queryByText('Home Climate Hero')).toBeNull();

    // Search filters catalog
    fireEvent.click(screen.getByRole('tab', { name: 'All' }));
    fireEvent.change(screen.getByLabelText('Search widget catalog'), {
      target: { value: 'Toggle Switch' },
    });
    expect(screen.getByText('Toggle Switch')).toBeInTheDocument();
    expect(screen.queryByText('Progress Gauge')).toBeNull();

    // Open guided configuration step for Toggle Switch
    fireEvent.click(screen.getByRole('button', { name: /Toggle Switch/i }));
    expect(screen.getByText(/Adds immediately to your account/i)).toBeInTheDocument();

    // Only compatible boolean writable sources are listed (read-only V2 excluded)
    const sourceSelect = screen.getByLabelText('Source') as HTMLSelectElement;
    expect(sourceSelect.options).toHaveLength(2);
    expect(sourceSelect.textContent).not.toContain('Temp');

    const form = screen.getByRole('button', { name: 'Add to Dashboard' }).closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText('Enter a widget title.')).toBeInTheDocument();
    expect(onNotifyError).toHaveBeenCalledWith('Invalid widget', 'Enter a widget title.');

    fireEvent.change(sourceSelect, { target: { value: 'mcu-2\u0000V9' } });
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
  });

  it('supports optional unit/range overrides with validation and shows empty states when no source is compatible', () => {
    const onClose = vi.fn();
    const onAddWidget = vi.fn();
    const onNotifyError = vi.fn();
    const onNavigate = vi.fn();

    const state = createMockAppState();
    const { rerender } = render(
      <WidgetBuilderModal
        open={true}
        state={state}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        onNavigate={onNavigate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Progress Gauge/i }));
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'Custom Temp' } });
    fireEvent.change(screen.getByLabelText('Unit (optional)'), { target: { value: '°F' } });
    fireEvent.change(screen.getByLabelText('Min (optional)'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('Max (optional)'), { target: { value: '50' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add to Dashboard' }).closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('Maximum value must be greater than minimum.');
    expect(onAddWidget).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Min (optional)'), { target: { value: '32' } });
    fireEvent.change(screen.getByLabelText('Max (optional)'), { target: { value: '120' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add to Dashboard' }).closest('form')!);
    expect(onAddWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Custom Temp',
        type: 'gauge',
        unit: '°F',
        min: 32,
        max: 120,
      })
    );

    // No microcontrollers -> actionable empty state with link to Hardware Hub
    rerender(
      <WidgetBuilderModal
        open={false}
        state={createMockAppState({ microcontrollers: [] })}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        onNavigate={onNavigate}
      />
    );
    rerender(
      <WidgetBuilderModal
        open={true}
        state={createMockAppState({ microcontrollers: [] })}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        onNavigate={onNavigate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Toggle Switch/i }));
    expect(screen.getByText('No compatible source available')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to Dashboard' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Hardware Hub' }));
    expect(onNavigate).toHaveBeenCalledWith('hardware');
  });
});
