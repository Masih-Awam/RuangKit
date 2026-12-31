import {
  authoritativeCapabilities,
  deviceSupportsLevel,
  deviceSupportsPower,
  type AppState,
  type AutomationAction,
  type AutomationRule,
  type AutomationSchedule,
  type Device,
  type Scene,
  type SceneAction,
  type TuyaMappedCapability,
} from '@ruangkit/contracts';

export type Scalar = boolean | number | string;
export type ValueType = 'boolean' | 'number' | 'enum' | 'string';
export type FunctionKind = 'control' | 'scene' | 'ir';

export interface UiSource {
  id: string;
  targetType: 'device' | 'virtualPin';
  targetId: string;
  targetLabel: string;
  roomId: string;
  roomLabel: string;
  secondaryLabel: string;
  property: string;
  propertyLabel: string;
  valueType: 'boolean' | 'number' | 'string';
  unit?: string;
  endpoint?: string;
  coreId?: string;
  currentValue?: Scalar;
}

export interface UiFunction {
  id: string;
  targetType: 'device' | 'virtualPin';
  targetId: string;
  targetLabel: string;
  roomId: string;
  roomLabel: string;
  secondaryLabel: string;
  capabilityId: string;
  functionLabel: string;
  endpoint?: string;
  valueType: ValueType;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  enumValues?: Scalar[];
  access: 'property' | 'action';
}

export interface UiTarget {
  id: string;
  targetId: string;
  kind: 'device' | 'virtualPin' | 'ir';
  label: string;
  roomLabel: string;
  secondaryLabel: string;
  functions: UiFunction[];
}

export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function getRoomLabel(state: AppState, roomId: string): string {
  return state.rooms.find((r) => r.id === roomId)?.name ?? 'Unassigned';
}

function humanize(key: string): string {
  return key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function isPowerCap(cap: TuyaMappedCapability): boolean {
  return cap.valueType === 'boolean' &&
    (cap.id === 'power' || /^power_\d+$/.test(cap.id) || cap.deviceClass === 'switch');
}

function isNumericCap(cap: TuyaMappedCapability): boolean {
  return cap.valueType === 'number' || cap.valueType === 'integer';
}

function capLabel(cap: TuyaMappedCapability): string {
  if (cap.displayName) return cap.displayName;
  const ep = cap.endpoint
    ? (/^\d+$/.test(cap.endpoint) ? `Gang ${Number(cap.endpoint) + 1}` : `Gang ${humanize(cap.endpoint)}`)
    : '';
  const name = isPowerCap(cap) ? 'Power'
    : cap.id === 'brightness' || cap.id === 'level' ? 'Brightness' : humanize(cap.id);
  return ep ? `${ep} · ${name}` : name;
}

function isIrCap(cap: TuyaMappedCapability): boolean {
  return cap.id.startsWith('ir_') || Boolean(cap.mapping?.irCodeId);
}

function verifiedRoute(device: Device, cap: TuyaMappedCapability): boolean {
  if (device.tuyaCanonicalDeviceId && device.coreId === device.tuyaCanonicalCoreId &&
      (device.tuyaMode === 'local' || device.tuyaMode === 'cloud')) return true;
  if (device.protocol === 'zigbee2mqtt' && device.ieeeAddress &&
      typeof cap.mapping?.property === 'string' && cap.mapping.property.trim()) return true;
  if (device.protocol === 'mqtt' && device.commandTopic &&
      ((cap.id === 'power' && (device.commandMapping?.power || device.commandKey)) ||
        ((cap.id === 'level' || cap.id === 'brightness') && device.commandMapping?.level))) return true;
  return false;
}

/** Unified readable sources: Core catalog properties, observed metrics, and actual MCU pins. */
export function listUiSources(state: AppState): UiSource[] {
  const sources: UiSource[] = [];
  for (const device of state.devices) {
    const roomLabel = getRoomLabel(state, device.roomId);
    const caps = authoritativeCapabilities(device) ?? [];
    const seenProps = new Set<string>();
    for (const cap of caps) {
      if (cap.access !== 'read_write' && cap.access !== 'read_only') continue;
      if (cap.kind !== undefined && cap.kind !== 'property') continue;
      const property = isPowerCap(cap) ? 'power' : cap.id;
      const key = `${property}:${cap.endpoint ?? ''}`;
      if (seenProps.has(key)) continue;
      seenProps.add(key);
      const valueType = cap.valueType === 'boolean' ? 'boolean' : isNumericCap(cap) ? 'number' : 'string';
      sources.push({
        id: `device:${device.id}:${cap.id}:${cap.endpoint ?? ''}`,
        targetType: 'device', targetId: device.id, targetLabel: device.name,
        roomId: device.roomId, roomLabel, secondaryLabel: device.coreId || device.protocol,
        property, propertyLabel: capLabel(cap), valueType,
        ...(cap.unit ? { unit: cap.unit } : {}),
        ...(cap.endpoint ? { endpoint: cap.endpoint } : {}),
        coreId: device.coreId,
        currentValue: property === 'power' ? device.isOn
          : property === 'level' ? device.level
            : device.metrics?.[property],
      });
    }
    if (caps.length === 0) {
      if (deviceSupportsPower(device)) {
        sources.push({
          id: `device:${device.id}:power`, targetType: 'device', targetId: device.id,
          targetLabel: device.name, roomId: device.roomId, roomLabel,
          secondaryLabel: device.coreId || device.protocol,
          property: 'power', propertyLabel: 'Power state', valueType: 'boolean',
          coreId: device.coreId, currentValue: device.isOn,
        });
        seenProps.add('power:');
      }
      if (deviceSupportsLevel(device)) {
        sources.push({
          id: `device:${device.id}:level`, targetType: 'device', targetId: device.id,
          targetLabel: device.name, roomId: device.roomId, roomLabel,
          secondaryLabel: device.coreId || device.protocol,
          property: 'level', propertyLabel: 'Level', valueType: 'number', unit: '%',
          coreId: device.coreId, currentValue: device.level,
        });
        seenProps.add('level:');
      }
    }
    for (const [key, value] of Object.entries(device.metrics ?? {})) {
      if (typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string') continue;
      if (seenProps.has(`${key}:`)) continue;
      sources.push({
        id: `device:${device.id}:metric:${key}`,
        targetType: 'device', targetId: device.id, targetLabel: device.name,
        roomId: device.roomId, roomLabel, secondaryLabel: device.coreId || device.protocol,
        property: key, propertyLabel: humanize(key),
        valueType: typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string',
        coreId: device.coreId, currentValue: value,
      });
    }
  }
  for (const mcu of state.microcontrollers) {
    const roomLabel = getRoomLabel(state, mcu.roomId);
    for (const pin of mcu.pins) {
      if (pin.direction === 'output') continue;
      if (typeof pin.value !== 'boolean' && typeof pin.value !== 'number' && typeof pin.value !== 'string') continue;
      sources.push({
        id: `virtualPin:${mcu.id}:${pin.pin}`,
        targetType: 'virtualPin', targetId: mcu.id, targetLabel: mcu.name,
        roomId: mcu.roomId, roomLabel, secondaryLabel: pin.label || pin.pin,
        property: pin.pin, propertyLabel: pin.label || pin.pin,
        valueType: typeof pin.value === 'boolean' ? 'boolean' : typeof pin.value === 'number' ? 'number' : 'string',
        ...(pin.unit ? { unit: pin.unit } : {}),
        coreId: mcu.coreId, currentValue: pin.value,
      });
    }
  }
  return sources;
}

export function findUiSource(
  state: AppState,
  targetType: 'device' | 'virtualPin',
  targetId: string,
  property: string,
  endpoint?: string
): UiSource | undefined {
  return listUiSources(state).find((s) =>
    s.targetType === targetType && s.targetId === targetId &&
    (s.property === property || s.id === property) &&
    (endpoint === undefined || (s.endpoint ?? '') === endpoint)
  );
}

/** Verified writable functions only; read-only capabilities are never returned. */
export function listUiFunctions(state: AppState): UiFunction[] {
  const functions: UiFunction[] = [];
  for (const device of state.devices) {
    const roomLabel = getRoomLabel(state, device.roomId);
    const caps = authoritativeCapabilities(device) ?? [];
    for (const cap of caps) {
      if (cap.access !== 'read_write' && cap.access !== 'write_only') continue;
      if (cap.kind !== undefined && cap.kind !== 'property' && cap.kind !== 'action') continue;
      if (isIrCap(cap) || !verifiedRoute(device, cap)) continue;
      const valueType: ValueType = cap.valueType === 'boolean' ? 'boolean'
        : isNumericCap(cap) ? 'number'
          : Array.isArray(cap.enum) && cap.enum.length > 0 ? 'enum' : 'string';
      if (valueType === 'string') continue;
      functions.push({
        id: `device:${device.id}:${cap.id}:${cap.endpoint ?? ''}`,
        targetType: 'device', targetId: device.id, targetLabel: device.name,
        roomId: device.roomId, roomLabel, secondaryLabel: device.coreId || device.protocol,
        capabilityId: cap.id, functionLabel: capLabel(cap),
        ...(cap.endpoint ? { endpoint: cap.endpoint } : {}),
        valueType, access: cap.kind === 'action' ? 'action' : 'property',
        ...(cap.unit ? { unit: cap.unit } : {}),
        ...(typeof cap.min === 'number' ? { min: cap.min } : {}),
        ...(typeof cap.max === 'number' ? { max: cap.max } : {}),
        ...(typeof cap.step === 'number' ? { step: cap.step } : {}),
        ...(Array.isArray(cap.enum) && cap.enum.length > 0 ? { enumValues: cap.enum } : {}),
      });
    }
    if (caps.length === 0) {
      if (deviceSupportsPower(device)) {
        functions.push({
          id: `device:${device.id}:power`, targetType: 'device', targetId: device.id,
          targetLabel: device.name, roomId: device.roomId, roomLabel,
          secondaryLabel: device.coreId || device.protocol,
          capabilityId: 'power', functionLabel: 'Power', valueType: 'boolean', access: 'property',
        });
      }
      if (deviceSupportsLevel(device)) {
        functions.push({
          id: `device:${device.id}:level`, targetType: 'device', targetId: device.id,
          targetLabel: device.name, roomId: device.roomId, roomLabel,
          secondaryLabel: device.coreId || device.protocol,
          capabilityId: 'level', functionLabel: 'Level', valueType: 'number',
          access: 'property', unit: '%', min: 0, max: 100,
        });
      }
    }
  }
  for (const mcu of state.microcontrollers) {
    if (!mcu.commandTopic && !mcu.pins.some((p) => p.commandTopic)) continue;
    const roomLabel = getRoomLabel(state, mcu.roomId);
    for (const pin of mcu.pins) {
      if (pin.direction === 'input' || (!pin.commandTopic && !mcu.commandTopic)) continue;
      const valueType: ValueType = pin.dataType === 'boolean' ? 'boolean'
        : pin.dataType === 'integer' || pin.dataType === 'float' ? 'number' : 'string';
      if (valueType === 'string') continue;
      functions.push({
        id: `virtualPin:${mcu.id}:${pin.pin}`,
        targetType: 'virtualPin', targetId: mcu.id, targetLabel: mcu.name,
        roomId: mcu.roomId, roomLabel, secondaryLabel: pin.label || pin.pin,
        capabilityId: pin.pin, functionLabel: pin.label || pin.pin,
        valueType, access: 'property',
        ...(pin.unit ? { unit: pin.unit } : {}),
        ...(typeof pin.min === 'number' ? { min: pin.min } : {}),
        ...(typeof pin.max === 'number' ? { max: pin.max } : {}),
      });
    }
  }
  return functions;
}

export function findUiFunction(
  state: AppState,
  targetType: 'device' | 'virtualPin',
  targetId: string,
  capabilityId: string,
  endpoint?: string
): UiFunction | undefined {
  return listUiFunctions(state).find((f) =>
    f.targetType === targetType && f.targetId === targetId &&
    f.capabilityId === capabilityId && (f.endpoint ?? '') === (endpoint ?? '')
  );
}

export function isIrBlaster(device: Device): boolean {
  return device.protocol === 'tuya_local' && device.tuyaMode === 'local' &&
    (device.tuyaSource ?? device.tuyaMode) === 'local' &&
    device.tuyaIrCapable === true &&
    device.tuyaIrProfile === 'wifi_system_dp201_202_v1' &&
    Boolean(device.tuyaDeviceId && device.tuyaCanonicalDeviceId && device.coreId);
}

export function listUiTargets(state: AppState): UiTarget[] {
  const functions = listUiFunctions(state);
  const map = new Map<string, UiTarget>();
  for (const fn of functions) {
    const key = `${fn.targetType}:${fn.targetId}`;
    let target = map.get(key);
    if (!target) {
      target = {
        id: key, targetId: fn.targetId, kind: fn.targetType, label: fn.targetLabel,
        roomLabel: fn.roomLabel, secondaryLabel: fn.secondaryLabel, functions: [],
      };
      map.set(key, target);
    }
    target.functions.push(fn);
  }
  for (const device of state.devices) {
    if (!isIrBlaster(device)) continue;
    const key = `ir:${device.id}`;
    if (!map.has(key)) {
      map.set(key, {
        id: key, targetId: device.id, kind: 'ir', label: device.name,
        roomLabel: getRoomLabel(state, device.roomId),
        secondaryLabel: 'Remote library', functions: [],
      });
    }
  }
  return Array.from(map.values());
}

export function defaultCondition(source: UiSource): { operator: NonNullable<AutomationRule['trigger']['operator']>; threshold: Scalar } {
  if (source.valueType === 'boolean') return { operator: 'is', threshold: true };
  if (source.valueType === 'number') return { operator: '>', threshold: 30 };
  return { operator: '==', threshold: '' };
}

export function describeSchedule(schedule?: AutomationSchedule): string {
  if (!schedule) return '';
  const days = [...schedule.days].sort((a, b) => a - b);
  const dayText = days.length === 7
    ? 'Every day'
    : days.map((d) => WEEKDAY_LABELS[d] ?? '').filter(Boolean).join(', ');
  return `${dayText} at ${schedule.time}`;
}

export function friendlyTimeZone(timeZone?: string): string {
  if (!timeZone) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(new Date());
    const short = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
    return short ? `${timeZone} (${short})` : timeZone;
  } catch {
    return timeZone;
  }
}

export function describeCondition(state: AppState, trigger: AutomationRule['trigger']): string {
  if (trigger.type === 'schedule') return describeSchedule(trigger.schedule);
  const source = findUiSource(state, trigger.type, trigger.sourceId, trigger.property ?? trigger.pin ?? '', trigger.endpoint);
  const unit = source?.unit ? ` ${source.unit}` : '';
  const threshold = `${String(trigger.threshold)}${unit}`;
  switch (trigger.operator) {
    case '>': return `rises above ${threshold}`;
    case '<': return `falls below ${threshold}`;
    case '==': return `equals ${threshold}`;
    case 'is': return trigger.threshold === true ? 'turns on' : trigger.threshold === false ? 'turns off' : `becomes ${threshold}`;
    case 'is_not': return trigger.threshold === true ? 'is not on' : trigger.threshold === false ? 'is not off' : `is not ${threshold}`;
    default: return 'changes';
  }
}

function actionValueText(fn: UiFunction | undefined, value: Scalar): string {
  if (fn?.valueType === 'boolean') return value === true ? 'Turn on' : 'Turn off';
  if (fn?.valueType === 'enum') return `Set to ${String(value)}`;
  return `Set to ${String(value)}${fn?.unit ? ` ${fn.unit}` : ''}`;
}

function describeOneAction(state: AppState, action: AutomationAction | SceneAction): string {
  const type = 'type' in action ? action.type : action.targetType;
  if (type === 'ir') {
    const remoteLabel = 'remoteLabel' in action ? action.remoteLabel : undefined;
    const codeLabel = 'codeLabel' in action ? action.codeLabel : undefined;
    const labels = [remoteLabel, codeLabel].filter(Boolean).join(' · ');
    return labels ? `send ${labels}` : 'send saved IR command';
  }
  if (type === 'scene') {
    const scene = state.scenes.find((s) => s.id === action.targetId);
    const label = 'targetLabel' in action ? action.targetLabel : undefined;
    return `run ${scene?.name || label || 'scene'}`;
  }
  const capabilityId = 'capabilityId' in action ? action.capabilityId : undefined;
  const endpoint = 'endpoint' in action ? action.endpoint : undefined;
  const pin = 'pin' in action ? action.pin : 'virtualPin' in action ? action.virtualPin : undefined;
  const fn = findUiFunction(state, type === 'virtualPin' ? 'virtualPin' : 'device',
    action.targetId, capabilityId ?? (typeof action.value === 'boolean' ? 'power' : pin ?? ''), endpoint);
  const label = 'targetLabel' in action ? action.targetLabel : undefined;
  const resolvedLabel = fn?.targetLabel || label ||
    (type === 'virtualPin' ? state.microcontrollers.find((m) => m.id === action.targetId)?.name : undefined) ||
    state.devices.find((d) => d.id === action.targetId)?.name ||
    state.scenes.find((s) => s.id === action.targetId)?.name || 'device';
  const verb = actionValueText(fn, action.value);
  return `${verb[0]?.toLowerCase()}${verb.slice(1)} ${resolvedLabel}${fn ? ` · ${fn.functionLabel}` : ''}`;
}

export function describeActions(state: AppState, actions: ReadonlyArray<AutomationAction | SceneAction>): string {
  return actions.map((action) => describeOneAction(state, action)).join(', then ');
}

export function describeRuleSummary(state: AppState, rule: AutomationRule): string {
  const actions = rule.actions?.length ? rule.actions : [rule.action];
  const when = rule.trigger.type === 'schedule'
    ? describeSchedule(rule.trigger.schedule)
    : `${rule.trigger.sourceLabel || rule.trigger.sourceId} ${describeCondition(state, rule.trigger)}`;
  return `When ${when}, then ${describeActions(state, actions)}`;
}

export function describeSceneSummary(state: AppState, scene: Scene): string {
  return describeActions(state, scene.actions);
}

/** Actionable reason for a rule that cannot be enabled or executed, without retargeting. */
export function describeRuleIssue(state: AppState, rule: AutomationRule): string | undefined {
  if (!rule.trigger || typeof rule.trigger.type !== 'string') {
    return 'This saved rule is malformed. Edit it to choose a trigger and action.';
  }
  if (rule.trigger.type === 'schedule') {
    const schedule = rule.trigger.schedule;
    let validZone = false;
    try {
      if (schedule) {
        new Intl.DateTimeFormat('en-US', { timeZone: schedule.timeZone });
        validZone = true;
      }
    } catch { validZone = false; }
    if (!schedule || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) ||
        schedule.days.length === 0 || !validZone) {
      return 'This schedule needs an edit.';
    }
  } else if (!findUiSource(state, rule.trigger.type, rule.trigger.sourceId,
    rule.trigger.property ?? rule.trigger.pin ?? '', rule.trigger.endpoint)) {
    return 'The source used by this rule is no longer available. Edit the rule to pick a source.';
  }
  const actions = rule.actions?.length ? rule.actions : [rule.action];
  if (actions.length === 0) return 'This rule has no actions. Edit it to add one.';
  for (const action of actions) {
    const kind = action.type;
    if (kind === 'scene') {
      if (!state.scenes.some((s) => s.id === action.targetId)) return 'The scene used by this rule was removed. Edit the rule.';
    } else if (kind === 'ir') {
      if (!state.devices.some((d) => d.id === action.targetId && isIrBlaster(d))) {
        return 'The saved IR blaster is no longer available. Edit the rule.';
      }
    } else if (!findUiFunction(state, kind === 'virtualPin' ? 'virtualPin' : 'device', action.targetId,
      action.capabilityId ?? (kind === 'device' && typeof action.value === 'boolean' ? 'power' : action.pin ?? ''),
      'endpoint' in action ? action.endpoint : undefined)) {
      return 'A function used by this rule is no longer available. Edit the rule.';
    }
  }
  return undefined;
}
