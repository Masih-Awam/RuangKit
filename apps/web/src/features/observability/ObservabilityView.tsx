import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Download,
  Pause,
  Play,
  RefreshCw,
  Search,
  Server,
  Terminal,
} from 'lucide-react';
import type {
  CoreNode,
  ObservabilityLogEvent,
  ObservabilitySeverity,
  ObservabilitySource,
  ObservabilitySummaryResponse,
  ObservabilityTraceDetailResponse,
  ObservabilityTraceSummary,
} from '@ruangkit/contracts';
import {
  exportObservabilityLogs,
  fetchCoreLogsOnDemand,
  fetchObservabilityLogs,
  fetchObservabilitySummary,
  fetchObservabilityTraceDetail,
  fetchObservabilityTraces,
} from '../../shared/infrastructure/observabilityClient.ts';
import { LogDetailDrawer } from './LogDetailDrawer.tsx';
import { TraceWaterfall } from './TraceWaterfall.tsx';

interface ObservabilityViewProps {
  token: string;
  workspaceId: string;
  cores?: CoreNode[];
  initialTraceId?: string | null;
  onNotifyError?: (title: string, message?: string) => void;
}

const TIME_WINDOWS = [
  { id: '15m', label: '15m', hours: 0.25 },
  { id: '1h', label: '1h', hours: 1 },
  { id: '6h', label: '6h', hours: 6 },
  { id: '24h', label: '24h', hours: 24 },
  { id: '7d', label: '7d', hours: 168 },
] as const;

type WindowId = (typeof TIME_WINDOWS)[number]['id'];

const SEVERITY_BADGES: Record<ObservabilitySeverity, string> = {
  fatal: 'bg-error-solid text-on-error',
  error: 'bg-error-bg text-error border border-error-border',
  warn: 'bg-warning-bg text-warning border border-warning-border',
  info: 'bg-info-bg text-info border border-info-border',
  debug: 'bg-secondary text-ink-muted',
};

export const ObservabilityView: React.FC<ObservabilityViewProps> = ({
  token,
  workspaceId,
  cores = [],
  initialTraceId = null,
  onNotifyError,
}) => {
  const [subTab, setSubTab] = useState<'logs' | 'traces'>(initialTraceId ? 'traces' : 'logs');
  const [windowId, setWindowId] = useState<WindowId>('24h');
  const [live, setLive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [severityFilter, setSeverityFilter] = useState<'all' | 'error' | 'warn' | 'info' | 'debug'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | ObservabilitySource>('all');

  const [summary, setSummary] = useState<ObservabilitySummaryResponse | null>(null);
  const [logs, setLogs] = useState<ObservabilityLogEvent[]>([]);
  const [logsCursor, setLogsCursor] = useState<string | null>(null);
  const [clampedRetention, setClampedRetention] = useState(false);
  const [selectedLog, setSelectedLog] = useState<ObservabilityLogEvent | null>(null);

  const [traces, setTraces] = useState<ObservabilityTraceSummary[]>([]);
  const [traceLookup, setTraceLookup] = useState(initialTraceId || '');
  const [traceDetail, setTraceDetail] = useState<ObservabilityTraceDetailResponse | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [fetchingCore, setFetchingCore] = useState(false);
  const [coreFetchNote, setCoreFetchNote] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const selectedWindow = TIME_WINDOWS.find((w) => w.id === windowId) ?? TIME_WINDOWS[3];

  const getFromIso = useCallback(() => {
    return new Date(Date.now() - selectedWindow.hours * 60 * 60 * 1000).toISOString();
  }, [selectedWindow.hours]);

  // Workspace switch clears stale data, live tail, and active selections immediately.
  useEffect(() => {
    abortRef.current?.abort();
    setLive(false);
    setLogs([]);
    setLogsCursor(null);
    setTraces([]);
    setTraceDetail(null);
    setSelectedLog(null);
    setSummary(null);
    setErrorMsg(null);
    setCoreFetchNote(null);
  }, [workspaceId]);

  useEffect(() => {
    if (initialTraceId) {
      setSubTab('traces');
      setTraceLookup(initialTraceId);
    }
  }, [initialTraceId]);

  const loadData = useCallback(async () => {
    if (!token || !workspaceId) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setErrorMsg(null);

    const from = getFromIso();
    const severityList: ObservabilitySeverity[] | undefined =
      severityFilter === 'all'
        ? undefined
        : severityFilter === 'error'
          ? ['error', 'fatal']
          : [severityFilter];
    const sourceList: ObservabilitySource[] | undefined =
      sourceFilter === 'all' ? undefined : [sourceFilter];

    try {
      const [sumRes, logsRes, tracesRes] = await Promise.all([
        fetchObservabilitySummary(token, workspaceId, Math.max(1, Math.ceil(selectedWindow.hours)), controller.signal),
        fetchObservabilityLogs(
          token,
          workspaceId,
          {
            from,
            severity: severityList,
            source: sourceList,
            search: searchInput.trim() || undefined,
            limit: 50,
          },
          controller.signal
        ),
        fetchObservabilityTraces(
          token,
          workspaceId,
          {
            from,
            search: searchInput.trim() || undefined,
            limit: 30,
          },
          controller.signal
        ),
      ]);
      if (controller.signal.aborted) return;
      setSummary(sumRes);
      setLogs(logsRes.items);
      setLogsCursor(logsRes.nextCursor);
      setClampedRetention(logsRes.clampedToRetention);
      setTraces(tracesRes.items);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'Failed to load observability data.';
      setErrorMsg(msg);
      onNotifyError?.('Observability load failed', msg);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [token, workspaceId, getFromIso, selectedWindow.hours, severityFilter, sourceFilter, searchInput, onNotifyError]);

  useEffect(() => {
    void loadData();
    return () => abortRef.current?.abort();
  }, [loadData]);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      void loadData();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [live, loadData]);

  const openTrace = useCallback(
    async (traceId: string) => {
      const clean = traceId.trim();
      if (!clean || !token || !workspaceId) return;
      setSubTab('traces');
      setTraceLookup(clean);
      setTraceLoading(true);
      setErrorMsg(null);
      try {
        const detail = await fetchObservabilityTraceDetail(token, workspaceId, clean);
        setTraceDetail(detail);
      } catch (err) {
        setTraceDetail(null);
        setErrorMsg(err instanceof Error ? err.message : 'Trace not found in 7-day window.');
      } finally {
        setTraceLoading(false);
      }
    },
    [token, workspaceId]
  );

  useEffect(() => {
    if (initialTraceId) {
      void openTrace(initialTraceId);
    }
  }, [initialTraceId, openTrace]);

  const handleLoadMore = async () => {
    if (!logsCursor || !token || !workspaceId) return;
    try {
      const next = await fetchObservabilityLogs(token, workspaceId, {
        from: getFromIso(),
        severity: severityFilter === 'all' ? undefined : severityFilter === 'error' ? ['error', 'fatal'] : [severityFilter],
        source: sourceFilter === 'all' ? undefined : [sourceFilter],
        search: searchInput.trim() || undefined,
        cursor: logsCursor,
        limit: 50,
      });
      setLogs((prev) => [...prev, ...next.items]);
      setLogsCursor(next.nextCursor);
    } catch (err) {
      onNotifyError?.('Load more failed', err instanceof Error ? err.message : 'Unable to load older logs.');
    }
  };

  const handleCopyTraceId = (traceId: string) => {
    void navigator.clipboard?.writeText(traceId).catch(() => {});
    setCopiedId(traceId);
    window.setTimeout(() => setCopiedId((cur) => (cur === traceId ? null : cur)), 1500);
  };

  const handleExport = async () => {
    try {
      const data = await exportObservabilityLogs(token, workspaceId, {
        from: getFromIso(),
        severity: severityFilter === 'all' ? undefined : severityFilter === 'error' ? ['error', 'fatal'] : [severityFilter],
        source: sourceFilter === 'all' ? undefined : [sourceFilter],
        search: searchInput.trim() || undefined,
      });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ruangkit-observability-${workspaceId.slice(0, 8)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      onNotifyError?.('Export failed', err instanceof Error ? err.message : 'Unable to export logs.');
    }
  };

  const handleFetchCoreLogs = async () => {
    const target = cores.find((c) => c.status === 'connected') ?? cores[0];
    if (!target) {
      setCoreFetchNote('No Core nodes configured in this workspace.');
      return;
    }
    setFetchingCore(true);
    setCoreFetchNote(null);
    try {
      const res = await fetchCoreLogsOnDemand(token, workspaceId, target.id, 50);
      if (!res.available) {
        setCoreFetchNote(res.reason || `${target.name}: Core logs unavailable.`);
      } else {
        setCoreFetchNote(
          `${target.name}: fetched ${res.fetched}, queued ${res.queued} (${res.excluded} excluded).`
        );
        await loadData();
      }
    } catch (err) {
      setCoreFetchNote(err instanceof Error ? err.message : 'Core log fetch failed.');
    } finally {
      setFetchingCore(false);
    }
  };

  return (
    <div className="space-y-4 rk-animate-in">
      <section className="rk-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-success-bg text-success flex items-center justify-center shrink-0">
              <Terminal className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-ink">Observability Explorer</h2>
                <span className="px-2 py-0.5 rounded-full bg-secondary text-ink-muted text-[11px] font-mono">
                  7d rolling retention
                </span>
              </div>
              <p className="text-xs text-ink-muted">
                Structured App errors, W3C request spans, and authorized Core diagnostics.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-full bg-surface-subtle border border-border p-0.5">
              {TIME_WINDOWS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setWindowId(w.id)}
                  className={`px-2.5 py-1 rounded-full text-xs font-semibold transition-colors ${
                    windowId === w.id ? 'bg-primary text-on-primary' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setLive((v) => !v)}
              aria-pressed={live}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1.5 border ${
                live
                  ? 'bg-success-bg text-success border-success-border'
                  : 'bg-secondary text-ink border-transparent'
              }`}
            >
              {live ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {live ? 'Live (5s)' : 'Paused'}
            </button>

            <button
              type="button"
              onClick={() => void loadData()}
              aria-label="Refresh observability data"
              className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            {cores.length > 0 && (
              <button
                type="button"
                onClick={() => void handleFetchCoreLogs()}
                disabled={fetchingCore}
                className="px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Server className="w-3.5 h-3.5" />
                {fetchingCore ? 'Pulling Core…' : 'Pull Core Logs'}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleExport()}
              className="px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              Export
            </button>
          </div>
        </div>

        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl bg-surface-subtle border border-border px-3 py-2">
              <div className="text-[11px] text-ink-muted">Events ({summary.windowHours}h)</div>
              <div className="text-sm font-bold font-mono text-ink mt-0.5">{summary.totalLogs}</div>
            </div>
            <div className="rounded-xl bg-surface-subtle border border-border px-3 py-2">
              <div className="text-[11px] text-ink-muted">Errors / Warns</div>
              <div className="text-sm font-bold font-mono text-error mt-0.5">
                {summary.errorLogs} <span className="text-warning text-xs font-normal">/ {summary.warnLogs}</span>
              </div>
            </div>
            <div className="rounded-xl bg-surface-subtle border border-border px-3 py-2">
              <div className="text-[11px] text-ink-muted">
                Spans {summary.sampled ? `(sampled ${Math.round(summary.sampleRate * 100)}%)` : ''}
              </div>
              <div className="text-sm font-bold font-mono text-ink mt-0.5">{summary.totalSpans}</div>
            </div>
            <div className="rounded-xl bg-surface-subtle border border-border px-3 py-2">
              <div className="text-[11px] text-ink-muted">p95 Latency</div>
              <div className="text-sm font-bold font-mono text-ink mt-0.5">
                {summary.p95DurationMs !== null ? `${summary.p95DurationMs} ms` : '—'}
              </div>
            </div>
          </div>
        )}

        {(clampedRetention || coreFetchNote) && (
          <div className="text-[11px] font-mono text-ink-muted flex flex-wrap gap-3">
            {clampedRetention && <span>Window clamped to 7-day rolling retention cutoff.</span>}
            {coreFetchNote && <span className="text-ink">{coreFetchNote}</span>}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border">
          <div className="inline-flex rounded-full bg-surface-subtle border border-border p-0.5">
            <button
              type="button"
              onClick={() => setSubTab('logs')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold ${
                subTab === 'logs' ? 'bg-selected text-accent ring-1 ring-selected-border' : 'text-ink-muted'
              }`}
            >
              Logs ({logs.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('traces')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold ${
                subTab === 'traces' ? 'bg-selected text-accent ring-1 ring-selected-border' : 'text-ink-muted'
              }`}
            >
              Traces ({traces.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
            <div className="relative min-w-[180px] max-w-xs flex-1">
              <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search message, route, error..."
                aria-label="Search logs or traces"
                className="w-full pl-8 pr-3 py-1.5 rounded-full bg-surface-subtle border border-border text-xs text-ink placeholder:text-ink-subtle focus:outline-none focus:ring-1 focus:ring-focus"
              />
            </div>

            {subTab === 'logs' && (
              <>
                <select
                  aria-label="Filter by severity"
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value as typeof severityFilter)}
                  className="px-3 py-1.5 rounded-full bg-surface-subtle border border-border text-xs text-ink"
                >
                  <option value="all">All severities</option>
                  <option value="error">Error / Fatal</option>
                  <option value="warn">Warn</option>
                  <option value="info">Info</option>
                  <option value="debug">Debug</option>
                </select>
                <select
                  aria-label="Filter by source"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value as typeof sourceFilter)}
                  className="px-3 py-1.5 rounded-full bg-surface-subtle border border-border text-xs text-ink"
                >
                  <option value="all">All sources</option>
                  <option value="http">HTTP</option>
                  <option value="ws">WebSocket</option>
                  <option value="core">Core</option>
                  <option value="mqtt">MQTT</option>
                  <option value="nexus">Nexus</option>
                  <option value="job">Jobs</option>
                  <option value="browser">Browser</option>
                  <option value="app">App</option>
                </select>
              </>
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-error-border bg-error-bg text-error px-3.5 py-2.5 text-xs">
            {errorMsg}
          </div>
        )}

        {subTab === 'logs' ? (
          <div className={selectedLog ? 'grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_440px] gap-3 items-start' : 'space-y-2'}>
            <div className="space-y-2 min-w-0">
              {logs.length === 0 ? (
                <div className="rounded-xl border border-border bg-surface-subtle p-6 text-center text-xs text-ink-muted">
                  {loading ? 'Loading logs...' : 'No log events matched the current filters in the 7-day window.'}
                </div>
              ) : (
                <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
                  {logs.map((log) => {
                    const isSelected = selectedLog?.eventId === log.eventId;
                    const localTime = Number.isFinite(Date.parse(log.occurredAt))
                      ? new Date(log.occurredAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                          hour12: false,
                        })
                      : log.occurredAt.slice(11, 19);

                    return (
                      <div
                        key={log.eventId}
                        className={`px-3 py-2 transition-colors flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs ${
                          isSelected ? 'bg-selected' : 'bg-surface hover:bg-surface-subtle'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedLog(isSelected ? null : log)}
                          className="min-w-0 flex-1 text-left flex flex-wrap sm:flex-nowrap items-center gap-1.5"
                        >
                          <span
                            className="font-mono text-[11px] text-ink-muted shrink-0"
                            title={`UTC: ${log.occurredAt}`}
                          >
                            {localTime}
                          </span>
                          <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] uppercase font-semibold shrink-0 ${SEVERITY_BADGES[log.severity]}`}>
                            {log.severity}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-secondary text-ink-muted font-mono text-[10px] shrink-0">
                            {log.source}
                          </span>
                          {log.status && (
                            <span className="font-mono text-[11px] text-ink-muted shrink-0">{log.status}</span>
                          )}
                          <span className="text-ink font-mono text-[11px] truncate">{log.message}</span>
                        </button>

                        {log.traceId && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void openTrace(log.traceId!)}
                              className="px-2 py-0.5 rounded bg-secondary hover:bg-secondary-hover text-ink font-mono text-[11px]"
                            >
                              {log.traceId.slice(0, 8)}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyTraceId(log.traceId!)}
                              aria-label={`Copy trace ${log.traceId.slice(0, 8)}`}
                              className="w-6 h-6 rounded hover:bg-secondary flex items-center justify-center text-ink-muted"
                            >
                              {copiedId === log.traceId ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {logsCursor && (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => void handleLoadMore()}
                    className="px-4 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold"
                  >
                    Load older logs
                  </button>
                </div>
              )}
            </div>

            <LogDetailDrawer
              mode="split"
              log={selectedLog}
              copiedId={copiedId}
              onCopyTraceId={handleCopyTraceId}
              onOpenTrace={(id) => void openTrace(id)}
              onClose={() => setSelectedLog(null)}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-4">
            <div className="space-y-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void openTrace(traceLookup);
                }}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  value={traceLookup}
                  onChange={(e) => setTraceLookup(e.target.value)}
                  placeholder="Lookup Trace ID (8 or 32 hex)"
                  aria-label="Lookup Trace ID"
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-full bg-surface-subtle border border-border text-xs font-mono text-ink"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shrink-0"
                >
                  Find
                </button>
              </form>

              <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
                {traces.length === 0 ? (
                  <div className="rounded-xl border border-border bg-surface-subtle p-4 text-xs text-ink-muted text-center">
                    No measured traces in this window.
                  </div>
                ) : (
                  traces.map((t) => (
                    <button
                      key={t.traceId}
                      type="button"
                      onClick={() => void openTrace(t.traceId)}
                      className={`w-full text-left rounded-xl border px-3 py-2 text-xs transition-colors ${
                        traceDetail?.traceId === t.traceId
                          ? 'bg-selected border-selected-border text-ink'
                          : 'bg-surface-subtle border-border hover:bg-secondary text-ink'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold truncate">{t.rootSpanName}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0 ${
                            t.status === 'error' ? 'bg-error-bg text-error' : 'bg-success-bg text-success'
                          }`}
                        >
                          {t.statusCode ?? t.status}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-1 text-[11px] font-mono text-ink-muted">
                        <span>{t.traceId.slice(0, 8)} · {t.spanCount} spans</span>
                        <span>{t.durationMs} ms</span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-surface p-4 min-h-[260px]">
              {traceLoading ? (
                <div className="flex items-center justify-center h-40 text-xs text-ink-muted gap-2">
                  <Activity className="w-4 h-4 animate-pulse" />
                  Loading trace waterfall...
                </div>
              ) : traceDetail ? (
                <TraceWaterfall
                  detail={traceDetail}
                  copiedId={copiedId}
                  onCopyTraceId={handleCopyTraceId}
                  onSelectLog={setSelectedLog}
                />
              ) : (
                <div className="flex items-center justify-center h-40 text-xs text-ink-muted text-center">
                  Select a trace from the list or enter a Trace ID to inspect its waterfall and correlated logs.
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      <LogDetailDrawer
        mode="mobile-fullscreen"
        log={selectedLog}
        copiedId={copiedId}
        onCopyTraceId={handleCopyTraceId}
        onOpenTrace={(id) => {
          void openTrace(id);
          setSelectedLog(null);
        }}
        onClose={() => setSelectedLog(null)}
      />
    </div>
  );
};
