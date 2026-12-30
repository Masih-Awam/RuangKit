import { useCallback } from 'react';
import type { Room, WsClientAction } from '@ruangkit/contracts';

export type SendWorkspaceCommand = (action: WsClientAction, data?: Record<string, unknown>) => void;

export function useWorkspaceActions(send: SendWorkspaceCommand) {
  return {
    setActiveHome: useCallback((homeId: string) => send('home:select', { homeId }), [send]),
    addRoom: useCallback(
      (room: Omit<Room, 'id' | 'homeId' | 'mapX' | 'mapY'>) => send('room:add', room),
      [send]
    ),
    deleteRoom: useCallback((roomId: string) => send('room:delete', { roomId }), [send]),
    resetWorkspace: useCallback(() => send('workspace:reset'), [send]),
  };
}
