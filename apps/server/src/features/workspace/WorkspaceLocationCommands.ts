import { validationError } from '../../domain/errors.ts';
import type { AppState } from '@ruangkit/contracts';

export function selectWorkspaceHome(state: AppState, homeId: string): AppState {
  return state.homes.some((home) => home.id === homeId) ? { ...state, activeHomeId: homeId } : state;
}

export function addWorkspaceRoom(state: AppState, data: Record<string, unknown>): AppState {
  const name = String(data.name ?? '').trim();
  if (!name) throw validationError('Room name required.', { name: 'Room name required.' });
  return {
    ...state,
    rooms: [...state.rooms, {
      id: `room-${crypto.randomUUID()}`,
      homeId: state.activeHomeId,
      name,
      floor: typeof data.floor === 'string' ? data.floor : 'F1',
      targetTemp: 24,
      icon: 'bed',
      mapX: 50,
      mapY: 50,
    }],
  };
}

export function deleteWorkspaceRoom(state: AppState, roomId: string): AppState {
  if (!state.rooms.some((room) => room.id === roomId)) return state;
  const rooms = state.rooms.filter((room) => room.id !== roomId);
  const fallback = rooms[0]?.id ?? '';
  return {
    ...state,
    rooms,
    devices: state.devices.map((device) => device.roomId === roomId ? { ...device, roomId: fallback } : device),
    microcontrollers: state.microcontrollers.map((mcu) => mcu.roomId === roomId ? { ...mcu, roomId: fallback } : mcu),
    deviceGroups: state.deviceGroups.map((group) => group.roomId === roomId ? { ...group, roomId: 'all' } : group),
    widgets: state.widgets.map((widget) => widget.roomId === roomId ? { ...widget, roomId: 'all' } : widget),
  };
}
