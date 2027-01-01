import {
  authoritativeCapabilities,
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  type Device,
} from '@ruangkit/contracts';

export function isIrRemoteDevice(device: Device): boolean {
  if (device.tuyaIrProfile === TUYA_IR_PROFILE_WIFI_SYSTEM) return true;
  const caps = authoritativeCapabilities(device);
  return Boolean(
    caps?.some((cap) => cap.id.startsWith('ir_') || cap.deviceClass === 'ir_remote')
  );
}

export function getLocalIrAvailability(
  device: Device,
  activeCoreId: string
): { isTuyaLocal: boolean; supported: boolean; reason?: string } {
  const isTuyaLocal = Boolean(device.tuyaDeviceId && device.tuyaMode === 'local');
  if (!isTuyaLocal) return { isTuyaLocal: false, supported: false };
  const canonical = device.tuyaCanonicalDeviceId;
  const hasCanonical = typeof canonical === 'string' && /^d_[A-Za-z0-9_-]+$/.test(canonical);
  if (!hasCanonical) {
    return {
      isTuyaLocal: true,
      supported: false,
      reason: 'Local IR unavailable: waiting for Core canonical device synchronization',
    };
  }
  if (device.tuyaIrProfile !== TUYA_IR_PROFILE_WIFI_SYSTEM) {
    return {
      isTuyaLocal: true,
      supported: false,
      reason: 'Local IR unavailable: device has no explicit verified Local IR profile',
    };
  }
  if (!device.tuyaCanonicalCoreId || device.tuyaCanonicalCoreId !== (device.coreId || activeCoreId)) {
    return {
      isTuyaLocal: true,
      supported: false,
      reason: 'Local IR unavailable: canonical Core owner mismatch',
    };
  }
  return { isTuyaLocal: true, supported: true };
}

export function formatRawTelemetry(device: Device): string {
  const entries = Object.entries(device.metrics ?? {})
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${String(v)}`);
  if (typeof device.wattage === 'number' && device.metrics?.watt === undefined) {
    entries.push(`watt: ${device.wattage}`);
  }
  return entries.length > 0 ? entries.join(' · ') : 'No raw metrics';
}

export function formatAdapterBadge(device: Device): string {
  if (device.protocol === 'tuya_cloud' || (device.tuyaDeviceId && device.tuyaMode === 'cloud')) {
    return 'Cloud';
  }
  if (device.protocol === 'tuya_local' || device.tuyaDeviceId) {
    return 'Local';
  }
  if (device.protocol === 'zigbee2mqtt') return 'Zigbee';
  return device.protocol.toUpperCase();
}

export type ConnectivityKind =
  | 'online'
  | 'offline'
  | 'unknown'
  | 'cached_online'
  | 'cached_offline';

export type DeviceStatusFilter =
  | 'all'
  | 'online'
  | 'offline'
  | 'cached_online'
  | 'cached_offline'
  | 'unknown'
  | 'cached';

export interface DeviceConnectivity {
  kind: ConnectivityKind;
  label: string;
  dotClass: string;
  badgeClass: string;
  isCached: boolean;
}

export function getDeviceConnectivity(device: Device): DeviceConnectivity {
  const isTuyaCloud =
    device.protocol === 'tuya_cloud' ||
    (Boolean(device.tuyaDeviceId) && device.tuyaMode === 'cloud');
  const hasObservation = Boolean(device.lastSeen && device.lastSeen.trim());

  if (isTuyaCloud) {
    if (!hasObservation) {
      return {
        kind: 'unknown',
        label: 'Unknown',
        dotClass: 'bg-ink-subtle',
        badgeClass: 'bg-secondary text-ink-muted',
        isCached: true,
      };
    }
    if (device.online) {
      return {
        kind: 'cached_online',
        label: 'Cached: Online',
        dotClass: 'bg-info',
        badgeClass: 'bg-info-bg text-info',
        isCached: true,
      };
    }
    return {
      kind: 'cached_offline',
      label: 'Cached: Offline',
      dotClass: 'bg-warning',
      badgeClass: 'bg-warning-bg text-warning',
      isCached: true,
    };
  }

  if (device.online) {
    return {
      kind: 'online',
      label: 'Online',
      dotClass: 'bg-success',
      badgeClass: 'bg-success-bg text-success',
      isCached: false,
    };
  }
  if (!hasObservation) {
    return {
      kind: 'unknown',
      label: 'Unknown',
      dotClass: 'bg-ink-subtle',
      badgeClass: 'bg-secondary text-ink-muted',
      isCached: false,
    };
  }
  return {
    kind: 'offline',
    label: 'Offline',
    dotClass: 'bg-error-solid',
    badgeClass: 'bg-error-bg text-error',
    isCached: false,
  };
}

export function matchesConnectivityFilter(
  device: Device,
  filter: DeviceStatusFilter
): boolean {
  if (filter === 'all') return true;
  const conn = getDeviceConnectivity(device);
  if (filter === 'cached') return conn.isCached;
  return conn.kind === filter;
}
