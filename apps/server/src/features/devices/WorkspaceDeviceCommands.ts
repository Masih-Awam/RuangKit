import { AppError, validationError } from '../../domain/errors.ts';
import { deviceRemovalKey, findMatchingRemovedKey } from '@ruangkit/contracts';
import type { AppState, Device } from '@ruangkit/contracts';
import { captureRemovedBinding } from '../../domain/tombstones.ts';
import { normalizeRuleActions } from '../../domain/automationCatalog.ts';

export function toggleWorkspaceDeviceFavorite(state: AppState, deviceId: string): AppState {
  return { ...state, devices: state.devices.map((device) => device.id === deviceId ? { ...device, isFavorite: !device.isFavorite } : device) };
}

/** Deterministically disables stale automation/scene references while preserving unrelated refs and history. */
export function pruneDeviceReferences(state: AppState, deviceId: string): AppState {
  return {
    ...state,
    deviceGroups: state.deviceGroups.map((group) => ({
      ...group,
      deviceIds: group.deviceIds.filter((id) => id !== deviceId),
    })),
    automations: state.automations.map((rule) =>
      rule.trigger?.sourceId === deviceId ||
      normalizeRuleActions(rule).some((action) => action.targetId === deviceId)
        ? { ...rule, enabled: false, disabledReason: 'A device used by this rule was removed.' }
        : rule
    ),
    scenes: state.scenes.map((scene) => ({
      ...scene,
      actions: scene.actions.filter((action) => action.targetId !== deviceId),
    })),
    // Widgets reference MCU pins, not device IDs; drop only MCU references that no
    // longer have any owner (temporary offline devices keep their dashboard layout).
    widgets: state.widgets.filter((widget) =>
      !widget.mcuId ||
      state.microcontrollers.some((mcu) => mcu.id === widget.mcuId) ||
      state.devices.some((d) => d.id !== deviceId && d.mcuId === widget.mcuId)
    ),
  };
}

export function removeWorkspaceDevice(state: AppState, deviceId: string): AppState {
  const target = state.devices.find((d) => d.id === deviceId);
  const removedKey = target ? deviceRemovalKey(target as Device) : '';
  const existingTombstone = removedKey ? findMatchingRemovedKey(state.removedDeviceKeys, removedKey) : undefined;
  const pruned = pruneDeviceReferences(state, deviceId);
  return {
    ...pruned,
    devices: pruned.devices.filter((device) => device.id !== deviceId),
    removedDeviceKeys: removedKey
      ? Array.from(new Set([...(state.removedDeviceKeys || []), removedKey]))
      : state.removedDeviceKeys,
    ...(removedKey && target ? {
      removedDeviceBindings: {
        ...(state.removedDeviceBindings || {}),
        [existingTombstone || removedKey]: captureRemovedBinding(target, removedKey),
      },
    } : {}),
  };
}

export function addWorkspaceDeviceGroup(state: AppState, data: Record<string, unknown>): AppState {
  const name = String(data.name ?? '').trim();
  if (!name) throw validationError('Group name required.', { name: 'Group name required.' });
  const roomId = String(data.roomId ?? 'all').trim() || 'all';
  if (roomId !== 'all' && !state.rooms.some((room) => room.id === roomId)) {
    throw validationError('Invalid room.', { roomId: 'Select a valid room.' });
  }
  const requestedIds = Array.isArray(data.deviceIds) ? data.deviceIds.map((id) => String(id)) : [];
  const deviceById = new Map(state.devices.map((device) => [device.id, device]));
  const seen = new Set<string>();
  for (const id of requestedIds) {
    const device = deviceById.get(id);
    if (!device) {
      throw validationError('Invalid group member.', { deviceIds: 'Select valid devices.' });
    }
    if (seen.has(id)) {
      throw validationError('Duplicate group member.', { deviceIds: 'Remove duplicate devices.' });
    }
    if (roomId !== 'all' && device.roomId !== roomId) {
      throw validationError('Group member outside selected room.', { deviceIds: 'Select devices in the selected room.' });
    }
    seen.add(id);
  }
  const deviceIds = [...requestedIds];
  return {
    ...state,
    deviceGroups: [...state.deviceGroups, {
      id: `grp-${crypto.randomUUID()}`,
      name,
      roomId,
      deviceIds,
      icon: 'cpu',
    }],
  };
}

export function deleteWorkspaceDeviceGroup(state: AppState, groupId: string): AppState {
  return { ...state, deviceGroups: state.deviceGroups.filter((group) => group.id !== groupId) };
}

export function updateWorkspaceDevice(state: AppState, data: Record<string, unknown>): AppState {
  const deviceId = String(data.deviceId ?? '').trim();
  if (!deviceId) throw validationError('Device ID required.', { deviceId: 'Device ID required.' });
  const device = state.devices.find((item) => item.id === deviceId);
  if (!device) throw new AppError(404, 'Not Found', 'Device not found.', 'device-not-found');
  const name = typeof data.name === 'string' ? data.name.trim() : device.name;
  if (name.length < 2) throw validationError('Device name min 2 characters.', { name: 'Device name min 2 characters.' });
  const roomId = typeof data.roomId === 'string' ? data.roomId.trim() : device.roomId;
  if (roomId && roomId !== 'all' && !state.rooms.some((room) => room.id === roomId)) {
    throw validationError('Invalid room.', { roomId: 'Select a valid room.' });
  }
  const nextRoomId = roomId || device.roomId;
  if (nextRoomId !== device.roomId) {
    for (const group of state.deviceGroups) {
      if (!group.deviceIds.includes(deviceId)) continue;
      if (group.roomId !== 'all' && group.roomId !== nextRoomId) {
        throw validationError('Room change would invalidate group scope.', { roomId: 'Remove the device from the room-scoped group first or update the group.' });
      }
    }
  }
  return {
    ...state,
    devices: state.devices.map((item) =>
      item.id === deviceId ? { ...item, name, roomId: nextRoomId } : item
    ),
  };
}
