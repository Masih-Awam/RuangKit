import React from 'react';
import type { TuyaIrImportMode, TuyaIrImportSummary, TuyaIrRemote } from '@ruangkit/contracts';
import { Select } from '../../shared/ui/Select';

interface TuyaIrLibraryBackupSectionProps {
  busy: boolean;
  exportingLibrary: boolean;
  importingLibrary: boolean;
  selectedRemote: TuyaIrRemote | null;
  importMode: TuyaIrImportMode;
  setImportMode: (mode: TuyaIrImportMode) => void;
  importBase64: string | null;
  importFileName: string;
  importPreview: TuyaIrImportSummary | null;
  importFileError: string | null;
  importNotice: string | null;
  inputClass: string;
  exportLibrary: (selection?: { remotes: string[] }) => Promise<void>;
  selectImportFile: (file: File | undefined) => Promise<void>;
  confirmImport: () => Promise<void>;
}

export const TuyaIrLibraryBackupSection: React.FC<TuyaIrLibraryBackupSectionProps> = ({
  busy,
  exportingLibrary,
  importingLibrary,
  selectedRemote,
  importMode,
  setImportMode,
  importBase64,
  importFileName,
  importPreview,
  importFileError,
  importNotice,
  inputClass,
  exportLibrary,
  selectImportFile,
  confirmImport,
}) => (
  <section aria-label="IR library backup" className="space-y-2">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Backup &amp; restore library</h3>
    <div className="flex flex-wrap gap-2 items-center">
      <button
        type="button"
        disabled={busy || exportingLibrary}
        onClick={() => void exportLibrary()}
        className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs"
      >
        {exportingLibrary ? 'Exporting library…' : 'Export library'}
      </button>
      {selectedRemote && (
        <button
          type="button"
          disabled={busy || exportingLibrary}
          onClick={() => void exportLibrary({ remotes: [selectedRemote.name] })}
          className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs"
        >
          Export {selectedRemote.name}
        </button>
      )}
    </div>
    <div className="flex flex-wrap gap-2 items-center">
      <label className="text-xs flex items-center gap-2">
        <span>Import file</span>
        <input
          aria-label="Import IR library file"
          type="file"
          accept=".json,.ruangkit-ir.json,application/json"
          disabled={busy || importingLibrary}
          onChange={(event) => {
            void selectImportFile(event.target.files?.[0]);
          }}
          className="text-xs"
        />
      </label>
      <div className="text-xs flex items-center gap-2">
        <span>Conflict policy</span>
        <Select
          ariaLabel="Import conflict policy"
          variant="compact"
          value={importMode}
          onChange={(next) => setImportMode(next as TuyaIrImportMode)}
          options={[
            { value: 'reject', label: 'Reject conflicts' },
            { value: 'skip', label: 'Skip existing' },
            { value: 'overwrite', label: 'Overwrite existing' },
          ]}
          className="w-auto min-w-[160px]"
        />
      </div>
      <button
        type="button"
        disabled={busy || importingLibrary || !importBase64 || (importMode === 'reject' && Boolean(importPreview?.conflictCount))}
        onClick={() => void confirmImport()}
        className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
      >
        {importingLibrary ? 'Importing…' : 'Confirm import'}
      </button>
    </div>
    {importFileName && <div className="text-[11px] text-ink-muted">Selected file: {importFileName}</div>}
    {importPreview && (
      <div aria-label="IR import preview" className="text-xs rounded-xl bg-surface-subtle p-2 space-y-1">
        <div>
          {importPreview.dryRun ? 'Preview' : 'Import summary'} ({importMode}): {importPreview.createdRemotes} new remotes,
          {' '}{importPreview.createdCommands} new commands, {importPreview.updatedCommands} overwrite, {importPreview.skippedCommands} skip,
          {' '}{importPreview.conflictCount} conflicts. No IR transmission or vendor request.
        </div>
        {importPreview.conflicts.length > 0 && (
          <ul className="list-disc pl-4">
            {importPreview.conflicts.map((conflict, index) => (
              <li key={`${conflict.remote}-${conflict.command ?? 'remote'}-${index}`}>
                {conflict.kind}: {conflict.remote}{conflict.command ? ` / ${conflict.command}` : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    )}
    {importFileError && <div role="alert" className="text-xs rounded-xl border border-error-border bg-error-bg text-error p-2">{importFileError}</div>}
    {importNotice && <div className="text-xs text-ink-muted">{importNotice}</div>}
  </section>
);
