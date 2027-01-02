import {
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  type Device,
  type DeviceCategory,
  type TuyaLocalVersion,
} from '@ruangkit/contracts';

export interface EditCommandSlot {
  traceparent: string;
  done: boolean;
  ok?: boolean;
  error?: string;
}

export interface EditPendingState {
  prevSeq: number;
  timeoutMs: number;
  update?: EditCommandSlot;
  connect?: EditCommandSlot;
}

export interface EditCommandResult {
  seq: number;
  action: string;
  traceparent: string;
  ok: boolean;
  problem?: { detail?: string; title?: string };
}

export interface TuyaLocalIrEditAvailability {
  isTuyaLocal: boolean;
  currentProfile: string;
  isAlreadyConfigured: boolean;
  canConfigureIrProfile: boolean;
  unavailableReason?: string;
}

export function getTuyaLocalIrEditAvailability(device: Device): TuyaLocalIrEditAvailability {
  const isTuyaLocal = device.tuyaMode === 'local' && device.protocol === 'tuya_local';
  const currentProfile = device.tuyaIrProfile ?? '';
  const isAlreadyConfigured = currentProfile === TUYA_IR_PROFILE_WIFI_SYSTEM;
  if (!isTuyaLocal) {
    return { isTuyaLocal: false, currentProfile, isAlreadyConfigured: false, canConfigureIrProfile: false };
  }
  if (isAlreadyConfigured) {
    return {
      isTuyaLocal: true,
      currentProfile,
      isAlreadyConfigured: true,
      canConfigureIrProfile: false,
      unavailableReason: 'Configured IR profile cannot be cleared in-place with the current Core contract.',
    };
  }
  if (!device.online) {
    return {
      isTuyaLocal: true,
      currentProfile,
      isAlreadyConfigured: false,
      canConfigureIrProfile: false,
      unavailableReason:
        'Device is offline on LAN. Updating the IR profile requires an online LAN handshake; name and room can still be saved.',
    };
  }
  if (!device.tuyaDeviceId || !device.tuyaLocalIp) {
    return {
      isTuyaLocal: true,
      currentProfile,
      isAlreadyConfigured: false,
      canConfigureIrProfile: false,
      unavailableReason:
        'Missing Tuya Device ID or LAN IP. Reconnect the device before configuring an IR profile.',
    };
  }
  return {
    isTuyaLocal: true,
    currentProfile,
    isAlreadyConfigured: false,
    canConfigureIrProfile: true,
  };
}

export function applyEditCommandResult(
  pending: EditPendingState,
  result: EditCommandResult
): {
  matched: boolean;
  nextPending: EditPendingState;
  allDone: boolean;
  allOk: boolean;
  errorMessage: string;
} {
  if (result.seq <= pending.prevSeq) {
    return { matched: false, nextPending: pending, allDone: false, allOk: false, errorMessage: '' };
  }
  const errorText = result.problem?.detail || result.problem?.title || 'Server rejected the request.';
  let nextPending = pending;
  let matched = false;
  if (pending.update && !pending.update.done && result.action === 'device:update' && result.traceparent === pending.update.traceparent) {
    matched = true;
    nextPending = {
      ...pending,
      update: { ...pending.update, done: true, ok: result.ok, ...(result.ok ? {} : { error: errorText }) },
    };
  } else if (pending.connect && !pending.connect.done && result.action === 'tuya:local:connect' && result.traceparent === pending.connect.traceparent) {
    matched = true;
    nextPending = {
      ...pending,
      connect: { ...pending.connect, done: true, ok: result.ok, ...(result.ok ? {} : { error: errorText }) },
    };
  }
  if (!matched) {
    return { matched: false, nextPending: pending, allDone: false, allOk: false, errorMessage: '' };
  }
  const updateDone = !nextPending.update || nextPending.update.done;
  const connectDone = !nextPending.connect || nextPending.connect.done;
  const allDone = updateDone && connectDone;
  if (!allDone) {
    return { matched: true, nextPending, allDone: false, allOk: false, errorMessage: '' };
  }
  const updateOk = !nextPending.update || Boolean(nextPending.update.ok);
  const connectOk = !nextPending.connect || Boolean(nextPending.connect.ok);
  const allOk = updateOk && connectOk;
  if (allOk) {
    return { matched: true, nextPending, allDone: true, allOk: true, errorMessage: '' };
  }
  if (nextPending.update?.ok && nextPending.connect && !nextPending.connect.ok) {
    return {
      matched: true,
      nextPending,
      allDone: true,
      allOk: false,
      errorMessage: `Name/room saved, but Tuya Local IR profile update failed: ${nextPending.connect.error || 'unknown error'}. Your IR selection was kept; retry Save to apply it.`,
    };
  }
  if (nextPending.connect?.ok && nextPending.update && !nextPending.update.ok) {
    return {
      matched: true,
      nextPending,
      allDone: true,
      allOk: false,
      errorMessage: `IR profile saved, but name/room update failed: ${nextPending.update.error || 'unknown error'}. Retry Save to update name/room.`,
    };
  }
  const errors = [nextPending.update?.error, nextPending.connect?.error].filter(Boolean);
  return {
    matched: true,
    nextPending,
    allDone: true,
    allOk: false,
    errorMessage: errors.join(' ') || 'Server rejected the edit. Your draft was kept.',
  };
}

export interface ConnectTuyaLocalEditPayload {
  coreId?: string;
  deviceId: string;
  ip?: string;
  version: TuyaLocalVersion;
  name?: string;
  roomId?: string;
  category?: DeviceCategory;
  dpIndex?: number;
  dpCode?: string;
  irProfile?: string;
}

export function submitDeviceEdit(params: {
  device: Device;
  editName: string;
  editRoomId: string;
  editIrProfile: string;
  prevSeq: number;
  onEditDevice?: (deviceId: string, name?: string, roomId?: string) => string | undefined;
  onConnectTuyaLocal?: (payload: ConnectTuyaLocalEditPayload) => string | undefined;
}): { closeImmediately?: boolean; error?: string; pending?: EditPendingState } {
  const { device, editName, editRoomId, editIrProfile, prevSeq, onEditDevice, onConnectTuyaLocal } = params;
  const trimmedName = editName.trim();
  if (trimmedName.length < 2) {
    return { error: 'Device name min 2 characters.' };
  }
  const metadataChanged = trimmedName !== device.name || editRoomId !== device.roomId;
  const irProfileChanged =
    device.tuyaMode === 'local' && editIrProfile !== (device.tuyaIrProfile ?? '');
  if (!metadataChanged && !irProfileChanged) {
    return { closeImmediately: true };
  }
  if (irProfileChanged) {
    const availability = getTuyaLocalIrEditAvailability(device);
    if (!availability.canConfigureIrProfile || editIrProfile !== TUYA_IR_PROFILE_WIFI_SYSTEM) {
      return { error: availability.unavailableReason || 'Unsupported IR profile change.' };
    }
  }
  const updateTrace = metadataChanged
    ? onEditDevice?.(device.id, trimmedName, editRoomId)
    : undefined;
  if (metadataChanged && !updateTrace) {
    return { error: 'Unable to submit edit (connection unavailable). Your draft was kept.' };
  }
  const connectTrace = irProfileChanged
    ? onConnectTuyaLocal?.({
        coreId: device.coreId,
        deviceId: device.tuyaDeviceId!,
        ip: device.tuyaLocalIp,
        version: device.tuyaLocalVersion ?? '3.3',
        name: trimmedName,
        roomId: editRoomId,
        category: device.category,
        ...(device.tuyaLocalDpIndex !== undefined ? { dpIndex: device.tuyaLocalDpIndex } : {}),
        ...(device.tuyaDpCode ? { dpCode: device.tuyaDpCode } : {}),
        irProfile: editIrProfile,
      })
    : undefined;
  if (irProfileChanged && !connectTrace) {
    const connectError = 'IR profile update could not be sent (connection unavailable).';
    return {
      error: updateTrace
        ? `Name/room update submitted, but ${connectError}`
        : 'Unable to submit IR profile update (connection unavailable). Your draft was kept.',
      ...(updateTrace
        ? {
            pending: {
              prevSeq,
              timeoutMs: 8_000,
              update: { traceparent: updateTrace, done: false },
              connect: { traceparent: '', done: true, ok: false, error: connectError },
            },
          }
        : {}),
    };
  }
  return {
    pending: {
      prevSeq,
      timeoutMs: irProfileChanged ? 30_000 : 8_000,
      ...(updateTrace ? { update: { traceparent: updateTrace, done: false } } : {}),
      ...(connectTrace ? { connect: { traceparent: connectTrace, done: false } } : {}),
    },
  };
}

