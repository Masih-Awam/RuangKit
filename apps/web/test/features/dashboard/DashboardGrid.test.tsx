// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DashboardGrid } from '../../../src/features/dashboard/DashboardGrid.tsx';
import {
  createDefaultLayouts,
  type DashboardCardId,
  type DashboardBreakpoint,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';

const visibleCards: DashboardCardId[] = ['hero', 'indoor_climate', 'air_co2'];

interface RenderOptions {
  editing?: boolean;
  cards?: DashboardCardId[];
  width?: number;
  onOpenCardSettings?: (cardId: DashboardCardId) => void;
  isCardConfigurable?: (cardId: DashboardCardId) => boolean;
  onMoveCard?: (cardId: DashboardCardId, direction: 'up' | 'down' | 'left' | 'right', breakpoint: DashboardBreakpoint) => void;
  onResizeCard?: (cardId: DashboardCardId, direction: 'smaller' | 'larger', breakpoint: DashboardBreakpoint) => void;
}

function renderGrid({
  editing = false,
  cards = visibleCards,
  width,
  onOpenCardSettings,
  isCardConfigurable,
  onMoveCard,
  onResizeCard,
}: RenderOptions = {}) {
  let clientWidthDescriptor: PropertyDescriptor | undefined;
  if (width !== undefined) {
    clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientWidth'
    );
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return width;
      },
    });
  }
  const onLayoutChange = vi.fn();
  const onHideCard = vi.fn();
  const onBreakpointChange = vi.fn();
  const contentClick = vi.fn();
  const view = render(
    <DashboardGrid
      visibleCards={cards}
      layouts={createDefaultLayouts()}
      editing={editing}
      renderCard={(cardId: DashboardCardId, breakpoint: DashboardBreakpoint) => (
        <button type="button" onClick={contentClick} data-testid={`card-${cardId}-${breakpoint}`}>
          {cardId} card content
        </button>
      )}
      onLayoutChange={onLayoutChange}
      onHideCard={onHideCard}
      onBreakpointChange={onBreakpointChange}
      onOpenCardSettings={onOpenCardSettings}
      isCardConfigurable={isCardConfigurable}
      onMoveCard={onMoveCard}
      onResizeCard={onResizeCard}
    />
  );
  return {
    ...view,
    onLayoutChange,
    onHideCard,
    onBreakpointChange,
    contentClick,
    restore: () => {
      if (width === undefined) return;
      if (clientWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDescriptor);
      } else {
        delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      }
    },
  };
}

describe('DashboardGrid', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders view mode without drag or resize handles and keeps content interactive', () => {
    const grid = renderGrid({ editing: false });
    try {
      expect(grid.container.querySelectorAll('.react-grid-item')).toHaveLength(3);
      expect(grid.container.querySelectorAll('.dashboard-grid-item')).toHaveLength(3);
      expect(grid.container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(0);
      expect(grid.container.querySelectorAll('.react-resizable-handle')).toHaveLength(0);
      expect(grid.onLayoutChange).not.toHaveBeenCalled();

      const contentButton = screen.getByTestId('card-hero-lg');
      expect(contentButton).toBeEnabled();
      fireEvent.click(contentButton);
      expect(grid.contentClick).toHaveBeenCalledTimes(1);
      expect(grid.container.querySelector('[inert]')).toBeNull();
    } finally {
      grid.restore();
    }
  });

  it('shows drag and resize handles plus removal while isolating content', () => {
    const grid = renderGrid({ editing: true });
    try {
      expect(grid.container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(3);
      expect(grid.container.querySelectorAll('.react-resizable-handle')).toHaveLength(3);
      expect(screen.getAllByRole('slider', { name: 'Resize southeast' })).toHaveLength(3);
      expect(grid.container.querySelectorAll('[inert]')).toHaveLength(3);
      expect(screen.getByTitle('Drag Home Climate Hero to move')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Move Home Climate Hero/ })).toBeNull();
      expect(grid.onBreakpointChange).toHaveBeenCalledWith('lg');

      expect(screen.getByRole('button', { name: 'Remove Home Climate Hero card' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
      expect(grid.onHideCard).toHaveBeenCalledWith('air_co2');
    } finally {
      grid.restore();
    }
  });

  it('removes handles when leaving edit mode', () => {
    const layout = createDefaultLayouts();
    const noop = vi.fn();
    const renderCard = (cardId: DashboardCardId) => <div>{cardId}</div>;
    const { container, rerender } = render(
      <DashboardGrid
        visibleCards={visibleCards}
        layouts={layout}
        editing
        renderCard={renderCard}
        onLayoutChange={noop}
        onHideCard={noop}
      />
    );
    expect(container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(3);
    rerender(
      <DashboardGrid
        visibleCards={visibleCards}
        layouts={layout}
        editing={false}
        renderCard={renderCard}
        onLayoutChange={noop}
        onHideCard={noop}
      />
    );
    expect(container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(0);
    expect(container.querySelectorAll('.react-resizable-handle')).toHaveLength(0);
  });

  it('uses a single-column layout without drag handles on narrow mobile widths', () => {
    const grid = renderGrid({ editing: true, width: 390 });
    try {
      expect(grid.container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(0);
      expect(grid.container.querySelectorAll('.react-resizable-handle')).toHaveLength(0);
      expect(screen.getByTestId('card-hero-sm')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove Home Climate Hero card' })).toBeEnabled();
      expect(grid.onBreakpointChange).toHaveBeenCalledWith('sm');
      expect(grid.container.querySelectorAll('.react-grid-item')).toHaveLength(3);
    } finally {
      grid.restore();
    }
  });

  it('uses the tablet layout with drag handles at intermediate widths', () => {
    const grid = renderGrid({ editing: true, width: 700 });
    try {
      expect(screen.getByTestId('card-hero-md')).toBeInTheDocument();
      expect(grid.container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(3);
      expect(grid.container.querySelectorAll('.react-resizable-handle')).toHaveLength(3);
      expect(grid.onBreakpointChange).toHaveBeenCalledWith('md');
    } finally {
      grid.restore();
    }
  });

  it('shows card settings only for configurable cards in edit mode', () => {
    const onOpenCardSettings = vi.fn();
    const grid = renderGrid({
      editing: true,
      onOpenCardSettings,
      isCardConfigurable: (cardId) => cardId === 'hero',
    });
    try {
      expect(screen.getByRole('button', { name: 'Home Climate Hero settings' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Air CO₂ settings' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));
      expect(onOpenCardSettings).toHaveBeenCalledWith('hero');
    } finally {
      grid.restore();
    }
  });

  it('provides compact mobile layout actions when drag handles are disabled', () => {
    const onMoveCard = vi.fn();
    const onResizeCard = vi.fn();
    const grid = renderGrid({
      editing: true,
      width: 390,
      onMoveCard,
      onResizeCard,
    });
    try {
      expect(grid.container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(0);
      expect(screen.getByRole('button', { name: 'Move Home Climate Hero up' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Move Home Climate Hero down' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero down' }));
      expect(onMoveCard).toHaveBeenCalledWith('hero', 'down', 'sm');
      fireEvent.click(screen.getByRole('button', { name: 'Increase Home Climate Hero size' }));
      expect(onResizeCard).toHaveBeenCalledWith('hero', 'larger', 'sm');
    } finally {
      grid.restore();
    }
  });
});
