import React from 'react';
import { AlertTriangle, Check, Copy, Info } from 'lucide-react';
import type { ObservabilityLogEvent, ObservabilitySpan, ObservabilityTraceDetailResponse } from '@ruangkit/contracts';

interface TraceWaterfallProps {
  detail: ObservabilityTraceDetailResponse;
  copiedId: string | null;
  onCopyTraceId: (traceId: string) => void;
  onSelectLog: (log: ObservabilityLogEvent) => void;
}

function buildDepthMap(spans: ObservabilitySpan[]): Map<string, number> {
  const byId = new Map(spans.map((s) => [s.spanId, s]));
  const depthMap = new Map<string, number>();

  const getDepth = (spanId: string, seen = new Set<string>()): number => {
    if (depthMap.has(spanId)) return depthMap.get(spanId)!;
    if (seen.has(spanId)) return 0;
    seen.add(spanId);
    const span = byId.get(spanId);
    if (!span?.parentSpanId || !byId.has(span.parentSpanId)) {
      depthMap.set(spanId, 0);
      return 0;
    }
    const d = Math.min(6, getDepth(span.parentSpanId, seen) + 1);
    depthMap.set(spanId, d);
    return d;
  };

  for (const s of spans) getDepth(s.spanId);
  return depthMap;
}

export const TraceWaterfall: React.FC<TraceWaterfallProps> = ({
  detail,
  copiedId,
  onCopyTraceId,
  onSelectLog,
}) => {
  const startTimes = detail.spans.map((s) => Date.parse(s.startedAt)).filter(Number.isFinite);
  const endTimes = detail.spans.map((s) => Date.parse(s.endedAt)).filter(Number.isFinite);
  const minStart = startTimes.length > 0 ? Math.min(...startTimes) : 0;
  const maxEnd = endTimes.length > 0 ? Math.max(...endTimes) : minStart + 1;
  const totalMs = Math.max(1, maxEnd - minStart);
  const depthMap = buildDepthMap(detail.spans);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
        <div className="min-w-0">
          <div className="text-[11px] text-ink-muted uppercase tracking-wide font-semibold">Trace ID</div>
          <div className="font-mono text-xs text-ink break-all">{detail.traceId}</div>
        </div>
        <button
          type="button"
          onClick={() => onCopyTraceId(detail.traceId)}
          className="px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold flex items-center gap-1.5 shrink-0"
        >
          {copiedId === detail.traceId ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
          {copiedId === detail.traceId ? 'Copied' : 'Copy ID'}
        </button>
      </div>

      {detail.incomplete && detail.incompleteReasons.length > 0 && (
        <div className="rounded-xl border border-warning-border bg-warning-bg text-warning p-3 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-semibold">Partial / Observed Trace</div>
            {detail.incompleteReasons.map((reason, idx) => (
              <div key={idx}>{reason}</div>
            ))}
          </div>
        </div>
      )}

      {detail.spans.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface-subtle p-4 text-xs text-ink-muted flex items-center gap-2">
          <Info className="w-4 h-4 shrink-0" />
          No measured spans recorded for this trace. Correlated log events are shown below.
        </div>
      ) : (
        <div className="space-y-1.5">
          {detail.spans.map((span) => {
            const depth = depthMap.get(span.spanId) ?? 0;
            const spanStart = Date.parse(span.startedAt);
            const leftPct = Math.max(0, Math.min(96, ((spanStart - minStart) / totalMs) * 100));
            const widthPct = Math.max(2, Math.min(100 - leftPct, (Math.max(1, span.durationMs) / totalMs) * 100));
            const isError = span.status === 'error';

            return (
              <div
                key={span.spanId}
                className="rounded-xl border border-border bg-surface-subtle px-3 py-2 text-xs grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_180px_72px] gap-2 items-center"
              >
                <div className="min-w-0 flex items-center gap-2" style={{ paddingLeft: `${depth * 14}px` }}>
                  <span
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0 ${
                      isError ? 'bg-error-bg text-error border border-error-border' : 'bg-secondary text-ink-muted'
                    }`}
                  >
                    {span.kind}
                  </span>
                  <span className="font-mono text-ink truncate" title={span.name}>
                    {span.name}
                  </span>
                  {span.isRemoteObserved && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-info-bg text-info border border-info-border shrink-0">
                      App-observed
                    </span>
                  )}
                </div>

                <div className="h-2.5 rounded-full bg-bar-muted relative overflow-hidden">
                  <div
                    className={`h-full rounded-full ${isError ? 'bg-error-solid' : 'bg-accent'}`}
                    style={{ marginLeft: `${leftPct}%`, width: `${widthPct}%` }}
                  />
                </div>

                <div className="text-right font-mono text-[11px] text-ink-muted">
                  {span.durationMs} ms
                </div>
              </div>
            );
          })}
        </div>
      )}

      {detail.logs.length > 0 && (
        <div className="space-y-2 pt-2">
          <div className="text-xs font-semibold text-ink">
            Correlated Events ({detail.logs.length})
          </div>
          <div className="space-y-1.5">
            {detail.logs.map((log) => (
              <button
                key={log.eventId}
                type="button"
                onClick={() => onSelectLog(log)}
                className="w-full text-left rounded-xl border border-border bg-surface-subtle hover:bg-secondary px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-surface border border-border text-ink">
                    {log.severity}
                  </span>
                  <span className="font-mono text-[10px] text-ink-muted">{log.source}</span>
                  <span className="text-ink truncate">{log.message}</span>
                </div>
                <span className="font-mono text-[11px] text-ink-muted shrink-0" title={`UTC: ${log.occurredAt}`}>
                  {Number.isFinite(Date.parse(log.occurredAt))
                    ? new Date(log.occurredAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        hour12: false,
                      })
                    : log.occurredAt.slice(11, 19)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
