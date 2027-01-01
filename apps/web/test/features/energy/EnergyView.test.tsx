// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { EnergyView } from '../../../src/features/energy/EnergyView.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('src/components/views/EnergyView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('renders empty and populated energy series/breakdown including peak bars and exports CSV', () => {
    const emptyState = createMockAppState({ energySeries: [], energyBreakdown: [] });
    const { rerender } = render(<EnergyView state={emptyState} />);
    expect(screen.getByText('Waiting for meter packets...')).toBeInTheDocument();
    expect(screen.getByText('No meter telemetry yet.')).toBeInTheDocument();

    const populated = createMockAppState({
      energySeries: [
        { label: '08:00', kwh: 0.5, watt: 120, maxKwh: 2.0 },
        { label: '09:00', kwh: 1.9, watt: 480, maxKwh: 2.0 },
      ],
      energyBreakdown: [
        { id: 'b1', name: 'Zero Meter', color: '', kwhTotal: 0, wattNow: 0 },
      ],
    });
    rerender(<EnergyView state={populated} />);
    expect(screen.getByText('Zero Meter')).toBeInTheDocument();
    expect(screen.getByText('0%')).toBeInTheDocument();

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:energy');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
    expect(createUrlSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeSpy).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1000));
    expect(revokeSpy).toHaveBeenCalledWith('blob:energy');

    const nonZeroBreakdown = createMockAppState({
      energySeries: populated.energySeries,
      energyBreakdown: [
        { id: 'b2', name: 'Main Panel', color: '#559129', kwhTotal: 10, wattNow: 480 },
      ],
    });
    rerender(<EnergyView state={nonZeroBreakdown} />);
    expect(screen.getByText('Main Panel')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
  });

  it('aggregates >24 energy series points preserving kWh sum, watt stats, and reset/gap flags', async () => {
    const { aggregateEnergySeries } = await import('../../../src/features/energy/EnergyView.tsx');
    const points = Array.from({ length: 30 }, (_, i) => ({
      label: `D${i + 1}`,
      timestamp: `2027-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
      sourceKey: 'm1',
      kwh: 1.5,
      watt: 100 + i,
      minWatt: 50,
      maxWatt: 200 + i,
      hasReset: i === 10,
      hasGap: i === 25,
      maxKwh: 1.5,
    }));

    const aggregated = aggregateEnergySeries(points, 24);
    expect(aggregated.length).toBeLessThanOrEqual(24);
    const totalKwh = aggregated.reduce((sum, p) => sum + (p.kwh ?? 0), 0);
    expect(totalKwh).toBeCloseTo(45.0, 4);
    expect(aggregated.some((p) => p.hasReset)).toBe(true);
    expect(aggregated.some((p) => p.hasGap)).toBe(true);
    expect(Math.max(...aggregated.map((p) => p.maxWatt ?? 0))).toBe(229);
  });

  it('merges multi-source rows at the same timestamp by summing kWh and concurrent watts before chunking', async () => {
    const { aggregateEnergySeries } = await import('../../../src/features/energy/EnergyView.tsx');
    const points = Array.from({ length: 30 }, (_, day) => {
      const ts = `2027-01-${String(day + 1).padStart(2, '0')}T00:00:00.000Z`;
      return [
        { label: `D${day + 1}`, timestamp: ts, sourceKey: 'm1', kwh: 1.0, watt: 100, minWatt: 80, maxWatt: 120, hasReset: false, hasGap: false, maxKwh: 2.0 },
        { label: `D${day + 1}`, timestamp: ts, sourceKey: 'm2', kwh: 2.0, watt: 250, minWatt: 200, maxWatt: 300, hasReset: day === 5, hasGap: false, maxKwh: 2.0 },
      ];
    }).flat();

    const aggregated = aggregateEnergySeries(points, 24);
    expect(aggregated.length).toBeLessThanOrEqual(24);
    expect(aggregated.reduce((sum, p) => sum + (p.kwh ?? 0), 0)).toBeCloseTo(90.0, 4);
    expect(aggregated.every((p) => p.watt === 350)).toBe(true);
    expect(aggregated.every((p) => p.minWatt === null && p.maxWatt === null)).toBe(true);
    expect(aggregated.some((p) => p.hasReset)).toBe(true);
  });

  it('scopes EnergyView requests by workspaceId and clears previous-workspace history immediately', async () => {
    let resolveWs2!: (value: Response) => void;
    const ws2Pending = new Promise<Response>((resolve) => {
      resolveWs2 = resolve;
    });
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.['x-workspace-id'] === 'ws-2') {
        return ws2Pending;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            from: '2027-01-01T00:00:00.000Z',
            to: '2027-01-02T00:00:00.000Z',
            bucket: 'day',
            meters: [{ sourceKey: 'm1', deviceId: 'm1', deviceName: 'Main', unit: 'W' }],
            summary: { avgWatt: 420, peakWatt: 600, totalKwh: 12.34, hasGap: false, hasReset: false },
            series: [
              {
                bucketKey: '2027-01-01',
                timestamp: '2027-01-01T00:00:00.000Z',
                sourceKey: 'm1',
                avgWatt: 420,
                minWatt: 300,
                maxWatt: 600,
                lastWatt: 410,
                kwhDelta: 12.34,
                sampleCount: 10,
                hasReset: false,
                hasGap: false,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(
      <EnergyView state={createMockAppState()} token="same-jwt-token" workspaceId="ws-1" />
    );
    await waitFor(() => expect(screen.getByText('12.34 kWh')).toBeInTheDocument());
    expect(screen.getByText('420 W')).toBeInTheDocument();

    rerender(
      <EnergyView state={createMockAppState()} token="same-jwt-token" workspaceId="ws-2" />
    );
    await waitFor(() => expect(screen.queryByText('12.34 kWh')).not.toBeInTheDocument());

    resolveWs2(
      new Response(
        JSON.stringify({
          from: '2027-01-01T00:00:00.000Z',
          to: '2027-01-02T00:00:00.000Z',
          bucket: 'day',
          meters: [],
          summary: { avgWatt: null, peakWatt: null, totalKwh: null, hasGap: false, hasReset: false },
          series: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    await waitFor(() => expect(screen.getByText('No persisted energy history for this range.')).toBeInTheDocument());
  });
});
