import React from 'react';
import {
  Activity,
  ArrowUpRight,
  BriefcaseBusiness,
  Clapperboard,
  Cpu,
  Droplets,
  Gauge,
  LayoutGrid,
  Lightbulb,
  Minus,
  Moon,
  Plus,
  Power,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Thermometer,
  Trash2,
  TrendingUp,
  Wind,
  Zap,
} from 'lucide-react';
import { AppState, DashboardWidget, Device, NavTab, Scene, VirtualPin } from '../../types/iot';
import { calculateActiveWatts, calculateEnergySummary } from '../../utils/iotHelpers';
import { ToggleSwitch } from '../ui/Primitives';

interface DashboardViewProps {
  state: AppState;
  selectedRoomId: string | 'all';
  onSelectRoom: (roomId: string | 'all') => void;
  onOpenRoomManager: () => void;
  customizeMode: boolean;
  onToggleCustomize: () => void;
  onOpenAddWidget: () => void;
  onRemoveWidget: (widgetId: string) => void;
  onToggleDevice: (deviceId: string, source?: string) => void;
  onAdjustThermostat: (delta: number) => void;
  onToggleThermostat: () => void;
  onUpdateVirtualPin: (mcuId: string, pin: string, value: number | boolean | string) => void;
  onRunScene: (sceneId: string) => void;
  onOpenMqttConnect: () => void;
  onSyncCore: (coreId?: string) => void;
  onNavigate: (tab: NavTab) => void;
}

function getDeviceIcon(device: Device) {
  switch (device.category) {
    case 'meters':
      return Gauge;
    case 'sensors':
      return Wind;
    case 'lighting':
      return Lightbulb;
    case 'climate':
      return Thermometer;
    default:
      return Power;
  }
}

function getDeviceSummary(device: Device): string {
  const m = device.metrics ?? {};
  if (device.category === 'meters') {
    const v = m.volt !== undefined ? `${m.volt}V` : '';
    const w = m.watt !== undefined ? `${m.watt}W` : '';
    const k = m.kwh !== undefined ? `${m.kwh}kWh` : '';
    return [v, w, k].filter(Boolean).join(' · ') || 'Live';
  }
  if (device.category === 'sensors') {
    const t = m.temperature !== undefined ? `${m.temperature}°C` : '';
    const c = m.co2 !== undefined ? `${m.co2}ppm` : '';
    return [t, c].filter(Boolean).join(' · ') || 'Live';
  }
  if (device.commandKey) {
    return device.isOn ? 'ON' : 'OFF';
  }
  return device.isOn ? 'On' : 'Off';
}

function getAccentStyle(accent: DashboardWidget['accent']) {
  switch (accent) {
    case 'amber':
      return 'bg-[#FEF3C7] text-[#B45309] dark:bg-[#3A2D12] dark:text-[#FCD34D]';
    case 'emerald':
      return 'bg-[#E5F4DE] text-[#457A20] dark:bg-[#1E3317] dark:text-[#A3E635]';
    case 'coral':
      return 'bg-[#FDE8E4] text-[#C94127] dark:bg-[#3B1B16] dark:text-[#FCA5A5]';
    case 'purple':
      return 'bg-[#EFEAFC] text-[#6D47D9] dark:bg-[#2A2042] dark:text-[#C4B5FD]';
    default:
      return 'bg-[#E8F2EA] text-[#3E764D] dark:bg-[#1A2E21] dark:text-[#86EFAC]';
  }
}

function getSceneIcon(icon: Scene['icon']) {
  switch (icon) {
    case 'film':
      return Clapperboard;
    case 'briefcase':
      return BriefcaseBusiness;
    case 'shield':
      return Shield;
    case 'moon':
      return Moon;
    default:
      return Sun;
  }
}

function getButtonPinValue(widget: DashboardWidget, pin: VirtualPin) {
  if (pin.dataType === 'boolean') return !Boolean(pin.value);
  if (pin.dataType === 'integer' || pin.dataType === 'float') {
    const min = widget.min ?? pin.min ?? 0;
    const max = widget.max ?? pin.max ?? 1;
    return Number(pin.value) === max ? min : max;
  }
  return String(pin.value).trim().toLowerCase() === 'on' ? 'off' : 'on';
}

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
  const visibleDevices =
    selectedRoomId === 'all'
      ? state.devices
      : state.devices.filter((d) => d.roomId === selectedRoomId);

  const featuredDevices = visibleDevices.slice(0, 4);
  const visibleWidgets =
    selectedRoomId === 'all'
      ? state.widgets
      : state.widgets.filter((w) => w.roomId === 'all' || w.roomId === selectedRoomId);

  const activeWatts = calculateActiveWatts(visibleDevices);
  const energySummary = calculateEnergySummary(state.energySeries);
  const activeDevicesCount = visibleDevices.filter((d) => d.isOn).length;

  const meterDevice =
    state.devices.find((d) => d.category === 'meters' && Number(d.metrics?.volt) > 0) ??
    state.devices.find((d) => Number(d.metrics?.volt) > 0);
  const zigbeeAir = state.devices.find((d) => d.category === 'sensors');

  const liveVolt = meterDevice?.metrics?.volt ?? '--';
  const liveTemp = zigbeeAir?.metrics?.temperature ?? state.thermostat.currentTemp;
  const liveCo2Num = Number(zigbeeAir?.metrics?.co2);
  const liveHumidity = zigbeeAir?.metrics?.humidity ?? '--';

  // Radial Climate Arc Geometry
  const clampedTarget = Math.min(30, Math.max(16, state.thermostat.targetTemp));
  const tempRatio = (clampedTarget - 16) / (30 - 16);
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * 0.72;
  const dashOffset = arcLength * (1 - tempRatio);

  // Segmented Power Flow bars (13 vertical pills)
  const powerScaleMax = Math.max(1200, activeWatts);
  const filledPowerSegments =
    activeWatts > 0 ? Math.max(2, Math.min(13, Math.round((activeWatts / powerScaleMax) * 13))) : 0;

  // Energy Breakdown 7-column multi-bar data from real energySeries
  const recentSeries = state.energySeries.slice(-7);
  const maxSeriesWatt = Math.max(1, ...recentSeries.map((s) => s.watt || 0));
  const energyBuckets = Array.from({ length: 7 }, (_, i) => {
    const pt = recentSeries[i];
    if (!pt) {
      return {
        label: '--:--',
        heights: [32, 46, 26],
        tone: 'muted' as const,
      };
    }
    const baseRatio = Math.max(24, Math.min(100, Math.round((pt.watt / maxSeriesWatt) * 100)));
    const h1 = Math.max(22, Math.round(baseRatio * 0.78));
    const h2 = baseRatio;
    const h3 = Math.max(22, Math.round(baseRatio * 0.88));
    const tone =
      baseRatio >= 78 ? ('peak' as const) : baseRatio >= 45 ? ('active' as const) : ('muted' as const);
    return {
      label: pt.label.slice(0, 5) || '--:--',
      heights: [h1, h2, h3],
      tone,
    };
  });

  // 7-day / sample grouped trend bars
  const maxTrendKwh = Math.max(1, ...recentSeries.map((s) => s.kwh || 0));
  const trendGroups = Array.from({ length: 7 }, (_, i) => {
    const pt = recentSeries[i];
    if (!pt) {
      return {
        label: `S${i + 1}`,
        bars: [36, 48, 42, 34],
        highlight: false,
      };
    }
    const ratio = Math.max(26, Math.min(100, Math.round((pt.kwh / maxTrendKwh) * 100)));
    return {
      label: pt.label.slice(0, 5) || `S${i + 1}`,
      bars: [
        Math.max(24, Math.round(ratio * 0.76)),
        Math.max(28, Math.round(ratio * 0.92)),
        ratio,
        Math.max(24, Math.round(ratio * 0.82)),
      ],
      highlight: i >= recentSeries.length - 2 && pt.kwh > 0,
    };
  });

  const hasLiveCo2 = Number.isFinite(liveCo2Num) && liveCo2Num > 0;
  const co2Min = 350;
  const co2Max = hasLiveCo2 ? Math.max(950, liveCo2Num + 80) : 950;
  const co2Percent = hasLiveCo2
    ? Math.max(0, Math.min(100, ((liveCo2Num - co2Min) / (co2Max - co2Min)) * 100))
    : 0;

  return (
    <div className="space-y-4 sm:space-y-5 pb-24 md:pb-6 rk-animate-in">
      {/* Row 1: Hero Architectural Living Room Card + Power & Energy Stack */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Hero Card (8 cols) */}
        <section
          aria-label="Home climate overview"
          className="lg:col-span-8 relative rounded-[24px] overflow-hidden min-h-[330px] sm:min-h-[380px] rk-pill-shadow flex items-center justify-center p-4 sm:p-6 bg-[#DCE6DD] dark:bg-[#19231D]"
        >
          <img
            src="/src/assets/images/living_room_cam_1797130440409.jpg"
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
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  className="text-[#DDE3DE] dark:text-[#2C3831]"
                  strokeWidth="11"
                  strokeLinecap="round"
                  strokeDasharray={`${arcLength} ${circumference}`}
                />
                <circle
                  cx="80"
                  cy="80"
                  r={radius}
                  fill="none"
                  stroke={state.thermostat.isOn ? '#559129' : '#9AA79D'}
                  strokeWidth="11"
                  strokeLinecap="round"
                  strokeDasharray={`${arcLength} ${circumference}`}
                  strokeDashoffset={dashOffset}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center pt-2">
                <span className="text-[28px] leading-none font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                  {state.thermostat.targetTemp}°C
                </span>
                <span className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B] mt-1 tabular-nums">
                  {state.thermostat.isOn ? `Optimal · Now ${liveTemp}°C` : 'Climate Paused'}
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

        {/* Right Stack: Power Flow & Energy Consumption (4 cols) */}
        <div className="lg:col-span-4 flex flex-col gap-4">
          {/* Card 1: Power Load (Segmented Vertical Pills) */}
          <section className="rk-card rk-card-hover p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                  <Zap className="w-4 h-4" />
                </span>
                <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
                  Power Load
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('energy')}
                aria-label="Open Energy details"
                className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
              >
                <ArrowUpRight className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-2 flex items-baseline justify-between gap-2">
              <div className="text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {activeWatts}{' '}
                <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">W</span>
              </div>
              <span className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B] tabular-nums">
                Grid {liveVolt} V
              </span>
            </div>

            <div className="mt-3 grid grid-cols-13 gap-1.5 items-end h-14 pt-1" aria-hidden="true">
              {Array.from({ length: 13 }, (_, idx) => {
                const isActive = idx >= 13 - filledPowerSegments;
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

          {/* Card 2: Energy Consumption (Multi-Column Color Bars) */}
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
              <button
                type="button"
                onClick={() => onNavigate('energy')}
                aria-label="View power consumption"
                className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
              >
                <ArrowUpRight className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-2 flex items-baseline justify-between gap-2 flex-wrap">
              <div className="text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {energySummary.latestKwh}{' '}
                <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">kWh</span>
              </div>
              <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B] tabular-nums">
                Meters:{' '}
                <strong className="font-semibold text-[#142217] dark:text-[#EEF4EF]">
                  {state.energyBreakdown.length}
                </strong>{' '}
                · Active:{' '}
                <strong className="font-semibold text-[#142217] dark:text-[#EEF4EF]">
                  {activeDevicesCount}
                </strong>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-7 gap-2 items-end">
              {energyBuckets.map((bucket, idx) => (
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
        </div>
      </div>

      {/* Row 2: 2x2 Crisp Metric Cards + Grouped Trend Chart + Air CO2 Curve */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left 2x2 Metric Grid (4 cols) */}
        <div className="lg:col-span-4 grid grid-cols-2 gap-4">
          {[
            {
              title: 'Indoor Climate',
              value: `${liveTemp}`,
              unit: '°C',
              icon: Thermometer,
              onOpen: () => onNavigate('hardware'),
            },
            {
              title: 'Air Moisture',
              value: `${liveHumidity}`,
              unit: '%',
              icon: Droplets,
              onOpen: () => onNavigate('hardware'),
            },
            {
              title: 'Active Nodes',
              value: `${activeDevicesCount}`,
              unit: `/${visibleDevices.length}`,
              icon: Lightbulb,
              onOpen: () => onNavigate('devices'),
            },
            {
              title: 'Grid Voltage',
              value: `${liveVolt}`,
              unit: 'V',
              icon: Activity,
              onOpen: () => onNavigate('energy'),
            },
          ].map((tile) => {
            const Icon = tile.icon;
            return (
              <div
                key={tile.title}
                onClick={tile.onOpen}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    tile.onOpen();
                  }
                }}
                className="rk-card rk-card-hover p-4 sm:p-5 flex flex-col justify-between min-h-[144px]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4" />
                  </span>
                  <span className="text-xs sm:text-[13px] font-medium text-[#142217] dark:text-[#EEF4EF] truncate">
                    {tile.title}
                  </span>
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

        {/* Middle Telemetry Trend Card (5 cols) */}
        <section className="lg:col-span-5 rk-card rk-card-hover p-5 flex flex-col justify-between min-h-[304px]">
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
              <button
                type="button"
                onClick={() => onNavigate('energy')}
                aria-label="View telemetry trend"
                className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
              >
                <ArrowUpRight className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {energySummary.latestWatt}
              </span>
              <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">
                W latest · {state.mqttEvents.length} packets
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-7 gap-2.5 items-end pt-2">
            {trendGroups.map((grp, idx) => (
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

        {/* Right Air CO2 Card (3 cols) */}
        <section className="lg:col-span-3 rk-card rk-card-hover p-5 flex flex-col justify-between min-h-[304px]">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] flex items-center justify-center shrink-0">
                  <Wind className="w-4 h-4" />
                </span>
                <span className="text-sm font-medium text-[#142217] dark:text-[#EEF4EF] truncate">Air CO₂</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('hardware')}
                aria-label="Inspect Air Quality sensor"
                className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0 transition-colors"
              >
                <ArrowUpRight className="w-4 h-4" />
              </button>
            </div>

            {hasLiveCo2 ? (
              <div className="mt-2 text-[28px] leading-tight font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                {liveCo2Num}{' '}
                <span className="text-sm font-medium text-[#6C796F] dark:text-[#98A69B]">ppm</span>
              </div>
            ) : (
              <p role="status" className="mt-4 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3 py-4 text-xs text-[#6C796F] dark:text-[#98A69B]">
                No CO₂ sensor data available.
              </p>
            )}
          </div>
          {hasLiveCo2 && (
            <div className="mt-5 space-y-2">
              <div
                role="meter"
                aria-label="Current CO₂ level"
                aria-valuemin={co2Min}
                aria-valuemax={co2Max}
                aria-valuenow={liveCo2Num}
                className="h-2.5 rounded-full bg-[#E3EAE4] dark:bg-[#2A362F] overflow-hidden"
              >
                <div
                  className="h-full rounded-full bg-[#559129] dark:bg-[#8CE63C] transition-[width]"
                  style={{ width: `${co2Percent}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] font-medium text-[#8B988E] dark:text-[#66756A] tabular-nums">
                <span>{co2Min} ppm</span>
                <span>{Math.round(co2Max)} ppm</span>
              </div>
            </div>
          )}
        </section>
      </div>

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
              {customizeMode ? 'Done' : 'Edit Pins'}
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
        {featuredDevices.length === 0 ? (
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
            {featuredDevices.map((device) => {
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
      {(state.scenes.length > 0 || visibleWidgets.length > 0 || customizeMode) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Quick Scenes */}
          <section className="lg:col-span-4 rk-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">Scenes</h2>
              <button
                type="button"
                onClick={() => onNavigate('automations')}
                className="text-xs font-medium text-[#6C796F] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white"
              >
                Manage
              </button>
            </div>
            {state.scenes.length === 0 ? (
              <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-5 text-center">
                <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">No scenes created yet.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {state.scenes.slice(0, 4).map((scene) => (
                  <button
                    key={scene.id}
                    type="button"
                    onClick={() => onRunScene(scene.id)}
                    className="w-full rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] hover:bg-[#E6EFE7] dark:hover:bg-[#26322B] px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(
                          scene.accent
                        )}`}
                      >
                        <span data-scene-icon={scene.icon}>
                          {React.createElement(getSceneIcon(scene.icon), { className: 'w-4 h-4' })}
                        </span>
                      </span>
                      <span className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                        {scene.name}
                      </span>
                    </div>
                    <span className="text-xs font-semibold text-[#559129] dark:text-[#8CE63C] shrink-0">
                      Run
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Pinned Virtual Pins */}
          <section className="lg:col-span-8 rk-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
                Pinned Telemetry
              </h2>
              <button
                type="button"
                onClick={onOpenAddWidget}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> Pin Control
              </button>
            </div>
            {visibleWidgets.length === 0 ? (
              <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-6 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
                No pinned telemetry widgets yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {visibleWidgets.map((widget) => {
                  const mcu = state.microcontrollers.find((m) => m.id === widget.mcuId);
                  const pin = mcu?.pins.find((p) => p.pin === widget.virtualPin);
                  const val = pin?.value;
                  const numericMin = widget.min ?? pin?.min ?? 0;
                  const numericMaxCandidate = widget.max ?? pin?.max ?? 100;
                  const numericMax = numericMaxCandidate > numericMin ? numericMaxCandidate : numericMin + 1;
                  const parsedValue = typeof val === 'number'
                    ? val
                    : typeof val === 'string' && val.trim() !== ''
                      ? Number(val)
                      : Number.NaN;
                  const numericValue = Number.isFinite(parsedValue)
                    ? Math.max(numericMin, Math.min(numericMax, parsedValue))
                    : numericMin;
                  const widgetIcon = widget.type === 'toggle'
                    ? Cpu
                    : widget.type === 'slider'
                      ? SlidersHorizontal
                      : widget.type === 'gauge'
                        ? Gauge
                        : widget.type === 'button'
                          ? Power
                          : Sparkles;
                  const WidgetIcon = widgetIcon;
                  return (
                    <div key={widget.id} className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(widget.accent)}`}>
                            <WidgetIcon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">{widget.title}</div>
                            <div className="text-sm font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums truncate">
                              {typeof val === 'boolean'
                                ? val ? 'ON' : 'OFF'
                                : val !== undefined ? `${val} ${widget.unit ?? pin?.unit ?? ''}`.trim() : '--'}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {widget.type === 'toggle' && mcu && pin && (
                            <ToggleSwitch checked={Boolean(val)} onChange={() => onUpdateVirtualPin(mcu.id, pin.pin, !val)} ariaLabel={widget.title} size="sm" />
                          )}
                          {widget.type === 'button' && mcu && pin && (
                            <button
                              type="button"
                              onClick={() => onUpdateVirtualPin(mcu.id, pin.pin, getButtonPinValue(widget, pin))}
                              aria-label={`Activate ${widget.title}`}
                              className="px-3 py-1.5 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-[11px] font-semibold"
                            >
                              Activate
                            </button>
                          )}
                          {customizeMode && (
                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm(`Remove widget ${widget.title}? This action cannot be undone.`)) {
                                  onRemoveWidget(widget.id);
                                }
                              }}
                              aria-label={`Remove ${widget.title}`}
                              className="w-7 h-7 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5] flex items-center justify-center"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      {widget.type === 'slider' && mcu && pin && (
                        <label className="flex items-center gap-2 text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                          <span className="tabular-nums">{numericMin}</span>
                          <input
                            type="range"
                            min={numericMin}
                            max={numericMax}
                            step={pin.dataType === 'integer' ? 1 : 'any'}
                            value={numericValue}
                            aria-label={`${widget.title} level`}
                            onChange={(event) => onUpdateVirtualPin(mcu.id, pin.pin, Number(event.target.value))}
                            className="min-w-0 flex-1 accent-[#559129]"
                          />
                          <span className="tabular-nums">{numericMax} {widget.unit ?? pin.unit ?? ''}</span>
                        </label>
                      )}
                      {widget.type === 'gauge' && pin && (
                        <div
                          role="meter"
                          aria-label={widget.title}
                          aria-valuemin={numericMin}
                          aria-valuemax={numericMax}
                          aria-valuenow={numericValue}
                          className="h-2.5 rounded-full bg-[#E3EAE4] dark:bg-[#2A362F] overflow-hidden"
                        >
                          <div className="h-full rounded-full bg-[#559129] dark:bg-[#8CE63C]" style={{ width: `${((numericValue - numericMin) / (numericMax - numericMin)) * 100}%` }} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
