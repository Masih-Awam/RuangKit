// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DashboardBottomStrip } from '../../../src/features/dashboard/DashboardBottomStrip.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

function renderStrip(overrides: Partial<React.ComponentProps<typeof DashboardBottomStrip>> = {}) {
  const state = overrides.state ?? createMockAppState();
  const props: React.ComponentProps<typeof DashboardBottomStrip> = {
    state,
    visibleWidgets: state.widgets,
    editMode: false,
    onNavigate: vi.fn(),
    onRunScene: vi.fn(),
    onOpenAddWidget: vi.fn(),
    onRemoveWidget: vi.fn(),
    onUpdateVirtualPin: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<DashboardBottomStrip {...props} />) };
}

describe('DashboardBottomStrip', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs scenes, virtual-pin controls, and explicit widget remove-with-confirm in view mode', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { props } = renderStrip();

    expect(screen.getByText('Morning')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pin Control/i })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    expect(props.onNavigate).toHaveBeenCalledWith('automations');
    fireEvent.click(screen.getByRole('button', { name: /Morning/i }));
    expect(props.onRunScene).toHaveBeenCalledWith('scn-1');
    fireEvent.click(screen.getByRole('button', { name: /Pin Control/i }));
    expect(props.onOpenAddWidget).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('switch', { name: 'Living Relay' }));
    expect(props.onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V0', false);
    fireEvent.change(screen.getByRole('slider', { name: 'Dimmer level' }), {
      target: { value: '80' },
    });
    expect(props.onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V1', 80);
    fireEvent.click(screen.getByRole('button', { name: 'Activate Pulse Button' }));
    expect(props.onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V0', false);
    expect(screen.getByRole('meter', { name: 'Room Temp' })).toHaveAttribute(
      'aria-valuenow',
      '24.5'
    );
    expect(screen.getByText('65 %')).toBeInTheDocument();
    expect(screen.getAllByText('24.5 °C').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Dimmer' }));
    expect(confirm).toHaveBeenCalledWith(
      'Permanently remove widget Dimmer? The underlying hub/device will not be deleted.'
    );
    expect(props.onRemoveWidget).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dimmer' }));
    expect(props.onRemoveWidget).toHaveBeenCalledWith('wid-2');
  });

  it('disables commands and hides widget add/remove mutations during layout editing', () => {
    const { props } = renderStrip({ editMode: true });

    expect(screen.getByRole('button', { name: 'Manage' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Morning/i })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Living Relay' })).toBeDisabled();
    expect(screen.getByRole('slider', { name: 'Dimmer level' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate Pulse Button' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Pin Control/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Remove Dimmer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Living Relay' })).toBeNull();
    expect(screen.getByText(/Exit Edit Dashboard to add or remove them/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Morning/i }));
    fireEvent.click(screen.getByRole('button', { name: /Pin Control/i }));
    fireEvent.click(screen.getByRole('switch', { name: 'Living Relay' }));
    fireEvent.click(screen.getByRole('button', { name: 'Activate Pulse Button' }));
    expect(props.onRunScene).not.toHaveBeenCalled();
    expect(props.onOpenAddWidget).not.toHaveBeenCalled();
    expect(props.onRemoveWidget).not.toHaveBeenCalled();
    expect(props.onUpdateVirtualPin).not.toHaveBeenCalled();
  });

  it('shows empty states, marks missing/offline sources, and disables writes while offline', () => {
    const state = createMockAppState({
      scenes: [],
      widgets: [
        { id: 'missing', title: 'Missing Pin Stat', type: 'value', mcuId: 'missing-mcu', virtualPin: 'V99', roomId: 'all', accent: 'coral' },
        { id: 'bool-value', title: 'Bool Off', type: 'value', mcuId: 'mcu-1', virtualPin: 'V0', roomId: 'all', accent: 'purple' },
        { id: 'unbound-slider', title: 'Unbound Slider', type: 'slider', mcuId: 'missing-mcu', virtualPin: 'V1', roomId: 'all', accent: 'blue' },
        { id: 'unbound-button', title: 'Unbound Button', type: 'button', mcuId: 'missing-mcu', virtualPin: 'V0', roomId: 'all', accent: 'coral' },
      ],
    });
    const { rerender } = renderStrip({ state, visibleWidgets: state.widgets });
    expect(screen.getByText('No scenes created yet.')).toBeInTheDocument();
    expect(screen.getByText('Missing Pin Stat')).toBeInTheDocument();
    expect(screen.getAllByText('Source unavailable').length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText('--').length).toBeGreaterThan(0);
    expect(screen.queryByRole('slider', { name: 'Unbound Slider level' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Activate Unbound Button' })).toBeNull();
    expect(screen.getByText('Bool Off')).toBeInTheDocument();

    const offlineState = createMockAppState();
    offlineState.microcontrollers[0].online = false;
    const onUpdateVirtualPin = vi.fn();
    rerender(
      <DashboardBottomStrip
        state={offlineState}
        visibleWidgets={offlineState.widgets}
        editMode={false}
        onNavigate={vi.fn()}
        onRunScene={vi.fn()}
        onOpenAddWidget={vi.fn()}
        onRemoveWidget={vi.fn()}
        onUpdateVirtualPin={onUpdateVirtualPin}
      />
    );
    expect(screen.getAllByText('Offline').length).toBeGreaterThan(0);
    expect(screen.getByRole('switch', { name: 'Living Relay' })).toBeDisabled();
    expect(screen.getByRole('slider', { name: 'Dimmer level' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate Pulse Button' })).toBeDisabled();
    expect(onUpdateVirtualPin).not.toHaveBeenCalled();
  });

  it('renders the no-widget empty state', () => {
    const state = createMockAppState({ widgets: [] });
    renderStrip({ state, visibleWidgets: [] });
    expect(screen.getByText('No pinned telemetry widgets yet.')).toBeInTheDocument();
    expect(screen.getByText('Morning')).toBeInTheDocument();
  });

  it('never exposes write controls for read-only or incompatible pin bindings', () => {
    const state = createMockAppState({
      widgets: [
        { id: 'ro-toggle', title: 'RO Toggle', type: 'toggle', mcuId: 'mcu-1', virtualPin: 'V2', roomId: 'all', accent: 'emerald' },
        { id: 'ro-slider', title: 'RO Slider', type: 'slider', mcuId: 'mcu-1', virtualPin: 'V2', roomId: 'all', accent: 'blue' },
        { id: 'ro-btn', title: 'RO Button', type: 'button', mcuId: 'mcu-1', virtualPin: 'V2', roomId: 'all', accent: 'coral' },
      ],
    });
    renderStrip({ state, visibleWidgets: state.widgets });
    expect(screen.queryByRole('switch', { name: 'RO Toggle' })).toBeNull();
    expect(screen.queryByRole('slider', { name: 'RO Slider level' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Activate RO Button' })).toBeNull();
    expect(screen.getAllByText('Read-only')).toHaveLength(3);
  });
});
