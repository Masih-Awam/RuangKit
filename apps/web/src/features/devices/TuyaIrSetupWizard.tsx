import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, Radio, RotateCcw, Wind } from 'lucide-react';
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

export type IrWizardStep = 'type' | 'name' | 'learn' | 'complete';

const GENERIC_PRESETS = ['Power', 'Volume Up', 'Volume Down', 'Mute', 'Input'] as const;
const AC_NAME_SUGGESTIONS = ['Living Room AC', 'Bedroom AC'] as const;
const GENERIC_NAME_SUGGESTIONS = ['Living Room TV', 'Standing Fan'] as const;

interface TuyaIrSetupWizardProps {
  deviceName: string;
  step: IrWizardStep;
  setStep: (step: IrWizardStep) => void;
  remoteType: TuyaIrRemoteType;
  setRemoteType: (type: TuyaIrRemoteType) => void;
  remoteName: string;
  setRemoteName: (name: string) => void;
  activeRemote: TuyaIrRemote | null;
  codes: TuyaIrCode[];
  codesLoading?: boolean;
  writesBlocked: boolean;
  busy: boolean;
  operation: TuyaIrOperation | null;
  activeOperation: boolean;
  cleanupPending: boolean;
  onCreateRemoteAndContinue: () => Promise<void>;
  onStartGenericLearn: (commandName: string, overwrite: boolean) => Promise<void>;
  onStartAcLearn: (
    commandName: string,
    climateState: ClimateIrState,
    overwrite: boolean
  ) => Promise<void>;
  onCancelLearn: () => Promise<void>;
  onRemediate: () => Promise<void>;
  onOpenRemote: (remote: TuyaIrRemote) => void;
  onBackToLibrary: () => void;
}

export const TuyaIrSetupWizard: React.FC<TuyaIrSetupWizardProps> = ({
  deviceName,
  step,
  setStep,
  remoteType,
  setRemoteType,
  remoteName,
  setRemoteName,
  activeRemote,
  codes,
  codesLoading = false,
  writesBlocked,
  busy,
  operation,
  activeOperation,
  cleanupPending,
  onCreateRemoteAndContinue,
  onStartGenericLearn,
  onStartAcLearn,
  onCancelLearn,
  onRemediate,
  onOpenRemote,
  onBackToLibrary,
}) => {
  const [genericCommand, setGenericCommand] = useState('Power');
  const [power, setPower] = useState<ClimateIrPower>('on');
  const [mode, setMode] = useState<ClimateIrMode | ''>('cool');
  const [tempInput, setTempInput] = useState('24');
  const [fan, setFan] = useState<ClimateIrFan | ''>('auto');
  const [swing, setSwing] = useState<ClimateIrSwing | ''>('');
  const [frozenAcState, setFrozenAcState] = useState<ClimateIrState | null>(null);
  const [replaceExisting, setReplaceExisting] = useState(true);

  useEffect(() => {
    if (!activeOperation) setFrozenAcState(null);
  }, [activeOperation]);

  const parsedTemp = useMemo(() => {
    const t = tempInput.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isInteger(n) && n >= 10 && n <= 40 ? n : undefined;
  }, [tempInput]);

  const acDraftState = useMemo<ClimateIrState>(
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

  const effectiveAcState =
    activeOperation && (frozenAcState || operation?.climateState)
      ? (frozenAcState ?? operation!.climateState!)
      : acDraftState;
  const acCommandName = useMemo(
    () => formatClimateCommandName(effectiveAcState),
    [effectiveAcState]
  );
  const invalidTemp = power === 'on' && tempInput.trim() !== '' && parsedTemp === undefined;
  const mappedAcCount = useMemo(() => getMappedClimateCodes(codes).length, [codes]);
  const validLearnedCount = remoteType === 'ac' ? mappedAcCount : codes.length;
  const canComplete =
    Boolean(activeRemote) &&
    validLearnedCount > 0 &&
    !activeOperation &&
    !busy &&
    !codesLoading &&
    !cleanupPending;

  const opState = operation?.state;
  const isSucceeded = opState === 'completed';
  const isFailedOrTimeout =
    opState === 'timed_out' || opState === 'failed' || opState === 'cancelled';

  const stepIndex = step === 'type' ? 1 : step === 'name' ? 2 : step === 'learn' ? 3 : 4;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
        <span className="font-semibold text-ink">Step {stepIndex} of 4</span>
        <div className="flex items-center gap-1">
          {[1, 2, 3, 4].map((n) => (
            <span
              key={n}
              className={`h-1.5 w-6 rounded-full transition-colors ${
                n <= stepIndex ? 'bg-primary' : 'bg-border'
              }`}
            />
          ))}
        </div>
      </div>

      {step === 'type' && (
        <div className="space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">What kind of appliance is this?</h3>
            <p className="text-xs text-ink-muted">
              Choose how RuangKit should organize learned buttons for this remote.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => {
                setRemoteType('ac');
                if (!remoteName.trim()) setRemoteName('Living Room AC');
                setStep('name');
              }}
              className={`rounded-2xl border p-4 text-left space-y-2 transition-colors ${
                remoteType === 'ac'
                  ? 'border-selected-border bg-selected/60'
                  : 'border-border bg-surface-subtle/60 hover:bg-surface-subtle'
              }`}
            >
              <Wind className="w-5 h-5 text-ink" />
              <div className="text-xs font-semibold text-ink">Air Conditioner (AC)</div>
              <p className="text-[11px] text-ink-muted leading-snug">
                Guided learning for exact power, mode, temperature, fan, and swing states.
              </p>
            </button>
            <button
              type="button"
              onClick={() => {
                setRemoteType('generic');
                if (!remoteName.trim()) setRemoteName('Living Room TV');
                setStep('name');
              }}
              className={`rounded-2xl border p-4 text-left space-y-2 transition-colors ${
                remoteType === 'generic'
                  ? 'border-selected-border bg-selected/60'
                  : 'border-border bg-surface-subtle/60 hover:bg-surface-subtle'
              }`}
            >
              <Radio className="w-5 h-5 text-ink" />
              <div className="text-xs font-semibold text-ink">Other Appliance</div>
              <p className="text-[11px] text-ink-muted leading-snug">
                TV, standing fan, soundbar, or any button-based infrared remote.
              </p>
            </button>
          </div>
        </div>
      )}

      {step === 'name' && (
        <div className="space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">Name your remote</h3>
            <p className="text-xs text-ink-muted">
              Give this {remoteType === 'ac' ? 'Air Conditioner' : 'Appliance'} remote a clear name.
            </p>
          </div>
          <input
            type="text"
            aria-label="Wizard remote name"
            maxLength={64}
            value={remoteName}
            onChange={(e) => setRemoteName(e.target.value)}
            placeholder={remoteType === 'ac' ? 'Living Room AC' : 'Living Room TV'}
            className="w-full rounded-2xl border border-border-strong bg-surface px-3.5 py-2 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-focus"
          />
          <div className="flex flex-wrap gap-1.5">
            {(remoteType === 'ac' ? AC_NAME_SUGGESTIONS : GENERIC_NAME_SUGGESTIONS).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setRemoteName(s)}
                className="px-2.5 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-[11px] text-ink"
              >
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => setStep('type')}
              className="px-3.5 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-xs font-semibold text-ink"
            >
              Back
            </button>
            <button
              type="button"
              disabled={writesBlocked || busy || !remoteName.trim()}
              onClick={() => void onCreateRemoteAndContinue()}
              className="px-4 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
            >
              {busy ? 'Creating…' : 'Continue to Learning'}
            </button>
          </div>
        </div>
      )}

      {step === 'learn' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink">
                Teach {activeRemote?.name || remoteName}
              </h3>
              <p className="text-[11px] text-ink-muted">
                {remoteType === 'ac'
                  ? 'Set your physical AC remote to the target below, point at the blaster, and press once.'
                  : 'Choose a button name, point your remote at the blaster, and press the button once.'}
              </p>
            </div>
            <span className="text-[11px] text-ink-muted">
              {codes.length} learned
            </span>
          </div>

          {remoteType === 'ac' ? (
            <div className="rounded-2xl border border-border bg-surface-subtle/60 p-3.5 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <label className="space-y-1">
                  <span className="block text-[10px] font-medium text-ink-muted">Power</span>
                  <Select
                    ariaLabel="AC learn power"
                    variant="compact"
                    disabled={activeOperation}
                    value={effectiveAcState.power}
                    onChange={(next) => setPower(next as ClimateIrPower)}
                    options={[
                      { value: 'on', label: 'On' },
                      { value: 'off', label: 'Off' },
                    ]}
                  />
                </label>
                {effectiveAcState.power === 'on' && (
                  <>
                    <label className="space-y-1">
                      <span className="block text-[10px] font-medium text-ink-muted">Mode</span>
                      <Select
                        ariaLabel="AC learn mode"
                        variant="compact"
                        disabled={activeOperation}
                        value={effectiveAcState.mode ?? ''}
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
                      <span className="block text-[10px] font-medium text-ink-muted">
                        Temp (°C)
                      </span>
                      <input
                        aria-label="AC learn temperature"
                        type="number"
                        min={10}
                        max={40}
                        disabled={activeOperation}
                        value={activeOperation ? (effectiveAcState.tempC ?? '') : tempInput}
                        placeholder="N/A"
                        onChange={(e) => setTempInput(e.target.value)}
                        className="w-full rounded-xl border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-ink"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[10px] font-medium text-ink-muted">Fan</span>
                      <Select
                        ariaLabel="AC learn fan"
                        variant="compact"
                        disabled={activeOperation}
                        value={effectiveAcState.fan ?? ''}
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
              {effectiveAcState.power === 'on' && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                  <span>Swing:</span>
                  <Select
                    ariaLabel="AC learn swing"
                    variant="compact"
                    className="w-32"
                    disabled={activeOperation}
                    value={effectiveAcState.swing ?? ''}
                    onChange={(next) => setSwing(next as ClimateIrSwing | '')}
                    options={[
                      { value: '', label: 'N/A' },
                      { value: 'off', label: 'Off' },
                      { value: 'vertical', label: 'Vertical' },
                      { value: 'horizontal', label: 'Horizontal' },
                      { value: 'both', label: 'Both' },
                    ]}
                  />
                  <span className="ml-auto text-ink">
                    Target: <strong>{formatClimateStateLabel(effectiveAcState)}</strong>
                  </span>
                </div>
              )}
              {invalidTemp && (
                <p role="alert" className="text-[11px] text-error">
                  Temperature must be a whole number between 10 and 40°C (or leave blank for N/A).
                </p>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-surface-subtle/60 p-3.5 space-y-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-ink-muted">Button Name</span>
                <input
                  type="text"
                  aria-label="Generic button name"
                  maxLength={64}
                  disabled={activeOperation}
                  value={genericCommand}
                  onChange={(e) => setGenericCommand(e.target.value)}
                  placeholder="e.g. Power, Volume Up"
                  className="w-full rounded-xl border border-border-strong bg-surface px-3 py-1.5 text-xs text-ink"
                />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {GENERIC_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={activeOperation}
                    onClick={() => setGenericCommand(preset)}
                    className="px-2.5 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-[11px] text-ink disabled:opacity-50"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-border bg-surface px-3.5 py-3 space-y-2">
            <p className="text-[11px] text-ink-muted">
              Aim your physical remote at <strong>{deviceName}</strong>, click{' '}
              <strong>Start Learning</strong>, wait for the waiting indicator, then press the button
              once.
            </p>

            {activeOperation && (
              <div
                role="status"
                className="rounded-xl bg-selected/60 border border-selected-border px-3 py-2 flex items-center justify-between gap-2 text-xs text-ink"
              >
                <span className="inline-flex items-center gap-2 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Waiting for IR signal ({operation?.commandName})…
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onCancelLearn()}
                  className="px-3 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-xs font-semibold text-ink"
                >
                  Cancel
                </button>
              </div>
            )}

            {!activeOperation && isSucceeded && (
              <div
                role="status"
                className="rounded-xl bg-success-bg border border-success-border px-3 py-2 flex items-center gap-2 text-xs text-success"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  Learned <strong>{operation?.commandName}</strong>! Teach another button or click
                  Done.
                </span>
              </div>
            )}

            {!activeOperation && isFailedOrTimeout && (
              <div
                role="alert"
                className="rounded-xl bg-warning-bg border border-warning-border px-3 py-2 space-y-1.5 text-xs text-warning"
              >
                <div>
                  {opState === 'timed_out'
                    ? `Timed out waiting for "${operation?.commandName}".`
                    : opState === 'cancelled'
                      ? `Learning "${operation?.commandName}" was cancelled.`
                      : `Could not learn "${operation?.commandName}"${operation?.errorCode ? ` (${operation.errorCode})` : '.'}`}
                </div>
                {cleanupPending && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onRemediate()}
                    className="px-3 py-1 rounded-full bg-surface text-ink text-[11px] font-semibold border border-border"
                  >
                    Clean Up Blaster
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="text-[11px] text-ink-muted inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="accent-accent"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                />
                Replace if button already exists
              </label>
              <div className="flex items-center gap-2">
                {!activeOperation && (
                  <button
                    type="button"
                    disabled={
                      writesBlocked ||
                      busy ||
                      codesLoading ||
                      (remoteType === 'ac' ? invalidTemp : !genericCommand.trim())
                    }
                    onClick={() => {
                      if (remoteType === 'ac') {
                        setFrozenAcState(acDraftState);
                        void onStartAcLearn(acCommandName, acDraftState, replaceExisting);
                      } else {
                        void onStartGenericLearn(genericCommand.trim(), replaceExisting);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
                  >
                    {isFailedOrTimeout ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" />
                        Try Again
                      </>
                    ) : (
                      'Start Learning'
                    )}
                  </button>
                )}
                {validLearnedCount === 0 && (
                  <button
                    type="button"
                    disabled={activeOperation || busy || codesLoading}
                    onClick={onBackToLibrary}
                    className="px-3.5 py-1.5 rounded-full bg-surface border border-border text-xs font-semibold text-ink disabled:opacity-50"
                  >
                    Finish Later
                  </button>
                )}
                <button
                  type="button"
                  disabled={!canComplete}
                  onClick={() => setStep('complete')}
                  className="px-3.5 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-xs font-semibold text-ink disabled:opacity-50"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {step === 'complete' && (
        <div className="rounded-2xl border border-border bg-surface-subtle/60 p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-success-bg text-success flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">
              {validLearnedCount > 0
                ? `${activeRemote?.name || remoteName} is ready`
                : `${activeRemote?.name || remoteName} setup incomplete`}
            </h3>
            <p className="text-xs text-ink-muted">
              {validLearnedCount === 0
                ? 'No learned settings saved yet. Teach at least one button before using this remote.'
                : remoteType === 'ac'
                  ? `${mappedAcCount} AC setting${mappedAcCount === 1 ? '' : 's'} saved locally on ${deviceName}.`
                  : `${codes.length} button${codes.length === 1 ? '' : 's'} saved locally on ${deviceName}.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {activeRemote && (
              <button
                type="button"
                onClick={() => onOpenRemote(activeRemote)}
                className="px-4 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
              >
                Open Remote
              </button>
            )}
            <button
              type="button"
              disabled={writesBlocked}
              onClick={() => setStep('learn')}
              className="px-4 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold disabled:opacity-50"
            >
              Learn More
            </button>
            <button
              type="button"
              onClick={onBackToLibrary}
              className="px-4 py-1.5 rounded-full bg-surface border border-border text-ink text-xs font-semibold"
            >
              Back to Library
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
