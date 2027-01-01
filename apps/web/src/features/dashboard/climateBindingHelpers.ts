import {
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  type AppState,
  type Device,
} from '@ruangkit/contracts';
import {
  getDeviceConnectivity,
  isTimestampStale,
} from '../../shared/utils/deviceConnectivity.ts';
import type { ClimateCardConfig } from './dashboardLayoutModel.ts';

export interface IrRemoteValidationState {
  loading: boolean;
  error: string | null;
  validRemoteIds: string[];
}

export type SensorFreshnessStatus =
  | 'none'
  | 'missing'
  | 'no_reading'
  | 'unverified'
  | 'offline'
  | 'cached_offline'
  | 'cached'
  | 'stale'
  | 'live';

export interface SensorFreshness {
  status: SensorFreshnessStatus;
  hasValue: boolean;
  temperature?: number;
  label: string;
  isCurrent: boolean;
}

export function isIrBlaster(device: Device): boolean {
  return (
    device.tuyaMode === 'local' &&
    device.tuyaIrProfile === TUYA_IR_PROFILE_WIFI_SYSTEM &&
    Boolean(device.tuyaCanonicalDeviceId && /^d_[A-Za-z0-9_-]+$/.test(device.tuyaCanonicalDeviceId))
  );
}

export function isNativeClimateDevice(device: Device): boolean {
  return device.category === 'climate' && device.tuyaIrProfile !== TUYA_IR_PROFILE_WIFI_SYSTEM;
}

export function hasTemperatureSensor(device: Device): boolean {
  if (device.metrics?.temperature !== undefined) return true;
  return Boolean(device.capabilities?.some((cap) => cap.id === 'temperature'));
}

export function getSensorFreshness(
  sensor: Device | undefined,
  sensorDeviceId?: string
): SensorFreshness {
  if (!sensorDeviceId) {
    return { status: 'none', hasValue: false, label: 'No room sensor', isCurrent: false };
  }
  if (!sensor) {
    return { status: 'missing', hasValue: false, label: 'Sensor unavailable', isCurrent: false };
  }

  const rawTemp = sensor.metrics?.temperature;
  const hasTemp = typeof rawTemp === 'number' && Number.isFinite(rawTemp);
  const conn = getDeviceConnectivity(sensor);
  const stale = isTimestampStale(sensor.lastSeen);

  if (!hasTemp) {
    const label =
      conn.kind === 'offline' || conn.kind === 'cached_offline'
        ? `Offline · ${sensor.name}`
        : `No reading · ${sensor.name}`;
    return { status: 'no_reading', hasValue: false, label, isCurrent: false };
  }

  if (conn.kind === 'unknown') {
    return {
      status: 'unverified',
      hasValue: true,
      temperature: rawTemp,
      label: `Last value (unverified) · ${sensor.name}`,
      isCurrent: false,
    };
  }
  if (conn.kind === 'offline') {
    return {
      status: 'offline',
      hasValue: true,
      temperature: rawTemp,
      label: `Offline · ${sensor.name}`,
      isCurrent: false,
    };
  }
  if (conn.kind === 'cached_offline') {
    return {
      status: 'cached_offline',
      hasValue: true,
      temperature: rawTemp,
      label: `Cached offline · ${sensor.name}`,
      isCurrent: false,
    };
  }
  if (conn.kind === 'cached_online') {
    return {
      status: 'cached',
      hasValue: true,
      temperature: rawTemp,
      label: stale ? `Cached (stale) · ${sensor.name}` : `Cached · ${sensor.name}`,
      isCurrent: false,
    };
  }
  if (stale) {
    return {
      status: 'stale',
      hasValue: true,
      temperature: rawTemp,
      label: `Stale · ${sensor.name}`,
      isCurrent: false,
    };
  }
  return {
    status: 'live',
    hasValue: true,
    temperature: rawTemp,
    label: `Room · ${sensor.name}`,
    isCurrent: true,
  };
}

export function validateClimateConfig(
  draft: ClimateCardConfig,
  state: AppState,
  remoteValidation?: IrRemoteValidationState
): string | null {
  if (draft.sensorDeviceId) {
    const sensor = state.devices.find(
      (d) =>
        d.id === draft.sensorDeviceId &&
        (!draft.sensorCoreId || d.coreId === draft.sensorCoreId)
    );
    if (!sensor || !hasTemperatureSensor(sensor)) {
      return 'Selected room temperature sensor is unavailable or incompatible.';
    }
  }

  if (draft.sourceKind === 'none') {
    return null;
  }

  if (state.cores.length > 0) {
    const core = draft.coreId ? state.cores.find((c) => c.id === draft.coreId) : undefined;
    if (!core) {
      return 'Select a valid Core before applying.';
    }
  }

  const device = draft.deviceId
    ? state.devices.find(
        (d) => d.id === draft.deviceId && (!draft.coreId || d.coreId === draft.coreId)
      )
    : undefined;

  if (draft.sourceKind === 'native') {
    if (!device || !isNativeClimateDevice(device)) {
      return 'Select a native climate device or choose Unbound.';
    }
    return null;
  }

  if (!device || !isIrBlaster(device)) {
    return 'Select a compatible Local IR blaster or choose Unbound.';
  }
  if (!draft.remoteId) {
    return 'Select both a Local IR blaster and a learned IR remote, or choose Unbound.';
  }
  if (remoteValidation?.loading) {
    return 'Still verifying learned IR remotes on the selected blaster.';
  }
  if (remoteValidation?.error) {
    return `Cannot verify IR remote compatibility: ${remoteValidation.error}`;
  }
  if (remoteValidation && !remoteValidation.validRemoteIds.includes(draft.remoteId)) {
    return 'Selected IR remote was not found on this blaster. Choose an existing remote or Unbound.';
  }
  return null;
}
