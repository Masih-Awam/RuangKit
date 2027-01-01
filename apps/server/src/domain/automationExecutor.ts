import type {
  AppState,
  AutomationAction,
  CoreCommandSubmission,
  Device,
  SceneAction,
  TuyaMappedCapability,
} from '@ruangkit/contracts';
import { authoritativeCapabilities } from '@ruangkit/contracts';
import type { IRuangKitCoreClient } from './ports.ts';
import { AppError } from './errors.ts';
import {
  findAutomationFunction,
  isIrBlasterDevice,
  isScalarValue,
  MAX_SCENE_ACTIONS,
  type AutomationFunction,
  type ScalarValue,
  validateAutomationAction,
} from './automationCatalog.ts';
import {
  publishPowerCommand,
  requireCommandCore,
  resolveLevelCommand,
  resolvePowerCommand,
} from './deviceCommandValidation.ts';
import { applyTuyaCommandSubmission, type TuyaControlOutcome } from './tuyaCanonicalControl.ts';

export interface ActionOutcome {
  state: AppState;
  submitted: number;
  skipped: number;
  failed: number;
  unknown: number;
  details: string[];
}

export interface IrCodeVerification {
  remoteLabel?: string;
  codeLabel?: string;
}

export interface AutomationExecutionContext {
  getOwnedCoreClient(userId: string, coreId?: string): IRuangKitCoreClient | undefined;
  requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient;
  /** Explicit local Core library lookup on save and before execution; never a vendor call. */
  verifyIrSavedCode(
    core: IRuangKitCoreClient,
    device: Device,
    remoteId: string,
    codeId: string,
    traceparent: string
  ): Promise<IrCodeVerification>;
  runScene(
    state: AppState,
    userId: string,
    sceneId: string,
    traceparent: string,
    depth: number
  ): Promise<ActionOutcome>;
}

function emptyOutcome(state: AppState): ActionOutcome {
  return { state, submitted: 0, skipped: 0, failed: 0, unknown: 0, details: [] };
}

function toAutomationAction(action: AutomationAction | SceneAction): AutomationAction {
  if ('type' in action) return action;
  if (action.targetType === 'ir') {
    return {
      type: 'ir', targetId: action.targetId, targetLabel: action.targetId,
      remoteId: action.remoteId, codeId: action.codeId, value: 'press',
    };
  }
  return {
    type: action.targetType, targetId: action.targetId, targetLabel: action.targetId,
    ...(action.targetType === 'virtualPin' ? { pin: action.virtualPin } : {}),
    ...(action.capabilityId ? { capabilityId: action.capabilityId } :
      action.targetType === 'device' && typeof action.value === 'boolean' ? { capabilityId: 'power' } : {}),
    ...(action.endpoint ? { endpoint: action.endpoint } : {}),
    value: action.value,
  };
}

function exactCapability(device: Device, fn: AutomationFunction): TuyaMappedCapability | undefined {
  return (authoritativeCapabilities(device) ?? []).find((cap) =>
    cap.id === fn.capabilityId && (cap.endpoint ?? '') === (fn.endpoint ?? '')
  );
}

function interpretSubmission(
  submission: CoreCommandSubmission | null | undefined,
  label: string,
  outcome: ActionOutcome
): void {
  const status = submission?.status;
  if (status === 'failed') {
    outcome.failed += 1;
    outcome.details.push(`${label}: failed`);
  } else if (status === 'timeout' || status === 'unknown' || !status) {
    // Timeout or malformed receipt is an ambiguous submission, never a confirmed failure or retry.
    outcome.unknown += 1;
    outcome.details.push(`${label}: ${status ?? 'unknown'}`);
  } else {
    outcome.submitted += 1;
  }
}

function classifyTransportError(error: unknown): 'failed' | 'unknown' {
  if (error instanceof AppError) {
    // Definite 4xx rejections (unsupported/forbidden/busy) are failures; timeouts/5xx are ambiguous.
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
      return 'failed';
    }
  }
  return 'unknown';
}

async function executeIrAction(
  state: AppState,
  userId: string,
  action: AutomationAction,
  traceparent: string,
  context: AutomationExecutionContext,
  outcome: ActionOutcome
): Promise<AppState> {
  const device = state.devices.find((d) => d.id === action.targetId);
  if (!device || !isIrBlasterDevice(device)) {
    outcome.skipped += 1;
    outcome.details.push('IR blaster unavailable');
    return state;
  }
  const core = context.getOwnedCoreClient(userId, device.coreId);
  if (!core) {
    outcome.failed += 1;
    outcome.details.push(`${device.name}: Core unavailable`);
    return state;
  }
  let verified: IrCodeVerification;
  try {
    verified = await context.verifyIrSavedCode(core, device, action.remoteId!, action.codeId!, traceparent);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) {
      outcome.skipped += 1;
      outcome.details.push('Saved IR command removed');
    } else {
      outcome.failed += 1;
      outcome.details.push(`${device.name}: IR library check failed`);
    }
    return state;
  }
  const label = [verified.remoteLabel || action.remoteLabel, verified.codeLabel || action.codeLabel]
    .filter(Boolean).join(' · ') || 'Saved IR command';
  const requestId = `ir_${crypto.randomUUID().replace(/-/g, '')}`;
  try {
    const response = await core.tuyaIrRequest<{ status?: string }>(
      'POST', `/api/v1/tuya/local/ir/codes/${encodeURIComponent(action.codeId!)}/send`,
      { value: 'press', requestId }, traceparent
    );
    const status = response.data?.status;
    if (status === 'failed') {
      outcome.failed += 1;
      outcome.details.push(`${label}: failed`);
    } else if (status === 'timeout' || status === 'unknown') {
      outcome.unknown += 1;
      outcome.details.push(`${label}: ${status}`);
    } else if (status) {
      outcome.submitted += 1;
    } else {
      outcome.unknown += 1;
      outcome.details.push(`${label}: unknown`);
    }
  } catch (error) {
    if (error instanceof AppError && error.status === 404) {
      outcome.skipped += 1;
      outcome.details.push(`${label}: saved command removed`);
    } else if (classifyTransportError(error) === 'unknown') {
      outcome.unknown += 1;
      outcome.details.push(`${label}: IR send outcome unknown`);
    } else {
      outcome.failed += 1;
      outcome.details.push(`${label}: IR send rejected`);
    }
  }
  // IR is unidirectional: never infer or mutate appliance power/temperature.
  return state;
}

/** Mirrors Core convert_to_device for Zigbee binary/numeric mappings; no invented on/off strings. */
function nativeZigbeeValue(cap: TuyaMappedCapability, value: ScalarValue): unknown {
  if (typeof value === 'boolean') {
    if (typeof cap.mapping?.onValue === 'string') {
      const off = typeof cap.mapping?.offValue === 'string' ? cap.mapping.offValue : 'OFF';
      return value ? cap.mapping.onValue : off;
    }
    return value;
  }
  if (typeof value === 'number' && cap.mapping?.conversion === 'percent' &&
      typeof cap.mapping.deviceMin === 'number' && typeof cap.mapping.deviceMax === 'number' &&
      Number.isFinite(cap.mapping.deviceMin) && Number.isFinite(cap.mapping.deviceMax) &&
      cap.mapping.deviceMax > cap.mapping.deviceMin) {
    return Math.round(cap.mapping.deviceMin + (value / 100) * (cap.mapping.deviceMax - cap.mapping.deviceMin));
  }
  return value;
}

async function executeDeviceFunction(
  state: AppState,
  userId: string,
  action: AutomationAction,
  fn: AutomationFunction,
  traceparent: string,
  context: AutomationExecutionContext,
  outcome: ActionOutcome
): Promise<AppState> {
  const device = state.devices.find((d) => d.id === action.targetId);
  if (!device || fn.route === undefined) {
    outcome.skipped += 1;
    outcome.details.push(`${fn.targetLabel}: unsupported function`);
    return state;
  }
  let core: IRuangKitCoreClient;
  try {
    core = context.requireCoreClient(userId, device.coreId || state.activeCoreId);
    requireCommandCore(device, core);
  } catch {
    outcome.failed += 1;
    outcome.details.push(`${device.name}: Core unavailable`);
    return state;
  }
  const label = `${device.name} · ${fn.functionLabel}`;
  const value = action.value;
  try {
    if (fn.route === 'core' && device.tuyaCanonicalDeviceId) {
      const command = await core.sendDeviceCommand(
        device.tuyaCanonicalDeviceId, fn.capabilityId, value, traceparent, fn.endpoint
      );
      const tuyaOutcome: TuyaControlOutcome | null = command ? { command, capability: fn.capabilityId } : null;
      const next = applyTuyaCommandSubmission(
        state, device.id,
        fn.valueType === 'boolean' ? 'switch' : 'level',
        value, tuyaOutcome
      );
      interpretSubmission(command, label, outcome);
      return next;
    }
    if (fn.route === 'zigbee' && device.ieeeAddress) {
      const cap = exactCapability(device, fn);
      const property = typeof cap?.mapping?.property === 'string' ? cap.mapping.property.trim() : '';
      if (!property) {
        outcome.skipped += 1;
        outcome.details.push(`${label}: no verified native property`);
        return state;
      }
      // Core Z2M dispatch uses bare IEEE + verified native mapping.property (e.g. state_l1),
      // never an invented /endpoint path.
      await core.sendZigbeeCommand(device.ieeeAddress, { [property]: nativeZigbeeValue(cap!, value) }, traceparent);
      outcome.submitted += 1;
      return state;
    }
    if (fn.route === 'mqtt') {
      if (fn.capabilityId === 'power' && typeof value === 'boolean') {
        const command = resolvePowerCommand(device);
        if (command.kind === 'tuya') {
          const submission = await core.sendDeviceCommand(
            device.tuyaCanonicalDeviceId!, command.capability.id, value, traceparent, command.capability.endpoint
          );
          interpretSubmission(submission, label, outcome);
          return applyTuyaCommandSubmission(state, device.id, 'switch', value,
            submission ? { command: submission, capability: command.capability.id } : null);
        }
        await publishPowerCommand(core, command, value, traceparent);
        outcome.submitted += 1;
        return state;
      }
      if ((fn.capabilityId === 'level' || fn.capabilityId === 'brightness') && typeof value === 'number') {
        const command = resolveLevelCommand(device, value);
        if (command.kind === 'tuya') {
          const submission = await core.sendDeviceCommand(
            device.tuyaCanonicalDeviceId!, command.capability.id, command.value, traceparent, command.capability.endpoint
          );
          interpretSubmission(submission, label, outcome);
          return applyTuyaCommandSubmission(state, device.id, 'level', value,
            submission ? { command: submission, capability: command.capability.id } : null);
        }
        if (command.kind === 'zigbee') await core.sendZigbeeCommand(command.target, command.payload, traceparent);
        else await core.publishMqtt(command.topic, command.payload, traceparent);
        outcome.submitted += 1;
        return state;
      }
    }
    outcome.skipped += 1;
    outcome.details.push(`${label}: command route unavailable`);
    return state;
  } catch (error) {
    if (classifyTransportError(error) === 'unknown') outcome.unknown += 1;
    else outcome.failed += 1;
    outcome.details.push(`${label}: ${error instanceof Error ? error.message : 'command failed'}`);
    return state;
  }
}

/** Shared, ordered, bounded action executor for rules and scenes. Never mutates observed state. */
export async function executeActionList(
  initialState: AppState,
  userId: string,
  rawActions: readonly (AutomationAction | SceneAction)[],
  traceparent: string,
  context: AutomationExecutionContext,
  depth = 0
): Promise<ActionOutcome> {
  const outcome = emptyOutcome(initialState);
  if (depth >= 2) {
    outcome.skipped += rawActions.length;
    outcome.details.push('Recursive scene invocation blocked');
    return outcome;
  }
  // Runtime ceiling matches the validated scene action limit (rules are bounded to 16 at save).
  const actions = rawActions.slice(0, MAX_SCENE_ACTIONS);
  outcome.skipped += Math.max(0, rawActions.length - actions.length);
  let state = initialState;
  for (const raw of actions) {
    let action: AutomationAction;
    try {
      action = validateAutomationAction(state, toAutomationAction(raw));
    } catch (error) {
      outcome.skipped += 1;
      outcome.details.push(error instanceof Error ? error.message : 'Invalid action');
      continue;
    }
    if (action.type === 'scene') {
      if (depth >= 1) {
        outcome.skipped += 1;
        outcome.details.push('Recursive scene invocation blocked');
        continue;
      }
      const nested = await context.runScene(state, userId, action.targetId, traceparent, depth + 1);
      state = nested.state;
      outcome.submitted += nested.submitted;
      outcome.skipped += nested.skipped;
      outcome.failed += nested.failed;
      outcome.unknown += nested.unknown;
      outcome.details.push(...nested.details);
      continue;
    }
    if (action.type === 'ir') {
      state = await executeIrAction(state, userId, action, traceparent, context, outcome);
      continue;
    }
    const fn = findAutomationFunction(
      state, action.type, action.targetId, action.capabilityId!, action.endpoint
    );
    if (!fn) {
      outcome.skipped += 1;
      outcome.details.push(`${action.targetLabel}: function no longer available`);
      continue;
    }
    if (action.type === 'virtualPin') {
      const mcu = state.microcontrollers.find((m) => m.id === action.targetId);
      const pin = mcu?.pins.find((p) => p.pin === (action.pin ?? action.capabilityId));
      const topic = pin?.commandTopic || mcu?.commandTopic;
      if (!mcu || !pin || !topic || !isScalarValue(action.value)) {
        outcome.skipped += 1;
        outcome.details.push(`${action.targetLabel}: pin command path unavailable`);
        continue;
      }
      let core: IRuangKitCoreClient;
      try {
        core = context.requireCoreClient(userId, mcu.coreId || state.activeCoreId);
      } catch {
        outcome.failed += 1;
        outcome.details.push(`${mcu.name}: Core unavailable`);
        continue;
      }
      try {
        await core.publishMqtt(topic, { [pin.commandKey || pin.pin]: action.value }, traceparent);
        outcome.submitted += 1;
      } catch (error) {
        if (classifyTransportError(error) === 'unknown') outcome.unknown += 1;
        else outcome.failed += 1;
        outcome.details.push(`${mcu.name} · ${pin.pin}: ${error instanceof Error ? error.message : 'command failed'}`);
      }
      continue;
    }
    state = await executeDeviceFunction(state, userId, action, fn, traceparent, context, outcome);
  }
  return { ...outcome, state };
}
