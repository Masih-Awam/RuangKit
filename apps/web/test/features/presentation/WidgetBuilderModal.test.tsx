// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WidgetBuilderModal } from '../../../src/features/presentation/WidgetBuilderModal.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('WidgetBuilderModal unified card picker', () => {
  it('shows one compact visual catalog with overview, existing cards, shortcut, and new widget cards', () => {
    const onClose = vi.fn();
    const onAddWidget = vi.fn();
    const onAddCard = vi.fn();
    const onNotifyError = vi.fn();
    const state = createMockAppState();
    const availableCards = [
      { id: 'hero', label: 'Home Climate Hero' },
      { id: 'widget:wid-1', label: 'Living Relay' },
      { id: 'scene:scn-1', label: 'Morning' },
      { id: 'device:dev-1', label: 'Living Lamp' },
    ];

    const { rerender } = render(
      <WidgetBuilderModal
        open={false}
        state={state}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        availableCards={availableCards}
        onAddCard={onAddCard}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <WidgetBuilderModal
        open
        state={state}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        availableCards={availableCards}
        onAddCard={onAddCard}
      />
    );

    expect(screen.getByRole('dialog', { name: 'Add Card' })).toBeInTheDocument();
    expect(screen.queryByText(/built-in/i)).toBeNull();
    expect(screen.queryByText(/Adds immediately to your account/i)).toBeNull();
    for (const label of ['All', 'Overview', 'Controls', 'Sensors', 'Shortcuts']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }

    // Direct add for cards that need no configuration.
    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero' }));
    expect(onAddCard).toHaveBeenCalledWith('hero');
    expect(onClose).toHaveBeenCalledTimes(1);

    // Shortcut and existing widget cards are in the same catalog.
    expect(screen.getByRole('button', { name: 'Living Relay' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Shortcuts' }));
    expect(screen.getByRole('button', { name: 'Morning' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Living Lamp' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Home Climate Hero' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Living Lamp' }));
    expect(onAddCard).toHaveBeenLastCalledWith('device:dev-1');

    // Search filters across card names and widget types.
    fireEvent.click(screen.getByRole('tab', { name: 'All' }));
    fireEvent.change(screen.getByLabelText('Search card catalog'), {
      target: { value: 'Progress Gauge' },
    });
    expect(screen.getByRole('button', { name: 'Progress Gauge' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Home Climate Hero' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Search card catalog'), { target: { value: 'zzz' } });
    expect(screen.getByText(/No cards matched/i)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('configures a new widget with required fields first and optional settings collapsed', () => {
    const onClose = vi.fn();
    const onAddWidget = vi.fn();
    const onNotifyError = vi.fn();
    const state = createMockAppState();
    state.microcontrollers.push({
      ...state.microcontrollers[0],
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

    render(
      <WidgetBuilderModal
        open
        state={state}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        availableCards={[]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Switch' }));
    expect(screen.getByText('Configure Toggle Switch')).toBeInTheDocument();

    const sourceSelect = screen.getByRole('combobox', { name: 'Source' });
    fireEvent.click(sourceSelect);
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options.map((option) => option.textContent).join(' ')).not.toContain('Temp');
    fireEvent.keyDown(sourceSelect, { key: 'Escape' });

    const form = screen.getByRole('button', { name: 'Add to Dashboard' }).closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText('Enter a widget title.')).toBeInTheDocument();
    expect(onNotifyError).toHaveBeenCalledWith('Invalid widget', 'Enter a widget title.');

    expect(screen.getByText('More options').closest('details')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText('More options'));
    fireEvent.click(sourceSelect);
    fireEvent.click(screen.getByRole('option', { name: /Kitchen.*V9|Kitchen/i }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Room Visibility' }));
    fireEvent.click(screen.getByRole('option', { name: 'Kitchen' }));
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
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports optional unit/range overrides under More options and shows empty-source state', () => {
    const onClose = vi.fn();
    const onAddWidget = vi.fn();
    const onNotifyError = vi.fn();
    const onNavigate = vi.fn();
    const state = createMockAppState();
    const { rerender } = render(
      <WidgetBuilderModal
        open
        state={state}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        onNavigate={onNavigate}
        availableCards={[]}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Sensors' }));
    fireEvent.click(screen.getByRole('button', { name: 'Progress Gauge' }));
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'Custom Temp' } });
    fireEvent.click(screen.getByText('More options'));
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

    rerender(
      <WidgetBuilderModal
        open={false}
        state={createMockAppState({ microcontrollers: [] })}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        onNavigate={onNavigate}
        availableCards={[]}
      />
    );
    rerender(
      <WidgetBuilderModal
        open
        state={createMockAppState({ microcontrollers: [] })}
        onClose={onClose}
        onAddWidget={onAddWidget}
        onNotifyError={onNotifyError}
        onNavigate={onNavigate}
        availableCards={[]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Switch' }));
    expect(screen.getByText('No compatible source available')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to Dashboard' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Hubs' }));
    expect(onNavigate).toHaveBeenCalledWith('hardware');
  });
});

describe('WidgetBuilderModal bounded catalog', () => {
  it('bounds large searchable catalogs and reports how many items are hidden', () => {
    const state = createMockAppState();
    const availableCards = Array.from({ length: 80 }, (_, index) => ({
      id: `scene:bulk-${index}`,
      label: `Bulk Scene ${index + 1}`,
    }));
    render(
      <WidgetBuilderModal
        open
        state={state}
        onClose={vi.fn()}
        onAddWidget={vi.fn()}
        onNotifyError={vi.fn()}
        availableCards={availableCards}
        onAddCard={vi.fn()}
      />
    );
    expect(screen.getAllByRole('button', { name: /^Bulk Scene / })).toHaveLength(48);
    expect(screen.getByText(/Showing first 48 of/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search card catalog'), {
      target: { value: 'Bulk Scene 80' },
    });
    expect(screen.getAllByRole('button', { name: /^Bulk Scene / })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Bulk Scene 80' })).toBeInTheDocument();
  });

  it('allows selecting supported non-microcontroller device metrics with units for gauge and value widgets', () => {
    const onAddWidget = vi.fn();
    const base = createMockAppState();
    const state = createMockAppState({
      devices: [
        {
          ...base.devices[0],
          id: 'dev-sensor-1',
          name: 'Living Room Sensor',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          online: true,
          capabilities: [
            { id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C', min: 0, max: 50 },
          ],
          metrics: { temperature: 24.5 },
        },
      ],
    });

    render(
      <WidgetBuilderModal
        open
        state={state}
        onClose={vi.fn()}
        onAddWidget={onAddWidget}
        onNotifyError={vi.fn()}
        availableCards={[]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Gauge/i }));
    const sourceSelect = screen.getByRole('combobox', { name: 'Source' });
    fireEvent.click(sourceSelect);
    const deviceOpt = screen.getByRole('option', { name: /Living Room Sensor.*Temperature/i });
    fireEvent.click(deviceOpt);
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'Room Temp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Dashboard' }));

    expect(onAddWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'gauge',
        mcuId: 'device:dev-sensor-1',
        virtualPin: 'metric:temperature',
        unit: '°C',
      })
    );
  });

  it('prevents excluded authoritative capabilities from re-entering via raw metrics, avoids unit inference when omitted, and supports value widget selection', () => {
    const onAddWidget = vi.fn();
    const base = createMockAppState();
    const state = createMockAppState({
      devices: [
        {
          ...base.devices[0],
          id: 'dev-mixed-1',
          name: 'Mixed Sensor',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          online: true,
          capabilities: [
            { id: 'secret_write', access: 'write_only', valueType: 'number', unit: 'W' },
            { id: 'power_switch', access: 'read_write', valueType: 'boolean' },
            { id: 'custom_count', access: 'read_only', valueType: 'integer' },
          ],
          metrics: {
            secret_write: 99,
            power_switch: 1,
            custom_count: 7,
          } as unknown as NonNullable<typeof base.devices[0]['metrics']>,
        },
      ],
    });

    render(
      <WidgetBuilderModal
        open
        state={state}
        onClose={vi.fn()}
        onAddWidget={onAddWidget}
        onNotifyError={vi.fn()}
        availableCards={[]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Value Readout/i }));
    const sourceSelect = screen.getByRole('combobox', { name: 'Source' });
    fireEvent.click(sourceSelect);
    const optionTexts = screen.getAllByRole('option').map((el) => el.textContent ?? '').join(' | ');
    expect(optionTexts).not.toContain('secret_write');
    expect(optionTexts).not.toContain('Secret Write');
    expect(optionTexts).not.toContain('power_switch');
    expect(optionTexts).not.toContain('Power Switch');

    const countOpt = screen.getByRole('option', { name: /Mixed Sensor.*Custom Count/i });
    fireEvent.click(countOpt);
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'Count Value' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Dashboard' }));

    expect(onAddWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'value',
        mcuId: 'device:dev-mixed-1',
        virtualPin: 'metric:custom_count',
        unit: undefined,
      })
    );
  });
});
