import {
  authoritativeCapabilities,
  deviceSupportsLevel,
  deviceSupportsPower,
  type AppState,
  type AutomationAction,
  type AutomationRule,
  type AutomationSchedule,
  type Device,
  type Microcontroller,
  type SceneAction,
  type TuyaMappedCapability,
  type VirtualPin,
} from '@ruangkit/contracts';
import { validationError } from './errors.ts';

export const MAX_AUTOMATION_ACTIONS = 16;
export const MAX_SCENE_ACTIONS = 32;
export const MAX_AUTOMATION_RULES = 500;
export const MAX_WORKSPACE_SCENES = 200;

export type ScalarValue = boolean | number | string;
export type AutomationValueType = 'boolean' | 'number' | 'enum' | 'string';
export type AutomationFunctionRoute = 'core' | 'zigbee' | 'mqtt' | 'mcu-pin';

/** A verified readable property or MCU pin usable as a rule trigger source. */
export interface AutomationSource {
  id: string;
  targetType: 'device' | 'virtualPin';
  targetId: string;
  targetLabel: string;
  secondaryLabel: string;
  roomId: string;
  property: string;
  propertyLabel: string;
  valueType: 'boolean' | 'number' | 'string';
  /** Exact observed field backing this endpoint/capability; undefined means unknown, never aggregated. */
  observedKey?: string;
  /** Verified native on/off labels from Core mapping, used only to normalize observed values. */
  onValue?: string;
  offValue?: string;
  unit?: string;
  endpoint?: string;
  coreId?: string;
}

/** A verified writable function (exact capability + endpoint / MCU pin). */
export interface AutomationFunction {
  id: string;
  targetType: 'device' | 'virtualPin';
  targetId: string;
  targetLabel: string;
  secondaryLabel: string;
  roomId: string;
  capabilityId: string;
  functionLabel: string;
  endpoint?: string;
  valueType: AutomationValueType;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  enumValues?: ScalarValue[];
  access: 'property' | 'action';
  route?: AutomationFunctionRoute;
  unsupportedReason?: string;
}

export function isScalarValue(value: unknown): value is ScalarValue {
  return typeof value === 'boolean' || typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value));
}

function humanizeKey(key: string): string {
  return key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function isWritableCapability(cap: TuyaMappedCapability): boolean {
  return (cap.access === 'read_write' || cap.access === 'write_only') &&
    (cap.kind === undefined || cap.kind === 'property' || cap.kind === 'action');
}

function isReadableCapability(cap: TuyaMappedCapability): boolean {
  return (cap.access === 'read_write' || cap.access === 'read_only') &&
    (cap.kind === undefined || cap.kind === 'property');
}

function isPowerCapability(cap: TuyaMappedCapability): boolean {
  return cap.valueType === 'boolean' &&
    (cap.id === 'power' || /^power_\d+$/.test(cap.id) || cap.deviceClass === 'switch');
}

function numericCapabilities(cap: TuyaMappedCapability): boolean {
  return cap.valueType === 'number' || cap.valueType === 'integer';
}

function endpointLabel(cap: TuyaMappedCapability): string {
  if (!cap.endpoint) return '';
  return /^\d+$/.test(cap.endpoint) ? `Gang ${Number(cap.endpoint) + 1}` : `Gang ${humanizeKey(cap.endpoint)}`;
}

function functionLabel(cap: TuyaMappedCapability, _device: Device): string {
  if (cap.displayName) return cap.displayName;
  const ep = endpointLabel(cap);
  const name = isPowerCapability(cap)
    ? 'Power'
    : cap.id === 'brightness' || cap.id === 'level'
      ? 'Brightness'
      : humanizeKey(cap.id);
  return ep ? `${ep} · ${name}` : name;
}

function secondaryDeviceLabel(device: Device): string {
  return device.coreId || device.protocol || 'Device';
}

function observedMetricKey(metrics: Device['metrics'], key: string | undefined): string | undefined {
  if (!key || !metrics || typeof metrics !== 'object') return undefined;
  const value = metrics[key];
  return typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string'
    ? key : undefined;
}

/**
 * Resolves the exact observed backing field for a readable capability. Multi-endpoint
 * capabilities never fall back to the aggregate `device.isOn`/`level` unless the Core
 * catalog/observation explicitly maps their endpoint state.
 */
function observedKeyForCap(device: Device, cap: TuyaMappedCapability, readable: TuyaMappedCapability[]): string | undefined {
  const metrics = device.metrics;
  const mapped = typeof cap.mapping?.property === 'string' ? cap.mapping.property.trim() : '';
  const mappedObserved = observedMetricKey(metrics, mapped || cap.id);
  if (mappedObserved) return mappedObserved;
  if (isPowerCapability(cap)) {
    const powerCount = readable.filter(isPowerCapability).length;
    return powerCount === 1 ? 'isOn' : undefined;
  }
  if (cap.id === 'brightness' || cap.id === 'level') {
    const levelCount = readable.filter((c) => c.id === 'brightness' || c.id === 'level').length;
    return levelCount === 1 ? 'level' : undefined;
  }
  return undefined;
}

/** Lists only verified readable catalog capabilities and MCU pins; no raw metric shortcuts. */
export function listAutomationSources(state: AppState): AutomationSource[] {
  const sources: AutomationSource[] = [];
  for (const device of state.devices) {
    const caps = authoritativeCapabilities(device);
    if (caps && caps.length > 0) {
      const readable = caps.filter(isReadableCapability);
      for (const cap of readable) {
        const observedKey = observedKeyForCap(device, cap, readable);
        // Hide endpoints whose observed state is not projected; never fabricate an aggregate value.
        if (!observedKey) continue;
        const valueType = cap.valueType === 'boolean'
          ? 'boolean'
          : numericCapabilities(cap) ? 'number' : 'string';
        sources.push({
          id: `device:${device.id}:${cap.id}:${cap.endpoint ?? ''}`,
          targetType: 'device', targetId: device.id, targetLabel: device.name,
          secondaryLabel: secondaryDeviceLabel(device), roomId: device.roomId,
          property: cap.id, propertyLabel: functionLabel(cap, device), valueType,
          observedKey,
          ...(typeof cap.mapping?.onValue === 'string' ? { onValue: cap.mapping.onValue } : {}),
          ...(typeof cap.mapping?.offValue === 'string' ? { offValue: cap.mapping.offValue } : {}),
          ...(cap.unit ? { unit: cap.unit } : {}),
          ...(cap.endpoint ? { endpoint: cap.endpoint } : {}),
          coreId: device.coreId,
        });
      }
    } else if (deviceSupportsPower(device) || deviceSupportsLevel(device)) {
      if (deviceSupportsPower(device)) {
        sources.push({
          id: `device:${device.id}:power`,
          targetType: 'device', targetId: device.id, targetLabel: device.name,
          secondaryLabel: secondaryDeviceLabel(device), roomId: device.roomId,
          property: 'power', propertyLabel: 'Power state', valueType: 'boolean',
          observedKey: 'isOn', coreId: device.coreId,
        });
      }
      if (deviceSupportsLevel(device)) {
        sources.push({
          id: `device:${device.id}:level`,
          targetType: 'device', targetId: device.id, targetLabel: device.name,
          secondaryLabel: secondaryDeviceLabel(device), roomId: device.roomId,
          property: 'level', propertyLabel: 'Level', valueType: 'number', unit: '%',
          observedKey: 'level', coreId: device.coreId,
        });
      }
    }
  }
  for (const mcu of state.microcontrollers) {
    for (const pin of mcu.pins) {
      if (pin.direction === 'output') continue;
      if (typeof pin.value !== 'boolean' && typeof pin.value !== 'number' && typeof pin.value !== 'string') continue;
      sources.push({
        id: `virtualPin:${mcu.id}:${pin.pin}`,
        targetType: 'virtualPin', targetId: mcu.id, targetLabel: mcu.name,
        secondaryLabel: pin.label || pin.pin, roomId: mcu.roomId,
        property: pin.pin, propertyLabel: pin.label || pin.pin,
        valueType: typeof pin.value === 'boolean' ? 'boolean' : typeof pin.value === 'number' ? 'number' : 'string',
        ...(pin.unit ? { unit: pin.unit } : {}),
        coreId: mcu.coreId,
      });
    }
  }
  return sources;
}

function isIrCapability(cap: TuyaMappedCapability): boolean {
  return cap.id.startsWith('ir_') || Boolean(cap.mapping?.irCodeId);
}

/** Detects Zigbee endpoints whose verified native property is not uniquely addressable. */
function ambiguousZigbeeProperties(caps: readonly TuyaMappedCapability[]): Set<string> {
  const counts = new Map<string, number>();
  for (const cap of caps) {
    if (!isWritableCapability(cap) || isIrCapability(cap)) continue;
    const property = typeof cap.mapping?.property === 'string' ? cap.mapping.property.trim() : '';
    if (property) counts.set(property, (counts.get(property) ?? 0) + 1);
  }
  const ambiguous = new Set<string>();
  for (const cap of caps) {
    const property = typeof cap.mapping?.property === 'string' ? cap.mapping.property.trim() : '';
    if (property && (counts.get(property) ?? 0) > 1) ambiguous.add(`${cap.id}:${cap.endpoint ?? ''}`);
  }
  return ambiguous;
}

/** Lists verified writable functions only; unsupported/structured/string capabilities are hidden. */
export function listAutomationFunctions(state: AppState): AutomationFunction[] {
  const functions: AutomationFunction[] = [];
  for (const device of state.devices) {
    const caps = authoritativeCapabilities(device);
    if (caps && caps.length > 0) {
      const ambiguous = ambiguousZigbeeProperties(caps);
      for (const cap of caps) {
        if (!isWritableCapability(cap) || isIrCapability(cap)) continue;
        if (cap.kind === 'action' || (Array.isArray(cap.fields) && cap.fields.length > 0)) continue;
        const valueType: AutomationValueType = Array.isArray(cap.enum) && cap.enum.length > 0
          ? 'enum'
          : cap.valueType === 'boolean' ? 'boolean'
            : numericCapabilities(cap) ? 'number' : 'string';
        if (valueType === 'string') continue;
        const fn: AutomationFunction = {
          id: `device:${device.id}:${cap.id}:${cap.endpoint ?? ''}`,
          targetType: 'device', targetId: device.id, targetLabel: device.name,
          secondaryLabel: secondaryDeviceLabel(device), roomId: device.roomId,
          capabilityId: cap.id, functionLabel: functionLabel(cap, device),
          ...(cap.endpoint ? { endpoint: cap.endpoint } : {}),
          valueType, access: cap.kind === 'action' ? 'action' : 'property',
          ...(cap.unit ? { unit: cap.unit } : {}),
          ...(typeof cap.min === 'number' ? { min: cap.min } : {}),
          ...(typeof cap.max === 'number' ? { max: cap.max } : {}),
          ...(typeof cap.step === 'number' ? { step: cap.step } : {}),
          ...(Array.isArray(cap.enum) && cap.enum.length > 0 ? { enumValues: cap.enum } : {}),
        };
        const route = resolveFunctionRoute(device, cap, ambiguous.has(`${cap.id}:${cap.endpoint ?? ''}`));
        if (route) fn.route = route;
        else fn.unsupportedReason = cap.kind === 'action'
          ? 'This action has no verified device command route.'
          : 'This function is not supported by the current device binding.';
        functions.push(fn);
      }
    } else {
      if (deviceSupportsPower(device)) {
        functions.push({
          id: `device:${device.id}:power`,
          targetType: 'device', targetId: device.id, targetLabel: device.name,
          secondaryLabel: secondaryDeviceLabel(device), roomId: device.roomId,
          capabilityId: 'power', functionLabel: 'Power', valueType: 'boolean',
          access: 'property', route: 'mqtt',
        });
      }
      if (deviceSupportsLevel(device)) {
        functions.push({
          id: `device:${device.id}:level`,
          targetType: 'device', targetId: device.id, targetLabel: device.name,
          secondaryLabel: secondaryDeviceLabel(device), roomId: device.roomId,
          capabilityId: 'level', functionLabel: 'Level', valueType: 'number',
          access: 'property', unit: '%', min: 0, max: 100, route: 'mqtt',
        });
      }
    }
  }
  for (const mcu of state.microcontrollers) {
    if (!mcu.commandTopic && !mcu.pins.some((pin) => pin.commandTopic)) continue;
    for (const pin of mcu.pins) {
      if (pin.direction === 'input') continue;
      if (!pin.commandTopic && !mcu.commandTopic) continue;
      const valueType: AutomationValueType = pin.dataType === 'boolean'
        ? 'boolean' : pin.dataType === 'integer' || pin.dataType === 'float' ? 'number'
          : 'string';
      if (valueType === 'string') continue;
      functions.push({
        id: `virtualPin:${mcu.id}:${pin.pin}`,
        targetType: 'virtualPin', targetId: mcu.id, targetLabel: mcu.name,
        secondaryLabel: pin.label || pin.pin, roomId: mcu.roomId,
        capabilityId: pin.pin, functionLabel: pin.label || pin.pin,
        valueType, access: 'property',
        ...(pin.unit ? { unit: pin.unit } : {}),
        ...(typeof pin.min === 'number' ? { min: pin.min } : {}),
        ...(typeof pin.max === 'number' ? { max: pin.max } : {}),
        route: 'mcu-pin',
      });
    }
  }
  return functions;
}

function resolveFunctionRoute(
  device: Device,
  cap: TuyaMappedCapability,
  nativePropertyAmbiguous = false
): AutomationFunctionRoute | undefined {
  if (device.tuyaCanonicalDeviceId && device.coreId === device.tuyaCanonicalCoreId &&
      (device.tuyaMode === 'local' || device.tuyaMode === 'cloud')) {
    return 'core';
  }
  if (device.protocol === 'zigbee2mqtt' && device.ieeeAddress &&
      !nativePropertyAmbiguous &&
      typeof cap.mapping?.property === 'string' && cap.mapping.property.trim()) {
    return 'zigbee';
  }
  if (device.protocol === 'mqtt' && device.commandTopic &&
      (device.commandMapping?.power || device.commandKey || device.commandMapping?.level)) {
    if (cap.id === 'power' && (device.commandMapping?.power || device.commandKey)) return 'mqtt';
    if ((cap.id === 'level' || cap.id === 'brightness') && device.commandMapping?.level) return 'mqtt';
  }
  return undefined;
}

export function findAutomationFunction(
  state: AppState,
  targetType: 'device' | 'virtualPin',
  targetId: string,
  capabilityId: string,
  endpoint?: string
): AutomationFunction | undefined {
  return listAutomationFunctions(state).find((fn) =>
    fn.targetType === targetType && fn.targetId === targetId &&
    fn.capabilityId === capabilityId && (fn.endpoint ?? '') === (endpoint ?? '')
  );
}

export function findAutomationSource(
  state: AppState,
  targetType: 'device' | 'virtualPin',
  targetId: string,
  property: string,
  endpoint?: string
): AutomationSource | undefined {
  const matches = listAutomationSources(state).filter((src) =>
    src.targetType === targetType && src.targetId === targetId &&
    (src.property === property || src.id === property) &&
    (endpoint === undefined || (src.endpoint ?? '') === endpoint)
  );
  // Never silently pick the first endpoint of an ambiguous source.
  return matches.length === 1 ? matches[0] : undefined;
}

/** Normalizes a verified boolean capability's observed native value (Core convert_from_device semantics). */
function normalizeObservedBoolean(
  value: unknown,
  onValue = 'ON',
  offValue = 'OFF'
): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 0 ? false : true;
  if (typeof value !== 'string') return undefined;
  if (value === 'true' || value === '1' || value === onValue) return true;
  if (value === 'false' || value === '0' || value === offValue) return false;
  return undefined;
}

/** Reads only fresh observed state; offline devices/pins and unknown endpoints yield undefined. */
export function observeAutomationSource(state: AppState, source: AutomationSource): ScalarValue | undefined {
  if (source.targetType === 'virtualPin') {
    const mcu: Microcontroller | undefined = state.microcontrollers.find((m) => m.id === source.targetId);
    if (!mcu || mcu.online === false) return undefined;
    const pin: VirtualPin | undefined = mcu.pins.find((p) => p.pin === source.property);
    const value = pin?.value;
    return typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string'
      ? value : undefined;
  }
  const device: Device | undefined = state.devices.find((d) => d.id === source.targetId);
  if (!device || device.online === false || !source.observedKey) return undefined;
  if (source.observedKey === 'isOn') return device.isOn;
  if (source.observedKey === 'level') return device.level;
  const value = device.metrics?.[source.observedKey];
  if (source.valueType === 'boolean') {
    return normalizeObservedBoolean(value, source.onValue, source.offValue);
  }
  if (source.valueType === 'number' && typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : undefined;
  }
  return typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string'
    ? value : undefined;
}

export function validateFunctionValue(fn: AutomationFunction, value: unknown): ScalarValue {
  if (fn.route === undefined) {
    throw validationError(fn.unsupportedReason || 'Unsupported function.', { value: 'Unsupported function.' });
  }
  if (fn.valueType === 'boolean') {
    if (typeof value !== 'boolean') {
      throw validationError(`${fn.functionLabel} expects On or Off.`, { value: 'Choose On or Off.' });
    }
    return value;
  }
  if (fn.valueType === 'enum') {
    if (!isScalarValue(value) || !fn.enumValues?.some((entry) => entry === value)) {
      throw validationError(`Unsupported value for ${fn.functionLabel}.`, { value: 'Choose a supported option.' });
    }
    return value;
  }
  if (fn.valueType === 'number') {
    const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
      throw validationError(`${fn.functionLabel} needs a finite number.`, { value: 'Enter a finite number.' });
    }
    if (typeof fn.min === 'number' && numeric < fn.min) {
      throw validationError(`Value below ${fn.min} is not supported by ${fn.functionLabel}.`, { value: `Minimum is ${fn.min}.` });
    }
    if (typeof fn.max === 'number' && numeric > fn.max) {
      throw validationError(`Value above ${fn.max} is not supported by ${fn.functionLabel}.`, { value: `Maximum is ${fn.max}.` });
    }
    if (typeof fn.step === 'number' && fn.step > 0) {
      const steps = (numeric - (fn.min ?? 0)) / fn.step;
      if (Math.abs(steps - Math.round(steps)) > 1e-6) {
        throw validationError(`Value does not match the ${fn.step} step.`, { value: `Step is ${fn.step}.` });
      }
    }
    return numeric;
  }
  throw validationError('This text value type is not supported for automation.', { value: 'Unsupported value type.' });
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit' });
    return true;
  } catch {
    return false;
  }
}

export function validateSchedule(raw: unknown): AutomationSchedule {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const time = String(input.time ?? '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw validationError('Enter a valid local time (HH:mm).', { schedule: 'Use HH:mm.' });
  }
  const days = Array.isArray(input.days)
    ? Array.from(new Set(input.days.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))).sort((a, b) => a - b)
    : [];
  if (days.length === 0) {
    throw validationError('Select at least one day.', { schedule: 'Choose one or more days.' });
  }
  const timeZone = String(input.timeZone ?? '').trim();
  if (!isValidTimeZone(timeZone)) {
    throw validationError('Select a valid IANA timezone.', { schedule: 'Use a valid IANA timezone.' });
  }
  return { time, days, timeZone };
}

export function validateTrigger(state: AppState, raw: unknown): AutomationRule['trigger'] {
  const trigger = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const type = trigger.type;
  if (type === 'schedule') {
    const schedule = validateSchedule(trigger.schedule);
    return {
      type: 'schedule', sourceId: '', sourceLabel: schedule.time,
      operator: undefined, threshold: '', schedule,
    };
  }
  if (type !== 'device' && type !== 'virtualPin') {
    throw validationError('Choose when something changes or at a specific time.', { trigger: 'Unsupported trigger.' });
  }
  const sourceId = String(trigger.sourceId ?? '').trim();
  if (!sourceId) throw validationError('Choose a source.', { trigger: 'Choose a source.' });
  const property = String(trigger.property ?? (type === 'virtualPin' ? trigger.pin ?? '' : '')).trim();
  if (!property) throw validationError('Choose a property.', { trigger: 'Choose a readable property.' });
  const source = findAutomationSource(state, type, sourceId, property,
    typeof trigger.endpoint === 'string' ? trigger.endpoint : undefined);
  if (!source) {
    throw validationError('The selected source or property is no longer available.', { trigger: 'Select a valid source.' });
  }
  const operator = trigger.operator;
  const threshold = trigger.threshold;
  if (source.valueType === 'number') {
    if (operator !== '>' && operator !== '<' && operator !== '==') {
      throw validationError('Choose a numeric condition.', { trigger: 'Choose rises above, falls below, or equals.' });
    }
    const numeric = typeof threshold === 'string' && threshold.trim() !== '' ? Number(threshold) : threshold;
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
      throw validationError('Enter a finite threshold.', { trigger: 'Threshold must be a finite number.' });
    }
    return {
      type, sourceId, sourceLabel: source.targetLabel, property: source.property,
      ...(source.endpoint ? { endpoint: source.endpoint } : {}),
      ...(type === 'virtualPin' ? { pin: source.property } : {}),
      operator, threshold: numeric,
    };
  }
  if (source.valueType === 'boolean') {
    if (operator !== 'is' && operator !== 'is_not') {
      throw validationError('Choose a state condition.', { trigger: 'Choose becomes or is not.' });
    }
    if (typeof threshold !== 'boolean') {
      throw validationError('Choose a true or false state.', { trigger: 'State must be true or false.' });
    }
    return {
      type, sourceId, sourceLabel: source.targetLabel, property: source.property,
      ...(source.endpoint ? { endpoint: source.endpoint } : {}),
      ...(type === 'virtualPin' ? { pin: source.property } : {}),
      operator, threshold,
    };
  }
  if (operator !== '==' && operator !== 'is_not') {
    throw validationError('Choose a text condition.', { trigger: 'Choose becomes or is not.' });
  }
  if (typeof threshold !== 'string' || !threshold.trim()) {
    throw validationError('Enter a text value.', { trigger: 'Value is required.' });
  }
  return {
    type, sourceId, sourceLabel: source.targetLabel, property: source.property,
    ...(source.endpoint ? { endpoint: source.endpoint } : {}),
    ...(type === 'virtualPin' ? { pin: source.property } : {}),
    operator, threshold: threshold.trim(),
  };
}

export function validateAutomationAction(state: AppState, raw: unknown): AutomationAction {
  const action = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const type = action.type;
  const targetId = String(action.targetId ?? '').trim();
  if (!targetId) throw validationError('Choose an action target.', { action: 'Choose a target.' });
  const endpoint = typeof action.endpoint === 'string' && action.endpoint.trim() ? action.endpoint.trim() : undefined;
  if (type === 'scene') {
    if (!state.scenes.some((scene) => scene.id === targetId)) {
      throw validationError('The selected scene no longer exists.', { action: 'Select a valid scene.' });
    }
    return {
      type: 'scene', targetId,
      targetLabel: state.scenes.find((scene) => scene.id === targetId)!.name,
      value: true,
    };
  }
  if (type === 'ir') {
    const device = state.devices.find((d) => d.id === targetId);
    if (!device || !isIrBlasterDevice(device)) {
      throw validationError('The selected IR blaster is no longer available.', { action: 'Select a valid IR blaster.' });
    }
    const remoteId = String(action.remoteId ?? '').trim();
    const codeId = String(action.codeId ?? '').trim();
    if (!/^irr_[A-Za-z0-9_-]{4,64}$/.test(remoteId) || !/^irc_[A-Za-z0-9_-]{4,64}$/.test(codeId)) {
      throw validationError('Choose a saved IR remote and command.', { action: 'Select a saved IR command.' });
    }
    return {
      type: 'ir', targetId, targetLabel: device.name, remoteId, codeId,
      remoteLabel: typeof action.remoteLabel === 'string' ? action.remoteLabel.slice(0, 64) : undefined,
      codeLabel: typeof action.codeLabel === 'string' ? action.codeLabel.slice(0, 64) : undefined,
      value: 'press',
    };
  }
  if (type !== 'device' && type !== 'virtualPin') {
    throw validationError('Choose a supported action.', { action: 'Unsupported action.' });
  }
  const capabilityId = String(action.capabilityId ?? '').trim();
  if (!capabilityId) throw validationError('Choose a supported function.', { action: 'Choose a function.' });
  const fn = findAutomationFunction(state, type, targetId, capabilityId, endpoint);
  if (!fn) {
    throw validationError('The selected function or endpoint is no longer available.', { action: 'Select a valid function.' });
  }
  const value = validateFunctionValue(fn, action.value);
  return {
    type, targetId, targetLabel: fn.targetLabel, capabilityId,
    ...(fn.endpoint ? { endpoint: fn.endpoint } : {}),
    ...(type === 'virtualPin' ? { pin: fn.capabilityId } : {}),
    value,
  };
}

export function isIrBlasterDevice(device: Device): boolean {
  return device.protocol === 'tuya_local' && device.tuyaMode === 'local' &&
    (device.tuyaSource ?? device.tuyaMode) === 'local' &&
    device.tuyaIrCapable === true &&
    device.tuyaIrProfile === 'wifi_system_dp201_202_v1' &&
    Boolean(device.tuyaDeviceId && device.tuyaCanonicalDeviceId && device.coreId);
}

export function validateSceneAction(state: AppState, raw: unknown): SceneAction {
  const action = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (action.targetType === 'ir') {
    const validated = validateAutomationAction(state, {
      ...action, type: 'ir', targetId: action.targetId,
    });
    return {
      targetType: 'ir', targetId: validated.targetId,
      remoteId: validated.remoteId, codeId: validated.codeId, value: 'press',
    };
  }
  const targetType = action.targetType === 'virtualPin' ? 'virtualPin' : 'device';
  const capabilityId = String(action.capabilityId ??
    (action.virtualPin ?? (targetType === 'virtualPin' ? '' : (typeof action.value === 'boolean' ? 'power' : '')))).trim();
  const endpoint = typeof action.endpoint === 'string' && action.endpoint.trim() ? action.endpoint.trim() : undefined;
  const validated = validateAutomationAction(state, {
    ...action, type: targetType, capabilityId, endpoint,
  });
  return {
    targetType,
    targetId: validated.targetId,
    ...(targetType === 'virtualPin' ? { virtualPin: validated.pin ?? capabilityId } : {}),
    ...(validated.capabilityId ? { capabilityId: validated.capabilityId } : {}),
    ...(validated.endpoint ? { endpoint: validated.endpoint } : {}),
    value: validated.value,
  };
}

export function describeDefinitionIssue(state: AppState, rule: AutomationRule): string | undefined {
  try {
    if (!rule || typeof rule !== 'object' || !rule.trigger || typeof rule.trigger.type !== 'string') {
      return 'This saved rule is malformed. Edit it to choose a valid trigger and action.';
    }
    validateTrigger(state, rule.trigger);
    const actions = normalizeRuleActions(rule);
    if (actions.length === 0) return 'This rule has no actions.';
    for (const action of actions) validateAutomationAction(state, action);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : 'This rule is no longer valid.';
  }
}

export function normalizeRuleActions(rule: AutomationRule): AutomationAction[] {
  if (!rule || typeof rule !== 'object') return [];
  if (Array.isArray(rule.actions) && rule.actions.length > 0) return rule.actions;
  return rule.action ? [rule.action] : [];
}
