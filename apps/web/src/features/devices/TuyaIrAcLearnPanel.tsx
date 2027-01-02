import React, { useMemo, useState } from 'react';
import {
  CLIMATE_IR_FANS,
  CLIMATE_IR_MODES,
  type ClimateIrFan,
  type ClimateIrMode,
  type ClimateIrPower,
  type ClimateIrState,
  type ClimateIrSwing,
  type TuyaIrCode,
  type TuyaIrOperation,
  type TuyaIrRemote,
  type TuyaIrRemoteType,
} from '@ruangkit/contracts';
import { Select } from '../../shared/ui/Select.tsx';
import {
  formatClimateCommandName,
  formatClimateStateLabel,
  getMappedClimateCodes,
} from '../../shared/utils/climateIrHelpers.ts';

interface TuyaIrRemotesSectionProps {
  remotes: TuyaIrRemote[];
  selectedRemote?: TuyaIrRemote;
  selectedRemoteId: string;
  setSelectedRemoteId: (id: string) => void;
  setLearnMode: (mode: 'generic' | 'ac') => void;
  newRemoteName: string;
  setNewRemoteName: (value: string) => void;
  newRemoteType: TuyaIrRemoteType;
  setNewRemoteType: (value: TuyaIrRemoteType) => void;
  renameRemoteName: string;
  setRenameRemoteName: (value: string) => void;
  writesBlocked: boolean;
  inputClass: string;
  onAddRemote: () => void;
  onRenameRemote: () => void;
  onRemoveRemote: (id: string, name: string) => void;
}

export const TuyaIrRemotesSection: React.FC<TuyaIrRemotesSectionProps> = ({
  remotes,
  selectedRemote,
  selectedRemoteId,
  setSelectedRemoteId,
  setLearnMode,
  newRemoteName,
  setNewRemoteName,
  newRemoteType,
  setNewRemoteType,
  renameRemoteName,
  setRenameRemoteName,
  writesBlocked,
  inputClass,
  onAddRemote,
  onRenameRemote,
  onRemoveRemote,
}) => (
  <section aria-label="IR remotes" className="space-y-2">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Remotes</h3>
    <div className="flex flex-wrap items-center gap-2">
      <input aria-label="New remote name" value={newRemoteName} maxLength={64} onChange={(e) => setNewRemoteName(e.target.value)} placeholder="Remote name" className={inputClass} />
      <Select
        ariaLabel="New remote type"
        variant="compact"
        className="w-28"
        value={newRemoteType}
        onChange={(next) => setNewRemoteType(next as TuyaIrRemoteType)}
        options={[
          { value: 'generic', label: 'Generic' },
          { value: 'ac', label: 'AC' },
        ]}
      />
      <button type="button" disabled={writesBlocked || !newRemoteName.trim()} onClick={onAddRemote} className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold">Create remote</button>
    </div>
    <div className="flex flex-wrap gap-2">
      {remotes.map((remote) => (
        <button
          key={remote.id}
          type="button"
          onClick={() => {
            setSelectedRemoteId(remote.id);
            if (remote.remoteType === 'ac') setLearnMode('ac');
          }}
          className={`px-3 py-1 rounded-full text-xs ${remote.id === selectedRemoteId ? 'border border-selected-border bg-selected text-ink' : 'bg-secondary text-ink'}`}
        >
          {remote.name}{remote.remoteType === 'ac' ? ' (AC)' : ''}
        </button>
      ))}
      {remotes.length === 0 && <span className="text-xs text-ink-muted">No IR remotes yet.</span>}
    </div>
    {selectedRemote && (
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Rename remote" value={renameRemoteName} maxLength={64} onChange={(e) => setRenameRemoteName(e.target.value)} placeholder={selectedRemote.name} className={inputClass} />
        <button type="button" disabled={writesBlocked || !renameRemoteName.trim()} onClick={onRenameRemote} className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">Rename remote</button>
        <button type="button" disabled={writesBlocked} onClick={() => onRemoveRemote(selectedRemote.id, selectedRemote.name)} className="px-3 py-1 rounded-full bg-error-bg text-error text-xs">Delete remote</button>
      </div>
    )}
  </section>
);

interface TuyaIrLearnSectionProps {
  learnMode: 'generic' | 'ac';
  setLearnMode: (mode: 'generic' | 'ac') => void;
  learnRemote: string;
  setLearnRemote: (value: string) => void;
  learnCommand: string;
  setLearnCommand: (value: string) => void;
  learnTimeout: number;
  setLearnTimeout: (value: number) => void;
  selectedRemoteName?: string;
  codes: TuyaIrCode[];
  writesBlocked: boolean;
  busy: boolean;
  overwrite: boolean;
  operation: TuyaIrOperation | null;
  activeOperation: boolean;
  cleanupPending: boolean;
  inputClass: string;
  onStartLearn: () => void;
  onStartAcLearn: (
    remoteName: string,
    commandName: string,
    climateState: ClimateIrState,
    overwrite: boolean
  ) => void;
  onCancelLearn: () => void;
  onRemediate: () => void;
}

export const TuyaIrLearnSection: React.FC<TuyaIrLearnSectionProps> = ({
  learnMode,
  setLearnMode,
  learnRemote,
  setLearnRemote,
  learnCommand,
  setLearnCommand,
  learnTimeout,
  setLearnTimeout,
  selectedRemoteName,
  codes,
  writesBlocked,
  busy,
  overwrite,
  operation,
  activeOperation,
  cleanupPending,
  inputClass,
  onStartLearn,
  onStartAcLearn,
  onCancelLearn,
  onRemediate,
}) => (
  <section aria-label="IR learning" className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Learn a command</h3>
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={activeOperation}
          onClick={() => setLearnMode('generic')}
          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold disabled:opacity-50 ${learnMode === 'generic' ? 'bg-primary text-on-primary' : 'bg-secondary text-ink-muted'}`}
        >
          Generic
        </button>
        <button
          type="button"
          disabled={activeOperation}
          onClick={() => setLearnMode('ac')}
          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold disabled:opacity-50 ${learnMode === 'ac' ? 'bg-primary text-on-primary' : 'bg-secondary text-ink-muted'}`}
        >
          Guided AC
        </button>
      </div>
    </div>
    {learnMode === 'ac' ? (
      <TuyaIrAcLearnPanel
        remoteName={learnRemote || selectedRemoteName || ''}
        codes={codes}
        writesBlocked={writesBlocked}
        activeOperation={activeOperation}
        frozenState={activeOperation ? operation?.climateState : undefined}
        timeoutSeconds={learnTimeout}
        overwrite={overwrite}
        inputClass={inputClass}
        onStartAcLearn={onStartAcLearn}
      />
    ) : (
      <div className="flex flex-wrap gap-2">
        <input aria-label="Learn remote" disabled={activeOperation} value={learnRemote} maxLength={64} onChange={(e) => setLearnRemote(e.target.value)} placeholder="Remote" className={inputClass} />
        <input aria-label="Learn command" disabled={activeOperation} value={learnCommand} maxLength={64} onChange={(e) => setLearnCommand(e.target.value)} placeholder="Command" className={inputClass} />
        <input aria-label="Learn timeout seconds" disabled={activeOperation} type="number" min={5} max={120} value={learnTimeout} onChange={(e) => setLearnTimeout(Number(e.target.value))} className={`w-16 ${inputClass}`} />
        <button type="button" disabled={writesBlocked || activeOperation || !learnRemote.trim() || !learnCommand.trim()} onClick={onStartLearn} className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold">Start learn</button>
      </div>
    )}
    {operation && (
      <div role="status" className="rounded-xl border border-border p-2 text-xs space-y-1">
        <div>Operation {operation.id}: <strong>{operation.state}</strong>{operation.errorCode ? ` · ${operation.errorCode}` : ''}</div>
        {operation.cleanupRequired && <div>Cleanup required for {operation.remoteName}.</div>}
        {activeOperation && <button type="button" disabled={busy} onClick={onCancelLearn} className="px-3 py-1 rounded-full bg-error-bg text-error">Cancel learn</button>}
        {cleanupPending && <button type="button" disabled={busy} onClick={onRemediate} className="px-3 py-1 rounded-full bg-warning-bg text-warning">Retry cleanup</button>}
      </div>
    )}
  </section>
);

interface TuyaIrAcLearnPanelProps {
  remoteName: string;
  codes: TuyaIrCode[];
  writesBlocked: boolean;
  activeOperation?: boolean;
  frozenState?: ClimateIrState;
  timeoutSeconds: number;
  overwrite: boolean;
  inputClass: string;
  onStartAcLearn: (
    remoteName: string,
    commandName: string,
    climateState: ClimateIrState,
    overwrite: boolean
  ) => void;
}

export const TuyaIrAcLearnPanel: React.FC<TuyaIrAcLearnPanelProps> = ({
  remoteName,
  codes,
  writesBlocked,
  activeOperation = false,
  frozenState,
  timeoutSeconds,
  overwrite,
  inputClass,
  onStartAcLearn,
}) => {
  const [power, setPower] = useState<ClimateIrPower>('on');
  const [mode, setMode] = useState<ClimateIrMode | ''>('cool');
  const [tempInput, setTempInput] = useState<string>('24');
  const [fan, setFan] = useState<ClimateIrFan | ''>('auto');
  const [swing, setSwing] = useState<ClimateIrSwing | ''>('');
  const [replaceExisting, setReplaceExisting] = useState<boolean>(overwrite);

  const parsedTemp = useMemo(() => {
    const trimmed = tempInput.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 10 && n <= 40 ? n : undefined;
  }, [tempInput]);

  const draftTargetState: ClimateIrState = useMemo(
    () =>
      power === 'off'
        ? { power: 'off' }
        : {
            power: 'on',
            ...(mode ? { mode } : {}),
            ...(parsedTemp !== undefined ? { tempC: parsedTemp } : {}),
            ...(fan ? { fan } : {}),
            ...(swing ? { swing } : {}),
          },
    [fan, mode, parsedTemp, power, swing]
  );

  const effectiveTarget = activeOperation && frozenState ? frozenState : draftTargetState;
  const commandName = useMemo(() => formatClimateCommandName(effectiveTarget), [effectiveTarget]);
  const mappedCodes = useMemo(() => getMappedClimateCodes(codes), [codes]);
  const invalidTemp = power === 'on' && tempInput.trim() !== '' && parsedTemp === undefined;

  return (
    <div className="space-y-2.5 rounded-2xl border border-selected-border bg-selected/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink">
          {activeOperation ? 'Guided AC Learning (Target Frozen)' : 'Guided AC Learning Target'}
        </span>
        <span className="text-[11px] text-ink-muted">
          Remote: <strong>{remoteName || '—'}</strong> · {timeoutSeconds}s
        </span>
      </div>

      <p className="text-[11px] text-ink-muted">
        Set your physical AC remote to the exact target below (use N/A for inapplicable fields),
        aim at the IR blaster, click <strong>Start AC learn</strong>, wait for{' '}
        <strong>waiting</strong>, then press the matching button once.
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <label className="space-y-1">
          <span className="block text-[10px] font-medium text-ink-muted">Power</span>
          <Select
            ariaLabel="AC learn power"
            variant="compact"
            disabled={activeOperation}
            value={effectiveTarget.power}
            onChange={(next) => setPower(next as ClimateIrPower)}
            options={[
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' },
            ]}
          />
        </label>

        {effectiveTarget.power === 'on' && (
          <>
            <label className="space-y-1">
              <span className="block text-[10px] font-medium text-ink-muted">Mode</span>
              <Select
                ariaLabel="AC learn mode"
                variant="compact"
                disabled={activeOperation}
                value={effectiveTarget.mode ?? ''}
                onChange={(next) => setMode(next as ClimateIrMode | '')}
                options={[
                  { value: '', label: 'N/A' },
                  ...CLIMATE_IR_MODES.map((m) => ({
                    value: m,
                    label: m[0].toUpperCase() + m.slice(1),
                  })),
                ]}
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[10px] font-medium text-ink-muted">Temp (°C / N/A)</span>
              <input
                aria-label="AC learn temperature"
                type="number"
                min={10}
                max={40}
                disabled={activeOperation}
                value={activeOperation ? (effectiveTarget.tempC ?? '') : tempInput}
                placeholder="N/A"
                onChange={(e) => setTempInput(e.target.value)}
                className={`w-full ${inputClass}`}
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[10px] font-medium text-ink-muted">Fan</span>
              <Select
                ariaLabel="AC learn fan"
                variant="compact"
                disabled={activeOperation}
                value={effectiveTarget.fan ?? ''}
                onChange={(next) => setFan(next as ClimateIrFan | '')}
                options={[
                  { value: '', label: 'N/A' },
                  ...CLIMATE_IR_FANS.map((f) => ({
                    value: f,
                    label: f[0].toUpperCase() + f.slice(1),
                  })),
                ]}
              />
            </label>
          </>
        )}
      </div>

      {effectiveTarget.power === 'on' && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
          <span>Swing:</span>
          <Select
            ariaLabel="AC learn swing"
            variant="compact"
            className="w-28"
            disabled={activeOperation}
            value={effectiveTarget.swing ?? ''}
            onChange={(next) => setSwing(next as ClimateIrSwing | '')}
            options={[
              { value: '', label: 'N/A' },
              { value: 'off', label: 'Off' },
              { value: 'on', label: 'On' },
            ]}
          />
        </div>
      )}

      {invalidTemp && (
        <p role="alert" className="text-[11px] text-error">
          Temperature must be an integer between 10 and 40 °C, or leave blank for N/A.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-muted">
          <input
            type="checkbox"
            disabled={activeOperation}
            checked={replaceExisting}
            onChange={(e) => setReplaceExisting(e.target.checked)}
          />
          Overwrite existing tuple
        </label>
        <button
          type="button"
          disabled={writesBlocked || activeOperation || invalidTemp || !remoteName.trim()}
          onClick={() =>
            onStartAcLearn(remoteName.trim(), commandName, draftTargetState, replaceExisting)
          }
          className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
        >
          Start AC learn
        </button>
      </div>

      {mappedCodes.length > 0 && (
        <div className="pt-1 border-t border-border space-y-1">
          <span className="block text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
            Mapped AC combinations ({mappedCodes.length})
          </span>
          <div className="flex flex-wrap gap-1">
            {mappedCodes.map(({ code, state }) => (
              <span
                key={code.id}
                className="px-2 py-0.5 rounded-full bg-surface border border-border text-[10px] text-ink"
              >
                {formatClimateStateLabel(state)}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
