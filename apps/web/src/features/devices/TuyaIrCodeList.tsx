import React, { useMemo } from 'react';
import type { TuyaIrCode } from '@ruangkit/contracts';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';

const IR_CODE_PAGE_SIZES = [12, 24, 50] as const;

interface TuyaIrCodeListProps {
  selectedRemote: boolean;
  codesLoading: boolean;
  codes: TuyaIrCode[];
  codeQuery: string;
  writesBlocked: boolean;
  playbackPending: boolean;
  renameCodeId: string;
  renameCodeName: string;
  inputClass: string;
  setRenameCodeId: (id: string) => void;
  setRenameCodeName: (name: string) => void;
  playCode: (id: string) => Promise<void>;
  renameCode: (id: string) => Promise<void>;
  removeCode: (id: string, name: string) => Promise<void>;
}

export const TuyaIrCodeList: React.FC<TuyaIrCodeListProps> = ({
  selectedRemote,
  codesLoading,
  codes,
  codeQuery,
  writesBlocked,
  playbackPending,
  renameCodeId,
  renameCodeName,
  inputClass,
  setRenameCodeId,
  setRenameCodeName,
  playCode,
  renameCode,
  removeCode,
}) => {
  const normalized = codeQuery.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      codes.filter(
        (c) =>
          !normalized ||
          c.commandName.toLowerCase().includes(normalized) ||
          c.encodingFormat.toLowerCase().includes(normalized)
      ),
    [codes, normalized]
  );
  const pagination = usePagination({
    totalItems: filtered.length,
    initialPageSize: 12,
    pageSizeOptions: IR_CODE_PAGE_SIZES,
  });
  const visible = pagination.slicePage(filtered);

  if (!selectedRemote || codesLoading) return null;
  if (filtered.length === 0 && normalized) {
    return <div className="text-xs text-ink-muted py-2">No saved codes matched &ldquo;{codeQuery}&rdquo;.</div>;
  }

  return (
    <div className="space-y-2">
      <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
        {visible.map((code) => (
          <div key={code.id} className="rounded-xl border border-border p-2 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold">{code.commandName}</span>
            <span className="text-[10px] font-mono text-ink-muted">{code.encodingFormat}</span>
            <button type="button" disabled={writesBlocked || playbackPending} onClick={() => void playCode(code.id)} className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs">Press {code.commandName}</button>
            {renameCodeId === code.id ? (
              <>
                <input aria-label="Rename code" value={renameCodeName} maxLength={64} onChange={(e) => setRenameCodeName(e.target.value)} className={inputClass} />
                <button type="button" disabled={writesBlocked || !renameCodeName.trim()} onClick={() => void renameCode(code.id)} className="px-2 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">Save name</button>
              </>
            ) : (
              <button type="button" disabled={writesBlocked} onClick={() => { setRenameCodeId(code.id); setRenameCodeName(code.commandName); }} className="px-2 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">Rename code</button>
            )}
            <button type="button" disabled={writesBlocked} onClick={() => void removeCode(code.id, code.commandName)} className="px-2 py-1 rounded-full bg-error-bg text-error text-xs">Delete code</button>
          </div>
        ))}
      </div>
      <Pagination
        page={pagination.page}
        pageCount={pagination.pageCount}
        pageSize={pagination.pageSize}
        totalItems={filtered.length}
        pageSizeOptions={IR_CODE_PAGE_SIZES}
        onPageChange={pagination.setPage}
        onPageSizeChange={pagination.setPageSize}
      />
    </div>
  );
};
