import React from 'react';
import { Plus, Radio, Wind } from 'lucide-react';
import type { TuyaIrRemote } from '@ruangkit/contracts';

interface TuyaIrLibraryViewProps {
  deviceName: string;
  remotes: TuyaIrRemote[];
  writesBlocked: boolean;
  onSelectRemote: (remote: TuyaIrRemote) => void;
  onStartAddRemote: () => void;
  onStartCopyRemote?: () => void;
  onLearnMoreForRemote: (remote: TuyaIrRemote) => void;
}

export const TuyaIrLibraryView: React.FC<TuyaIrLibraryViewProps> = ({
  deviceName,
  remotes,
  writesBlocked,
  onSelectRemote,
  onStartAddRemote,
  onStartCopyRemote,
  onLearnMoreForRemote,
}) => {
  if (remotes.length === 0) {
    return (
      <div className="rounded-2xl border border-border bg-surface-subtle/60 p-6 sm:p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-selected border border-selected-border text-ink flex items-center justify-center mx-auto">
          <Radio className="w-6 h-6" />
        </div>
        <div className="space-y-1.5 max-w-sm mx-auto">
          <h3 className="text-sm font-semibold text-ink">No IR remotes yet</h3>
          <p className="text-xs text-ink-muted leading-relaxed">
            Teach {deviceName} your AC, TV, or other infrared remote in a few guided steps.
            Learned remotes are stored locally on your Core.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            disabled={writesBlocked}
            onClick={onStartAddRemote}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shadow-primary disabled:opacity-50 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Remote
          </button>
          {onStartCopyRemote && (
            <button
              type="button"
              disabled={writesBlocked}
              onClick={onStartCopyRemote}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-border-subtle bg-surface hover:bg-surface-muted text-xs font-semibold text-ink disabled:opacity-50 transition-colors"
            >
              Copy Saved Remote
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-ink">Remote Library</h3>
          <p className="text-[11px] text-ink-muted">
            Choose a remote to send commands or teach new buttons.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {onStartCopyRemote && (
            <button
              type="button"
              disabled={writesBlocked}
              onClick={onStartCopyRemote}
              className="px-3 py-1.5 rounded-full border border-border-subtle bg-surface hover:bg-surface-muted text-xs font-semibold text-ink disabled:opacity-50"
            >
              Copy Saved Remote
            </button>
          )}
          <button
            type="button"
            disabled={writesBlocked}
            onClick={onStartAddRemote}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50 shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Remote
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {remotes.map((remote) => {
          const isAc = remote.remoteType === 'ac';
          return (
            <div
              key={remote.id}
              className="rounded-2xl border border-border bg-surface-subtle/60 p-3.5 flex flex-col justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-surface border border-border flex items-center justify-center shrink-0 text-ink">
                  {isAc ? <Wind className="w-4 h-4" /> : <Radio className="w-4 h-4" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-ink truncate">{remote.name}</div>
                  <div className="text-[11px] text-ink-muted">
                    {isAc ? 'Air Conditioner' : 'Appliance Remote'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSelectRemote(remote)}
                  className="flex-1 px-3 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-colors"
                >
                  Open
                </button>
                <button
                  type="button"
                  disabled={writesBlocked}
                  onClick={() => onLearnMoreForRemote(remote)}
                  className="px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold disabled:opacity-50 transition-colors"
                >
                  Learn More
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
