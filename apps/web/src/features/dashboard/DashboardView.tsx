import React from 'react';
import {
  Activity,
  ArrowUpRight,
  Droplets,
  Gauge,
  LayoutGrid,
  Lightbulb,
  Minus,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Thermometer,
  TrendingUp,
  Wind,
  Zap,
} from 'lucide-react';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { DashboardBottomStrip } from './DashboardBottomStrip.tsx';
import { DashboardCustomizePanel, RemoveCardButton } from './DashboardCustomizePanel.tsx';
import { getDeviceIcon, getDeviceSummary } from './helpers.ts';
import { buildDashboardModel } from './model.ts';
import type { DashboardViewProps } from './types.ts';
import { useDashboardLayout, type DashboardCardId } from './useDashboardLayout.ts';


export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  selectedRoomId,
  onSelectRoom,
  onOpenRoomManager,
  customizeMode,
  onToggleCustomize,
  onOpenAddWidget,
  onRemoveWidget,
  onToggleDevice,
  onAdjustThermostat,
  onToggleThermostat,
  onUpdateVirtualPin,
  onRunScene,
  onOpenMqttConnect,
  onSyncCore,
  onNavigate,
}) => {
  const m = buildDashboardModel(state, selectedRoomId);
  const layout = useDashboardLayout();

  const showHero = layout.isVisible('hero');
  const showPowerLoad = layout.isVisible('power_load');
  const showPowerConsumption = layout.isVisible('power_consumption');
  const showRow1 = showHero || showPowerLoad || showPowerConsumption;

  const metricTiles: Array<{
    id: DashboardCardId;
    title: string;
    value: string;
    unit: string;
    icon: typeof Thermometer;
    onOpen: () => void;
  }> = [
    {
      id: 'indoor_climate' as const,
      title: 'Indoor Climate',
      value: `${m.liveTemp}`,
      unit: '°C',
      icon: Thermometer,
      onOpen: () => onNavigate('hardware'),
    },
    {
      id: 'air_moisture' as const,
      title: 'Air Moisture',
      value: `${m.liveHumidity}`,
      unit: '%',
      icon: Droplets,
      onOpen: () => onNavigate('hardware'),
    },
    {
      id: 'active_nodes' as const,
      title: 'Active Nodes',
      value: `${m.activeDevicesCount}`,
      unit: `/${m.visibleDevices.length}`,
      icon: Lightbulb,
      onOpen: () => onNavigate('devices'),
    },
    {
      id: 'grid_voltage' as const,
      title: 'Grid Voltage',
      value: `${m.liveVolt}`,
      unit: 'V',
      icon: Activity,
      onOpen: () => onNavigate('energy'),
    },
  ].filter((tile) => layout.isVisible(tile.id));
  const showTrend = layout.isVisible('telemetry_trend');
  const showCo2 = layout.isVisible('air_co2');
  const showRow2 = metricTiles.length > 0 || showTrend || showCo2;

  return (
    <div className="space-y-4 sm:space-y-5 pb-24 md:pb-6 rk-animate-in">
      {customizeMode && (
        <DashboardCustomizePanel
          hiddenCards={layout.hiddenCards}
          onShowCard={layout.showCard}
          onResetCards={layout.resetCards}
          heroImage={layout.heroImage}
          isCustomHeroImage={layout.isCustomHeroImage}
          onSetHeroImage={layout.setHeroImage}
          onResetHeroImage={layout.resetHeroImage}
          onDone={onToggleCustomize}
        />
      )}

      {/* Row 1: Hero Architectural Living Room Card + Power & Energy Stack */}
      {showRow1 && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Hero Card (8 cols) */}
        {showHero && (
        <section
          aria-label="Home climate overview"
          className={`${showPowerLoad || showPowerConsumption ? 'lg:col-span-8' : 'lg:col-span-12'} relative rounded-[24px] overflow-hidden min-h-[330px] sm:min-h-[380px] rk-pill-shadow flex items-center justify-center p-4 sm:p-6 bg-[#DCE6DD] dark:bg-[#19231D]`}
        >
          {customizeMode && (
            <RemoveCardButton
              label="Home Climate Hero"
              onRemove={() => layout.hideCard('hero')}
              className="absolute top-3.5 right-3.5"
            />
          )}
          <img
            src={layout.heroImage}
            alt="RuangKit smart living space"
            className="absolute inset-0 w-full h-full object-cover select-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-black/25 via-black/5 to-black/10 pointer-events-none"
          />

          {/* Centered Glassmorphic Climate Card */}
          <div className="relative z-10 w-full max-w-[270px] rounded-[24px] bg-white/88 dark:bg-[#161E1A]/88 backdrop-blur-md p-5 shadow-[0_20px_50px_rgba(16,28,18,0.2)] border border-white/60 dark:border-white/10">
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
                aria-label="Toggle climate power"
                title={state.thermostat.isOn ? 'Turn climate off' : 'Turn climate on'}
                className="w-7 h-7 rounded-full bg-white dark:bg-[#232F28] hover:bg-[#EFF4F0] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shadow-xs shrink-0 transition-colors"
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
                aria-label="Decrease target temperature"
                className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#DDE6DF] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center transition-colors"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onToggleThermostat}
                aria-label={state.thermostat.isOn ? 'Pause climate' : 'Resume climate'}
                className={`px-3.5 h-8 rounded-full text-[11px] font-semibold transition-colors ${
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
                aria-label="Increase target temperature"
                className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#DDE6DF] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </section>
        )}

        {/* Right Stack: Power Flow & Energy Consumption (4 cols) */}
        {(showPowerLoad || showPowerConsumption) && (
        <div className={`${showHero ? 'lg:col-span-4' : 'lg:col-span-12'} flex flex-col gap-4`}>
          {/* Card 1: Power Load (Segmented Vertical Pills) */}
          {showPowerLoad && (
          <section className="rk-card rk-card-hover p-5 flex-1 flex flex-col justify-between relative">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                  <Zap className="w-4 h-4" />
                </span>
                <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
                  Power Load
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {customizeMode && (
                  <RemoveCardButton label="Power Load" onRemove={() => layout.hideCard('power_load')} />
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('energy')}
                  aria-label="Open Energy details"
                  className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
                >
                  <ArrowUpRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="mt-2 flex items-baseline justify-between gap-2">
              <div className="text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {m.activeWatts}{' '}
                <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">W</span>
              </div>
              <span className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B] tabular-nums">
                Grid {m.liveVolt} V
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
          )}

          {/* Card 2: Energy Consumption (Multi-Column Color Bars) */}
          {showPowerConsumption && (
          <section className="rk-card rk-card-hover p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                  <Gauge className="w-4 h-4" />
                </span>
                <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
                  Power Consumption
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {customizeMode && (
                  <RemoveCardButton
                    label="Power Consumption"
                    onRemove={() => layout.hideCard('power_consumption')}
                  />
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('energy')}
                  aria-label="View power consumption"
                  className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
                >
                  <ArrowUpRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="mt-2 flex items-baseline justify-between gap-2 flex-wrap">
              <div className="text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {m.energySummary.latestKwh}{' '}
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

            <div className="mt-3 grid grid-cols-7 gap-2 items-end">
              {m.energyBuckets.map((bucket, idx) => (
                <div key={`${bucket.label}-${idx}`} className="flex flex-col items-center gap-1.5">
                  <div className="h-11 flex items-end gap-[2px]">
                    {bucket.heights.map((h, bIdx) => (
                      <span
                        key={bIdx}
                        style={{ height: `${h}%` }}
                        className={`w-[3px] rounded-full ${
                          bucket.tone === 'peak'
                            ? 'bg-[#D9482B]'
                            : bucket.tone === 'active'
                            ? 'bg-[#559129] dark:bg-[#66AA35]'
                            : 'bg-[#D7DFD8] dark:bg-[#2C3831]'
                        }`}
                      />
                    ))}
                  </div>
                  <span className="text-[10px] text-[#6C796F] dark:text-[#98A69B] font-mono truncate max-w-full">
                    {bucket.label}
                  </span>
                </div>
              ))}
            </div>
          </section>
          )}
        </div>
        )}
      </div>
      )}

      {/* Row 2: Metric Cards + Grouped Trend Chart + Air CO2 Curve */}
      {showRow2 && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left 2x2 Metric Grid (4 cols) */}
        {metricTiles.length > 0 && (
        <div className={`${showTrend || showCo2 ? 'lg:col-span-4' : 'lg:col-span-12'} grid grid-cols-2 gap-4`}>
          {metricTiles.map((tile) => {
            const Icon = tile.icon;
            return (
              <div
                key={tile.id}
                onClick={tile.onOpen}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    tile.onOpen();
                  }
                }}
                className="rk-card rk-card-hover p-4 sm:p-5 flex flex-col justify-between min-h-[144px] relative"
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="text-xs sm:text-[13px] font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
                      {tile.title}
                    </span>
                  </div>
                  {customizeMode && (
                    <RemoveCardButton label={tile.title} onRemove={() => layout.hideCard(tile.id)} />
                  )}
                </div>

                <div className="flex items-end justify-between gap-2 mt-4">
                  <div className="text-[24px] sm:text-[26px] leading-none font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums truncate">
                    {tile.value}
                    <span className="text-xs sm:text-sm font-medium text-[#6C796F] dark:text-[#98A69B] ml-1">
                      {tile.unit}
                    </span>
                  </div>
                  <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0">
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
        )}

        {/* Middle Telemetry Trend Card (5 cols) */}
        {showTrend && (
        <section className={`${showCo2 && metricTiles.length > 0 ? 'lg:col-span-5' : showCo2 || metricTiles.length > 0 ? 'lg:col-span-8' : 'lg:col-span-12'} rk-card rk-card-hover p-5 flex flex-col justify-between min-h-[304px]`}>
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                  <TrendingUp className="w-4 h-4" />
                </span>
                <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
                  Telemetry Trend
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {customizeMode && (
                  <RemoveCardButton
                    label="Telemetry Trend"
                    onRemove={() => layout.hideCard('telemetry_trend')}
                  />
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('energy')}
                  aria-label="View telemetry trend"
                  className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
                >
                  <ArrowUpRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {m.energySummary.latestWatt}
              </span>
              <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">
                W latest · {state.mqttEvents.length} packets
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-7 gap-2.5 items-end pt-2">
            {m.trendGroups.map((grp, idx) => (
              <div key={`${grp.label}-${idx}`} className="flex flex-col items-center gap-2">
                <div className="h-32 flex items-end gap-[3px]">
                  {grp.bars.map((val, bIdx) => (
                    <span
                      key={bIdx}
                      style={{ height: `${val}%` }}
                      className={`w-[4px] rounded-full rk-bar-animate ${
                        grp.highlight
                          ? 'bg-[#559129] dark:bg-[#66AA35]'
                          : 'bg-[#DCE3DD] dark:bg-[#2C3831]'
                      }`}
                    />
                  ))}
                </div>
                <span className="text-[10px] text-[#6C796F] dark:text-[#98A69B] font-medium truncate max-w-full">
                  {grp.label}
                </span>
              </div>
            ))}
          </div>
        </section>
        )}

        {/* Right Air CO2 Card (3 cols) */}
        {showCo2 && (
        <section className={`${showTrend && metricTiles.length > 0 ? 'lg:col-span-3' : showTrend || metricTiles.length > 0 ? 'lg:col-span-4' : 'lg:col-span-12'} rk-card rk-card-hover p-5 flex flex-col justify-between min-h-[304px]`}>
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                  <Wind className="w-4 h-4" />
                </span>
                <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">Air CO₂</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {customizeMode && (
                  <RemoveCardButton label="Air CO₂" onRemove={() => layout.hideCard('air_co2')} />
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('hardware')}
                  aria-label="Inspect Air Quality sensor"
                  className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
                >
                  <ArrowUpRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {m.hasLiveCo2 ? (
              <div className="mt-2 text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {m.liveCo2Num}{' '}
                <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">ppm</span>
              </div>
            ) : (
              <p role="status" className="mt-4 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3 py-4 text-xs text-[#6C796F] dark:text-[#98A69B]">
                No CO₂ sensor data available.
              </p>
            )}
          </div>
          {m.hasLiveCo2 && (
            <div className="mt-5 space-y-2">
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
        )}
      </div>
      )}

      {/* Room Filter Bar + Quick Devices & Scenes */}
      <section aria-label="Room controls" className="space-y-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 max-w-full">
            <button
              type="button"
              onClick={() => onSelectRoom('all')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                selectedRoomId === 'all'
                  ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                  : 'bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] rk-pill-shadow'
              }`}
            >
              All Rooms
            </button>
            {state.rooms.map((room) => (
              <button
                key={room.id}
                type="button"
                onClick={() => onSelectRoom(room.id)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  selectedRoomId === room.id
                    ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                    : 'bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] rk-pill-shadow'
                }`}
              >
                {room.name}
              </button>
            ))}
            <button
              type="button"
              onClick={onOpenRoomManager}
              aria-label="Manage rooms"
              title="Rooms & Groups"
              className="w-8 h-8 rounded-full bg-white dark:bg-[#161E1A] rk-pill-shadow flex items-center justify-center text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleCustomize}
              aria-pressed={customizeMode}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                customizeMode
                  ? 'bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D]'
                  : 'bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] rk-pill-shadow'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              {customizeMode ? 'Done' : 'Customize'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('devices')}
              className="text-xs font-semibold text-[#559129] dark:text-[#8CE63C] hover:underline px-2"
            >
              All Devices ({state.devices.length})
            </button>
          </div>
        </div>

        {/* Live Devices Strip */}
        {m.featuredDevices.length === 0 ? (
          <div className="rk-card p-5 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#6C796F] dark:text-[#98A69B]">
              {state.cloudMqtt?.status === 'connected' || state.coreStatus.status === 'connected'
                ? 'Waiting for RuangKitCore device telemetry...'
                : 'Connect Cloud Broker or Core node to stream live smart home devices.'}
            </span>
            {state.cloudMqtt?.status === 'connected' || state.coreStatus.status === 'connected' ? (
              state.activeCoreId && (
                <button
                  type="button"
                  onClick={() => onSyncCore(state.activeCoreId)}
                  className="px-4 py-2 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold"
                >
                  Sync Core
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={onOpenMqttConnect}
                className="px-4 py-2 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold"
              >
                Cloud Broker
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {m.featuredDevices.map((device) => {
              const Icon = getDeviceIcon(device);
              const isControllable =
                device.category === 'switches' ||
                device.category === 'lighting' ||
                Boolean(device.commandTopic) ||
                Boolean(device.tuyaDeviceId);
              return (
                <div key={device.id} className="rk-card rk-card-hover p-4 flex flex-col justify-between gap-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center ${
                        device.isOn
                          ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                          : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#6C796F] dark:text-[#98A69B]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    {isControllable ? (
                      <ToggleSwitch
                        checked={device.isOn}
                        onChange={() => onToggleDevice(device.id, 'Dashboard')}
                        ariaLabel={`Toggle ${device.name}`}
                        size="sm"
                      />
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] text-[10px] font-semibold">
                        Live
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                      {device.name}
                    </div>
                    <div className="text-xs text-[#6C796F] dark:text-[#98A69B] tabular-nums truncate mt-0.5">
                      {getDeviceSummary(device)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Bottom Strip: Quick Scenes + Pinned Controls */}
      {(state.scenes.length > 0 || m.visibleWidgets.length > 0 || customizeMode) && (
        <DashboardBottomStrip
          state={state}
          visibleWidgets={m.visibleWidgets}
          customizeMode={customizeMode}
          onNavigate={onNavigate}
          onRunScene={onRunScene}
          onOpenAddWidget={onOpenAddWidget}
          onRemoveWidget={onRemoveWidget}
          onUpdateVirtualPin={onUpdateVirtualPin}
        />
      )}
    </div>
  );
};
