import React from 'react';
import {
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  type TuyaIrCommandResponse,
  type TuyaIrImportMode,
  type TuyaIrImportSummary,
  type TuyaIrOperation,
  type TuyaIrRemote,
} from '@ruangkit/contracts';
import { TuyaIrLibraryBackupSection } from './TuyaIrLibraryBackupSection.tsx';

interface TuyaIrAdvancedViewProps {
  deviceId: string;
  coreId: string;
  busy: boolean;
  writesBlocked: boolean;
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
  newCodeName: string;
  setNewCodeName: (v: string) => void;
  newRawCode: string;
  setNewRawCode: (v: string) => void;
  overwrite: boolean;
  setOverwrite: (v: boolean) => void;
  operation: TuyaIrOperation | null;
  cleanupPending: boolean;
  lastCommand: TuyaIrCommandResponse | null;
  exportLibrary: (selection?: { remotes: string[] }) => Promise<void>;
  selectImportFile: (file: File | undefined) => Promise<void>;
  confirmImport: () => Promise<void>;
  addManualCode: () => Promise<void>;
  onRemediate: () => Promise<void>;
}

export const TuyaIrAdvancedView: React.FC<TuyaIrAdvancedViewProps> = ({
  deviceId,
  coreId,
  busy,
  writesBlocked,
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
  newCodeName,
  setNewCodeName,
  newRawCode,
  setNewRawCode,
  overwrite,
  setOverwrite,
  operation,
  cleanupPending,
  lastCommand,
  exportLibrary,
  selectImportFile,
  confirmImport,
  addManualCode,
  onRemediate,
}) => (
  <div className="space-y-4">
    <div className="rounded-2xl border border-border bg-surface-subtle/60 p-3.5">
      <TuyaIrLibraryBackupSection
        busy={busy}
        exportingLibrary={exportingLibrary}
        importingLibrary={importingLibrary}
        selectedRemote={selectedRemote}
        importMode={importMode}
        setImportMode={setImportMode}
        importBase64={importBase64}
        importFileName={importFileName}
        importPreview={importPreview}
        importFileError={importFileError}
        importNotice={importNotice}
        inputClass="rounded-xl border border-border-strong bg-surface px-2.5 py-1 text-xs text-ink"
        exportLibrary={exportLibrary}
        selectImportFile={selectImportFile}
        confirmImport={confirmImport}
      />
    </div>

    {selectedRemote && (
      <section
        aria-label="Manual raw code entry"
        className="rounded-2xl border border-border bg-surface-subtle/60 p-3.5 space-y-2"
      >
        <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
          Manual Raw Code ({selectedRemote.name})
        </h3>
        <div className="flex flex-wrap gap-2 items-center">
          <input
            aria-label="Command name"
            value={newCodeName}
            maxLength={64}
            onChange={(e) => setNewCodeName(e.target.value)}
            placeholder="Command name"
            className="rounded-xl border border-border-strong bg-surface px-2.5 py-1 text-xs text-ink"
          />
          <input
            aria-label="Raw learned code"
            value={newRawCode}
            onChange={(e) => setNewRawCode(e.target.value)}
            placeholder="Learned report/base64"
            className="rounded-xl border border-border-strong bg-surface px-2.5 py-1 text-xs text-ink"
          />
          <label className="text-xs flex items-center gap-1 text-ink">
            <input
              type="checkbox"
              className="accent-accent"
              checked={overwrite}
              onChange={(e) => setOverwrite(e.target.checked)}
            />
            Overwrite
          </label>
          <button
            type="button"
            disabled={writesBlocked || !newCodeName.trim() || !newRawCode.trim()}
            onClick={() => void addManualCode()}
            className="px-3 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold disabled:opacity-50"
          >
            Add code
          </button>
        </div>
      </section>
    )}

    <section
      aria-label="Protocol and diagnostics"
      className="rounded-2xl border border-border bg-surface-subtle/60 p-3.5 space-y-1.5 text-[11px] text-ink-muted"
    >
      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
        Protocol &amp; Diagnostics
      </h3>
      <div className="font-mono break-all">Profile: {TUYA_IR_PROFILE_WIFI_SYSTEM}</div>
      <div className="font-mono break-all">Canonical ID: {deviceId} · Core: {coreId}</div>
      {operation && (
        <div className="font-mono break-all">
          Operation {operation.id}: {operation.state} ({operation.remoteName} / {operation.commandName})
          {operation.errorCode ? ` · ${operation.errorCode}` : ''}
        </div>
      )}
      {lastCommand && (
        <div className="font-mono break-all">
          Last Command {lastCommand.id}: {lastCommand.status}
          {lastCommand.errorCode ? ` · ${lastCommand.errorCode}` : ''}
        </div>
      )}
      {cleanupPending && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void onRemediate()}
          className="mt-1 px-3 py-1 rounded-full bg-warning-bg text-warning text-xs font-semibold"
        >
          Remediate blaster cleanup
        </button>
      )}
    </section>
  </div>
);
