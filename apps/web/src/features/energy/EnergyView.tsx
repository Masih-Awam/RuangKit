import React, { useEffect, useRef, useState } from 'react';
import { Download, Gauge, Zap } from 'lucide-react';
import { AppState, createTraceparent, type HistoryEnergyResponse } from '@ruangkit/contracts';
import { calculateActiveWatts, calculateEnergySummary, serializeCsvRows } from '../../shared/utils/iotHelpers.ts';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';

const METER_PAGE_SIZES = [6, 12, 24] as const;
const MAX_CHART_BARS = 24;

interface EnergyDisplayPoint {
  label: string;
  timestamp: string;
  sourceKey: string;
  kwh: number | null;
  watt: number | null;
  minWatt: number | null;
  maxWatt: number | null;
  hasReset: boolean;
  hasGap: boolean;
  maxKwh: number;
}

/**
 * Range-aware aggregation for chart bars when the returned series exceeds
 * `maxBars`. Preserves kWh sums, average/min/max watt statistics, and
 * reset/gap flags across merged contiguous buckets.
 */
export function aggregateEnergySeries(items: EnergyDisplayPoint[], maxBars: number): EnergyDisplayPoint[] {
  if (items.length === 0) return items;

  // Step 1: Merge concurrent meters sharing the same bucket timestamp by summing kWh and power.
  const byTimestamp = new Map<string, EnergyDisplayPoint[]>();
  for (const point of items) {
    const group = byTimestamp.get(point.timestamp);
    if (group) group.push(point);
    else byTimestamp.set(point.timestamp, [point]);
  }

  const perTimestamp: EnergyDisplayPoint[] = [];
  for (const group of byTimestamp.values()) {
    if (group.length === 1) {
      perTimestamp.push(group[0]);
      continue;
    }
    const kwhVals = group.map((p) => p.kwh).filter((v): v is number => v !== null);
    const wattVals = group.map((p) => p.watt).filter((v): v is number => v !== null);
    const minVals = group.map((p) => p.minWatt).filter((v): v is number => v !== null);
    const maxVals = group.map((p) => p.maxWatt).filter((v): v is number => v !== null);
    const first = group[0];
    const sameSource = group.every((p) => p.sourceKey === first.sourceKey);
    perTimestamp.push({
      label: first.label,
      timestamp: first.timestamp,
      sourceKey: sameSource ? first.sourceKey : 'all',
      kwh: kwhVals.length > 0 ? Number(kwhVals.reduce((a, b) => a + b, 0).toFixed(4)) : null,
      watt: wattVals.length > 0 ? Math.round(wattVals.reduce((a, b) => a + b, 0)) : null,
      // Independent per-meter min/max peaks are not simultaneous across distinct meters.
      minWatt: sameSource && minVals.length > 0 ? Math.min(...minVals) : null,
      maxWatt: sameSource && maxVals.length > 0 ? Math.max(...maxVals) : null,
      hasReset: group.some((p) => p.hasReset),
      hasGap: group.some((p) => p.hasGap),
      maxKwh: 0.1,
    });
  }

  if (perTimestamp.length <= maxBars) {
    const peakKwh = Math.max(0.1, ...perTimestamp.map((p) => p.kwh ?? 0));
    return perTimestamp.map((p) => ({ ...p, maxKwh: peakKwh }));
  }

  // Step 2: Reduce > maxBars chronological buckets by summing kWh and averaging power.
  const chunkSize = Math.ceil(perTimestamp.length / maxBars);
  const aggregated: EnergyDisplayPoint[] = [];

  for (let i = 0; i < perTimestamp.length; i += chunkSize) {
    const chunk = perTimestamp.slice(i, i + chunkSize);
    const kwhVals = chunk.map((p) => p.kwh).filter((v): v is number => v !== null);
    const wattVals = chunk.map((p) => p.watt).filter((v): v is number => v !== null);
    const minVals = chunk.map((p) => p.minWatt).filter((v): v is number => v !== null);
    const maxVals = chunk.map((p) => p.maxWatt).filter((v): v is number => v !== null);

    const kwhSum = kwhVals.length > 0 ? Number(kwhVals.reduce((a, b) => a + b, 0).toFixed(4)) : null;
    const wattAvg = wattVals.length > 0 ? Math.round(wattVals.reduce((a, b) => a + b, 0) / wattVals.length) : null;
    const first = chunk[0];
    const last = chunk[chunk.length - 1];

    aggregated.push({
      label: chunk.length > 1 ? `${first.label}–${last.label}` : first.label,
      timestamp: first.timestamp,
      sourceKey: first.sourceKey,
      kwh: kwhSum,
      watt: wattAvg,
      minWatt: minVals.length > 0 ? Math.min(...minVals) : null,
      maxWatt: maxVals.length > 0 ? Math.max(...maxVals) : null,
      hasReset: chunk.some((p) => p.hasReset),
      hasGap: chunk.some((p) => p.hasGap),
      maxKwh: 0.1,
    });
  }

  const peakKwh = Math.max(0.1, ...aggregated.map((p) => p.kwh ?? 0));
  return aggregated.map((p) => ({ ...p, maxKwh: peakKwh }));
}

interface EnergyViewProps {
  state: AppState;
  token?: string;
  workspaceId?: string;
}

type EnergyPreset = 'today' | '7d' | '30d';

function presetRange(preset: EnergyPreset): { from: string; to: string; bucket: 'hour' | 'day' } {
  const now = new Date();
  const to = now.toISOString();
  if (preset === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { from: start.toISOString(), to, bucket: 'hour' };
  }
  const days = preset === '7d' ? 7 : 30;
  return { from: new Date(now.getTime() - days * 86_400_000).toISOString(), to, bucket: 'day' };
}

export const EnergyView: React.FC<EnergyViewProps> = ({ state, token, workspaceId }) => {
  const revokeTimersRef = useRef(new Map<number, string>());
  const [preset, setPreset] = useState<EnergyPreset>('7d');
  const [selectedMeter, setSelectedMeter] = useState('all');
  const [history, setHistory] = useState<HistoryEnergyResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const seqRef = useRef(0);
  const scopeRef = useRef(`${token ?? ''}::${workspaceId ?? ''}`);

  const series = state.energySeries;
  const summary = calculateEnergySummary(series);
  const activeWatts = calculateActiveWatts(state.devices);

  const totalBreakdown = state.energyBreakdown.reduce((s, b) => s + b.kwhTotal, 0);
  const meterPagination = usePagination({
    totalItems: state.energyBreakdown.length,
    initialPageSize: 6,
    pageSizeOptions: METER_PAGE_SIZES,
  });
  const visibleMeters = meterPagination.slicePage(state.energyBreakdown);

  useEffect(() => {
    const nextScope = `${token ?? ''}::${workspaceId ?? ''}`;
    if (scopeRef.current !== nextScope) {
      scopeRef.current = nextScope;
      setHistory(null);
      setError(null);
      setSelectedMeter('all');
    }
    if (!token) {
      setHistory(null);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    const controller = new AbortController();
    const { from, to, bucket } = presetRange(preset);
    const params = new URLSearchParams({ from, to, bucket, deviceId: selectedMeter });
    setLoading(true);
    setError(null);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, traceparent: createTraceparent() };
    if (workspaceId) headers['x-workspace-id'] = workspaceId;
    fetch(`/api/v1/history/energy?${params.toString()}`, {
      signal: controller.signal,
      headers,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as HistoryEnergyResponse;
      })
      .then((data) => {
        if (seqRef.current === seq) {
          setHistory(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || seqRef.current !== seq) return;
        setHistory(null);
        setError(err instanceof Error ? err.message : 'Failed to load energy history');
        setLoading(false);
      });
    return () => controller.abort();
  }, [preset, selectedMeter, token, workspaceId, retryNonce]);

  useEffect(() => () => {
    revokeTimersRef.current.forEach((url, timer) => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    });
    revokeTimersRef.current.clear();
  }, []);

  const displaySeries = history
    ? history.series.map((p) => {
        const localLabel = p.timestamp
          ? new Date(p.timestamp).toLocaleString([], preset === 'today' ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' })
          : p.bucketKey;
        const maxKwh = Math.max(0.1, ...history.series.map((x) => x.kwhDelta ?? 0));
        return { label: localLabel, timestamp: p.timestamp, sourceKey: p.sourceKey, kwh: p.kwhDelta, watt: p.avgWatt, minWatt: p.minWatt, maxWatt: p.maxWatt, hasReset: p.hasReset, hasGap: p.hasGap, maxKwh };
      })
    : (token || error ? [] : series.map((p) => ({ label: p.label, timestamp: p.label, sourceKey: 'live', kwh: p.kwh as number | null, watt: p.watt as number | null, minWatt: null as number | null, maxWatt: null as number | null, hasReset: false, hasGap: false, maxKwh: p.maxKwh })));

  const chartSeries = aggregateEnergySeries(displaySeries, MAX_CHART_BARS);

  const handleExport = () => {
    const csv = serializeCsvRows([
      ['Timestamp', 'Source', 'kWh Delta', 'Avg Watt', 'Min Watt', 'Max Watt', 'Reset', 'Gap'],
      ...displaySeries.map((p) => [
        p.timestamp,
        p.sourceKey,
        p.kwh === null ? '' : p.kwh,
        p.watt === null ? '' : p.watt,
        p.minWatt === null ? '' : p.minWatt,
        p.maxWatt === null ? '' : p.maxWatt,
        p.hasReset ? 'yes' : 'no',
        p.hasGap ? 'yes' : 'no',
      ]),
    ]);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ruangkit-energy.csv';
    a.click();
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      revokeTimersRef.current.delete(timer);
    }, 1000);
    revokeTimersRef.current.set(timer, url);
  };

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold text-ink tracking-[-0.015em]">
            Energy
          </h1>
          <p className="text-xs text-ink-muted tabular-nums">{activeWatts} W live</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(['today', '7d', '30d'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPreset(p)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                preset === p ? 'bg-ink text-surface' : 'bg-surface text-ink-muted rk-pill-shadow'
              }`}
            >
              {p === 'today' ? 'Today' : p === '7d' ? '7 days' : '30 days'}
            </button>
          ))}
          {history && history.meters.length > 1 && (
            <select
              aria-label="Filter energy meter"
              value={selectedMeter}
              onChange={(e) => setSelectedMeter(e.target.value)}
              className="px-3 py-1.5 rounded-full bg-surface text-xs font-semibold text-ink rk-pill-shadow"
            >
              <option value="all">All meters</option>
              {history.meters.map((m) => (
                <option key={m.deviceId} value={m.deviceId}>{m.deviceName}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 bg-surface px-4 py-2 rounded-full text-xs font-semibold text-ink rk-pill-shadow"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
        </div>
      </div>

      {/* Top Live Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rk-card p-5 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-full bg-warning-bg text-warning flex items-center justify-center">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs text-ink-muted">{history ? 'Avg Power' : 'Power'}</div>
            <div className="text-lg font-bold text-ink tabular-nums">
              {history
                ? (history.summary.avgWatt !== null ? `${Math.round(history.summary.avgWatt)} W` : '—')
                : `${summary.latestWatt} W`}
            </div>
          </div>
        </div>

        <div className="rk-card p-5 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-full bg-success-bg text-success flex items-center justify-center">
            <Gauge className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs text-ink-muted">{history ? 'Period Consumption' : 'Total Energy'}</div>
            <div className="text-lg font-bold text-ink tabular-nums">
              {history
                ? (history.summary.totalKwh !== null ? `${history.summary.totalKwh.toFixed(2)} kWh` : '—')
                : `${summary.latestKwh} kWh`}
            </div>
          </div>
        </div>

        <div className="rk-card p-5 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-full bg-secondary text-accent flex items-center justify-center">
            <Gauge className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs text-ink-muted">Meters</div>
            <div className="text-lg font-bold text-ink tabular-nums">
              {state.energyBreakdown.length} Active
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Live Telemetry Bar Trend */}
        <section className="lg:col-span-8 rk-card p-5">
          <h2 className="text-sm font-semibold text-ink mb-4">
            Telemetry Samples
          </h2>
          {loading && <div className="text-xs text-ink-muted mb-2">Loading…</div>}
          {error && (
            <div className="text-xs text-error mb-2 flex items-center gap-2">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="underline font-semibold"
              >
                Retry
              </button>
            </div>
          )}
          {chartSeries.length === 0 ? (
            <div className="h-44 flex items-center justify-center text-xs text-ink-muted">
              {token ? 'No persisted energy history for this range.' : 'Waiting for meter packets...'}
            </div>
          ) : (
            <div className="grid grid-cols-6 sm:grid-cols-12 gap-2 items-end h-44 pt-4">
              {chartSeries.map((pt, idx) => {
                const kwhVal = pt.kwh ?? 0;
                const wattVal = pt.watt ?? 0;
                const metricPct = pt.kwh !== null
                  ? (kwhVal <= 0 ? 0 : Math.min(100, (kwhVal / Math.max(0.001, pt.maxKwh)) * 100))
                  : (wattVal <= 0 ? 0 : Math.min(100, (wattVal / Math.max(1, history?.summary.peakWatt ?? wattVal)) * 100));
                const isPeak = metricPct >= 80;
                return (
                  <div key={`${pt.label}-${idx}`} className="flex flex-col items-center h-full justify-end">
                    <div className="w-full max-w-[28px] h-32 rounded-xl bg-secondary flex items-end p-0.5">
                      <div
                        style={{ height: `${metricPct}%` }}
                        className={`w-full rounded-[10px] ${
                          isPeak ? 'bg-error' : 'bg-accent'
                        }`}
                      />
                    </div>
                    <span className="text-[9px] text-ink-muted mt-1.5 font-mono truncate max-w-full">
                      {pt.label.slice(0, 6)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Meter Breakdown */}
        <section className="lg:col-span-4 rk-card p-5 space-y-3">
          <h2 className="text-sm font-semibold text-ink">Meters</h2>
          {state.energyBreakdown.length === 0 ? (
            <div className="text-xs text-ink-muted">No meter telemetry yet.</div>
          ) : (
            <div className="space-y-3">
              {visibleMeters.map((item) => {
                const pct = totalBreakdown > 0 ? Math.round((item.kwhTotal / totalBreakdown) * 100) : 0;
                return (
                  <div key={item.id} className="rounded-2xl bg-surface-subtle p-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold text-ink">
                      <span className="truncate">{item.name}</span>
                      <span className="tabular-nums shrink-0">{item.kwhTotal} kWh</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-bar-muted overflow-hidden">
                      <div
                        style={{ width: `${Math.max(4, pct)}%`, backgroundColor: item.color || 'var(--rk-accent)' }}
                        className="h-full rounded-full"
                      />
                    </div>
                    <div className="flex justify-between text-[11px] text-ink-muted tabular-nums">
                      <span>{item.wattNow} W</span>
                      <span>{pct}%</span>
                    </div>
                  </div>
                );
              })}
              <Pagination
                page={meterPagination.page}
                pageCount={meterPagination.pageCount}
                pageSize={meterPagination.pageSize}
                totalItems={state.energyBreakdown.length}
                pageSizeOptions={METER_PAGE_SIZES}
                onPageChange={meterPagination.setPage}
                onPageSizeChange={meterPagination.setPageSize}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
