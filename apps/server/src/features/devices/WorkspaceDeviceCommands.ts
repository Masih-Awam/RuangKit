import { validationError } from '../../domain/errors.ts';
import type { AppState } from '@ruangkit/contracts';

export function toggleWorkspaceDeviceFavorite(state: AppState, deviceId: string): AppState {
  return { ...state, devices: state.devices.map((device) => device.id === deviceId ? { ...device, isFavorite: !device.isFavorite } : device) };
}

export function removeWorkspaceDevice(state: AppState, deviceId: string): AppState {
  return {
    ...state,
    devices: state.devices.filter((device) => device.id !== deviceId),
    deviceGroups: state.deviceGroups.map((group) => ({ ...group, deviceIds: group.deviceIds.filter((id) => id !== deviceId) })),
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
  const knownIds = new Set(state.devices.map((device) => device.id));
  const deviceIds: string[] = [];
  const seen = new Set<string>();
  for (const id of requestedIds) {
    if (!knownIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    deviceIds.push(id);
  }
  if (requestedIds.length > 0 && deviceIds.length === 0) {
    throw validationError('No valid group members.', { deviceIds: 'Select valid devices.' });
  }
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
