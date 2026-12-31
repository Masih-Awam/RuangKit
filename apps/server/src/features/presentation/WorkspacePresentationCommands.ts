import { validationError } from '../../domain/errors.ts';
import { AppError } from '../../domain/errors.ts';
import { nowIso } from '@ruangkit/contracts';
import type { IRuangKitCoreClient } from '../../domain/ports.ts';
import type { AppState } from '@ruangkit/contracts';
import { applyTuyaCommandSubmission, type TuyaControlOutcome } from '../../domain/tuyaCanonicalControl.ts';
import {
  publishPowerCommand,
  requireCommandCore,
  resolvePowerCommand,
} from '../../domain/deviceCommandValidation.ts';
import { applyCommandFeedback } from '../../domain/commandFeedback.ts';

export function addWorkspaceScene(state: AppState, data: Record<string, unknown>): AppState {
  const name = String(data.name ?? '').trim();
  if (!name) throw validationError('Scene name required.', { name: 'Scene name required.' });
  const validAccents = new Set(['blue', 'amber', 'emerald', 'coral', 'purple']);
  const validIcons = new Set(['sun', 'film', 'briefcase', 'shield', 'moon']);
  const accent = typeof data.accent === 'string' && validAccents.has(data.accent)
    ? data.accent as AppState['scenes'][number]['accent'] : 'blue';
  const icon = typeof data.icon === 'string' && validIcons.has(data.icon)
    ? data.icon as AppState['scenes'][number]['icon'] : 'sun';
  const rawActions = Array.isArray(data.actions) ? data.actions : [];
  const actions = rawActions
    .filter((action): action is Record<string, unknown> => Boolean(action && typeof action === 'object' && typeof (action as Record<string, unknown>).targetId === 'string'))
    .map((action) => ({
      targetType: (action.targetType === 'virtualPin' ? 'virtualPin' : 'device') as 'device' | 'virtualPin',
      targetId: String(action.targetId),
      ...(typeof action.virtualPin === 'string' ? { virtualPin: action.virtualPin } : {}),
      value: typeof action.value === 'boolean' || typeof action.value === 'number' || typeof action.value === 'string' ? action.value : false,
    }));
  return { ...state, scenes: [...state.scenes, { id: `scene-${crypto.randomUUID()}`, name, accent, icon, actions }] };
}

export function deleteWorkspaceScene(state: AppState, sceneId: string): AppState {
  return { ...state, scenes: state.scenes.filter((scene) => scene.id !== sceneId) };
}

export function addWorkspaceWidget(state: AppState, data: Record<string, unknown>): AppState {
  const title = String(data.title ?? '').trim();
  if (!title) throw validationError('Widget title required.', { title: 'Widget title required.' });
  return { ...state, widgets: [...state.widgets, {
    id: `wgt-${crypto.randomUUID()}`,
    title,
    type: (data.type as AppState['widgets'][number]['type']) || 'value',
    mcuId: String(data.mcuId ?? ''),
    virtualPin: String(data.virtualPin ?? ''),
    roomId: String(data.roomId ?? 'all'),
    accent: (data.accent as AppState['widgets'][number]['accent']) || 'blue',
    unit: typeof data.unit === 'string' ? data.unit : undefined,
    min: typeof data.min === 'number' ? data.min : undefined,
    max: typeof data.max === 'number' ? data.max : undefined,
  }] };
}

export function updateWorkspaceWidget(state: AppState, data: Record<string, unknown>): AppState {
  const widgetId = String(data.widgetId ?? '').trim();
  const existing = state.widgets.find((widget) => widget.id === widgetId);
  if (!existing) throw new AppError(404, 'Not Found', 'Widget not found.', 'widget-not-found');
  const title = data.title !== undefined ? String(data.title).trim() : existing.title;
  if (!title) throw validationError('Widget title required.', { title: 'Widget title required.' });
  const validAccents = new Set(['blue', 'amber', 'emerald', 'coral', 'purple']);
  const accent =
    typeof data.accent === 'string' && validAccents.has(data.accent)
      ? (data.accent as AppState['widgets'][number]['accent'])
      : existing.accent;
  const min =
    data.min === null
      ? undefined
      : typeof data.min === 'number' && Number.isFinite(data.min)
        ? data.min
        : existing.min;
  const max =
    data.max === null
      ? undefined
      : typeof data.max === 'number' && Number.isFinite(data.max)
        ? data.max
        : existing.max;
  if (min !== undefined && max !== undefined && max <= min) {
    throw validationError('Maximum value must be greater than minimum.', {
      max: 'Maximum value must be greater than minimum.',
    });
  }
  const unit =
    data.unit === null
      ? undefined
      : typeof data.unit === 'string'
        ? data.unit.trim() || undefined
        : existing.unit;
  const roomId = typeof data.roomId === 'string' && data.roomId.trim() ? data.roomId.trim() : existing.roomId;
  return {
    ...state,
    widgets: state.widgets.map((widget) =>
      widget.id === widgetId ? { ...widget, title, accent, unit, min, max, roomId } : widget
    ),
  };
}

export function deleteWorkspaceWidget(state: AppState, widgetId: string): AppState {
  return { ...state, widgets: state.widgets.filter((widget) => widget.id !== widgetId) };
}

export async function runWorkspaceScene(
  state: AppState,
  userId: string,
  sceneId: string,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  dispatchDeviceSwitch: (core: IRuangKitCoreClient, device: AppState['devices'][number], nextOn: boolean, traceparent: string) => Promise<TuyaControlOutcome | null>,
  applyDevicePower: (state: AppState, device: AppState['devices'][number], isOn: boolean, source: string, traceparent: string) => AppState,
): Promise<AppState> {
  const scene = state.scenes.find((item) => item.id === sceneId);
  if (!scene) throw new AppError(404, 'Not Found', 'Scene not found.', 'scene-not-found');
  let submitted = 0;
  let skipped = 0;
  let failed = 0;
  const details: string[] = [];
  for (const action of scene.actions) {
    if (action.targetType !== 'device') continue;
    const device = state.devices.find((item) => item.id === action.targetId);
    if (!device || typeof action.value !== 'boolean') {
      skipped += 1;
      details.push('stale target');
      continue;
    }
    let command;
    try {
      command = resolvePowerCommand(device);
    } catch {
      skipped += 1;
      details.push(`${device.name}: unsupported`);
      continue;
    }
    let core;
    try {
      core = requireCoreClient(userId, device.coreId || state.activeCoreId);
      requireCommandCore(device, core);
    } catch {
      failed += 1;
      details.push(`${device.name}: core unavailable`);
      continue;
    }
    try {
      if (command.kind === 'tuya') {
        const outcome = await dispatchDeviceSwitch(core, device, action.value, traceparent);
        state = applyTuyaCommandSubmission(state, device.id, 'switch', action.value, outcome);
      } else {
        await publishPowerCommand(core, command, action.value, traceparent);
        state = applyDevicePower(state, device, action.value, 'Scene', traceparent);
      }
      submitted += 1;
    } catch {
      failed += 1;
      details.push(`${device.name}: command failed`);
    }
  }
  state = applyCommandFeedback(state, {
    action: 'scene:run', submitted, skipped, failed, traceparent, details,
  }, scene.name);
  return { ...state, scenes: state.scenes.map((item) => item.id === sceneId ? { ...item, lastTriggered: nowIso() } : item) };
}
