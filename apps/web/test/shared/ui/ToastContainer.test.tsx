// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ToastContainer } from '../../../src/shared/ui/ToastContainer.tsx';

describe('src/components/ui/ToastContainer', () => {
  it('returns null when empty and renders all tones with dismiss action', () => {
    const onDismiss = vi.fn();
    const { container, rerender } = render(<ToastContainer toasts={[]} onDismiss={onDismiss} />);
    expect(container.firstChild).toBeNull();

    rerender(
      <ToastContainer
        onDismiss={onDismiss}
        toasts={[
          { id: 't1', tone: 'error', title: 'Error', message: 'Failed', traceId: 'tr-1' },
          { id: 't2', tone: 'success', title: 'Saved' },
          { id: 't3', tone: 'warning', title: 'Warn', message: 'Careful' },
          { id: 't4', tone: 'info', title: 'Info' },
        ]}
      />
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Error');
    expect(alert.className).toContain('border-error-border');
    expect(alert.className).toContain('bg-error-bg');
    expect(alert.className).toContain('text-error');
    expect(screen.getByText('Saved').closest('[role="status"]')?.className).toContain('bg-success-bg');
    expect(screen.getByText('Warn').closest('[role="status"]')?.className).toContain('bg-warning-bg');
    expect(screen.getByText('Info').closest('[role="status"]')?.className).toContain('bg-info-bg');
    expect(screen.getByText('Trace: tr-1')).toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(3);

    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss notification' })[0]);
    expect(onDismiss).toHaveBeenCalledWith('t1');
  });
});
