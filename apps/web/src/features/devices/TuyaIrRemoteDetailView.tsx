import React, { useMemo } from 'react';
import { Plus, Radio, Wind } from 'lucide-react';
import type { TuyaIrCode, TuyaIrCommandResponse, TuyaIrRemote } from '@ruangkit/contracts';
import {
  formatClimateStateLabel,
  getMappedClimateCodes,
} from '../../shared/utils/climateIrHelpers.ts';
import { Skeleton } from '../../shared/ui/Skeleton.tsx';
import { TuyaIrCodeList } from './TuyaIrCodeList.tsx';

interface TuyaIrRemoteDetailViewProps {
  remote: TuyaIrRemote;
  codes: TuyaIrCode[];
  codesLoading: boolean;
  codeQuery: string;
  setCodeQuery: (q: string) => void;
  writesBlocked: boolean;
  playbackPending: boolean;
  busy: boolean;
  refreshingStatus: boolean;
  lastCommand: TuyaIrCommandResponse | null;
  unresolvedPlayback: { codeId: string; requestId: string; commandId?: string } | null;
  renameRemoteName: string;
  setRenameRemoteName: (name: string) => void;
  renameCodeId: string;
  renameCodeName: string;
  setRenameCodeId: (id: string) => void;
  setRenameCodeName: (name: string) => void;
  onRenameRemote: () => Promise<void>;
  onDeleteRemote: () => Promise<void>;
  onPlayCode: (id: string) => Promise<void>;
  onRenameCode: (id: string) => Promise<void>;
  onRemoveCode: (id: string, name: string) => Promise<void>;
  onRefreshPlaybackStatus: () => Promise<void>;
  onAcknowledgeUnknownPlayback: () => void;
  onLearnMore: () => void;
}

export const TuyaIrRemoteDetailView: React.FC<TuyaIrRemoteDetailViewProps> = ({
  remote,
  codes,
  codesLoading,
  codeQuery,
  setCodeQuery,
  writesBlocked,
  playbackPending,
  busy,
  refreshingStatus,
  lastCommand,
  unresolvedPlayback,
  renameRemoteName,
  setRenameRemoteName,
  renameCodeId,
  renameCodeName,
  setRenameCodeId,
  setRenameCodeName,
  onRenameRemote,
  onDeleteRemote,
  onPlayCode,
  onRenameCode,
  onRemoveCode,
  onRefreshPlaybackStatus,
  onAcknowledgeUnknownPlayback,
  onLearnMore,
}) => {
  const isAc = remote.remoteType === 'ac';
  const mappedAc = useMemo(() => (isAc ? getMappedClimateCodes(codes) : []), [codes, isAc]);
  const mappedIds = useMemo(() => new Set(mappedAc.map((m) => m.code.id)), [mappedAc]);
  const genericCodes = useMemo(
    () => (isAc ? codes.filter((c) => !mappedIds.has(c.id)) : codes),
    [codes, isAc, mappedIds]
  );

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-surface-subtle/60 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-surface border border-border flex items-center justify-center shrink-0 text-ink">
            {isAc ? <Wind className="w-4 h-4" /> : <Radio className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-ink truncate">{remote.name}</div>
            <div className="text-[11px] text-ink-muted">
              {isAc ? 'Air Conditioner' : 'Appliance Remote'} · {codes.length} learned
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={writesBlocked}
          onClick={onLearnMore}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
        >
          <Plus className="w-3.5 h-3.5" />
          Learn More
        </button>
      </div>

      {(lastCommand || unresolvedPlayback) && (
        <div
          role="status"
          className="text-xs rounded-2xl border border-border bg-surface-subtle px-3.5 py-2.5 flex flex-wrap items-center gap-2"
        >
          <span>
            {playbackPending
              ? 'Sending command… Waiting for confirmation (will not auto-resend).'
              : unresolvedPlayback
                ? 'Could not confirm whether the remote received this command. Check status or acknowledge before sending another command.'
                : lastCommand?.status === 'confirmed'
                  ? 'Command sent.'
                  : 'Command did not succeed. Try again or check Advanced diagnostics.'}
          </span>
          {lastCommand && (
            <button
              type="button"
              aria-label="Refresh status"
              disabled={busy || refreshingStatus}
              onClick={() => void onRefreshPlaybackStatus()}
              className="px-2.5 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-[11px] font-semibold"
            >
              {refreshingStatus ? 'Checking…' : 'Check status'}
            </button>
          )}
          {unresolvedPlayback && (
            <button
              type="button"
              aria-label="Acknowledge unknown outcome"
              disabled={busy}
              onClick={onAcknowledgeUnknownPlayback}
              className="px-2.5 py-1 rounded-full bg-warning-bg text-warning text-[11px] font-semibold"
            >
              Acknowledge
            </button>
          )}
        </div>
      )}

      {codesLoading ? (
        <div role="status" aria-busy="true" aria-label="Loading saved IR codes" className="space-y-2">
          <span className="sr-only">Loading codes…</span>
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="flex items-center gap-2 rounded-xl border border-border p-2.5">
              <Skeleton className="h-3 w-28 rounded-full" />
              <Skeleton className="ml-auto h-6 w-20 rounded-full" />
            </div>
          ))}
        </div>
      ) : codes.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface-subtle/40 p-5 text-center space-y-2">
          <p className="text-xs text-ink-muted">
            No learned {isAc ? 'settings' : 'buttons'} on {remote.name} yet.
          </p>
          <button
            type="button"
            disabled={writesBlocked}
            onClick={onLearnMore}
            className="px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
          >
            Start Guided Learning
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {isAc && mappedAc.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                Learned AC Settings
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {mappedAc.map(({ code, state }) => (
                  <div
                    key={code.id}
                    className="rounded-xl border border-border bg-surface p-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-ink truncate">
                        {formatClimateStateLabel(state)}
                      </div>
                      <div className="text-[10px] text-ink-muted truncate">{code.commandName}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={writesBlocked || playbackPending}
                        onClick={() => void onPlayCode(code.id)}
                        className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
                      >
                        Press {code.commandName}
                      </button>
                      <button
                        type="button"
                        disabled={writesBlocked}
                        onClick={() => void onRemoveCode(code.id, code.commandName)}
                        className="px-2 py-1 rounded-full bg-error-bg text-error text-[11px]"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {genericCodes.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                  {isAc ? 'Additional Learned Buttons' : 'Learned Buttons'}
                </h4>
                {genericCodes.length > 6 && (
                  <input
                    type="search"
                    aria-label="Search saved IR codes"
                    value={codeQuery}
                    onChange={(e) => setCodeQuery(e.target.value)}
                    placeholder="Filter buttons…"
                    className="rounded-xl border border-border-strong bg-surface px-2.5 py-1 text-xs text-ink"
                  />
                )}
              </div>
              <TuyaIrCodeList
                selectedRemote
                codesLoading={false}
                codes={genericCodes}
                codeQuery={codeQuery}
                writesBlocked={writesBlocked}
                playbackPending={playbackPending}
                renameCodeId={renameCodeId}
                renameCodeName={renameCodeName}
                inputClass="rounded-xl border border-border-strong bg-surface px-2.5 py-1 text-xs text-ink"
                setRenameCodeId={setRenameCodeId}
                setRenameCodeName={setRenameCodeName}
                playCode={onPlayCode}
                renameCode={onRenameCode}
                removeCode={onRemoveCode}
              />
            </div>
          )}
        </div>
      )}

      <div className="rounded-2xl border border-border bg-surface-subtle/40 p-3 flex flex-wrap items-center gap-2">
        <input
          aria-label="Rename remote"
          value={renameRemoteName}
          maxLength={64}
          onChange={(e) => setRenameRemoteName(e.target.value)}
          placeholder={remote.name}
          className="rounded-xl border border-border-strong bg-surface px-2.5 py-1 text-xs text-ink"
        />
        <button
          type="button"
          disabled={writesBlocked || !renameRemoteName.trim()}
          onClick={() => void onRenameRemote()}
          className="px-3 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold disabled:opacity-50"
        >
          Rename remote
        </button>
        <button
          type="button"
          disabled={writesBlocked}
          onClick={() => void onDeleteRemote()}
          className="ml-auto px-3 py-1 rounded-full bg-error-bg text-error text-xs font-semibold disabled:opacity-50"
        >
          Delete remote
        </button>
      </div>
    </div>
  );
};
