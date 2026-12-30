import type { AppState, CoreNode } from '@ruangkit/contracts';

export function selectUnreadNotificationCount(state: AppState | null): number {
  if (!state) return 0;
  return state.notifications.filter((notification) => !notification.read).length;
}

export function selectActiveCore(
  state: AppState,
  preferredCoreId?: string
): CoreNode | undefined {
  return (
    state.cores.find((core) => core.id === (preferredCoreId || state.activeCoreId)) ??
    state.cores[0]
  );
}
