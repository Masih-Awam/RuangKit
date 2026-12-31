import { AppError } from '../../domain/errors.ts';
import type { IRuangKitCoreClient } from '../../domain/ports.ts';
import type { Device, TuyaMappedCapability } from '@ruangkit/contracts';

const TUYA_IR_PROFILE = 'wifi_system_dp201_202_v1';
const CANONICAL_ID = /^d_[A-Za-z0-9_-]+$/;

function isWritableProperty(cap: TuyaMappedCapability): boolean {
  return (
    (cap.kind === undefined || cap.kind === 'property') &&
    (cap.access === 'read_write' || cap.access === 'write_only')
  );
}

function verifiedSource(device: Device): string | null {
  const source = device.tuyaSource ?? device.tuyaMode;
  if (source === 'local') {
    if (
      device.tuyaMode !== 'local' ||
      device.protocol !== 'tuya_local' ||
      !device.tuyaDeviceId ||
      device.tuyaIrCapable ||
      device.tuyaIrProfile === TUYA_IR_PROFILE
    ) return null;
    return 'local';
  }
  if (source === 'cloud') {
    if (
      device.tuyaMode !== 'cloud' ||
      device.protocol !== 'tuya_cloud' ||
      !device.tuyaDeviceId
    ) return null;
    return 'cloud';
  }
  return null;
}

export function resolveTuyaControlCapability(
  device: Device,
  kind: 'switch' | 'level'
): TuyaMappedCapability | null {
  if (!device.tuyaCanonicalDeviceId || !CANONICAL_ID.test(device.tuyaCanonicalDeviceId)) return null;
  if (!Array.isArray(device.tuyaCapabilities) || device.tuyaCapabilities.length === 0) return null;
  const capabilities = device.tuyaCapabilities.filter(isWritableProperty);
  if (kind === 'switch') {
    const candidates = capabilities.filter((cap) =>
      cap.valueType === 'boolean' &&
      (cap.id === 'power' || /^power_\d+$/.test(cap.id) || cap.deviceClass === 'switch')
    );
    const exact = candidates.find((cap) => cap.id === 'power');
    if (exact) return exact;
    return candidates.length === 1 ? candidates[0] : null;
  }
  const brightness = capabilities.filter(
    (cap) => cap.id === 'brightness' && (cap.valueType === 'number' || cap.valueType === 'integer')
  );
  return brightness.length === 1 ? brightness[0] : null;
}

function controlSource(device: Device): 'local' | 'cloud' {
  const source = device.tuyaSource ?? device.tuyaMode;
  if (source === 'local' && device.tuyaMode === 'local' && device.protocol === 'tuya_local' && device.tuyaDeviceId) {
    return 'local';
  }
  if (source === 'cloud' && device.tuyaMode === 'cloud' && device.protocol === 'tuya_cloud' && device.tuyaDeviceId) {
    return 'cloud';
  }
  throw new AppError(
    409,
    'Ambiguous Tuya device',
    'Tuya control requires an explicit synchronized Local or Cloud source; refusing to guess an adapter or DP.',
    'tuya-control-ambiguous'
  );
}

export async function sendTuyaSwitchControl(
  core: IRuangKitCoreClient,
  device: Device,
  nextOn: boolean,
  traceparent: string
): Promise<void> {
  const source = controlSource(device);
  if (device.coreId !== core.id || device.tuyaCanonicalCoreId !== core.id) {
    throw new AppError(409, 'Tuya control unavailable', 'Tuya control requires a canonical device owned by this Core.', 'tuya-control-unmapped');
  }
  const capability = resolveTuyaControlCapability(device, 'switch');
  const verified = capability ? verifiedSource(device) : null;
  if (!capability || !verified) {
    throw new AppError(
      409,
      'Tuya control unavailable',
      `Tuya ${source === 'local' ? 'Local' : 'Cloud'} control requires a verified writable power capability from Core.`,
      'tuya-control-unmapped'
    );
  }
  await core.sendDeviceCommand(device.tuyaCanonicalDeviceId!, capability.id, nextOn, traceparent);
}

export async function sendTuyaLevelControl(
  core: IRuangKitCoreClient,
  device: Device,
  level: number,
  traceparent: string
): Promise<void> {
  const source = controlSource(device);
  if (device.coreId !== core.id || device.tuyaCanonicalCoreId !== core.id) {
    throw new AppError(409, 'Tuya control unavailable', 'Tuya control requires a canonical device owned by this Core.', 'tuya-control-unmapped');
  }
  const capability = resolveTuyaControlCapability(device, 'level');
  const verified = capability ? verifiedSource(device) : null;
  if (!capability || !verified) {
    throw new AppError(
      409,
      'Tuya control unavailable',
      `Tuya ${source === 'local' ? 'Local' : 'Cloud'} control requires a verified writable brightness capability from Core.`,
      'tuya-control-unmapped'
    );
  }
  let value = level;
  if (
    typeof capability.min === 'number' &&
    typeof capability.max === 'number' &&
    capability.max > capability.min
  ) {
    value = capability.min + (level / 100) * (capability.max - capability.min);
    if (capability.valueType === 'integer' || (capability.step ?? 0) >= 1) value = Math.round(value);
  }
  await core.sendDeviceCommand(device.tuyaCanonicalDeviceId!, capability.id, value, traceparent);
}
