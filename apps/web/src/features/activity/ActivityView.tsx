import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Filter, Search } from 'lucide-react';
import { createTraceparent, extractTraceId, formatIsoDate, formatIsoTime, type HistoryActivityResponse } from '@ruangkit/contracts';
import { ActivityBadgeTone, AppState } from '@ruangkit/contracts';
import { filterActivityLogs, formatCsvLogs } from '../../shared/utils/iotHelpers.ts';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';
import { Select } from '../../shared/ui/Select.tsx';

interface ActivityViewProps {
  state: AppState;
  token?: string;
  workspaceId?: string;
}

const ACTIVITY_PAGE_SIZES = [8, 15, 25, 50, 100] as const;

const BADGE_CLASSES: Record<ActivityBadgeTone, string> = {
  yellow: 'border border-warning-border bg-warning-bg text-warning',
  green: 'border border-success-border bg-success-bg text-success',
  neutral: 'border border-border bg-secondary text-ink-muted',
  red: 'border border-error-border bg-error-bg text-error',
  blue: 'border border-info-border bg-info-bg text-info',
};

export const ActivityView: React.FC<ActivityViewProps> = ({ state, token, workspaceId }) => {
  const revokeTimersRef = useRef(new Map<number, string>());
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [persistedPage, setPersistedPage] = useState<HistoryActivityResponse | null>(null);
  const [serverPage, setServerPage] = useState(1);
  const [serverPageSize, setServerPageSize] = useState<number>(25);
  const [activeCursor, setActiveCursor] = useState<string | null>(null);
  const [cursorTrail, setCursorTrail] = useState<Array<string | null>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const seqRef = useRef(0);
  const exportSeqRef = useRef(0);
  const exportAbortRef = useRef<AbortController | null>(null);

  const scopeKey = JSON.stringify([fromDate, toDate, sourceFilter, query, token ?? '', workspaceId ?? '']);
  const [appliedScopeKey, setAppliedScopeKey] = useState(scopeKey);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  const buildActivityParams = (page: number, pageSize: number, cursor?: string | null) => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (cursor) params.set('cursor', cursor);
    if (fromDate) params.set('from', new Date(`${fromDate}T00:00:00`).toISOString());
    if (toDate) params.set('to', new Date(`${toDate}T23:59:59.999`).toISOString());
    if (sourceFilter !== 'all') params.set('source', sourceFilter);
    if (query.trim()) params.set('search', query.trim());
    return params;
  };

  // Reset cursor pagination and clear stale workspace data whenever scope changes.
  useEffect(() => {
    if (scopeKey === appliedScopeKey) return;
    exportAbortRef.current?.abort();
    exportSeqRef.current += 1;
    setAppliedScopeKey(scopeKey);
    setPersistedPage(null);
    setError(null);
    setServerPage(1);
    setActiveCursor(null);
    setCursorTrail([]);
  }, [scopeKey, appliedScopeKey]);

  useEffect(() => {
    if (!token) {
      setPersistedPage(null);
      setLoading(false);
      return;
    }
    if (scopeKey !== appliedScopeKey) return;
    const seq = ++seqRef.current;
    const controller = new AbortController();
    const params = buildActivityParams(serverPage, serverPageSize, activeCursor);
    setLoading(true);
    setError(null);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, traceparent: createTraceparent() };
    if (workspaceId) headers['x-workspace-id'] = workspaceId;
    fetch(`/api/v1/history/activity?${params.toString()}`, {
      signal: controller.signal,
      headers,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as HistoryActivityResponse;
      })
      .then((data) => {
        if (seqRef.current === seq) {
          setPersistedPage(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || seqRef.current !== seq) return;
        setPersistedPage(null);
        setError(err instanceof Error ? err.message : 'Failed to load activity history');
        setLoading(false);
      });
    return () => controller.abort();
  }, [scopeKey, appliedScopeKey, token, workspaceId, serverPage, serverPageSize, activeCursor, retryNonce]);

  const filteredLogs = useMemo(
    () => (token ? (persistedPage?.items ?? []) : filterActivityLogs(state.activityLogs, query, sourceFilter)),
    [token, persistedPage, state.activityLogs, query, sourceFilter]
  );
  const pagination = usePagination({
    totalItems: token ? (persistedPage?.total ?? 0) : filteredLogs.length,
    initialPageSize: 8,
    pageSizeOptions: ACTIVITY_PAGE_SIZES,
  });
  const pageLogs = token ? filteredLogs : pagination.slicePage(filteredLogs);

  useEffect(() => () => {
    exportAbortRef.current?.abort();
    revokeTimersRef.current.forEach((url, timer) => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    });
    revokeTimersRef.current.clear();
  }, []);

  const handleDownloadCsv = async () => {
    let exportItems = filteredLogs;
    if (token) {
      exportAbortRef.current?.abort();
      const controller = new AbortController();
      exportAbortRef.current = controller;
      const exportSeq = ++exportSeqRef.current;
      const exportScope = scopeKeyRef.current;
      const collected: AppState['activityLogs'] = [];
      let page = 1;
      const pageSize = 1000;
      try {
        while (page <= 10) {
          if (controller.signal.aborted || exportSeqRef.current !== exportSeq || scopeKeyRef.current !== exportScope) {
            return;
          }
          const params = buildActivityParams(page, pageSize);
          const headers: Record<string, string> = { Authorization: `Bearer ${token}`, traceparent: createTraceparent() };
          if (workspaceId) headers['x-workspace-id'] = workspaceId;
          const res = await fetch(`/api/v1/history/activity?${params.toString()}`, {
            signal: controller.signal,
            headers,
          });
          if (controller.signal.aborted || exportSeqRef.current !== exportSeq || scopeKeyRef.current !== exportScope) {
            return;
          }
          if (!res.ok) break;
          const data = (await res.json()) as HistoryActivityResponse;
          if (controller.signal.aborted || exportSeqRef.current !== exportSeq || scopeKeyRef.current !== exportScope) {
            return;
          }
          collected.push(...data.items);
          if (collected.length >= data.total || data.items.length < pageSize) break;
          page += 1;
        }
      } catch {
        return;
      }
      if (controller.signal.aborted || exportSeqRef.current !== exportSeq || scopeKeyRef.current !== exportScope) {
        return;
      }
      exportItems = collected;
    }
    const csv = formatCsvLogs(exportItems);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ruangkit-activity.csv';
    a.click();
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      revokeTimersRef.current.delete(timer);
    }, 1000);
    revokeTimersRef.current.set(timer, url);
  };

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <h1 className="text-[22px] font-semibold text-ink tracking-[-0.015em]">
        Activity
      </h1>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[160px] w-full sm:w-auto max-w-md">
          <Search className="w-4 h-4 text-ink-muted absolute left-4 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setServerPage(1);
              pagination.resetPage();
            }}
            placeholder="Search..."
            aria-label="Search activity"
            className="w-full pl-11 pr-4 py-2.5 rounded-full bg-surface text-sm text-ink placeholder:text-ink-subtle rk-pill-shadow"
          />
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1.5 bg-surface pl-3.5 pr-1 py-1 rounded-full rk-pill-shadow">
            <Filter className="w-3.5 h-3.5 text-ink-muted shrink-0" />
            <Select
              ariaLabel="Filter source"
              variant="pill"
              value={sourceFilter}
              onChange={(next) => {
                setSourceFilter(next);
                setServerPage(1);
                pagination.resetPage();
              }}
              options={[
                { value: 'all', label: 'All' },
                { value: 'MQTT', label: 'MQTT' },
                { value: 'WebSocket', label: 'WebSocket' },
                { value: 'Scene', label: 'Scene' },
                { value: 'Rule', label: 'Rule' },
              ]}
              className="!shadow-none !px-2 !py-1"
            />
          </div>

          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setServerPage(1);
              pagination.resetPage();
            }}
            aria-label="From date"
            className="px-3 py-2 rounded-full bg-surface text-xs text-ink rk-pill-shadow"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setServerPage(1);
              pagination.resetPage();
            }}
            aria-label="To date"
            className="px-3 py-2 rounded-full bg-surface text-xs text-ink rk-pill-shadow"
          />
          <button
            type="button"
            onClick={handleDownloadCsv}
            aria-label="Export CSV"
            className="w-10 h-10 rounded-full bg-surface hover:bg-secondary-hover text-ink border border-border rk-pill-shadow flex items-center justify-center transition-colors"
          >
            <Download className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="rk-card overflow-hidden">
        {loading && <div className="px-5 pt-3 text-xs text-ink-muted">Loading…</div>}
        {error && (
          <div className="px-5 pt-3 text-xs text-error flex items-center gap-2">
            <span>{error}</span>
            <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="underline font-semibold">
              Retry
            </button>
          </div>
        )}
        <div className="md:hidden divide-y divide-border">
          {pageLogs.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-ink-muted">
              No events.
            </div>
          ) : (
            pageLogs.map((log) => (
              <div key={log.id} className="p-4 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink truncate">
                      {log.deviceOrPlace}
                    </div>
                    <div className="text-xs text-ink-muted truncate">
                      {log.source} · {log.sourceDetail}
                    </div>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold shrink-0 ${BADGE_CLASSES[log.badgeTone]}`}
                  >
                    {log.statusLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-ink-muted font-mono">
                  <span>{log.traceparent ? `trace:${extractTraceId(log.traceparent)}` : ''}</span>
                  <span>
                    {formatIsoDate(log.timestamp)} {formatIsoTime(log.timestamp)}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border text-[12px] font-medium text-ink-muted">
                <th className="py-3.5 px-5 font-medium">ISO Time</th>
                <th className="py-3.5 px-5 font-medium">Device</th>
                <th className="py-3.5 px-5 font-medium">Source</th>
                <th className="py-3.5 px-5 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pageLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-xs text-ink-muted">
                    No events.
                  </td>
                </tr>
              ) : (
                pageLogs.map((log) => (
                  <tr
                    key={log.id}
                    className="hover:bg-surface-subtle transition-colors"
                  >
                    <td className="py-3 px-5 align-top whitespace-nowrap font-mono">
                      <div className="text-xs font-medium text-ink">
                        {formatIsoDate(log.timestamp)}
                      </div>
                      <div className="text-[11px] text-ink-muted">
                        {formatIsoTime(log.timestamp)}
                      </div>
                    </td>
                    <td className="py-3 px-5 align-top">
                      <div className="text-sm font-semibold text-ink">
                        {log.deviceOrPlace}
                      </div>
                      <div className="text-xs text-ink-muted">{log.roomName}</div>
                    </td>
                    <td className="py-3 px-5 align-top">
                      <div className="text-sm font-medium text-ink">
                        {log.source}
                      </div>
                      <div className="text-xs text-ink-muted font-mono">
                        {log.sourceDetail}
                        {log.traceparent ? ` · ${extractTraceId(log.traceparent)}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-5 align-middle text-right whitespace-nowrap">
                      <span
                        className={`inline-flex items-center justify-center min-w-[76px] px-3 py-1 rounded-full text-xs font-semibold ${BADGE_CLASSES[log.badgeTone]}`}
                      >
                        {log.statusLabel}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-border px-5 py-3 space-y-1.5 text-xs text-ink-muted">
          <Pagination
            page={token ? serverPage : pagination.page}
            pageCount={token ? Math.max(1, Math.ceil((persistedPage?.total ?? 0) / serverPageSize)) : pagination.pageCount}
            pageSize={token ? serverPageSize : pagination.pageSize}
            totalItems={token ? (persistedPage?.total ?? 0) : filteredLogs.length}
            pageSizeOptions={ACTIVITY_PAGE_SIZES}
            onPageChange={(p) => {
              if (token) {
                if (p === serverPage + 1 && persistedPage?.nextCursor) {
                  setCursorTrail((prev) => [...prev, activeCursor]);
                  setActiveCursor(persistedPage.nextCursor);
                  setServerPage(p);
                } else if (p === serverPage - 1 && cursorTrail.length > 0) {
                  const prevCursor = cursorTrail[cursorTrail.length - 1] ?? null;
                  setCursorTrail((prev) => prev.slice(0, -1));
                  setActiveCursor(prevCursor);
                  setServerPage(p);
                } else if (p === 1) {
                  setCursorTrail([]);
                  setActiveCursor(null);
                  setServerPage(1);
                }
              } else {
                pagination.setPage(p);
              }
            }}
            onPageSizeChange={(s) => {
              if (token) {
                setServerPageSize(s);
                setServerPage(1);
                setActiveCursor(null);
                setCursorTrail([]);
              } else {
                pagination.setPageSize(s);
              }
            }}
            hideWhenSinglePage={false}
          />
          <p className="text-[10px] text-ink-muted">
            {token
              ? 'Persisted server history. CSV export fetches all matching filtered records.'
              : 'Retained workspace cache (latest events, not full history). CSV export includes all filtered cached records, not only this page.'}
          </p>
        </div>
      </div>
    </div>
  );
};
