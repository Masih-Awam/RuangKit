import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Filter, Search } from 'lucide-react';
import { createTraceparent, extractTraceId, formatIsoDate, formatIsoTime } from '@ruangkit/contracts';
import { ActivityBadgeTone, AppState } from '@ruangkit/contracts';
import { filterActivityLogs, formatCsvLogs } from '../../shared/utils/iotHelpers.ts';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';

interface ActivityViewProps {
  state: AppState;
  token?: string;
}

const ACTIVITY_PAGE_SIZES = [8, 15] as const;

const BADGE_CLASSES: Record<ActivityBadgeTone, string> = {
  yellow: 'border border-warning-border bg-warning-bg text-warning',
  green: 'border border-success-border bg-success-bg text-success',
  neutral: 'border border-border bg-secondary text-ink-muted',
  red: 'border border-error-border bg-error-bg text-error',
  blue: 'border border-info-border bg-info-bg text-info',
};

export const ActivityView: React.FC<ActivityViewProps> = ({ state, token }) => {
  const revokeTimersRef = useRef(new Map<number, string>());
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [persistedLogs, setPersistedLogs] = useState<AppState['activityLogs'] | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!token || (!fromDate && !toDate)) {
      setPersistedLogs(null);
      return;
    }
    const seq = ++seqRef.current;
    const controller = new AbortController();
    const params = new URLSearchParams({ page: '1', pageSize: '100' });
    if (fromDate) params.set('from', new Date(`${fromDate}T00:00:00`).toISOString());
    if (toDate) params.set('to', new Date(`${toDate}T23:59:59.999`).toISOString());
    if (sourceFilter !== 'all') params.set('source', sourceFilter);
    if (query.trim()) params.set('search', query.trim());
    fetch(`/api/v1/history/activity?${params.toString()}`, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as { items: AppState['activityLogs'] };
      })
      .then((data) => {
        if (seqRef.current === seq) setPersistedLogs(data.items);
      })
      .catch(() => {
        if (!controller.signal.aborted && seqRef.current === seq) setPersistedLogs(null);
      });
    return () => controller.abort();
  }, [fromDate, toDate, sourceFilter, query, token]);

  const filteredLogs = useMemo(
    () => filterActivityLogs(persistedLogs ?? state.activityLogs, query, sourceFilter),
    [persistedLogs, state.activityLogs, query, sourceFilter]
  );
  const pagination = usePagination({
    totalItems: filteredLogs.length,
    initialPageSize: 8,
    pageSizeOptions: ACTIVITY_PAGE_SIZES,
  });
  const pageLogs = pagination.slicePage(filteredLogs);

  useEffect(() => () => {
    revokeTimersRef.current.forEach((url, timer) => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    });
    revokeTimersRef.current.clear();
  }, []);

  const handleDownloadCsv = () => {
    const csv = formatCsvLogs(filteredLogs);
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
              pagination.resetPage();
            }}
            placeholder="Search..."
            aria-label="Search activity"
            className="w-full pl-11 pr-4 py-2.5 rounded-full bg-surface text-sm text-ink placeholder:text-ink-subtle rk-pill-shadow"
          />
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1.5 bg-surface px-3.5 py-2 rounded-full rk-pill-shadow">
            <Filter className="w-3.5 h-3.5 text-ink-muted" />
            <select
              aria-label="Filter source"
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                pagination.resetPage();
              }}
              className="text-xs font-medium text-ink bg-transparent"
            >
              <option value="all">All</option>
              <option value="MQTT">MQTT</option>
              <option value="WebSocket">WebSocket</option>
              <option value="Scene">Scene</option>
              <option value="Rule">Rule</option>
            </select>
          </div>

          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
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
            page={pagination.page}
            pageCount={pagination.pageCount}
            pageSize={pagination.pageSize}
            totalItems={filteredLogs.length}
            pageSizeOptions={ACTIVITY_PAGE_SIZES}
            onPageChange={pagination.setPage}
            onPageSizeChange={pagination.setPageSize}
            hideWhenSinglePage={false}
          />
          <p className="text-[10px] text-ink-muted">
            Retained workspace cache (latest events, not full history). CSV export includes all
            filtered cached records, not only this page.
          </p>
        </div>
      </div>
    </div>
  );
};
