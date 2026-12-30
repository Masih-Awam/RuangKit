import type { AppState } from '@ruangkit/contracts';
import { calculateActiveWatts, calculateEnergySummary } from '../../shared/utils/iotHelpers.ts';

export function buildDashboardModel(state: AppState, selectedRoomId: string) {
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

  return {
    visibleDevices,
    featuredDevices,
    visibleWidgets,
    activeWatts,
    energySummary,
    activeDevicesCount,
    meterDevice,
    zigbeeAir,
    liveVolt,
    liveTemp,
    liveCo2Num,
    liveHumidity,
    clampedTarget,
    tempRatio,
    radius,
    circumference,
    arcLength,
    dashOffset,
    powerScaleMax,
    filledPowerSegments,
    recentSeries,
    maxSeriesWatt,
    energyBuckets,
    maxTrendKwh,
    trendGroups,
    hasLiveCo2,
    co2Min,
    co2Max,
    co2Percent,
  };
}
