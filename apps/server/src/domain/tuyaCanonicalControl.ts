import { AppError } from './errors.ts';
import type { IRuangKitCoreClient } from './ports.ts';
import { nowIso } from '@ruangkit/contracts';
import type { AppState, CoreCommandSubmission, Device, TuyaCommandStatus, TuyaMappedCapability } from '@ruangkit/contracts';

const TUYA_IR_PROFILE = 'wifi_system_dp201_202_v1';
const CANONICAL_ID = /^d_[A-Za-z0-9_-]+$/;

export interface TuyaControlOutcome {
  command: CoreCommandSubmission;
  capability: string;
}

export function isTuyaControlDevice(device: Device): boolean {
  return Boolean(device.tuyaDeviceId) ||
    device.tuyaMode !== undefined ||
    device.protocol === 'tuya_local' ||
    device.protocol === 'tuya_cloud';
}

const COMMAND_STATUSES = new Set([
  'accepted',
  'dispatched',
  'pending',
  'confirmed',
  'failed',
  'timeout',
  'unknown',
]);

function normalizeSubmission(raw: CoreCommandSubmission | null | undefined): CoreCommandSubmission | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.status !== 'string' || !COMMAND_STATUSES.has(raw.status)) return null;
  return raw;
}

function isPendingStatus(status: string): boolean {
  return status === 'accepted' || status === 'dispatched' || status === 'pending';
}

export function applyTuyaCommandSubmission(
  state: AppState,
  deviceId: string,
  kind: 'switch' | 'level',
  desiredValue: boolean | number | string,
  outcome: TuyaControlOutcome | null,
): AppState {
  const command = normalizeSubmission(outcome?.command);
  if (!command || !command.status) return state;
  const status = command.status;
  const nextStatus: TuyaCommandStatus = {
    ...(command.id ? { id: command.id } : {}),
    ...(command.requestId ? { requestId: command.requestId } : {}),
    capability: outcome?.capability ?? '',
    kind,
    desiredValue,
    status,
    pending: isPendingStatus(status),
    submittedAt: command.createdAt || nowIso(),
    ...(status !== 'confirmed' && command.errorCode ? { errorCode: command.errorCode } : {}),
    ...(status !== 'confirmed' && command.errorStage ? { errorStage: command.errorStage } : {}),
    ...(status !== 'confirmed' && command.errorKind ? { errorKind: command.errorKind } : {}),
    ...(status !== 'confirmed' && command.error ? { error: command.error } : {}),
  };
  return {
    ...state,
    devices: state.devices.map((device) =>
      device.id === deviceId ? { ...device, tuyaCommand: nextStatus } : device
    ),
  };
}

export function reconcileTuyaCommandFromJournal(
  state: AppState,
  deviceId: string,
  journal: CoreCommandSubmission | null | undefined,
): AppState {
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)) return state;
  if (typeof journal.id !== 'string' || !journal.id || !COMMAND_STATUSES.has(journal.status ?? '')) {
    return state;
  }
  const device = state.devices.find((item) => item.id === deviceId);
  const current = device?.tuyaCommand;
  if (!device || !current || !current.id || current.id !== journal.id) return state;
  const status = journal.status as string;
  if (!current.pending && isPendingStatus(status)) return state;
  const next: TuyaCommandStatus = {
    ...current,
    status,
    pending: isPendingStatus(status),
    ...(status === 'confirmed'
      ? { errorCode: undefined, errorStage: undefined, errorKind: undefined, error: undefined }
      : {
          ...(journal.errorCode ? { errorCode: journal.errorCode } : { errorCode: undefined }),
          ...(journal.errorStage ? { errorStage: journal.errorStage } : { errorStage: undefined }),
          ...(journal.errorKind ? { errorKind: journal.errorKind } : { errorKind: undefined }),
          ...(journal.error ? { error: journal.error } : { error: undefined }),
        }),
  };
  return {
    ...state,
    devices: state.devices.map((item) =>
      item.id === deviceId ? { ...item, tuyaCommand: next } : item
    ),
  };
}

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
): Promise<TuyaControlOutcome> {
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
  const command = await core.sendDeviceCommand(device.tuyaCanonicalDeviceId!, capability.id, nextOn, traceparent);
  return { command: normalizeSubmission(command) ?? {}, capability: capability.id };
}

export async function sendTuyaLevelControl(
  core: IRuangKitCoreClient,
  device: Device,
  level: number,
  traceparent: string
): Promise<TuyaControlOutcome> {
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
  const command = await core.sendDeviceCommand(device.tuyaCanonicalDeviceId!, capability.id, value, traceparent);
  return { command: normalizeSubmission(command) ?? {}, capability: capability.id };
}
