import {
  authoritativeCapabilities,
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  type Device,
  type DeviceCategory,
} from '@ruangkit/contracts';
import {
  formatAdapterBadge,
  getDeviceConnectivity,
  type ConnectivityKind,
  type DeviceConnectivity,
} from '../../shared/utils/deviceConnectivity.ts';

export { formatAdapterBadge, getDeviceConnectivity, type ConnectivityKind, type DeviceConnectivity };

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

export function isCloudIrBlaster(device: Device): boolean {
  return (
    device.protocol === 'tuya_cloud' &&
    (device.tuyaCategory === 'wnykq' || device.tuyaCategory === 'hw' || isIrRemoteDevice(device))
  );
}

export function getCloudIrAvailability(
  device: Device,
  activeCoreId: string
): { isTuyaCloudIr: boolean; supported: boolean; reason?: string } {
  const isTuyaCloudIr = isCloudIrBlaster(device);
  if (!isTuyaCloudIr) return { isTuyaCloudIr: false, supported: false };
  const canonical = device.tuyaCanonicalDeviceId;
  const hasCanonical = typeof canonical === 'string' && /^d_[A-Za-z0-9_-]+$/.test(canonical);
  if (!hasCanonical) {
    return {
      isTuyaCloudIr: true,
      supported: false,
      reason: 'Cloud IR unavailable: waiting for Core canonical device synchronization',
    };
  }
  if (!device.tuyaCanonicalCoreId || device.tuyaCanonicalCoreId !== (device.coreId || activeCoreId)) {
    return {
      isTuyaCloudIr: true,
      supported: false,
      reason: 'Cloud IR unavailable: canonical Core owner mismatch',
    };
  }
  return { isTuyaCloudIr: true, supported: true };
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

export type DeviceStatusFilter =
  | 'all'
  | ConnectivityKind
  | 'cached';

export function matchesConnectivityFilter(
  device: Device,
  filter: DeviceStatusFilter
): boolean {
  if (filter === 'all') return true;
  const conn = getDeviceConnectivity(device);
  if (filter === 'cached') return conn.isCached;
  return conn.kind === filter;
}

export type AdapterFilter = 'all' | 'tuya-local' | 'tuya-cloud' | 'zigbee' | 'mqtt';

export function matchesAdapter(device: Device, adapter: AdapterFilter): boolean {
  if (adapter === 'all') return true;
  if (adapter === 'tuya-local') return device.protocol === 'tuya_local' || (Boolean(device.tuyaDeviceId) && device.tuyaMode !== 'cloud');
  if (adapter === 'tuya-cloud') return device.protocol === 'tuya_cloud' || (Boolean(device.tuyaDeviceId) && device.tuyaMode === 'cloud');
  if (adapter === 'zigbee') return device.protocol === 'zigbee2mqtt';
  return device.protocol === adapter;
}

export const DEVICE_CATEGORIES: Array<{ id: 'all' | DeviceCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'lighting', label: 'Lighting' },
  { id: 'blinds', label: 'Blinds' },
  { id: 'climate', label: 'Climate' },
  { id: 'switches', label: 'Switches' },
  { id: 'meters', label: 'Meters' },
  { id: 'sensors', label: 'Sensors' },
];
