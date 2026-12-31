import React from 'react';
import {
  Activity,
  ArrowUpRight,
  Droplets,
  Gauge,
  Lightbulb,
  Minus,
  Plus,
  Sparkles,
  Thermometer,
  TrendingUp,
  Wind,
  Zap,
} from 'lucide-react';
import type { AppState } from '@ruangkit/contracts';
import type { NavTab } from '../../shared/navigation.ts';
import type { buildDashboardModel } from './model.ts';
import { DEFAULT_HERO_IMAGE, type DashboardCardId } from './dashboardLayoutModel.ts';

export interface DashboardCardProps {
  cardId: DashboardCardId;
  state: AppState;
  model: ReturnType<typeof buildDashboardModel>;
  interactive: boolean;
  onToggleThermostat: () => void;
  onAdjustThermostat: (delta: number) => void;
  onNavigate: (tab: NavTab) => void;
  heroImage: string;
}

const disabledButtonClass = 'disabled:opacity-40 disabled:cursor-default';

const HeroCard: React.FC<DashboardCardProps> = ({
  state,
  model: m,
  interactive,
  onToggleThermostat,
  onAdjustThermostat,
  heroImage,
}) => {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const resolvedHeroSrc = failedSrc === heroImage ? DEFAULT_HERO_IMAGE : heroImage;

  return (
  <section
    aria-label="Home climate overview"
    className="relative h-full w-full rounded-[24px] overflow-hidden flex items-center justify-center p-4 sm:p-6 bg-[#DCE6DD] dark:bg-[#19231D]"
  >
    <img
      src={resolvedHeroSrc}
      alt="RuangKit smart living space"
      onError={() => {
        if (heroImage !== DEFAULT_HERO_IMAGE) setFailedSrc(heroImage);
      }}
      className="absolute inset-0 w-full h-full object-cover select-none"
    />
    <div
      aria-hidden="true"
      className="absolute inset-0 bg-gradient-to-t from-black/25 via-black/5 to-black/10 pointer-events-none"
    />

    <div className="relative z-10 w-full max-w-[270px] rounded-[24px] bg-white/88 dark:bg-[#161E1A]/88 backdrop-blur-md p-4 shadow-[0_20px_50px_rgba(16,28,18,0.2)] border border-white/60 dark:border-white/10">
      <div className="flex items-center justify-between gap-2 mb-1">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-7 h-7 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#559129] dark:text-[#8CE63C] flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5" />
          </span>
          <span className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
            Home Climate
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleThermostat}
          disabled={!interactive}
          aria-label="Toggle climate power"
          title={state.thermostat.isOn ? 'Turn climate off' : 'Turn climate on'}
          className={`w-7 h-7 rounded-full bg-white dark:bg-[#232F28] hover:bg-[#EFF4F0] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shadow-xs shrink-0 transition-colors ${disabledButtonClass}`}
        >
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="relative w-40 h-34 mx-auto flex items-center justify-center">
        <svg className="w-40 h-40 -rotate-[220deg]" viewBox="0 0 160 160" aria-hidden="true">
          <circle
            cx="80"
            cy="80"
            r={m.radius}
            fill="none"
            stroke="currentColor"
            className="text-[#DDE3DE] dark:text-[#2C3831]"
            strokeWidth="11"
            strokeLinecap="round"
            strokeDasharray={`${m.arcLength} ${m.circumference}`}
          />
          <circle
            cx="80"
            cy="80"
            r={m.radius}
            fill="none"
            stroke={state.thermostat.isOn ? '#559129' : '#9AA79D'}
            strokeWidth="11"
            strokeLinecap="round"
            strokeDasharray={`${m.arcLength} ${m.circumference}`}
            strokeDashoffset={m.dashOffset}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pt-2">
          <span className="text-[28px] leading-none font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
            {state.thermostat.targetTemp}°C
          </span>
          <span className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B] mt-1 tabular-nums">
            {state.thermostat.isOn ? `Optimal · Now ${m.liveTemp}°C` : 'Climate Paused'}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-center gap-2.5 mt-1">
        <button
          type="button"
          onClick={() => onAdjustThermostat(-1)}
          disabled={!interactive}
          aria-label="Decrease target temperature"
          className={`w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#DDE6DF] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center transition-colors ${disabledButtonClass}`}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleThermostat}
          disabled={!interactive}
          aria-label={state.thermostat.isOn ? 'Pause climate' : 'Resume climate'}
          className={`px-3.5 h-8 rounded-full text-[11px] font-semibold transition-colors ${disabledButtonClass} ${
            state.thermostat.isOn
              ? 'bg-[#559129] text-white'
              : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B]'
          }`}
        >
          {state.thermostat.isOn ? state.thermostat.mode : 'Off'}
        </button>
        <button
          type="button"
          onClick={() => onAdjustThermostat(1)}
          disabled={!interactive}
          aria-label="Increase target temperature"
          className={`w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#DDE6DF] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center transition-colors ${disabledButtonClass}`}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  </section>
  );
};

const PowerLoadCard: React.FC<DashboardCardProps> = ({ state, model: m, interactive, onNavigate }) => (
  <section className="rk-card rk-card-hover p-5 h-full min-h-0 flex flex-col justify-between relative overflow-hidden">
    <div className={`flex items-center justify-between gap-2 ${interactive ? '' : 'pr-11'}`}>
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
          <Zap className="w-4 h-4" />
        </span>
        <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
          Power Load
        </span>
      </div>
      {interactive && (
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('energy')}
            aria-label="Open Energy details"
            className={`w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors ${disabledButtonClass}`}
          >
            <ArrowUpRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>

    <div className="mt-2 flex items-baseline justify-between gap-2 flex-wrap">
      <div className="text-[26px] sm:text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
        {m.hasPowerSource ? m.activeWatts : '--'}{' '}
        <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">W</span>
      </div>
      <span className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B] tabular-nums">
        {m.meterOffline
          ? 'Offline'
          : m.meterStale
            ? `Stale · ${m.liveVolt} V`
            : `Grid ${m.liveVolt} V`}
      </span>
    </div>

    <div className="mt-3 grid grid-cols-13 gap-1.5 items-end h-14 pt-1" aria-hidden="true">
      {Array.from({ length: 13 }, (_, idx) => {
        const isActive = idx >= 13 - m.filledPowerSegments;
        return (
          <div
            key={idx}
            className={`h-full rounded-full transition-colors ${
              isActive
                ? 'bg-[#559129] dark:bg-[#66AA35]'
                : 'bg-[#E6ECE7] dark:bg-[#26322B]'
            }`}
          />
        );
      })}
    </div>
  </section>
);

const PowerConsumptionCard: React.FC<DashboardCardProps> = ({
  state,
  model: m,
  interactive,
  onNavigate,
}) => (
  <section className="rk-card rk-card-hover p-4 h-full min-h-0 flex flex-col justify-between relative overflow-hidden">
    <div className={`flex items-center justify-between gap-2 ${interactive ? '' : 'pr-11'}`}>
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
          <Gauge className="w-4 h-4" />
        </span>
        <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
          Power Consumption
        </span>
      </div>
      {interactive && (
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('energy')}
            aria-label="View power consumption"
            className={`w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors ${disabledButtonClass}`}
          >
            <ArrowUpRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>

    <div className="mt-1.5 flex items-baseline justify-between gap-x-2 gap-y-0.5 flex-wrap">
      <div className="text-[24px] sm:text-[26px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
        {m.hasEnergySeries ? m.energySummary.latestKwh : '--'}{' '}
        <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">kWh</span>
      </div>
      <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B] tabular-nums">
        Meters:{' '}
        <strong className="font-semibold text-[#142217] dark:text-[#EEF4EF]">
          {state.energyBreakdown.length}
        </strong>{' '}
        · Active:{' '}
        <strong className="font-semibold text-[#142217] dark:text-[#EEF4EF]">
          {m.activeDevicesCount}
        </strong>
      </div>
    </div>

    {!m.hasEnergySeries ? (
      <p
        role="status"
        className="mt-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3 py-2.5 text-[11px] text-[#6C796F] dark:text-[#98A69B]"
      >
        Waiting for data — no measured energy readings yet.
      </p>
    ) : (
      <div
        className="mt-2 grid gap-1 sm:gap-2 items-end flex-1 min-h-0"
        style={{ gridTemplateColumns: `repeat(${m.energyBuckets.length}, minmax(0, 1fr))` }}
      >
        {m.energyBuckets.map((bucket, idx) => (
          <div key={`${bucket.label}-${idx}`} className="flex flex-col items-center gap-1 h-full min-h-0 justify-end">
            <div className="flex-1 min-h-0 max-h-10 w-full flex items-end justify-center">
              {bucket.heights.map((h, bIdx) => (
                <span
                  key={bIdx}
                  style={{ height: `${h}%` }}
                  className={`w-2 max-w-full rounded-full ${
                    bucket.tone === 'peak'
                      ? 'bg-[#D9482B]'
                      : bucket.tone === 'active'
                      ? 'bg-[#559129] dark:bg-[#66AA35]'
                      : 'bg-[#D7DFD8] dark:bg-[#2C3831]'
                  }`}
                />
              ))}
            </div>
            <span className="shrink-0 text-[10px] leading-tight text-[#6C796F] dark:text-[#98A69B] font-mono truncate max-w-full">
              {bucket.label}
            </span>
          </div>
        ))}
      </div>
    )}
  </section>
);

interface MetricTile {
  id: DashboardCardId;
  title: string;
  value: string;
  unit: string;
  icon: typeof Thermometer;
  onOpen: () => void;
}

const MetricTileCard: React.FC<DashboardCardProps & { tile: MetricTile }> = ({
  tile,
  interactive,
}) => {
  const Icon = tile.icon;
  const content = (
    <>
      <div
        className={`flex items-center justify-between gap-1.5 min-w-0 ${
          interactive ? '' : 'pr-11'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`${
              interactive ? 'w-8 h-8' : 'w-7 h-7'
            } rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0`}
          >
            <Icon className={interactive ? 'w-4 h-4' : 'w-3.5 h-3.5'} />
          </span>
          <span
            title={tile.title}
            className={`${
              interactive ? 'text-xs sm:text-[13px]' : 'text-[11px] leading-tight'
            } font-medium text-[#142217] dark:text-[#EEF4EF] truncate`}
          >
            {tile.title}
          </span>
        </div>
      </div>

      <div className="flex items-end justify-between gap-1.5 mt-2">
        <div className="text-[22px] sm:text-[26px] leading-none font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums truncate min-w-0">
          {tile.value}
          <span className="text-xs sm:text-sm font-medium text-[#6C796F] dark:text-[#98A69B] ml-1">
            {tile.unit}
          </span>
        </div>
        {interactive && (
          <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0">
            <ArrowUpRight className="w-3.5 h-3.5" />
          </span>
        )}
      </div>
    </>
  );

  if (!interactive) {
    return (
      <div className="rk-card rk-card-hover p-3.5 h-full min-h-0 flex flex-col justify-between relative overflow-hidden">
        {content}
      </div>
    );
  }

  return (
    <div
      onClick={tile.onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          tile.onOpen();
        }
      }}
      className="rk-card rk-card-hover p-3.5 h-full min-h-0 flex flex-col justify-between relative overflow-hidden"
    >
      {content}
    </div>
  );
};

const TelemetryTrendCard: React.FC<DashboardCardProps> = ({ state, model: m, interactive, onNavigate }) => (
  <section className="rk-card rk-card-hover p-4 sm:p-5 h-full min-h-0 flex flex-col justify-between relative overflow-hidden">
    <div>
      <div className={`flex items-center justify-between gap-2 ${interactive ? '' : 'pr-11'}`}>
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
            <TrendingUp className="w-4 h-4" />
          </span>
          <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
            Telemetry Trend
          </span>
        </div>
        {interactive && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('energy')}
            aria-label="View telemetry trend"
              className={`w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors ${disabledButtonClass}`}
            >
              <ArrowUpRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      <div className="mt-2 flex items-baseline gap-x-2 gap-y-0.5 flex-wrap">
        <span className="text-[26px] sm:text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
          {m.hasEnergySeries ? m.energySummary.latestWatt : '--'}
        </span>
        <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">
          W latest · {state.mqttEvents.length} packets
        </span>
      </div>
    </div>

    {!m.hasEnergySeries ? (
      <p
        role="status"
        className="mt-3 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3 py-4 text-xs text-[#6C796F] dark:text-[#98A69B]"
      >
        Waiting for data — no measured telemetry samples yet.
      </p>
    ) : (
      <div
        className="mt-3 grid gap-1.5 sm:gap-2.5 items-end pt-1 flex-1 min-h-0"
        style={{ gridTemplateColumns: `repeat(${m.trendGroups.length}, minmax(0, 1fr))` }}
      >
        {m.trendGroups.map((grp, idx) => (
          <div key={`${grp.label}-${idx}`} className="flex flex-col items-center gap-1.5 h-full min-h-0 justify-end">
            <div className="flex-1 min-h-[4rem] max-h-32 w-full flex items-end justify-center">
              {grp.bars.map((val, bIdx) => (
                <span
                  key={bIdx}
                  style={{ height: `${val}%` }}
                  className={`w-2.5 max-w-full rounded-full rk-bar-animate ${
                    grp.highlight
                      ? 'bg-[#559129] dark:bg-[#66AA35]'
                      : 'bg-[#DCE3DD] dark:bg-[#2C3831]'
                  }`}
                />
              ))}
            </div>
            <span className="text-[10px] leading-none text-[#6C796F] dark:text-[#98A69B] font-medium truncate max-w-full">
              {grp.label}
            </span>
          </div>
        ))}
      </div>
    )}
  </section>
);

const AirCo2Card: React.FC<DashboardCardProps> = ({ model: m, interactive, onNavigate }) => (
  <section className="rk-card rk-card-hover p-4 sm:p-5 h-full min-h-0 flex flex-col justify-between relative overflow-hidden">
    <div>
      <div className={`flex items-center justify-between gap-2 ${interactive ? '' : 'pr-11'}`}>
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
            <Wind className="w-4 h-4" />
          </span>
          <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">Air CO₂</span>
        </div>
        {interactive && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('hardware')}
            aria-label="Inspect Air Quality sensor"
              className={`w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors ${disabledButtonClass}`}
            >
              <ArrowUpRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {m.hasLiveCo2 ? (
        <div className="mt-2 text-[26px] sm:text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
          {m.liveCo2Num}{' '}
          <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">ppm</span>
        </div>
      ) : (
        <p role="status" className="mt-3 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3 py-3 text-xs text-[#6C796F] dark:text-[#98A69B]">
          No CO₂ sensor data available.
        </p>
      )}
    </div>
    {m.hasLiveCo2 && (
      <div className="mt-3 space-y-1.5">
        <div
          role="meter"
          aria-label="Current CO₂ level"
          aria-valuemin={m.co2Min}
          aria-valuemax={m.co2Max}
          aria-valuenow={m.liveCo2Num}
          className="h-2.5 rounded-full bg-[#E3EAE4] dark:bg-[#2A362F] overflow-hidden"
        >
          <div
            className="h-full rounded-full bg-[#559129] dark:bg-[#8CE63C] transition-[width]"
            style={{ width: `${m.co2Percent}%` }}
          />
        </div>
        <div className="flex justify-between text-[10px] font-medium text-[#8B988E] dark:text-[#66756A] tabular-nums">
          <span>{m.co2Min} ppm</span>
          <span>{Math.round(m.co2Max)} ppm</span>
        </div>
      </div>
    )}
  </section>
);

export function renderDashboardCard(cardId: DashboardCardId, props: Omit<DashboardCardProps, 'cardId'>) {
  switch (cardId) {
    case 'hero':
      return <HeroCard cardId={cardId} {...props} />;
    case 'power_load':
      return <PowerLoadCard cardId={cardId} {...props} />;
    case 'power_consumption':
      return <PowerConsumptionCard cardId={cardId} {...props} />;
    case 'indoor_climate':
      return (
        <MetricTileCard
          cardId={cardId}
          {...props}
          tile={{
            id: 'indoor_climate',
            title: 'Indoor Climate',
            value: `${props.model.liveTemp}`,
            unit: '°C',
            icon: Thermometer,
            onOpen: () => props.onNavigate('hardware'),
          }}
        />
      );
    case 'air_moisture':
      return (
        <MetricTileCard
          cardId={cardId}
          {...props}
          tile={{
            id: 'air_moisture',
            title: 'Air Moisture',
            value: `${props.model.liveHumidity}`,
            unit: '%',
            icon: Droplets,
            onOpen: () => props.onNavigate('hardware'),
          }}
        />
      );
    case 'active_nodes':
      return (
        <MetricTileCard
          cardId={cardId}
          {...props}
          tile={{
            id: 'active_nodes',
            title: 'Active Nodes',
            value: `${props.model.activeDevicesCount}`,
            unit: `/${props.model.visibleDevices.length}`,
            icon: Lightbulb,
            onOpen: () => props.onNavigate('devices'),
          }}
        />
      );
    case 'grid_voltage':
      return (
        <MetricTileCard
          cardId={cardId}
          {...props}
          tile={{
            id: 'grid_voltage',
            title: 'Grid Voltage',
            value: `${props.model.liveVolt}`,
            unit: 'V',
            icon: Activity,
            onOpen: () => props.onNavigate('energy'),
          }}
        />
      );
    case 'telemetry_trend':
      return <TelemetryTrendCard cardId={cardId} {...props} />;
    case 'air_co2':
      return <AirCo2Card cardId={cardId} {...props} />;
  }
}
