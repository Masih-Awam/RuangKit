// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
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
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '15' }));
    expect(screen.getByText('1/1')).toBeInTheDocument();

    // Filter source & search query
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter source' }));
    fireEvent.click(screen.getByRole('option', { name: 'MQTT' }));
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

  it('resets cursor pagination when workspaceId changes even with unchanged token', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      const isPage2 = url.includes('cursor=cursor-p2');
      return new Response(
        JSON.stringify({
          items: [
            {
              id: isPage2 ? 'row-p2' : 'row-p1',
              timestamp: '2026-01-10T10:00:00.000Z',
              deviceOrPlace: isPage2 ? 'Page 2 Device' : 'Page 1 Device',
              roomName: 'Living Room',
              source: 'MQTT',
              sourceDetail: 'topic/1',
              statusLabel: 'On',
              badgeTone: 'green',
            },
          ],
          total: 50,
          page: isPage2 ? 2 : 1,
          pageSize: 25,
          nextCursor: isPage2 ? null : 'cursor-p2',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(
      <ActivityView state={createMockAppState()} token="same-jwt-token" workspaceId="ws-1" />
    );
    await waitFor(() => expect(screen.getAllByText('Page 1 Device').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(screen.getAllByText('Page 2 Device').length).toBeGreaterThan(0));
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('cursor=cursor-p2'))).toBe(true);

    rerender(
      <ActivityView state={createMockAppState()} token="same-jwt-token" workspaceId="ws-2" />
    );
    await waitFor(() => {
      const ws2Calls = fetchMock.mock.calls.filter(([, init]) => {
        const headers = init?.headers as Record<string, string> | undefined;
        return headers?.['x-workspace-id'] === 'ws-2';
      });
      expect(ws2Calls.length).toBeGreaterThan(0);
      expect(ws2Calls.every(([u]) => !String(u).includes('cursor='))).toBe(true);
    });
  });

  it('clears previous-workspace rows immediately on workspace change and aborts stale CSV exports', async () => {
    let resolveExport!: (value: Response) => void;
    const pendingExport = new Promise<Response>((resolve) => {
      resolveExport = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = init?.headers as Record<string, string> | undefined;
      if (url.includes('pageSize=1000')) {
        return pendingExport;
      }
      if (headers?.['x-workspace-id'] === 'ws-2') {
        return new Promise<Response>(() => {});
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'ws1-row',
                timestamp: '2026-01-10T10:00:00.000Z',
                deviceOrPlace: 'WS1 Device',
                roomName: 'Living Room',
                source: 'MQTT',
                sourceDetail: 'topic/1',
                statusLabel: 'On',
                badgeTone: 'green',
              },
            ],
            total: 1,
            page: 1,
            pageSize: 25,
            nextCursor: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const { rerender } = render(
      <ActivityView state={createMockAppState()} token="same-jwt-token" workspaceId="ws-1" />
    );
    await waitFor(() => expect(screen.getAllByText('WS1 Device').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    rerender(
      <ActivityView state={createMockAppState()} token="same-jwt-token" workspaceId="ws-2" />
    );
    await waitFor(() => expect(screen.queryAllByText('WS1 Device')).toHaveLength(0));

    resolveExport(
      new Response(
        JSON.stringify({
          items: [
            {
              id: 'ws1-export',
              timestamp: '2026-01-10T10:00:00.000Z',
              deviceOrPlace: 'Stale Export Device',
              roomName: 'Living Room',
              source: 'MQTT',
              sourceDetail: 'topic/1',
              statusLabel: 'On',
              badgeTone: 'green',
            },
          ],
          total: 1,
          page: 1,
          pageSize: 1000,
          nextCursor: null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(clickSpy).not.toHaveBeenCalled();
  });
});
