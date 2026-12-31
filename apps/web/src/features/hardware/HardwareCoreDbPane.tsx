import React from 'react';
import { Database } from 'lucide-react';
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
  const activeTableInfo = dbSnapshot?.tables.find((table) => table.name === dbSnapshot.activeTable);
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
          <pre className="rounded-2xl bg-[#101813] text-[#E6EFE8] p-4 font-mono text-[11px] leading-relaxed max-h-[360px] overflow-auto border border-[#24322A]">
            {JSON.stringify(dbSnapshot.rows, null, 2)}
          </pre>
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
