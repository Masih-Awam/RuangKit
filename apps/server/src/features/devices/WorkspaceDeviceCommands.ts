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
  const deviceIds = Array.isArray(data.deviceIds) ? data.deviceIds as string[] : [];
  if (!name) throw validationError('Group name required.', { name: 'Group name required.' });
  return {
    ...state,
    deviceGroups: [...state.deviceGroups, {
      id: `grp-${crypto.randomUUID()}`,
      name,
      roomId: String(data.roomId ?? 'all'),
      deviceIds,
      icon: 'cpu',
    }],
  };
}

export function deleteWorkspaceDeviceGroup(state: AppState, groupId: string): AppState {
  return { ...state, deviceGroups: state.deviceGroups.filter((group) => group.id !== groupId) };
}
