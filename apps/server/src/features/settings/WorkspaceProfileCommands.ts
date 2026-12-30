import { validationError } from '../../domain/errors.ts';
import type { AppState } from '@ruangkit/contracts';

export function updateWorkspaceProfile(
  state: AppState,
  patch: Partial<AppState['profile']>,
  saveUser?: (profile: AppState['profile']) => void,
): AppState {
  if (typeof patch.name === 'string' && patch.name.trim().length < 2) {
    throw validationError('Name min 2 characters.', { name: 'Name min 2 characters.' });
  }
  if (typeof patch.email === 'string' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.email.trim())) {
    throw validationError('Valid email required.', { email: 'Valid email required.' });
  }
  const next = {
    ...state,
    profile: {
      ...state.profile,
      ...(typeof patch.name === 'string' && patch.name.trim() ? { name: patch.name.trim() } : {}),
      ...(typeof patch.email === 'string' && patch.email.trim() ? { email: patch.email.trim().toLowerCase() } : {}),
      ...(typeof patch.mqttBrokerHost === 'string' ? { mqttBrokerHost: patch.mqttBrokerHost } : {}),
      ...(typeof patch.twoFactorEnabled === 'boolean' ? { twoFactorEnabled: patch.twoFactorEnabled } : {}),
    },
  };
  saveUser?.(next.profile);
  return next;
}

export function markWorkspaceNotificationsRead(state: AppState): AppState {
  return { ...state, notifications: state.notifications.map((notification) => ({ ...notification, read: true })) };
}
