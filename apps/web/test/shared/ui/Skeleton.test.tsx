// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  AuthBootSkeleton,
  ChartSkeleton,
  DashboardSkeleton,
  DeviceCardsSkeleton,
  FormSkeleton,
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

  it('renders modal and auth boot placeholders without intercepting pointer events', () => {
    const { rerender } = render(<ModalSkeleton label="Loading test dialog" />);
    const modalStatus = screen.getByRole('status', { name: 'Loading test dialog' });
    expect(modalStatus).toHaveAttribute('aria-busy', 'true');
    expect(modalStatus.className).toContain('pointer-events-none');

    rerender(<AuthBootSkeleton />);
    const authStatus = screen.getByRole('status', { name: 'Checking your session' });
    expect(authStatus).toHaveAttribute('aria-busy', 'true');
    expect(authStatus.querySelectorAll('.rk-skeleton').length).toBeGreaterThan(0);
  });
});
