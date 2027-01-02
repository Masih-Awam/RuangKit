import React from 'react';
import {
  Activity,
  ArrowUpRight,
  Droplets,
  Gauge,
  Lightbulb,
  SlidersHorizontal,
  Sparkles,
  Thermometer,
  TrendingUp,
  Wind,
  Zap,
} from 'lucide-react';
import type { AppState, ClimateIrState, TuyaIrCode } from '@ruangkit/contracts';
import {
  ApiProblemError,
  getTuyaIrCommandRequest,
  listTuyaCloudIrRemotesRequest,
  listTuyaIrCodesRequest,
  listTuyaIrRemotesRequest,
  sendTuyaCloudIrCommandRequest,
  sendTuyaIrCodeRequest,
} from '../../shared/infrastructure/authClient.ts';
import type { NavTab } from '../../shared/navigation.ts';
import { Select } from '../../shared/ui/Select.tsx';
import {
  getSensorFreshness,
  isIrBlaster,
  isNativeClimateDevice,
} from './climateBindingHelpers.ts';
import {
  climateTupleKey,
  formatClimateStateLabel,
  resolveSparseClimateControls,
} from '../../shared/utils/climateIrHelpers.ts';
import type { buildDashboardModel } from './model.ts';
import {
  DEFAULT_CLIMATE_CONFIG,
  DEFAULT_HERO_IMAGE,
  type ClimateCardConfig,
  type DashboardCardId,
} from './dashboardLayoutModel.ts';

export interface DashboardCardProps {
  cardId: DashboardCardId;
  state: AppState;
  token?: string | null;
  model: ReturnType<typeof buildDashboardModel>;
  interactive: boolean;
  onToggleThermostat: () => void;
  onAdjustThermostat: (delta: number) => void;
  onNavigate: (tab: NavTab) => void;
  heroImage: string;
  climateConfig?: ClimateCardConfig;
  onConfigureClimate?: () => void;
}

const disabledButtonClass = 'disabled:opacity-40 disabled:cursor-default';

type IrRemoteVerificationStatus =
  | 'idle'
  | 'loading'
  | 'verified'
  | 'deleted'
  | 'core_unavailable';

type UnresolvedClimatePlayback = {
  codeId: string;
  requestId: string;
  commandId?: string;
  targetState: ClimateIrState;
};

function readStoredUnresolvedPlayback(bindingKey: string): UnresolvedClimatePlayback | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(`rk.climateIr.unresolved:${bindingKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UnresolvedClimatePlayback>;
    if (
      typeof parsed?.codeId === 'string' &&
      typeof parsed?.requestId === 'string' &&
      parsed?.targetState &&
      (parsed.targetState.power === 'on' || parsed.targetState.power === 'off')
    ) {
      return {
        codeId: parsed.codeId,
        requestId: parsed.requestId,
        ...(typeof parsed.commandId === 'string' ? { commandId: parsed.commandId } : {}),
        targetState: parsed.targetState,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredUnresolvedPlayback(
  bindingKey: string,
  value: UnresolvedClimatePlayback | null
): void {
  try {
    const key = `rk.climateIr.unresolved:${bindingKey}`;
    if (value) {
      globalThis.sessionStorage?.setItem(key, JSON.stringify(value));
    } else {
      globalThis.sessionStorage?.removeItem(key);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export const HeroCard: React.FC<DashboardCardProps> = ({
  state,
  token = null,
  model: m,
  interactive,
  heroImage,
  climateConfig = DEFAULT_CLIMATE_CONFIG,
  onConfigureClimate,
}) => {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const [remoteStatus, setRemoteStatus] = React.useState<IrRemoteVerificationStatus>('idle');
  const [codesStatus, setCodesStatus] = React.useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [reloadNonce, setReloadNonce] = React.useState(0);
  const [irCodes, setIrCodes] = React.useState<TuyaIrCode[]>([]);
  const [selectedIrState, setSelectedIrState] = React.useState<ClimateIrState | null>(null);
  const [lastSentLabel, setLastSentLabel] = React.useState<string | null>(null);
  const [dispatchMessage, setDispatchMessage] = React.useState<string | null>(null);
  const [sendingIr, setSendingIr] = React.useState(false);
  const [unresolvedPlayback, setUnresolvedPlayback] =
    React.useState<UnresolvedClimatePlayback | null>(null);
  const [refreshingStatus, setRefreshingStatus] = React.useState(false);
  const resolvedHeroSrc = failedSrc === heroImage ? DEFAULT_HERO_IMAGE : heroImage;
  const cardTitle = climateConfig.name || 'Home Climate';

  const boundCore = climateConfig.coreId
    ? state.cores.find((c) => c.id === climateConfig.coreId)
    : undefined;
  const boundDevice =
    climateConfig.sourceKind !== 'none' && climateConfig.deviceId
      ? state.devices.find(
          (d) =>
            d.id === climateConfig.deviceId &&
            (!climateConfig.coreId || d.coreId === climateConfig.coreId)
        )
      : undefined;
  const deviceCompatible = Boolean(
    boundDevice &&
      (climateConfig.sourceKind === 'native'
        ? isNativeClimateDevice(boundDevice)
        : climateConfig.sourceKind === 'ir'
          ? isIrBlaster(boundDevice)
          : false)
  );
  const corePresent = !climateConfig.coreId || Boolean(boundCore);
  const boundSensor = climateConfig.sensorDeviceId
    ? state.devices.find(
        (d) =>
          d.id === climateConfig.sensorDeviceId &&
          (!climateConfig.sensorCoreId || d.coreId === climateConfig.sensorCoreId)
      )
    : undefined;
  const sensorFreshness = getSensorFreshness(boundSensor, climateConfig.sensorDeviceId);

  const coreStatus = boundCore?.status;
  const boundDeviceCoreId = boundDevice?.coreId;
  const boundCanonicalCoreId = boundDevice?.tuyaCanonicalCoreId;
  const boundCanonicalDeviceId = boundDevice?.tuyaCanonicalDeviceId;
  const boundDeviceId = boundDevice?.id;

  const bindingKey = `${climateConfig.sourceKind}:${climateConfig.coreId ?? ''}:${boundDeviceId ?? ''}:${climateConfig.remoteId ?? ''}`;
  const dispatchSeqRef = React.useRef(0);

  React.useEffect(() => {
    dispatchSeqRef.current += 1;
    setIrCodes([]);
    setCodesStatus('idle');
    setSelectedIrState(null);
    setLastSentLabel(null);
    setSendingIr(false);
    setRefreshingStatus(false);
    const restored = readStoredUnresolvedPlayback(bindingKey);
    setUnresolvedPlayback(restored);
    setDispatchMessage(
      restored
        ? 'Outcome unknown — use Refresh status or Acknowledge before another command.'
        : null
    );
  }, [bindingKey]);

  React.useEffect(() => {
    writeStoredUnresolvedPlayback(bindingKey, unresolvedPlayback);
  }, [bindingKey, unresolvedPlayback]);

  React.useEffect(() => {
    if (
      climateConfig.sourceKind !== 'ir' ||
      !boundDeviceId ||
      !deviceCompatible ||
      !climateConfig.remoteId ||
      !corePresent
    ) {
      setRemoteStatus('idle');
      setCodesStatus('idle');
      setIrCodes([]);
      return;
    }
    if (!token) {
      setRemoteStatus('idle');
      setCodesStatus('idle');
      setIrCodes([]);
      return;
    }
    if (coreStatus && coreStatus !== 'connected') {
      setRemoteStatus('core_unavailable');
      setCodesStatus('idle');
      setIrCodes([]);
      return;
    }
    const targetCoreId = boundCanonicalCoreId || climateConfig.coreId || boundDeviceCoreId || '';
    const canonicalId = boundCanonicalDeviceId;
    if (!targetCoreId || !canonicalId) {
      setRemoteStatus('idle');
      setCodesStatus('idle');
      setIrCodes([]);
      return;
    }
    const controller = new AbortController();
    setRemoteStatus('loading');
    setCodesStatus('idle');
    setIrCodes([]);
    const isCloudIr = boundDevice?.protocol === 'tuya_cloud' || climateConfig.remoteSource === 'cloud';
    const verifyPromise = isCloudIr
      ? listTuyaCloudIrRemotesRequest(token, targetCoreId, canonicalId, controller.signal).then((res) => {
          if (controller.signal.aborted) return;
          const match = (res.remotes ?? []).find((r) => r.remoteId === climateConfig.remoteId && r.remoteKind !== 'unknown' && !r.isDiy && r.categoryId === 5 && r.singleAir !== true);
          setRemoteStatus(match ? 'verified' : 'deleted');
          setCodesStatus(match ? 'loaded' : 'idle');
          setIrCodes([]);
        })
      : listTuyaIrRemotesRequest(token, targetCoreId, canonicalId, controller.signal).then(async (res) => {
          if (controller.signal.aborted) return;
          const match = res.remotes.some((r) => r.id === climateConfig.remoteId && r.deviceId === canonicalId);
          if (!match) {
            setRemoteStatus('deleted');
            setCodesStatus('idle');
            setIrCodes([]);
            return;
          }
          setRemoteStatus('verified');
          setCodesStatus('loading');
          try {
            const codesRes = await listTuyaIrCodesRequest(token, targetCoreId, climateConfig.remoteId!, controller.signal);
            if (!controller.signal.aborted) {
              setIrCodes(codesRes.codes);
              setCodesStatus('loaded');
            }
          } catch {
            if (!controller.signal.aborted) {
              setIrCodes([]);
              setCodesStatus('error');
            }
          }
        });
    verifyPromise
      .catch(() => {
        if (controller.signal.aborted) return;
        setRemoteStatus('core_unavailable');
        setCodesStatus('idle');
        setIrCodes([]);
      });
    return () => {
      controller.abort();
    };
  }, [
    boundCanonicalCoreId,
    boundCanonicalDeviceId,
    boundDeviceCoreId,
    boundDeviceId,
    climateConfig.coreId,
    climateConfig.remoteId,
    climateConfig.sourceKind,
    corePresent,
    coreStatus,
    deviceCompatible,
    reloadNonce,
    token,
  ]);

  const sparseControls = React.useMemo(
    () => resolveSparseClimateControls(irCodes, selectedIrState),
    [irCodes, selectedIrState]
  );

  const canDispatchIr =
    interactive &&
    !sendingIr &&
    !unresolvedPlayback &&
    remoteStatus === 'verified' &&
    Boolean(token) &&
    (!boundCore || boundCore.status === 'connected') &&
    Boolean(boundDevice?.online);

  const applyTerminalOutcome = (
    status: string,
    targetState: ClimateIrState,
    codeId: string,
    requestId: string,
    commandId?: string,
    errorText?: string
  ) => {
    if (status === 'confirmed') {
      setUnresolvedPlayback(null);
      setSelectedIrState(targetState);
      setLastSentLabel(formatClimateStateLabel(targetState));
      setDispatchMessage('Sent (unconfirmed IR)');
    } else if (status === 'failed') {
      setUnresolvedPlayback(null);
      setDispatchMessage(`Dispatch failed${errorText ? `: ${errorText}` : ''}`);
    } else if (status === 'timeout') {
      setUnresolvedPlayback(null);
      setDispatchMessage('Dispatch timed out — last state unchanged');
    } else {
      setUnresolvedPlayback({ codeId, requestId, commandId, targetState });
      setDispatchMessage(
        status === 'unknown'
          ? 'Outcome unknown — use Refresh status or Acknowledge before another command.'
          : 'Command still pending — use Refresh status before another command.'
      );
    }
  };

  const handleSendCloudAc = async (acCommand: Record<string, number>, label: string) => {
    const targetCoreId = boundCanonicalCoreId || climateConfig.coreId || boundDeviceCoreId || '';
    if (!token || !targetCoreId || !boundCanonicalDeviceId || !climateConfig.remoteId || remoteStatus !== 'verified') return;
    setSendingIr(true);
    setDispatchMessage('Sending Cloud AC command…');
    try {
      await sendTuyaCloudIrCommandRequest(token, targetCoreId, climateConfig.remoteId, { deviceId: boundCanonicalDeviceId, acCommand });
      setLastSentLabel(label);
      setDispatchMessage('Accepted by Tuya Cloud (virtual status only).');
    } catch (err) { setDispatchMessage(err instanceof Error ? err.message : 'Cloud IR command failed.'); }
    finally { setSendingIr(false); }
  };

  const handleDispatchIrCode = async (targetState: ClimateIrState, code: TuyaIrCode) => {
    if (unresolvedPlayback) {
      setDispatchMessage('Resolve or acknowledge the pending/unknown command first; no request was sent.');
      return;
    }
    const targetCoreId = boundCanonicalCoreId || climateConfig.coreId || boundDeviceCoreId || '';
    if (
      !token ||
      !targetCoreId ||
      remoteStatus !== 'verified' ||
      !boundDevice?.online ||
      (boundCore && boundCore.status !== 'connected')
    ) {
      setDispatchMessage('Blaster or Core offline — command not sent.');
      return;
    }
    const seq = ++dispatchSeqRef.current;
    setSendingIr(true);
    setDispatchMessage('Sending IR command…');
    const requestId = `ir_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      let command = await sendTuyaIrCodeRequest(token, targetCoreId, code.id, requestId);
      if (seq !== dispatchSeqRef.current) return;
      for (
        let attempt = 0;
        attempt < 6 && (command.status === 'accepted' || command.status === 'dispatched');
        attempt += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (seq !== dispatchSeqRef.current) return;
        try {
          command = await getTuyaIrCommandRequest(token, targetCoreId, command.id);
        } catch {
          if (seq !== dispatchSeqRef.current) return;
          setUnresolvedPlayback({
            codeId: code.id,
            requestId: command.requestId ?? requestId,
            commandId: command.id,
            targetState,
          });
          setDispatchMessage('Status check failed — use Refresh status; no automatic resend.');
          return;
        }
        if (seq !== dispatchSeqRef.current) return;
      }
      applyTerminalOutcome(
        command.status,
        targetState,
        code.id,
        command.requestId ?? requestId,
        command.id,
        command.error
      );
    } catch (err) {
      if (seq !== dispatchSeqRef.current) return;
      const definiteRejection =
        err instanceof ApiProblemError &&
        err.problem.status >= 400 &&
        err.problem.status < 500;
      if (definiteRejection) {
        setDispatchMessage(`Dispatch failed: ${err.message}`);
      } else {
        setUnresolvedPlayback({ codeId: code.id, requestId, targetState });
        setDispatchMessage(
          `Outcome unknown — Core may have accepted request (${err instanceof Error ? err.message : 'network error'}).`
        );
      }
    } finally {
      if (seq === dispatchSeqRef.current) setSendingIr(false);
    }
  };

  const handleRefreshPlaybackStatus = async () => {
    const targetCoreId = boundCanonicalCoreId || climateConfig.coreId || boundDeviceCoreId || '';
    if (!token || !targetCoreId || !unresolvedPlayback?.commandId || refreshingStatus) return;
    const seq = dispatchSeqRef.current;
    const pending = unresolvedPlayback;
    setRefreshingStatus(true);
    try {
      const command = await getTuyaIrCommandRequest(token, targetCoreId, pending.commandId!);
      if (seq !== dispatchSeqRef.current) return;
      applyTerminalOutcome(
        command.status,
        pending.targetState,
        pending.codeId,
        pending.requestId,
        command.id,
        command.error
      );
    } catch (err) {
      if (seq !== dispatchSeqRef.current) return;
      setDispatchMessage(
        `Refresh failed: ${err instanceof Error ? err.message : 'command status still unknown'}`
      );
    } finally {
      if (seq === dispatchSeqRef.current) setRefreshingStatus(false);
    }
  };

  const isUnbound = climateConfig.sourceKind === 'none';
  const isMissingSource =
    !isUnbound &&
    (!corePresent ||
      !boundDevice ||
      !deviceCompatible ||
      (climateConfig.sourceKind === 'ir' &&
        (!climateConfig.remoteId || remoteStatus === 'deleted')));
  const isRemoteLoading = !isUnbound && !isMissingSource && remoteStatus === 'loading';
  const isCoreUnavailable =
    !isUnbound && !isMissingSource && remoteStatus === 'core_unavailable';

  return (
  <section
    aria-label="Home climate overview"
    className="relative h-full w-full rounded-[24px] overflow-hidden flex items-center justify-center p-4 sm:p-6 bg-secondary"
  >
    <img
      src={resolvedHeroSrc}
      alt="RuangKit smart living space"
      width={1200}
      height={896}
      loading="eager"
      decoding="async"
      onError={() => {
        if (heroImage !== DEFAULT_HERO_IMAGE) setFailedSrc(heroImage);
      }}
      className="absolute inset-0 w-full h-full object-cover select-none"
    />
    {/* Photo scrim colors are fixed image-overlay tones in both themes. */}
    <div
      aria-hidden="true"
      className="absolute inset-0 bg-gradient-to-t from-black/25 via-black/5 to-black/10 pointer-events-none" // theme-allow: photo scrim over hero image
    />

    <div className="relative z-10 w-full max-w-[290px] rounded-[24px] bg-surface/90 backdrop-blur-md p-4 shadow-modal border border-surface/60 dark:border-ink/10 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-7 h-7 rounded-full bg-secondary text-accent flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5" />
          </span>
          <span className="text-sm font-semibold text-ink truncate">
            {cardTitle}
          </span>
        </div>
        {onConfigureClimate && (
          <button
            type="button"
            onClick={onConfigureClimate}
            disabled={!interactive}
            aria-label="Configure Climate"
            title="Configure Climate binding"
            className={`w-7 h-7 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center shadow-xs shrink-0 transition-colors ${disabledButtonClass}`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="relative w-36 h-30 mx-auto flex items-center justify-center">
        <svg className="w-36 h-36 -rotate-[220deg]" viewBox="0 0 160 160" aria-hidden="true">
          <circle
            cx="80"
            cy="80"
            r={m.radius}
            fill="none"
            stroke="currentColor"
            className="text-bar-muted"
            strokeWidth="11"
            strokeLinecap="round"
            strokeDasharray={`${m.arcLength} ${m.circumference}`}
          />
          {!isUnbound && !isMissingSource && (
            <circle
              cx="80"
              cy="80"
              r={m.radius}
              fill="none"
              className={boundDevice?.online ? 'stroke-accent' : 'stroke-ink-subtle'}
              strokeWidth="11"
              strokeLinecap="round"
              strokeDasharray={`${m.arcLength} ${m.circumference}`}
              strokeDashoffset={m.arcLength}
            />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pt-2 text-center px-2">
          <span
            className={`text-[26px] leading-none font-bold tabular-nums ${
              sensorFreshness.hasValue && !sensorFreshness.isCurrent ? 'text-ink-muted' : 'text-ink'
            }`}
          >
            {sensorFreshness.hasValue ? `${sensorFreshness.temperature}°C` : '--°C'}
          </span>
          <span className="text-[11px] font-medium text-ink-muted mt-1 truncate max-w-full">
            {isUnbound
              ? 'Unconfigured'
              : isMissingSource
                ? 'Source unavailable'
                : sensorFreshness.label}
          </span>
        </div>
      </div>

      <div className="text-center space-y-2">
        {isUnbound ? (
          <>
            <p className="text-[11px] text-ink-muted">
              Bind a Native climate device or Local IR blaster in settings.
            </p>
            {onConfigureClimate && (
              <button
                type="button"
                onClick={onConfigureClimate}
                disabled={!interactive}
                className={`px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-colors ${disabledButtonClass}`}
              >
                Configure Climate
              </button>
            )}
          </>
        ) : isMissingSource ? (
          <>
            <p className="text-[11px] text-warning font-medium">
              {remoteStatus === 'deleted'
                ? 'Bound IR remote was deleted or mismatched.'
                : 'Bound device or IR remote is missing.'}
            </p>
            {onConfigureClimate && (
              <button
                type="button"
                onClick={onConfigureClimate}
                disabled={!interactive}
                className={`px-3.5 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold transition-colors ${disabledButtonClass}`}
              >
                Rebind Climate
              </button>
            )}
          </>
        ) : (
          <div className="rounded-2xl bg-surface-subtle px-3 py-2 text-[11px] text-ink-muted space-y-1.5">
            <div className="font-semibold text-ink truncate">
              {boundCore ? `${boundCore.name} · ` : ''}
              {boundDevice?.name}
              {climateConfig.sourceKind === 'ir' && climateConfig.remoteName
                ? ` (${climateConfig.remoteName})`
                : ''}
            </div>
            {isRemoteLoading ? (
              <div>Verifying IR remote…</div>
            ) : isCoreUnavailable ? (
              <div>Core unavailable — cannot verify IR remote</div>
            ) : climateConfig.sourceKind === 'ir' && sparseControls.mapped.length > 0 ? (
              <div className="space-y-1.5 pt-0.5">
                {sparseControls.availableTemps.length > 0 && sparseControls.active?.tempC !== undefined && (
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      aria-label="Decrease target temperature"
                      disabled={!canDispatchIr || sparseControls.prevTemp === undefined}
                      onClick={() => {
                        if (sparseControls.prevTemp === undefined) return;
                        const match = sparseControls.pickForTemp(sparseControls.prevTemp);
                        if (match) void handleDispatchIrCode(match.state, match.code);
                      }}
                      className={`w-6 h-6 rounded-full bg-surface border border-border-strong text-ink font-semibold flex items-center justify-center ${disabledButtonClass}`}
                    >
                      −
                    </button>
                    <span className="text-xs font-semibold text-ink tabular-nums min-w-[3.2rem]">
                      {sparseControls.active.tempC}°C
                    </span>
                    <button
                      type="button"
                      aria-label="Increase target temperature"
                      disabled={!canDispatchIr || sparseControls.nextTemp === undefined}
                      onClick={() => {
                        if (sparseControls.nextTemp === undefined) return;
                        const match = sparseControls.pickForTemp(sparseControls.nextTemp);
                        if (match) void handleDispatchIrCode(match.state, match.code);
                      }}
                      className={`w-6 h-6 rounded-full bg-surface border border-border-strong text-ink font-semibold flex items-center justify-center ${disabledButtonClass}`}
                    >
                      +
                    </button>
                  </div>
                )}

                {sparseControls.availableModes.length > 0 && (
                  <div className="flex flex-wrap justify-center gap-1" role="group" aria-label="HVAC mode">
                    {sparseControls.availableModes.map((mode) => {
                      const active = sparseControls.active?.mode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          disabled={!canDispatchIr}
                          onClick={() => {
                            const match = sparseControls.pickForMode(mode);
                            if (match) void handleDispatchIrCode(match.state, match.code);
                          }}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold capitalize transition-colors ${
                            active
                              ? 'bg-primary text-on-primary'
                              : 'bg-surface border border-border-strong text-ink'
                          } ${disabledButtonClass}`}
                        >
                          {mode}
                        </button>
                      );
                    })}
                  </div>
                )}

                {sparseControls.availableFans.length > 0 && (
                  <div className="flex flex-wrap justify-center gap-1" role="group" aria-label="Fan speed">
                    {sparseControls.availableFans.map((fan) => {
                      const active = sparseControls.active?.fan === fan;
                      return (
                        <button
                          key={fan}
                          type="button"
                          disabled={!canDispatchIr}
                          onClick={() => {
                            const match = sparseControls.pickForFan(fan);
                            if (match) void handleDispatchIrCode(match.state, match.code);
                          }}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-medium capitalize transition-colors ${
                            active
                              ? 'bg-secondary-hover text-ink border border-selected-border'
                              : 'bg-surface border border-border text-ink-muted'
                          } ${disabledButtonClass}`}
                        >
                          {fan}
                        </button>
                      );
                    })}
                  </div>
                )}

                {sparseControls.presets.length > 1 && (
                  <div className="pt-0.5">
                    <Select
                      ariaLabel="AC preset state"
                      variant="compact"
                      disabled={!canDispatchIr}
                      value={
                        sparseControls.active && sparseControls.active.power === 'on'
                          ? climateTupleKey(sparseControls.active)
                          : ''
                      }
                      onChange={(nextKey) => {
                        const match = sparseControls.presets.find(
                          (entry) => climateTupleKey(entry.state) === nextKey
                        );
                        if (match) void handleDispatchIrCode(match.state, match.code);
                      }}
                      options={sparseControls.presets.map((entry) => ({
                        value: climateTupleKey(entry.state),
                        label: formatClimateStateLabel(entry.state),
                      }))}
                    />
                  </div>
                )}

                <div className="flex items-center justify-center gap-1.5">
                  {sparseControls.offEntry && (
                    <button
                      type="button"
                      disabled={!canDispatchIr}
                      onClick={() =>
                        void handleDispatchIrCode(
                          sparseControls.offEntry!.state,
                          sparseControls.offEntry!.code
                        )
                      }
                      className={`px-2.5 py-0.5 rounded-full bg-surface border border-border-strong text-ink text-[10px] font-semibold ${disabledButtonClass}`}
                    >
                      Off
                    </button>
                  )}
                  <span className="text-[10px] text-ink-muted">
                    Blaster {boundDevice?.online ? 'Online' : 'Offline'}
                  </span>
                </div>

                {(lastSentLabel || dispatchMessage) && (
                  <div className="text-[10px] text-ink-muted">
                    {lastSentLabel ? `Last sent: ${lastSentLabel}` : ''}
                    {lastSentLabel && dispatchMessage ? ' · ' : ''}
                    {dispatchMessage ?? ''}
                  </div>
                )}

                {unresolvedPlayback && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
                    {unresolvedPlayback.commandId && (
                      <button
                        type="button"
                        disabled={refreshingStatus}
                        onClick={() => void handleRefreshPlaybackStatus()}
                        className="px-2 py-0.5 rounded-full bg-warning-bg text-warning text-[10px] font-semibold"
                      >
                        {refreshingStatus ? 'Refreshing…' : 'Refresh status'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setUnresolvedPlayback(null);
                        setDispatchMessage('Unresolved outcome acknowledged.');
                      }}
                      className="px-2 py-0.5 rounded-full bg-surface border border-border-strong text-ink text-[10px] font-semibold"
                    >
                      Acknowledge
                    </button>
                  </div>
                )}
              </div>
            ) : climateConfig.sourceKind === 'ir' && codesStatus === 'loading' ? (
              <div>Loading AC mappings…</div>
            ) : climateConfig.sourceKind === 'ir' && codesStatus === 'error' ? (
              <div className="flex flex-wrap items-center justify-center gap-2 text-warning">
                <span>Failed to load AC mappings</span>
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="px-2 py-0.5 rounded-full bg-surface border border-border-strong text-ink text-[10px] font-semibold"
                >
                  Retry
                </button>
              </div>
            ) : climateConfig.sourceKind === 'ir' && (boundDevice?.protocol === 'tuya_cloud' || climateConfig.remoteSource === 'cloud') && remoteStatus === 'verified' ? (
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                <button type="button" disabled={sendingIr || !boundDevice?.online} onClick={() => void handleSendCloudAc({ power: 1, mode: 1, temp: 24, wind: 0 }, 'Cool · 24°C')} className="px-2.5 py-1 rounded-full bg-surface-overlay border border-border text-ink text-[10px] font-semibold disabled:opacity-50">Cool 24°C</button>
                <button type="button" disabled={sendingIr || !boundDevice?.online} onClick={() => void handleSendCloudAc({ power: 0 }, 'Off')} className="px-2.5 py-1 rounded-full bg-surface-overlay border border-border text-ink text-[10px] font-semibold disabled:opacity-50">Power Off</button>
                {dispatchMessage && <span className="text-[10px] text-ink-muted">{dispatchMessage}</span>}
              </div>
            ) : (
              <div>
                {climateConfig.sourceKind === 'ir'
                  ? `IR Blaster ${boundDevice?.online ? 'Online' : 'Offline'} · Awaiting AC mapping`
                  : `${boundDevice?.online ? 'Online' : 'Offline'} · Controls pending mapping`}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  </section>
  );
};

