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
  getTuyaIrCommandRequest,
  listTuyaIrCodesRequest,
  listTuyaIrRemotesRequest,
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
  const [irCodes, setIrCodes] = React.useState<TuyaIrCode[]>([]);
  const [selectedIrState, setSelectedIrState] = React.useState<ClimateIrState | null>(null);
  const [lastSentLabel, setLastSentLabel] = React.useState<string | null>(null);
  const [dispatchMessage, setDispatchMessage] = React.useState<string | null>(null);
  const [sendingIr, setSendingIr] = React.useState(false);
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
    setSelectedIrState(null);
    setLastSentLabel(null);
    setDispatchMessage(null);
    setSendingIr(false);
  }, [bindingKey]);

  React.useEffect(() => {
    if (
      climateConfig.sourceKind !== 'ir' ||
      !boundDeviceId ||
      !deviceCompatible ||
      !climateConfig.remoteId ||
      !corePresent
    ) {
      setRemoteStatus('idle');
      setIrCodes([]);
      return;
    }
    if (!token) {
      setRemoteStatus('idle');
      setIrCodes([]);
      return;
    }
    if (coreStatus && coreStatus !== 'connected') {
      setRemoteStatus('core_unavailable');
      setIrCodes([]);
      return;
    }
    const targetCoreId = boundCanonicalCoreId || climateConfig.coreId || boundDeviceCoreId || '';
    const canonicalId = boundCanonicalDeviceId;
    if (!targetCoreId || !canonicalId) {
      setRemoteStatus('idle');
      setIrCodes([]);
      return;
    }
    const controller = new AbortController();
    setRemoteStatus('loading');
    setIrCodes([]);
    listTuyaIrRemotesRequest(token, targetCoreId, canonicalId, controller.signal)
      .then(async (res) => {
        if (controller.signal.aborted) return;
        const match = res.remotes.some(
          (r) => r.id === climateConfig.remoteId && r.deviceId === canonicalId
        );
        if (!match) {
          setRemoteStatus('deleted');
          setIrCodes([]);
          return;
        }
        setRemoteStatus('verified');
        try {
          const codesRes = await listTuyaIrCodesRequest(
            token,
            targetCoreId,
            climateConfig.remoteId!,
            controller.signal
          );
          if (!controller.signal.aborted) {
            setIrCodes(codesRes.codes);
          }
        } catch {
          if (!controller.signal.aborted) {
            setIrCodes([]);
          }
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setRemoteStatus('core_unavailable');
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
    token,
  ]);

  const sparseControls = React.useMemo(
    () => resolveSparseClimateControls(irCodes, selectedIrState),
    [irCodes, selectedIrState]
  );

  const canDispatchIr =
    interactive &&
    !sendingIr &&
    remoteStatus === 'verified' &&
    Boolean(token) &&
    (!boundCore || boundCore.status === 'connected') &&
    Boolean(boundDevice?.online);

  const handleDispatchIrCode = async (targetState: ClimateIrState, code: TuyaIrCode) => {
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
        command = await getTuyaIrCommandRequest(token, targetCoreId, command.id);
        if (seq !== dispatchSeqRef.current) return;
      }
      if (command.status === 'confirmed') {
        setSelectedIrState(targetState);
        setLastSentLabel(formatClimateStateLabel(targetState));
        setDispatchMessage('Sent (unconfirmed IR)');
      } else if (command.status === 'failed') {
        setDispatchMessage(
          `Dispatch failed${command.error ? `: ${command.error}` : ''}`
        );
      } else if (command.status === 'timeout') {
        setDispatchMessage('Dispatch timed out — last state unchanged');
      } else if (command.status === 'unknown') {
        setDispatchMessage('Outcome unknown — check blaster');
      } else {
        setDispatchMessage('Sending pending — outcome unconfirmed');
      }
    } catch (err) {
      if (seq !== dispatchSeqRef.current) return;
      setDispatchMessage(
        err instanceof Error ? `Dispatch failed: ${err.message}` : 'Dispatch failed'
      );
    } finally {
      if (seq === dispatchSeqRef.current) setSendingIr(false);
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
      className="absolute inset-0 bg-gradient-to-t from-black/25 via-black/5 to-black/10 pointer-events-none"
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

