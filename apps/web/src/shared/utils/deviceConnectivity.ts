import type { Device } from '@ruangkit/contracts';

export const STALE_OBSERVATION_THRESHOLD_MS = 15 * 60 * 1000;

export function isTimestampStale(iso: string | undefined): boolean {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return false;
  return Date.now() - parsed > STALE_OBSERVATION_THRESHOLD_MS;
}

export type ConnectivityKind =
  | 'online'
  | 'offline'
  | 'cached_online'
  | 'cached_offline'
  | 'unknown';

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

