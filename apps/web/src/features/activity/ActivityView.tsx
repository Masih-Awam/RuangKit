import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Filter, Search } from 'lucide-react';
import { extractTraceId, formatIsoDate, formatIsoTime } from '@ruangkit/contracts';
import { ActivityBadgeTone, AppState } from '@ruangkit/contracts';
import { filterActivityLogs, formatCsvLogs } from '../../shared/utils/iotHelpers.ts';

interface ActivityViewProps {
  state: AppState;
}

const BADGE_CLASSES: Record<ActivityBadgeTone, string> = {
  yellow: 'bg-[#FEF3C7] text-[#92400E] dark:bg-[#3A2D12] dark:text-[#FCD34D]',
  green: 'bg-[#A3E635] text-[#14260D]',
  neutral: 'bg-[#EFF4F0] text-[#435246] dark:bg-[#232F28] dark:text-[#C5D1C8]',
  red: 'bg-[#D9482B] text-white',
  blue: 'bg-[#E5F4DE] text-[#457A20] dark:bg-[#1E3317] dark:text-[#8CE63C]',
};

export const ActivityView: React.FC<ActivityViewProps> = ({ state }) => {
  const revokeTimersRef = useRef(new Map<number, string>());
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [pageSize, setPageSize] = useState(8);
  const [page, setPage] = useState(1);

  const filteredLogs = useMemo(
    () => filterActivityLogs(state.activityLogs, query, sourceFilter),
    [state.activityLogs, query, sourceFilter]
  );

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageLogs = filteredLogs.slice((safePage - 1) * pageSize, safePage * pageSize);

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
      <h1 className="text-[22px] font-semibold text-[#142217] dark:text-[#EEF4EF] tracking-[-0.015em]">
        Activity
      </h1>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[160px] w-full sm:w-auto max-w-md">
          <Search className="w-4 h-4 text-[#6C796F] dark:text-[#98A69B] absolute left-4 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search..."
            aria-label="Search activity"
            className="w-full pl-11 pr-4 py-2.5 rounded-full bg-white dark:bg-[#161E1A] text-sm text-[#142217] dark:text-[#EEF4EF] placeholder-[#9AA79D] dark:placeholder-[#66756A] rk-pill-shadow outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1.5 bg-white dark:bg-[#161E1A] px-3.5 py-2 rounded-full rk-pill-shadow">
            <Filter className="w-3.5 h-3.5 text-[#6C796F] dark:text-[#98A69B]" />
            <select
              aria-label="Filter source"
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPage(1);
              }}
              className="text-xs font-medium text-[#142217] dark:text-[#EEF4EF] bg-transparent outline-none"
            >
              <option value="all">All</option>
              <option value="MQTT">MQTT</option>
              <option value="WebSocket">WebSocket</option>
              <option value="Scene">Scene</option>
              <option value="Rule">Rule</option>
            </select>
          </div>

          <button
            type="button"
            onClick={handleDownloadCsv}
            aria-label="Export CSV"
            className="w-10 h-10 rounded-full bg-white dark:bg-[#161E1A] hover:bg-[#559129] text-[#142217] dark:text-[#EEF4EF] hover:text-white rk-pill-shadow flex items-center justify-center transition-colors"
          >
            <Download className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="rk-card overflow-hidden">
        <div className="md:hidden divide-y divide-[#E3EAE4] dark:divide-[#2A362F]">
          {pageLogs.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
              No events.
            </div>
          ) : (
            pageLogs.map((log) => (
              <div key={log.id} className="p-4 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                      {log.deviceOrPlace}
                    </div>
                    <div className="text-xs text-[#6C796F] dark:text-[#98A69B] truncate">
                      {log.source} · {log.sourceDetail}
                    </div>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold shrink-0 ${BADGE_CLASSES[log.badgeTone]}`}
                  >
                    {log.statusLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#6C796F] dark:text-[#98A69B] font-mono">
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
              <tr className="border-b border-[#E3EAE4] dark:border-[#2A362F] text-[12px] font-medium text-[#6C796F] dark:text-[#98A69B]">
                <th className="py-3.5 px-5 font-medium">ISO Time</th>
                <th className="py-3.5 px-5 font-medium">Device</th>
                <th className="py-3.5 px-5 font-medium">Source</th>
                <th className="py-3.5 px-5 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF3EE] dark:divide-[#232F28]">
              {pageLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
                    No events.
                  </td>
                </tr>
              ) : (
                pageLogs.map((log) => (
                  <tr
                    key={log.id}
                    className="hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822] transition-colors"
                  >
                    <td className="py-3 px-5 align-top whitespace-nowrap font-mono">
                      <div className="text-xs font-medium text-[#142217] dark:text-[#EEF4EF]">
                        {formatIsoDate(log.timestamp)}
                      </div>
                      <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                        {formatIsoTime(log.timestamp)}
                      </div>
                    </td>
                    <td className="py-3 px-5 align-top">
                      <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
                        {log.deviceOrPlace}
                      </div>
                      <div className="text-xs text-[#6C796F] dark:text-[#98A69B]">{log.roomName}</div>
                    </td>
                    <td className="py-3 px-5 align-top">
                      <div className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF]">
                        {log.source}
                      </div>
                      <div className="text-xs text-[#6C796F] dark:text-[#98A69B] font-mono">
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

        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-t border-[#E3EAE4] dark:border-[#2A362F] text-xs text-[#6C796F] dark:text-[#98A69B]">
          <div className="flex items-center gap-2">
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="bg-[#EFF4F0] dark:bg-[#232F28] rounded-lg px-2 py-1 font-semibold text-[#142217] dark:text-[#EEF4EF]"
            >
              <option value={8}>8</option>
              <option value={15}>15</option>
            </select>
            <span className="tabular-nums">{filteredLogs.length} total</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="Previous"
              className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] disabled:opacity-40 flex items-center justify-center"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-2 tabular-nums">
              {safePage}/{totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              aria-label="Next"
              className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] disabled:opacity-40 flex items-center justify-center"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
