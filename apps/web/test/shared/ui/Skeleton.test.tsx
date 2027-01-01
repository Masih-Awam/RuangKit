// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  AuthBootSkeleton,
  ChartSkeleton,
  DashboardSkeleton,
  DeviceCardsSkeleton,
  FormSkeleton,
  LazyChunkError,
  ModalSkeleton,
  RouteSkeleton,
  TableListSkeleton,
} from '../../../src/shared/ui/Skeleton.tsx';

describe('shared loading skeletons', () => {
  it.each([
    ['dashboard', DashboardSkeleton],
    ['cards', DeviceCardsSkeleton],
    ['list', TableListSkeleton],
    ['chart', ChartSkeleton],
    ['form', FormSkeleton],
  ] as const)('renders an accessible %s loading placeholder with decorative shapes', (_name, Shape) => {
    const { container } = render(<Shape />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    const skeletons = container.querySelectorAll('.rk-skeleton');
    expect(skeletons.length).toBeGreaterThan(0);
    for (const skeleton of skeletons) {
      expect(skeleton).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('maps route variants to their shape-specific placeholders', () => {
    const { rerender, container } = render(<RouteSkeleton variant="dashboard" />);
    expect(container.querySelector('[data-loading-shape="dashboard"]')).not.toBeNull();
    rerender(<RouteSkeleton variant="cards" />);
    expect(container.querySelector('[data-loading-shape="cards"]')).not.toBeNull();
    rerender(<RouteSkeleton variant="chart" />);
    expect(container.querySelector('[data-loading-shape="chart"]')).not.toBeNull();
    rerender(<RouteSkeleton variant="form" />);
    expect(container.querySelector('[data-loading-shape="form"]')).not.toBeNull();
    rerender(<RouteSkeleton variant="list" />);
    expect(container.querySelector('[data-loading-shape="list"]')).not.toBeNull();
  });

  it('renders auth boot placeholder with non-modal status semantics', () => {
    render(<AuthBootSkeleton />);
    const authStatus = screen.getByRole('status', { name: 'Checking your session' });
    expect(authStatus).toHaveAttribute('aria-busy', 'true');
    expect(authStatus.querySelectorAll('.rk-skeleton').length).toBeGreaterThan(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders modal skeletons as real modal dialogs that intercept background interaction', () => {
    const onClose = vi.fn();
    const { container } = render(
      <ModalSkeleton label="Loading test dialog" onClose={onClose} />
    );
    const dialog = screen.getByRole('dialog', { name: 'Loading test dialog' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(dialog.className).not.toContain('pointer-events-none');
    expect(screen.getByRole('status', { name: 'Loading test dialog' })).toBeInTheDocument();
    for (const skeleton of container.querySelectorAll('.rk-skeleton')) {
      expect(skeleton).toHaveAttribute('aria-hidden', 'true');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports Escape, backdrop dismissal, focus trapping, and focus restoration on modal skeletons', () => {
    const onClose = vi.fn();
    function Harness({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">Open modal</button>
          {open && <ModalSkeleton label="Loading pending dialog" onClose={onClose} />}
        </>
      );
    }
    const { rerender } = render(<Harness open={false} />);
    const trigger = screen.getByRole('button', { name: 'Open modal' });
    trigger.focus();

    rerender(<Harness open />);
    const closeButton = screen.getByRole('button', { name: 'Close dialog' });
    expect(closeButton).toHaveFocus();

    fireEvent.keyDown(window, { key: 'Tab' });
    expect(closeButton).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(closeButton).toHaveFocus();

    // Clicking inside the dialog card does not dismiss; clicking the backdrop does.
    fireEvent.click(screen.getByRole('status'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<Harness open={false} />);
    expect(trigger).toHaveFocus();

    // Reopen and dismiss with Escape.
    trigger.focus();
    rerender(<Harness open />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('does not steal focus from another active element when modal skeleton unmounts', () => {
    function Harness({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">Trigger</button>
          <button type="button">Other control</button>
          {open && <ModalSkeleton label="Loading pending dialog" onClose={vi.fn()} />}
        </>
      );
    }
    const { rerender } = render(<Harness open />);
    const other = screen.getByRole('button', { name: 'Other control' });
    other.focus();
    rerender(<Harness open={false} />);
    expect(other).toHaveFocus();
  });

  it('offers reload and close for rejected modal chunks without misleading retry', () => {
    const onClose = vi.fn();
    const onReload = vi.fn();
    render(
      <LazyChunkError
        label="Add Device failed to load"
        onClose={onClose}
        onReload={onReload}
      />
    );
    const alertDialog = screen.getByRole('alertdialog', {
      name: 'Add Device failed to load',
    });
    expect(alertDialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();

    const closeButton = screen.getByRole('button', { name: 'Close' });
    expect(closeButton).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('renders inline pane chunk errors with back and reload actions', () => {
    const onClose = vi.fn();
    const onReload = vi.fn();
    render(
      <LazyChunkError
        modal={false}
        label="Core console failed to load"
        closeLabel="Back to Core logs"
        onClose={onClose}
        onReload={onReload}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Core console failed to load');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Core logs' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
