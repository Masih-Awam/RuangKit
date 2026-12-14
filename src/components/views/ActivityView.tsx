import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Filter, Search } from 'lucide-react';
import { extractTraceId, formatIsoDate, formatIsoTime } from '../../domain/standards';
import { ActivityBadgeTone, AppState } from '../../types/iot';
import { filterActivityLogs, formatCsvLogs } from '../../utils/iotHelpers';

interface ActivityViewProps {
  state: AppState;
}

const BADGE_CLASSES: Record<ActivityBadgeTone, string> = {
  yellow: 'bg-[#FFF5B8] text-[#7A5E00]',
  green: 'bg-[#7CE052] text-[#113D09]',
  neutral: 'bg-[#ECEEF3] text-[#4C5260]',
  red: 'bg-[#F85A5A] text-white',
  blue: 'bg-[#DDE8FF] text-[#2853C4]',
};

export const ActivityView: React.FC<ActivityViewProps> = ({ state }) => {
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

  const handleDownloadCsv = () => {
    const csv = formatCsvLogs(filteredLogs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ruangkit-activity.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <h1 className="text-[22px] font-semibold text-[#1A1C20] tracking-[-0.015em]">Activity</h1>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[160px] w-full sm:w-auto max-w-md">
          <Search className="w-4 h-4 text-[#8C92A0] absolute left-4 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search..."
            aria-label="Search activity"
            className="w-full pl-11 pr-4 py-2.5 rounded-full bg-white text-sm text-[#1A1C20] placeholder-[#9CA3B2] shadow-[0_2px_10px_rgba(20,24,38,0.035)] outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1.5 bg-white px-3.5 py-2 rounded-full shadow-[0_2px_10px_rgba(20,24,38,0.035)]">
            <Filter className="w-3.5 h-3.5 text-[#7C828E]" />
            <select
              aria-label="Filter source"
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPage(1);
              }}
              className="text-xs font-medium text-[#1A1C20] bg-transparent outline-none"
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
            className="w-10 h-10 rounded-full bg-white hover:bg-[#1A1C20] text-[#1A1C20] hover:text-white shadow-[0_2px_10px_rgba(20,24,38,0.035)] flex items-center justify-center transition-colors"
          >
            <Download className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="rk-card overflow-hidden">
        <div className="md:hidden divide-y divide-[#F2F4F8]">
          {pageLogs.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-[#8C92A0]">No events.</div>
          ) : (
            pageLogs.map((log) => (
              <div key={log.id} className="p-4 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#1A1C20] truncate">
                      {log.deviceOrPlace}
                    </div>
                    <div className="text-xs text-[#8C92A0] truncate">
                      {log.source} · {log.sourceDetail}
                    </div>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold shrink-0 ${BADGE_CLASSES[log.badgeTone]}`}
                  >
                    {log.statusLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#8C92A0] font-mono">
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
              <tr className="border-b border-[#F0F2F6] text-[12px] font-medium text-[#8C92A0]">
                <th className="py-3.5 px-5 font-medium">ISO Time</th>
                <th className="py-3.5 px-5 font-medium">Device</th>
                <th className="py-3.5 px-5 font-medium">Source</th>
                <th className="py-3.5 px-5 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F4F6FA]">
              {pageLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-xs text-[#8C92A0]">
                    No events.
                  </td>
                </tr>
              ) : (
                pageLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#FAFBFD] transition-colors">
                    <td className="py-3 px-5 align-top whitespace-nowrap font-mono">
                      <div className="text-xs font-medium text-[#1A1C20]">
                        {formatIsoDate(log.timestamp)}
                      </div>
                      <div className="text-[11px] text-[#8C92A0]">
                        {formatIsoTime(log.timestamp)}
                      </div>
                    </td>
                    <td className="py-3 px-5 align-top">
                      <div className="text-sm font-semibold text-[#1A1C20]">{log.deviceOrPlace}</div>
                      <div className="text-xs text-[#8C92A0]">{log.roomName}</div>
                    </td>
                    <td className="py-3 px-5 align-top">
                      <div className="text-sm font-medium text-[#1A1C20]">{log.source}</div>
                      <div className="text-xs text-[#8C92A0] font-mono">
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

        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-t border-[#F0F2F6] text-xs text-[#7C828E]">
          <div className="flex items-center gap-2">
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="bg-[#F4F6FA] rounded-lg px-2 py-1 font-semibold text-[#1A1C20]"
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
              className="w-8 h-8 rounded-full bg-[#F4F6FA] disabled:opacity-40 flex items-center justify-center"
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
              className="w-8 h-8 rounded-full bg-[#F4F6FA] disabled:opacity-40 flex items-center justify-center"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
