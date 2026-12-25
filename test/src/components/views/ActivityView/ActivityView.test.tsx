// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ActivityView } from '../../../../../src/components/views/ActivityView';
import { createMockAppState } from '../../../../fixtures/mockAppState';
import type { ActivityLog } from '../../../../../src/types/iot';

describe('src/components/views/ActivityView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('handles empty state, search/filter, pagination, and CSV export', () => {
    const emptyState = createMockAppState({ activityLogs: [] });
    const { rerender } = render(<ActivityView state={emptyState} />);
    expect(screen.getAllByText('No events.')).toHaveLength(2);

    const logs: ActivityLog[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `log-${idx}`,
      timestamp: `2026-01-10T10:0${idx}:00.000Z`,
      deviceOrPlace: `Device ${idx}`,
      roomName: 'Living Room',
      source: idx % 2 === 0 ? 'MQTT' : 'Scene',
      sourceDetail: idx % 2 === 0 ? 'topic/1' : 'Morning',
      statusLabel: idx % 2 === 0 ? 'On' : 'Run',
      badgeTone: idx % 2 === 0 ? 'green' : 'blue',
      traceparent: idx % 2 === 0 ? `00-trace${idx}-span-01` : undefined,
    }));

    rerender(<ActivityView state={createMockAppState({ activityLogs: logs })} />);
    expect(screen.getByText('10 total')).toBeInTheDocument();
    expect(screen.getByText('1/2')).toBeInTheDocument();

    // Pagination Next & Prev
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2/2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByText('1/2')).toBeInTheDocument();

    // Change page size
    fireEvent.change(screen.getByLabelText('Rows per page'), { target: { value: '15' } });
    expect(screen.getByText('1/1')).toBeInTheDocument();

    // Filter source & search query
    fireEvent.change(screen.getByLabelText('Filter source'), { target: { value: 'MQTT' } });
    expect(screen.getByText('5 total')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search activity'), { target: { value: 'Device 0' } });
    expect(screen.getByText('1 total')).toBeInTheDocument();

    // CSV export
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(createUrlSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeSpy).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1000));
    expect(revokeSpy).toHaveBeenCalledWith('blob:csv');
  });
});
