import { validationError } from '../../domain/errors.ts';
import type { AppState } from '@ruangkit/contracts';

export function setWorkspaceThermostat(state: AppState, data: Record<string, unknown>): AppState {
  const deltaOrValue = Number(data.deltaOrValue);
  const isAbsolute = Boolean(data.isAbsolute);
  if (!Number.isFinite(deltaOrValue)) throw validationError('Numeric temperature required.', { targetTemp: 'Numeric temperature required.' });
  const targetTemp = Math.min(30, Math.max(16, isAbsolute ? deltaOrValue : state.thermostat.targetTemp + deltaOrValue));
  return { ...state, thermostat: { ...state.thermostat, targetTemp } };
}

export function toggleWorkspaceThermostat(state: AppState): AppState {
  return { ...state, thermostat: { ...state.thermostat, isOn: !state.thermostat.isOn } };
}

export function setWorkspaceSecurityMode(state: AppState, mode: AppState['securityMode'], activityLog: AppState['activityLogs'][number]): AppState {
  if (mode !== 'Armed Away' && mode !== 'Armed Home' && mode !== 'Disarmed') {
    throw validationError('Invalid security mode.', { mode: 'Invalid security mode.' });
  }
  return { ...state, securityMode: mode, activityLogs: [activityLog, ...state.activityLogs] };
}

export function addWorkspaceMember(state: AppState, data: Record<string, unknown>): AppState {
  const name = String(data.name ?? '').trim();
  if (!name) throw validationError('Member name required.', { name: 'Member name required.' });
  const activeCore = state.cores.find((core) => core.id === state.activeCoreId);
  return { ...state, members: [...state.members, {
    id: `mem-${crypto.randomUUID()}`,
    name,
    email: String(data.email || `${name.toLowerCase().replace(/\s+/g, '.')}@ruangkit.io`),
    role: data.role === 'Administrator' || data.role === 'Guest' ? data.role : 'Member',
    avatarVariant: (data.avatarVariant as AppState['members'][number]['avatarVariant']) || 'nadia',
    locationLabel: activeCore?.name || state.homes[0]?.name || 'Home',
    atHome: true,
    mapX: 46,
    mapY: 74,
  }] };
}

export function deleteWorkspaceMember(state: AppState, memberId: string): AppState {
  return { ...state, members: state.members.filter((member) => member.id !== memberId) };
}
