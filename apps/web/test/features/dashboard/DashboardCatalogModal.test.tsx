// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DashboardCatalogModal } from '../../../src/features/dashboard/DashboardCatalogModal.tsx';
import { DASHBOARD_CARDS } from '../../../src/features/dashboard/dashboardLayoutModel.ts';

describe('DashboardCatalogModal', () => {
  it('renders hidden cards in a compact dialog and restores selected cards', () => {
    const onShowCard = vi.fn();
    const onClose = vi.fn();
    const hiddenCards = DASHBOARD_CARDS.slice(0, 2);
    const { rerender } = render(
      <DashboardCatalogModal
        open={false}
        hiddenCards={hiddenCards}
        onShowCard={onShowCard}
        onClose={onClose}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <DashboardCatalogModal
        open
        hiddenCards={hiddenCards}
        onShowCard={onShowCard}
        onClose={onClose}
      />
    );
    expect(screen.getByRole('dialog', { name: 'Add Card' })).toBeInTheDocument();
    expect(screen.getByText('Add Card (2 hidden)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero' }));
    expect(onShowCard).toHaveBeenCalledWith('hero');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close Add Card' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('shows an empty catalog message when all cards are visible', () => {
    render(
      <DashboardCatalogModal open hiddenCards={[]} onShowCard={vi.fn()} onClose={vi.fn()} />
    );
    expect(screen.getByText(/All cards are currently visible/i)).toBeInTheDocument();
  });
});
