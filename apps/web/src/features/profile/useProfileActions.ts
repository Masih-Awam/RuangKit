import { useCallback } from 'react';
import type { AppState, HouseholdMember, WsClientAction } from '@ruangkit/contracts';

export function useProfileActions(
  send: (action: WsClientAction, data?: Record<string, unknown>) => void
) {
  return {
    addMember: useCallback(
      (member: Omit<HouseholdMember, 'id' | 'mapX' | 'mapY'>) => send('member:add', member),
      [send]
    ),
    removeMember: useCallback((memberId: string) => send('member:delete', { memberId }), [send]),
    updateProfile: useCallback(
      (patch: Partial<AppState['profile']>) => send('profile:update', patch),
      [send]
    ),
    markAllNotificationsRead: useCallback(() => send('notifications:read-all'), [send]),
  };
}
