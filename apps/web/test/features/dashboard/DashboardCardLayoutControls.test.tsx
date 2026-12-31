// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DashboardCardLayoutControls } from '../../../src/features/dashboard/DashboardCardLayoutControls.tsx';
import {
  createDefaultLayouts,
  type DashboardBreakpoint,
  type DashboardCardId,
  type DashboardLayout,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';

function renderControls(overrides: Partial<React.ComponentProps<typeof DashboardCardLayoutControls>> = {}) {
  const props: React.ComponentProps<typeof DashboardCardLayoutControls> = {
    visibleCards: [
      'hero',
      'power_load',
      'indoor_climate',
      'air_moisture',
      'telemetry_trend',
      'air_co2',
    ],
    selectedCardId: null,
    onSelectCard: vi.fn(),
    breakpoint: 'lg',
    layout: createDefaultLayouts().lg,
    onMoveCard: vi.fn(),
    onResizeCard: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<DashboardCardLayoutControls {...props} />) };
}

describe('DashboardCardLayoutControls', () => {
  it('exposes non-drag move and size controls for the active card', () => {
    const { props } = renderControls();
    const select = screen.getByRole('combobox', { name: 'Card to adjust' });
    expect(select).toHaveValue('hero');

    expect(screen.getByRole('group', { name: 'Move Home Climate Hero' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Resize Home Climate Hero' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move Home Climate Hero up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Home Climate Hero left' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Home Climate Hero down' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Move Home Climate Hero right' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Decrease Home Climate Hero size' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Increase Home Climate Hero size' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero down' }));
    expect(props.onMoveCard).toHaveBeenCalledWith('hero', 'down', 'lg');
    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero right' }));
    expect(props.onMoveCard).toHaveBeenCalledWith('hero', 'right', 'lg');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Home Climate Hero size' }));
    expect(props.onResizeCard).toHaveBeenCalledWith('hero', 'smaller', 'lg');
    fireEvent.click(screen.getByRole('button', { name: 'Increase Home Climate Hero size' }));
    expect(props.onResizeCard).toHaveBeenCalledWith('hero', 'larger', 'lg');

    fireEvent.change(select, { target: { value: 'telemetry_trend' } });
    expect(props.onSelectCard).toHaveBeenCalledWith('telemetry_trend');
  });

  it('switches controls to the selected card and respects desktop boundaries', () => {
    const { props, rerender } = renderControls({ selectedCardId: 'indoor_climate' });
    expect(screen.getByRole('button', { name: 'Move Indoor Climate up' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Move Indoor Climate left' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Indoor Climate right' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Move Indoor Climate down' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Move Indoor Climate right' }));
    expect(props.onMoveCard).toHaveBeenCalledWith('indoor_climate', 'right', 'lg');

    rerender(
      <DashboardCardLayoutControls
        {...props}
        selectedCardId="air_co2"
        layout={createDefaultLayouts().lg}
      />
    );
    expect(screen.getByRole('button', { name: 'Move Air CO₂ right' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Air CO₂ left' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Move Air CO₂ up' })).toBeEnabled();
  });

  it('hides horizontal controls on mobile and respects vertical size limits', () => {
    const smLayout: DashboardLayout = createDefaultLayouts().sm.map((item) =>
      item.i === 'hero'
        ? { ...item, h: 8 }
        : item.i === 'power_load'
          ? { ...item, h: 16 }
          : item
    );
    const { props, rerender } = renderControls({
      breakpoint: 'sm',
      layout: smLayout,
    });
    expect(screen.queryByRole('button', { name: /Move Home Climate Hero left/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Move Home Climate Hero right/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move Home Climate Hero up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Home Climate Hero down' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Decrease Home Climate Hero size' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Increase Home Climate Hero size' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero down' }));
    expect(props.onMoveCard).toHaveBeenCalledWith('hero', 'down', 'sm');
    fireEvent.click(screen.getByRole('button', { name: 'Increase Home Climate Hero size' }));
    expect(props.onResizeCard).toHaveBeenCalledWith('hero', 'larger', 'sm');

    rerender(
      <DashboardCardLayoutControls
        {...props}
        breakpoint="sm"
        selectedCardId="power_load"
        layout={smLayout}
      />
    );
    expect(screen.getByRole('button', { name: 'Decrease Power Load size' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Increase Power Load size' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Power Load up' })).toBeEnabled();
  });

  it('renders nothing when there are no visible cards and handles missing layout items', () => {
    const empty = renderControls({ visibleCards: [] });
    expect(empty.container).toBeEmptyDOMElement();
    empty.unmount();

    renderControls({
      visibleCards: ['hero'],
      layout: [],
      breakpoint: 'md' as DashboardBreakpoint,
      selectedCardId: 'hero' as DashboardCardId,
    });
    expect(screen.getByRole('button', { name: 'Move Home Climate Hero up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Decrease Home Climate Hero size' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Increase Home Climate Hero size' })).toBeDisabled();
  });
});
