// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ActivityView } from '../../../src/features/activity/ActivityView.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';
import type { ActivityLog } from '@ruangkit/contracts';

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

describe('ActivityView retained cache and export', () => {
  it('distinguishes the retained cache and exports all filtered cached records, not just the current page', async () => {
    const logs: ActivityLog[] = Array.from({ length: 10 }, (_, index) => ({
      id: `export-log-${index}`,
      timestamp: `2026-01-10T10:0${index}:00.000Z`,
      deviceOrPlace: `Export Device ${index + 1}`,
      roomName: 'Living Room',
      source: 'MQTT',
      sourceDetail: `topic/${index}`,
      statusLabel: 'On',
      badgeTone: 'green',
    }));
    render(<ActivityView state={createMockAppState({ activityLogs: logs })} />);
    expect(screen.getByText(/Retained workspace cache/)).toBeInTheDocument();
    expect(screen.getAllByText('Export Device 1').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Export Device 9')).toHaveLength(0);

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:activity-export');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    const exportedBlob = createUrlSpy.mock.calls[0][0] as Blob;
    const csv = await exportedBlob.text();
    expect(csv).toContain('Export Device 1');
    expect(csv).toContain('Export Device 10');
  });
});
