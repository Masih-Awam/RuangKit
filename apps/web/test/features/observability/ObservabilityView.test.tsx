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
            droppedLogs: 0,
            droppedSpans: 0,
            queueDepth: 0,
            maxQueueDepth: 4000,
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
    expect(await screen.findByText('Core socket timed out after 5000ms')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View Trace' }));

    // Waterfall renders with App-observed badge & partial reason
    expect(await screen.findByText('App-observed')).toBeTruthy();
    expect(screen.getByText('Upstream Core HTTP latency is App-observed; no remote Core spans.')).toBeTruthy();

    // Switch workspace -> clears stale data
    rerender(<ObservabilityView token="tok-1" workspaceId="ws-b" />);
    await waitFor(() => {
      expect(screen.queryByText('App-observed')).toBeNull();
    });
  });
});
