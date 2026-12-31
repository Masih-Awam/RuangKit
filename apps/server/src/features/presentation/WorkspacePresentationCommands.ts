import { validationError, AppError } from '../../domain/errors.ts';
import { nowIso } from '@ruangkit/contracts';
import type { AppState, Scene, SceneAction } from '@ruangkit/contracts';
import {
  MAX_SCENE_ACTIONS,
  MAX_WORKSPACE_SCENES,
  normalizeRuleActions,
  validateSceneAction,
} from '../../domain/automationCatalog.ts';
import {
  executeActionList,
  type ActionOutcome,
  type AutomationExecutionContext,
} from '../../domain/automationExecutor.ts';
import { applyCommandFeedback } from '../../domain/commandFeedback.ts';

const VALID_ACCENTS = new Set(['blue', 'amber', 'emerald', 'coral', 'purple']);
const VALID_ICONS = new Set(['sun', 'film', 'briefcase', 'shield', 'moon']);

function sceneName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 80) {
    throw validationError('Scene name required (max 80 characters).', { name: 'Scene name required.' });
  }
  return name;
}

function validateSceneActions(state: AppState, raw: unknown): SceneAction[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw validationError('Add at least one action to this scene.', { actions: 'Choose an action.' });
  }
  if (raw.length > MAX_SCENE_ACTIONS) {
    throw validationError(`At most ${MAX_SCENE_ACTIONS} actions are allowed.`, { actions: `Use ${MAX_SCENE_ACTIONS} or fewer actions.` });
  }
  return raw.map((action) => validateSceneAction(state, action));
}

export function addWorkspaceScene(state: AppState, data: Record<string, unknown>): AppState {
  if (state.scenes.length >= MAX_WORKSPACE_SCENES) {
    throw validationError(`Scene limit reached (${MAX_WORKSPACE_SCENES}).`, {
      scenes: 'Remove a scene before adding another.',
    });
  }
  const accent = typeof data.accent === 'string' && VALID_ACCENTS.has(data.accent)
    ? data.accent as Scene['accent'] : 'blue';
  const icon = typeof data.icon === 'string' && VALID_ICONS.has(data.icon)
    ? data.icon as Scene['icon'] : 'sun';
  return {
    ...state,
    scenes: [...state.scenes, {
      id: `scene-${crypto.randomUUID()}`,
      name: sceneName(data.name),
      accent, icon,
      actions: validateSceneActions(state, data.actions),
    }],
  };
}

export function updateWorkspaceScene(state: AppState, data: Record<string, unknown>): AppState {
  const sceneId = typeof data.sceneId === 'string' ? data.sceneId.trim() : String(data.id ?? '').trim();
  const existing = state.scenes.find((scene) => scene.id === sceneId);
  if (!existing) throw new AppError(404, 'Not Found', 'Scene not found.', 'scene-not-found');
  const accent = typeof data.accent === 'string' && VALID_ACCENTS.has(data.accent)
    ? data.accent as Scene['accent'] : existing.accent;
  const icon = typeof data.icon === 'string' && VALID_ICONS.has(data.icon)
    ? data.icon as Scene['icon'] : existing.icon;
  const updated: Scene = {
    ...existing,
    name: data.name === undefined ? existing.name : sceneName(data.name),
    accent,
    icon,
    actions: data.actions === undefined ? existing.actions : validateSceneActions(state, data.actions),
    disabledReason: undefined,
  };
  return { ...state, scenes: state.scenes.map((scene) => scene.id === sceneId ? updated : scene) };
}

export function deleteWorkspaceScene(state: AppState, sceneId: string): AppState {
  if (!state.scenes.some((scene) => scene.id === sceneId)) {
    throw new AppError(404, 'Not Found', 'Scene not found.', 'scene-not-found');
  }
  return {
    ...state,
    scenes: state.scenes.filter((scene) => scene.id !== sceneId),
    automations: state.automations.map((rule) =>
      normalizeRuleActions(rule).some((action) => action.type === 'scene' && action.targetId === sceneId)
        ? {
            ...rule, enabled: false,
            disabledReason: 'The scene used by this rule was removed. Edit the rule to choose another scene.',
          }
        : rule
    ),
  };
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

export async function runWorkspaceSceneWithOutcome(
  state: AppState,
  userId: string,
  sceneId: string,
  traceparent: string,
  context: AutomationExecutionContext,
  depth = 0
): Promise<{ state: AppState; outcome: ActionOutcome }> {
  const scene = state.scenes.find((item) => item.id === sceneId);
  if (!scene) throw new AppError(404, 'Not Found', 'Scene not found.', 'scene-not-found');
  const outcome = await executeActionList(state, userId, scene.actions, traceparent, context, depth);
  let next = applyCommandFeedback(outcome.state, {
    action: 'scene:run',
    submitted: outcome.submitted,
    skipped: outcome.skipped,
    failed: outcome.failed,
    unknown: outcome.unknown,
    traceparent,
    details: outcome.details,
  }, scene.name);
  if (outcome.submitted > 0) {
    next = {
      ...next,
      scenes: next.scenes.map((item) => item.id === sceneId ? { ...item, lastTriggered: nowIso() } : item),
    };
  }
  return { state: next, outcome };
}

export async function runWorkspaceScene(
  state: AppState,
  userId: string,
  sceneId: string,
  traceparent: string,
  context: AutomationExecutionContext,
  depth = 0
): Promise<AppState> {
  return (await runWorkspaceSceneWithOutcome(state, userId, sceneId, traceparent, context, depth)).state;
}
