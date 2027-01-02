import {
  authoritativeCapabilities,
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  type AppState,
  type CoreNode,
  type Device,
  type TuyaMappedCapability,
} from '@ruangkit/contracts';
import {
  formatAdapterBadge,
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

export function isLocalIrBlaster(device: Device): boolean {
  return (
    device.tuyaMode === 'local' &&
    device.tuyaIrProfile === TUYA_IR_PROFILE_WIFI_SYSTEM &&
    Boolean(device.tuyaCanonicalDeviceId && /^d_[A-Za-z0-9_-]+$/.test(device.tuyaCanonicalDeviceId)) &&
    Boolean(device.tuyaCanonicalCoreId && (!device.coreId || device.tuyaCanonicalCoreId === device.coreId))
  );
}

export function isCloudIrBlaster(device: Device): boolean {
  return (
    device.protocol === 'tuya_cloud' &&
    (device.tuyaCategory === 'wnykq' || device.tuyaCategory === 'hw' || hasIrCapability(device)) &&
    Boolean(device.tuyaCanonicalDeviceId && /^d_[A-Za-z0-9_-]+$/.test(device.tuyaCanonicalDeviceId)) &&
    Boolean(device.tuyaCanonicalCoreId && (!device.coreId || device.tuyaCanonicalCoreId === device.coreId))
  );
}

export function isIrBlaster(device: Device): boolean {
  return isLocalIrBlaster(device) || isCloudIrBlaster(device);
}

const CLIMATE_CONTROL_CAP_IDS = new Set([
  'target_temperature',
  'temperature_set',
  'temp_set',
  'hvac_mode',
  'climate_mode',
  'thermostat_mode',
]);

function hasNativeClimateCapability(caps: readonly TuyaMappedCapability[]): boolean {
  return caps.some(
    (cap) =>
      (cap.kind === undefined || cap.kind === 'property') &&
      (cap.access === 'read_write' || cap.access === 'write_only') &&
      (cap.deviceClass === 'climate' ||
        cap.deviceClass === 'thermostat' ||
        cap.deviceClass === 'hvac' ||
        CLIMATE_CONTROL_CAP_IDS.has(cap.id))
  );
}

export function isNativeClimateDevice(device: Device): boolean {
  if (device.tuyaIrProfile === TUYA_IR_PROFILE_WIFI_SYSTEM) return false;
  const caps = authoritativeCapabilities(device);
  if (!caps) return false;
  return hasNativeClimateCapability(caps);
}

function hasIrCapability(device: Device): boolean {
  return Boolean(
    device.capabilities?.some((cap) => cap.id.startsWith('ir_') || cap.deviceClass === 'ir_remote') ||
      device.tuyaCapabilities?.some(
        (cap) => cap.id.startsWith('ir_') || cap.deviceClass === 'ir_remote'
      )
  );
}

function hasCorrelatedIrPeer(device: Device, allDevices: readonly Device[]): boolean {
  if (!device.tuyaDeviceId) return false;
  return allDevices.some(
    (other) =>
      other.id !== device.id &&
      other.tuyaDeviceId === device.tuyaDeviceId &&
      (!device.coreId || !other.coreId || other.coreId === device.coreId) &&
      (other.tuyaIrProfile === TUYA_IR_PROFILE_WIFI_SYSTEM ||
        other.tuyaCategory === 'wnykq' ||
        hasIrCapability(other))
  );
}

export interface ClimateControlCandidate {
  device: Device;
  supported: boolean;
  sourceKind: 'native' | 'ir' | 'unsupported';
  routeLabel: string;
  integrationLabel: string;
  coreName: string;
  connectivityLabel: string;
  reason?: string;
}

export function classifyClimateControlDevice(
  device: Device,
  cores: readonly CoreNode[],
  allDevices: readonly Device[] = []
): ClimateControlCandidate | null {
  const core = device.coreId ? cores.find((c) => c.id === device.coreId) : undefined;
  const coreName = core?.name ?? (device.coreId ? device.coreId : 'Unassigned Core');
  const integrationLabel = formatAdapterBadge(device);
  const connectivityLabel = getDeviceConnectivity(device).label;
  const missingCore = cores.length > 0 && (!device.coreId || !core);

  if (isIrBlaster(device)) {
    const routeLabel = isCloudIrBlaster(device) ? 'Cloud IR' : 'Local IR';
    if (missingCore) {
      return {
        device,
        supported: false,
        sourceKind: 'unsupported',
        routeLabel,
        integrationLabel,
        coreName,
        connectivityLabel,
        reason: 'Owning Core is unavailable.',
      };
    }
    return {
      device,
      supported: true,
      sourceKind: 'ir',
      routeLabel,
      integrationLabel,
      coreName,
      connectivityLabel,
    };
  }

  if (isNativeClimateDevice(device)) {
    if (missingCore) {
      return {
        device,
        supported: false,
        sourceKind: 'unsupported',
        routeLabel: 'Native Climate',
        integrationLabel,
        coreName,
        connectivityLabel,
        reason: 'Owning Core is unavailable.',
      };
    }
    return {
      device,
      supported: true,
      sourceKind: 'native',
      routeLabel: 'Native Climate',
      integrationLabel,
      coreName,
      connectivityLabel,
    };
  }

  const isKnownSmartIr =
    device.tuyaCategory === 'wnykq' ||
    hasIrCapability(device) ||
    hasCorrelatedIrPeer(device, allDevices);

  let reason: string | undefined;
  if (device.tuyaIrProfile === TUYA_IR_PROFILE_WIFI_SYSTEM) {
    if (device.tuyaMode !== 'local') {
      reason = 'IR control requires an independent Tuya Local integration (Cloud IR is unsupported).';
    } else if (!device.tuyaCanonicalDeviceId || !/^d_[A-Za-z0-9_-]+$/.test(device.tuyaCanonicalDeviceId)) {
      reason = 'Waiting for Core canonical device ID synchronization.';
    } else {
      reason = 'Local IR unavailable: canonical Core owner mismatch or missing Core ownership.';
    }
  } else if (device.tuyaMode === 'cloud' && (isKnownSmartIr || device.category === 'climate')) {
    reason =
      'Cloud device has no authoritative native climate control capabilities (Cloud IR is unsupported).';
  } else if (device.tuyaMode === 'local' && (isKnownSmartIr || device.category === 'climate')) {
    reason =
      'Smart IR / climate device has no verified Local IR profile assigned. Set Wi-Fi Smart IR in Devices → Edit.';
  } else if (device.category === 'climate' || isKnownSmartIr) {
    reason = 'Device has no authoritative native climate control capabilities.';
  }

  if (!reason) return null;
  return {
    device,
    supported: false,
    sourceKind: 'unsupported',
    routeLabel: 'Unsupported',
    integrationLabel,
    coreName,
    connectivityLabel,
    reason,
  };
}

export function buildClimateControlCandidates(
  devices: readonly Device[],
  cores: readonly CoreNode[]
): ClimateControlCandidate[] {
  const supported: ClimateControlCandidate[] = [];
  const unsupported: ClimateControlCandidate[] = [];
  for (const device of devices) {
    const candidate = classifyClimateControlDevice(device, cores, devices);
    if (!candidate) continue;
    if (candidate.supported) supported.push(candidate);
    else unsupported.push(candidate);
  }
  return [...supported, ...unsupported];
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
