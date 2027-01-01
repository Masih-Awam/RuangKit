import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObservabilityView } from '../../../src/features/observability/ObservabilityView.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ObservabilityView', () => {
  it('renders logs, opens detail drawer with cause chain, inspects trace waterfall, and clears on workspace switch', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const ws = (init?.headers as Record<string, string> | undefined)?.['x-workspace-id'];
      if (url.includes('/api/observability/summary')) {
        return new Response(
          JSON.stringify({
            windowHours: 24,
            retentionDays: 7,
            retentionCutoffAt: '2026-12-25T11:00:00.000Z',
            totalLogs: ws === 'ws-b' ? 0 : 2,
            errorLogs: ws === 'ws-b' ? 0 : 1,
            warnLogs: 0,
            totalSpans: ws === 'ws-b' ? 0 : 2,
            errorSpans: ws === 'ws-b' ? 0 : 1,
            p95DurationMs: ws === 'ws-b' ? null : 42,
            sampled: false,
            sampleRate: 1,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/observability/logs')) {
        return new Response(
          JSON.stringify({
            items: ws === 'ws-b' ? [] : [
              {
                eventId: 'ev-1',
                occurredAt: '2027-01-01T11:00:00.000Z',
                severity: 'error',
                source: 'http',
                eventName: 'http.error',
                message: 'POST /api/cores/c1/sync failed: upstream timeout',
                errorType: 'CoreHttpTransportError',
                causeChain: [{ type: 'TimeoutError', message: 'Core socket timed out after 5000ms' }],
                stack: 'Error: upstream timeout\n  at sync (core.ts:12)',
                traceId: 'abcdef1234567890abcdef1234567890',
                scope: 'workspace',
                status: 502,
                originLabel: 'app',
              },
            ],
            nextCursor: null,
            retentionDays: 7,
            retentionCutoffAt: '2026-12-25T11:00:00.000Z',
            clampedToRetention: false,
            sampled: false,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/observability/traces/')) {
        return new Response(
          JSON.stringify({
            traceId: 'abcdef1234567890abcdef1234567890',
            spans: [
              {
                spanId: 'sp-1',
                traceId: 'abcdef1234567890abcdef1234567890',
                scope: 'workspace',
                kind: 'http',
                name: 'POST /api/cores/:coreId/sync',
                status: 'error',
                statusCode: 502,
                startedAt: '2027-01-01T11:00:00.000Z',
                endedAt: '2027-01-01T11:00:00.042Z',
                durationMs: 42,
                isRemoteObserved: false,
              },
              {
                spanId: 'sp-2',
                parentSpanId: 'sp-1',
                traceId: 'abcdef1234567890abcdef1234567890',
                scope: 'workspace',
                kind: 'core_http',
                name: 'core GET /api/v1/state',
                status: 'error',
                startedAt: '2027-01-01T11:00:00.005Z',
                endedAt: '2027-01-01T11:00:00.040Z',
                durationMs: 35,
                isRemoteObserved: true,
              },
            ],
            logs: [],
            retentionDays: 7,
            retentionCutoffAt: '2026-12-25T11:00:00.000Z',
            incomplete: true,
            incompleteReasons: ['Upstream Core HTTP latency is App-observed; no remote Core spans.'],
            coreDiagnosticsAvailable: true,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          items: [],
          nextCursor: null,
          retentionDays: 7,
          retentionCutoffAt: '2026-12-25T11:00:00.000Z',
          clampedToRetention: false,
          sampled: false,
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<ObservabilityView token="tok-1" workspaceId="ws-a" />);

    expect(await screen.findByText('POST /api/cores/c1/sync failed: upstream timeout')).toBeTruthy();
    expect(screen.getByText('7d rolling retention')).toBeTruthy();
    expect(screen.getByText('42 ms')).toBeTruthy();

    // Open detail drawer
    fireEvent.click(screen.getByText('POST /api/cores/c1/sync failed: upstream timeout'));
    expect((await screen.findAllByText('Core socket timed out after 5000ms')).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'View Trace' })[0]);

    // Waterfall renders with App-observed badge & partial reason
    expect(await screen.findByText('App-observed')).toBeTruthy();
    expect(screen.getByText('Upstream Core HTTP latency is App-observed; no remote Core spans.')).toBeTruthy();

    // Switch workspace -> clears stale data
    rerender(<ObservabilityView token="tok-1" workspaceId="ws-b" />);
    await waitFor(() => {
      expect(screen.queryByText('App-observed')).toBeNull();
    });
  });

  it('uses 50/page by default, supports 25/50/100 page sizes, cursor pagination, and relative stack/duration formatting', async () => {
    const { formatDurationMs, formatRelativeStackTrace } = await import(
      '../../../src/features/observability/formatting.ts'
    );
    expect(formatDurationMs(42)).toBe('42 ms');
    expect(formatDurationMs(1420)).toBe('1.42 s');
    expect(formatRelativeStackTrace('at sync (/home/antigravity/Masih-Awam/RuangKit/apps/server/src/server.ts:10:5)')).toBe(
      'at sync (apps/server/src/server.ts:10:5)'
    );

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/api/observability/summary')) {
        return new Response(
          JSON.stringify({
            windowHours: 24,
            retentionDays: 7,
            retentionCutoffAt: '2026-12-25T11:00:00.000Z',
            totalLogs: 2,
            errorLogs: 0,
            warnLogs: 0,
            totalSpans: 1,
            errorSpans: 0,
            p95DurationMs: 1250,
            sampled: false,
            sampleRate: 1,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/observability/logs')) {
        const isCursorPage = url.includes('cursor=cur-1');
        return new Response(
          JSON.stringify({
            items: [
              {
                eventId: isCursorPage ? 'ev-older' : 'ev-newer',
                occurredAt: isCursorPage ? '2027-01-01T10:00:00.000Z' : '2027-01-01T11:00:00.000Z',
                severity: 'info',
                source: 'http',
                eventName: 'http.ok',
                message: isCursorPage ? 'Older paged event' : 'Newest paged event',
                scope: 'workspace',
                originLabel: 'app',
              },
            ],
            nextCursor: isCursorPage ? null : 'cur-1',
            retentionDays: 7,
            retentionCutoffAt: '2026-12-25T11:00:00.000Z',
            clampedToRetention: false,
            sampled: false,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          items: [],
          nextCursor: null,
          retentionDays: 7,
          retentionCutoffAt: '2026-12-25T11:00:00.000Z',
          clampedToRetention: false,
          sampled: false,
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ObservabilityView token="tok-1" workspaceId="ws-a" />);
    expect(await screen.findByText('Newest paged event')).toBeTruthy();
    expect(screen.getByText('1.25 s')).toBeTruthy();
    expect(requestedUrls.some((u) => u.includes('/api/observability/logs?') && u.includes('limit=50'))).toBe(true);

    // Load older logs via cursor
    fireEvent.click(screen.getByRole('button', { name: 'Load older logs' }));
    expect(await screen.findByText('Older paged event')).toBeTruthy();
    expect(requestedUrls.some((u) => u.includes('cursor=cur-1') && u.includes('limit=50'))).toBe(true);

    // Change page size to 25
    fireEvent.click(screen.getByRole('combobox', { name: 'Page size' }));
    fireEvent.click(screen.getByRole('option', { name: '25 / page' }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('/api/observability/logs?') && u.includes('limit=25'))).toBe(true);
    });
  });
});
