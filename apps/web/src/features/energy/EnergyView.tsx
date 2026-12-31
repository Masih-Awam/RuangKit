import React, { useEffect, useRef } from 'react';
import { Download, Gauge, Zap } from 'lucide-react';
import { AppState } from '@ruangkit/contracts';
import { calculateActiveWatts, calculateEnergySummary, serializeCsvRows } from '../../shared/utils/iotHelpers.ts';

interface EnergyViewProps {
  state: AppState;
}

export const EnergyView: React.FC<EnergyViewProps> = ({ state }) => {
  const revokeTimersRef = useRef(new Map<number, string>());
  const series = state.energySeries;
  const summary = calculateEnergySummary(series);
  const activeWatts = calculateActiveWatts(state.devices);

  const totalBreakdown = state.energyBreakdown.reduce((s, b) => s + b.kwhTotal, 0);

  useEffect(() => () => {
    revokeTimersRef.current.forEach((url, timer) => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    });
    revokeTimersRef.current.clear();
  }, []);

  const handleExport = () => {
    const csv = serializeCsvRows([['Timestamp', 'kWh', 'Watt'], ...series.map((p) => [p.label, p.kwh, p.watt])]);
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
        <button
          type="button"
          onClick={handleExport}
          className="inline-flex items-center gap-1.5 bg-surface px-4 py-2 rounded-full text-xs font-semibold text-ink rk-pill-shadow"
        >
          <Download className="w-3.5 h-3.5" /> CSV
        </button>
      </div>

      {/* Top Live Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rk-card p-5 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-full bg-warning-bg text-warning flex items-center justify-center">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs text-ink-muted">Power</div>
            <div className="text-lg font-bold text-ink tabular-nums">
              {summary.latestWatt} W
            </div>
          </div>
        </div>

        <div className="rk-card p-5 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-full bg-success-bg text-success flex items-center justify-center">
            <Gauge className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs text-ink-muted">Total Energy</div>
            <div className="text-lg font-bold text-ink tabular-nums">
              {summary.latestKwh} kWh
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
          {series.length === 0 ? (
            <div className="h-44 flex items-center justify-center text-xs text-ink-muted">
              Waiting for meter packets...
            </div>
          ) : (
            <div className="grid grid-cols-6 sm:grid-cols-12 gap-2 items-end h-44 pt-4">
              {series.map((pt, idx) => {
                const pct = Math.max(10, Math.min(100, (pt.kwh / Math.max(1, pt.maxKwh)) * 100));
                const isPeak = pct >= 80;
                return (
                  <div key={`${pt.label}-${idx}`} className="flex flex-col items-center h-full justify-end">
                    <div className="w-full max-w-[28px] h-32 rounded-xl bg-secondary flex items-end p-0.5">
                      <div
                        style={{ height: `${pct}%` }}
                        className={`w-full rounded-[10px] ${
                          isPeak ? 'bg-error' : 'bg-accent'
                        }`}
                      />
                    </div>
                    <span className="text-[9px] text-ink-muted mt-1.5 font-mono truncate max-w-full">
                      {pt.label.slice(0, 5)}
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
              {state.energyBreakdown.map((item) => {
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
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
