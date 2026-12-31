import type { AppState } from '@ruangkit/contracts';
import { calculateActiveWatts, calculateEnergySummary } from '../../shared/utils/iotHelpers.ts';

const STALE_THRESHOLD_MS = 15 * 60 * 1000;

function isTimestampStale(iso: string | undefined): boolean {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return false;
  return Date.now() - parsed > STALE_THRESHOLD_MS;
}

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

  const hasPowerSource = visibleDevices.some(
    (d) => d.category === 'meters' || typeof d.wattage === 'number'
  );
  const activeWatts = calculateActiveWatts(visibleDevices);
  const energySummary = calculateEnergySummary(state.energySeries);
  const activeDevicesCount = visibleDevices.filter((d) => d.isOn).length;

  const meterDevice =
    state.devices.find((d) => d.category === 'meters' && Number(d.metrics?.volt) > 0) ??
    state.devices.find((d) => Number(d.metrics?.volt) > 0) ??
    state.devices.find((d) => d.category === 'meters');
  const zigbeeAir = state.devices.find((d) => d.category === 'sensors');

  const liveVolt = meterDevice?.metrics?.volt ?? '--';
  const hasTempSensor = zigbeeAir?.metrics?.temperature !== undefined;
  const liveTemp = hasTempSensor ? zigbeeAir!.metrics!.temperature! : state.thermostat.currentTemp;
  const liveCo2Num = Number(zigbeeAir?.metrics?.co2);
  const liveHumidity = zigbeeAir?.metrics?.humidity ?? '--';

  const meterOffline = Boolean(meterDevice && !meterDevice.online);
  const meterStale = Boolean(meterDevice && meterDevice.online && isTimestampStale(meterDevice.lastSeen));
  const sensorOffline = Boolean(zigbeeAir && !zigbeeAir.online);
  const sensorStale = Boolean(zigbeeAir && zigbeeAir.online && isTimestampStale(zigbeeAir.lastSeen));

  // Radial Climate Arc Geometry
  const clampedTarget = Math.min(30, Math.max(16, state.thermostat.targetTemp));
  const tempRatio = (clampedTarget - 16) / (30 - 16);
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * 0.72;
  const dashOffset = arcLength * (1 - tempRatio);

  // Segmented Power Flow bars (13 vertical pills) — strictly zero when no power or no source.
  const powerScaleMax = Math.max(1200, activeWatts);
  const filledPowerSegments =
    hasPowerSource && activeWatts > 0
      ? Math.min(13, Math.max(1, Math.round((activeWatts / powerScaleMax) * 13)))
      : 0;

  // Honest energy series: render only actual measured samples, zero height for zero values.
  const hasEnergySeries = state.energySeries.length > 0;
  const recentSeries = state.energySeries.slice(-7);
  const maxSeriesWatt = Math.max(1, ...recentSeries.map((s) => Math.max(0, s.watt || 0)));
  const energyBuckets = recentSeries.map((pt) => {
    const watt = Math.max(0, pt.watt || 0);
    const ratio = watt > 0 ? Math.min(100, Math.round((watt / maxSeriesWatt) * 100)) : 0;
    const tone =
      ratio >= 78 ? ('peak' as const) : ratio > 0 ? ('active' as const) : ('muted' as const);
    return {
      label: pt.label.slice(0, 5),
      heights: [ratio],
      tone,
      measured: true,
    };
  });

  const maxTrendKwh = Math.max(1, ...recentSeries.map((s) => Math.max(0, s.kwh || 0)));
  const trendGroups = recentSeries.map((pt, i) => {
    const kwh = Math.max(0, pt.kwh || 0);
    const ratio = kwh > 0 ? Math.min(100, Math.round((kwh / maxTrendKwh) * 100)) : 0;
    return {
      label: pt.label.slice(0, 5),
      bars: [ratio],
      highlight: i >= recentSeries.length - 2 && kwh > 0,
      measured: true,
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
    hasPowerSource,
    hasTempSensor,
    hasEnergySeries,
    meterOffline,
    meterStale,
    sensorOffline,
    sensorStale,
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
