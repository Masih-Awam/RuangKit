import {
  authoritativeCapabilities,
  deviceSupportsPower,
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  type Device,
} from '@ruangkit/contracts';

export interface TelemetryChip {
  label: string;
  value: string;
}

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

const METRIC_LABELS: Record<string, { label: string; unit?: string }> = {
  temperature: { label: 'Temp', unit: '°C' },
  temp: { label: 'Temp', unit: '°C' },
  humidity: { label: 'Humidity', unit: '%' },
  watt: { label: 'Power', unit: 'W' },
  power: { label: 'Power', unit: 'W' },
  voltage: { label: 'Voltage', unit: 'V' },
  current: { label: 'Current', unit: 'A' },
  co2: { label: 'CO₂', unit: 'ppm' },
  battery: { label: 'Battery', unit: '%' },
  lux: { label: 'Light', unit: 'lx' },
  illuminance: { label: 'Light', unit: 'lx' },
  presence: { label: 'Presence' },
  occupancy: { label: 'Occupancy' },
  motion: { label: 'Motion' },
};

function formatMetricValue(key: string, raw: unknown, capUnit?: string): string {
  const lower = key.toLowerCase();
  if (lower === 'presence' || lower === 'occupancy' || lower === 'motion') {
    if (raw === 1 || raw === true || raw === '1' || raw === 'true') return 'Detected';
    if (raw === 0 || raw === false || raw === '0' || raw === 'false') return 'Clear';
  }
  const unit = capUnit || METRIC_LABELS[lower]?.unit;
  if (typeof raw === 'number') {
    const formatted = Number.isInteger(raw) ? String(raw) : raw.toFixed(1);
    return unit ? `${formatted} ${unit}` : formatted;
  }
  return unit ? `${String(raw)} ${unit}` : String(raw);
}

export function getDeviceTelemetryChips(device: Device): TelemetryChip[] {
  const caps = authoritativeCapabilities(device) ?? [];
  const capUnits = new Map<string, string>();
  for (const cap of caps) {
    if (cap.unit) capUnits.set(cap.id.toLowerCase(), cap.unit);
  }

  const chips: TelemetryChip[] = [];
  if (isIrRemoteDevice(device)) {
    chips.push({
      label: 'IR Blaster',
      value: device.online ? 'Ready' : 'Offline',
    });
  }

  const entries = Object.entries(device.metrics ?? {}).filter(([, v]) => v !== undefined);
  for (const [key, value] of entries.slice(0, 4)) {
    const lower = key.toLowerCase();
    const meta = METRIC_LABELS[lower];
    chips.push({
      label: meta?.label ?? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      value: formatMetricValue(key, value, capUnits.get(lower)),
    });
  }

  if (
    typeof device.wattage === 'number' &&
    device.wattage > 0 &&
    device.metrics?.watt === undefined
  ) {
    chips.push({ label: 'Power', value: `${device.wattage} W` });
  } else if (
    device.category === 'meters' &&
    typeof device.wattage === 'number' &&
    device.metrics?.watt === undefined
  ) {
    chips.push({ label: 'Power', value: `${device.wattage} W` });
  }

  if (chips.length > 0) return chips;

  if (!device.lastSeen) {
    return [{ label: 'Status', value: 'Awaiting telemetry' }];
  }
  if (deviceSupportsPower(device)) {
    const stateLabel = !device.online
      ? 'Offline'
      : device.isOn
        ? typeof device.level === 'number'
          ? `On · ${Math.round(device.level)}%`
          : 'On'
        : 'Off';
    return [{ label: 'State', value: stateLabel }];
  }
  return [{ label: 'Status', value: device.online ? 'Connected' : 'Offline' }];
}

export function formatDeviceSummary(device: Device): string {
  return getDeviceTelemetryChips(device)
    .map((chip) => `${chip.label}: ${chip.value}`)
    .join(' · ');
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

export type DeviceStatusFilter = 'all' | 'online' | 'offline' | 'unknown' | 'cached';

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
    if (device.online) {
      return {
        kind: 'cached_online',
        label: 'Cached: Online',
        dotClass: 'bg-info',
        badgeClass: 'bg-info-bg text-info',
        isCached: true,
      };
    }
    if (!hasObservation) {
      return {
        kind: 'unknown',
        label: 'Unknown',
        dotClass: 'bg-ink-subtle',
        badgeClass: 'bg-secondary text-ink-muted',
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
  if (filter === 'online') return conn.kind === 'online' || conn.kind === 'cached_online';
  if (filter === 'offline') return conn.kind === 'offline' || conn.kind === 'cached_offline';
  if (filter === 'unknown') return conn.kind === 'unknown';
  return conn.isCached;
}
