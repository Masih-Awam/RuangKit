import React, { useEffect, useState } from 'react';
import { Database, X } from 'lucide-react';
import type { CoreDbInspection } from '@ruangkit/contracts';
import { TableListSkeleton } from '../../shared/ui/Skeleton.tsx';

interface HardwareCoreDbPaneProps {
  activeCoreUrlSet: boolean;
  connected: boolean;
  hasActiveCore: boolean;
  dbLoading: boolean;
  dbSnapshot: CoreDbInspection | null;
  dbTable: string;
  setDbTable: (table: string) => void;
  inspectDb: (table: string) => Promise<void>;
}

export const HardwareCoreDbPane: React.FC<HardwareCoreDbPaneProps> = ({
  activeCoreUrlSet,
  connected,
  hasActiveCore,
  dbLoading,
  dbSnapshot,
  dbTable,
  setDbTable,
  inspectDb,
}) => {
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);
  const activeTableInfo = dbSnapshot?.tables.find((table) => table.name === dbSnapshot.activeTable);

  useEffect(() => {
    setSelectedRowIdx(null);
  }, [dbSnapshot?.activeTable, dbSnapshot?.rows]);

  const rows = dbSnapshot?.rows ?? [];
  const columns = rows.length > 0 && typeof rows[0] === 'object' && rows[0] !== null
    ? Object.keys(rows[0] as Record<string, unknown>).slice(0, 8)
    : [];
  const selectedRow = selectedRowIdx !== null ? rows[selectedRowIdx] ?? null : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {dbSnapshot?.tables.length ? (
            dbSnapshot.tables.map((tbl) => (
              <button
                key={tbl.name}
                type="button"
                disabled={!hasActiveCore || !connected || dbLoading}
                onClick={async () => {
                  setDbTable(tbl.name);
                  await inspectDb(tbl.name);
                }}
                className={`px-3 py-1 rounded-full text-[11px] font-mono font-semibold disabled:opacity-40 transition-colors ${
                  dbTable === tbl.name
                    ? 'border border-selected-border bg-selected text-ink'
                    : 'bg-secondary text-ink-muted hover:text-ink'
                }`}
              >
                {tbl.name} ({tbl.rowCount})
              </button>
            ))
          ) : (
            <span className="text-[11px] text-ink-muted">
              Load live Core SQLite schema with Refresh.
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={!hasActiveCore || !connected || dbLoading}
          onClick={() => void inspectDb(dbTable)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-secondary text-xs font-semibold text-ink disabled:opacity-40 transition-colors"
        >
          <Database className="w-3.5 h-3.5" /> {dbLoading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {dbLoading && !dbSnapshot && <TableListSkeleton label="Loading database preview" />}

      {dbSnapshot ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-ink-muted">
            <span>
              {dbSnapshot.dbPath} · {(dbSnapshot.sizeBytes / 1024).toFixed(1)} KB · Bounded preview:{' '}
              {dbSnapshot.rows.length} row(s) (max 25 per request; not the full table)
            </span>
            {activeTableInfo && <span>Table reports {activeTableInfo.rowCount} row(s)</span>}
          </div>
          {dbLoading && (
            <p role="status" className="text-[11px] text-ink-muted">
              Refreshing bounded preview…
            </p>
          )}

          {rows.length === 0 || columns.length === 0 ? (
            <pre className="rounded-2xl bg-[#101813] text-[#E6EFE8] p-4 font-mono text-[11px] leading-relaxed max-h-[360px] overflow-auto border border-[#24322A]">
              {JSON.stringify(dbSnapshot.rows, null, 2)}
            </pre>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-3 items-start">
              <div className="rounded-2xl border border-border bg-surface overflow-auto max-h-[360px]">
                <table className="w-full text-left text-[11px] font-mono border-collapse">
                  <thead className="sticky top-0 bg-surface-subtle border-b border-border z-10">
                    <tr>
                      {columns.map((col) => (
                        <th key={col} className="px-3 py-2 font-semibold text-ink-muted whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((row, idx) => {
                      const rec = row as Record<string, unknown>;
                      const isSel = selectedRowIdx === idx;
                      return (
                        <tr
                          key={idx}
                          onClick={() => setSelectedRowIdx(isSel ? null : idx)}
                          className={`cursor-pointer transition-colors ${
                            isSel ? 'bg-selected' : 'hover:bg-surface-subtle'
                          }`}
                        >
                          {columns.map((col) => (
                            <td key={col} className="px-3 py-1.5 text-ink max-w-[180px] truncate whitespace-nowrap">
                              {rec[col] === null || rec[col] === undefined
                                ? '—'
                                : typeof rec[col] === 'object'
                                  ? JSON.stringify(rec[col])
                                  : String(rec[col])}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="rounded-2xl border border-border bg-surface-subtle p-3 space-y-2 max-h-[360px] flex flex-col">
                <div className="flex items-center justify-between gap-2 shrink-0">
                  <span className="text-[11px] font-semibold text-ink">
                    {selectedRow ? `Row #${(selectedRowIdx ?? 0) + 1}` : 'Row Inspector'}
                  </span>
                  {selectedRow && (
                    <button
                      type="button"
                      onClick={() => setSelectedRowIdx(null)}
                      aria-label="Close row inspector"
                      className="w-6 h-6 rounded-full hover:bg-secondary flex items-center justify-center text-ink-muted"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {selectedRow ? (
                  <pre className="text-[11px] font-mono text-ink overflow-auto flex-1 whitespace-pre-wrap break-words">
                    {JSON.stringify(selectedRow, null, 2)}
                  </pre>
                ) : (
                  <p className="text-[11px] text-ink-muted">
                    Click any row in the bounded preview table to inspect its full JSON fields.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      ) : !dbLoading ? (
        <div className="py-10 text-center text-xs text-ink-muted">
          {!activeCoreUrlSet
            ? 'Direct HTTP Core URL required to inspect remote SQLite tables.'
            : connected
              ? 'Select a table to inspect sanitized SQLite rows.'
              : 'Connect RuangKitCore first.'}
        </div>
      ) : null}
    </div>
  );
};
