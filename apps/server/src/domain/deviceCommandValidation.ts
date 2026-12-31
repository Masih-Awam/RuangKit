import {
  authoritativeCapabilities,
  deviceSupportsLevel,
  deviceSupportsPower,
  type Device,
  type TuyaMappedCapability,
} from '@ruangkit/contracts';
import { AppError, validationError } from './errors.ts';
import type { IRuangKitCoreClient } from './ports.ts';
import { isTuyaControlDevice, resolveTuyaControlCapability } from './tuyaCanonicalControl.ts';

export type PowerCommand =
  | { kind: 'tuya'; capability: TuyaMappedCapability }
  | {
      kind: 'zigbee';
      target: string;
      /** Verified native Z2M property from Core exposes mapping; never invented from capability ID. */
      property: string;
      endpoint?: string;
      onValue?: string;
      offValue?: string;
    }
  | { kind: 'mqtt'; topic: string; key: string };

export type LevelCommand =
  | { kind: 'tuya'; capability: TuyaMappedCapability; value: number }
  | {
      kind: 'zigbee';
      target: string;
      property: string;
      endpoint?: string;
      payload: Record<string, unknown>;
    }
  | { kind: 'mqtt'; topic: string; payload: Record<string, unknown> };

/** Explicitly bound devices must be commanded through their owning Core, never an active Core fallback. */
export function requireCommandCore(device: Device, core: IRuangKitCoreClient): void {
  if (device.coreId && device.coreId !== core.id) {
    throw new AppError(409, 'Conflict', 'Device is bound to a different Core.', 'core-mismatch');
  }
}

export function validatePowerValue(raw: unknown): boolean {
  if (typeof raw !== 'boolean') {
    throw validationError('Power value must be a boolean.', { value: 'Expected true or false.' });
  }
  return raw;
}

/** Normalized UI percentage (0..100) -> finite number, rejecting type/range coercion traps. */
export function validateLevelPercent(raw: unknown): number {
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    throw validationError('Level must be 0..100.', { level: 'Level must be a finite number between 0 and 100.' });
  }
  return value;
}

function validateCapabilityEnum(cap: TuyaMappedCapability, value: boolean | number): void {
  if (!Array.isArray(cap.enum) || cap.enum.length === 0) return;
  if (!cap.enum.some((entry) => entry === value)) {
    throw validationError(`Value ${String(value)} is not supported by ${cap.id}.`, {
      level: `Supported values: ${cap.enum.join(', ')}.`,
    });
  }
}

function validateCapabilityRange(cap: TuyaMappedCapability, value: number): void {
  if (typeof cap.min === 'number' && value < cap.min) {
    throw validationError(`Level below ${cap.min} is not supported by ${cap.id}.`, { level: `Minimum is ${cap.min}.` });
  }
  if (typeof cap.max === 'number' && value > cap.max) {
    throw validationError(`Level above ${cap.max} is not supported by ${cap.id}.`, { level: `Maximum is ${cap.max}.` });
  }
  if (typeof cap.step === 'number' && cap.step > 0) {
    const steps = (value - (typeof cap.min === 'number' ? cap.min : 0)) / cap.step;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) {
      throw validationError(`Level does not match the ${cap.step} step of ${cap.id}.`, { level: `Step is ${cap.step}.` });
    }
  }
  validateCapabilityEnum(cap, value);
}

function writableCapabilities(device: Device, ids: readonly string[]): TuyaMappedCapability[] {
  return (authoritativeCapabilities(device) ?? []).filter(
    (cap) =>
      ids.includes(cap.id) &&
      (cap.kind === undefined || cap.kind === 'property') &&
      (cap.access === 'read_write' || cap.access === 'write_only')
  );
}

/** Selects a single verified writable capability; ambiguous multi-endpoint exposes are rejected. */
function resolveZigbeeCapability(device: Device, kind: 'power' | 'level'): TuyaMappedCapability {
  const caps = writableCapabilities(device, kind === 'power' ? ['power'] : ['brightness', 'level']);
  if (caps.length > 1) {
    throw new AppError(
      409,
      'Conflict',
      `Ambiguous multi-endpoint Zigbee ${kind} capability; explicit endpoint selection is required.`,
      'zigbee-endpoint-ambiguous'
    );
  }
  const cap = caps[0];
  if (!cap) {
    throw validationError(
      kind === 'power' ? 'This device does not support remote switching.' : 'This device does not support level control.',
      { deviceId: 'Device has no verified writable Zigbee capability.' }
    );
  }
  return cap;
}

function verifiedNativeProperty(cap: TuyaMappedCapability, kind: string): string {
  const property = typeof cap.mapping?.property === 'string' ? cap.mapping.property.trim() : '';
  if (!property) {
    throw new AppError(
      409,
      'Conflict',
      `Zigbee ${kind} capability has no verified native property mapping.`,
      'zigbee-mapping-missing'
    );
  }
  return property;
}

/** Resolves the native command range from explicit mapping or Core's verified percent conversion. */
function nativeLevelRange(cap: TuyaMappedCapability | undefined, device: Device): { min: number; max: number } {
  const mapping = device.commandMapping;
  const scale = mapping?.levelScale;
  if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0) {
    return { min: 0, max: scale };
  }
  const native = cap?.mapping;
  if (
    native &&
    native.conversion === 'percent' &&
    typeof native.deviceMin === 'number' &&
    typeof native.deviceMax === 'number' &&
    Number.isFinite(native.deviceMin) &&
    Number.isFinite(native.deviceMax) &&
    native.deviceMax > native.deviceMin
  ) {
    return { min: native.deviceMin, max: native.deviceMax };
  }
  if (cap && typeof cap.min === 'number' && typeof cap.max === 'number' && cap.max > cap.min && cap.max > 100) {
    return { min: cap.min, max: cap.max };
  }
  return { min: 0, max: 100 };
}

export function resolvePowerCommand(device: Device): PowerCommand {
  if (isTuyaControlDevice(device)) {
    const capability = resolveTuyaControlCapability(device, 'switch');
    if (!capability) {
      throw new AppError(409, 'Conflict', 'Tuya control requires a verified writable power capability from Core.', 'tuya-control-unmapped');
    }
    return { kind: 'tuya', capability };
  }
  if (!deviceSupportsPower(device)) {
    throw validationError('This device does not support remote switching.', { deviceId: 'Device has no writable power capability.' });
  }
  if (device.protocol === 'zigbee2mqtt') {
    if (!device.ieeeAddress) {
      throw validationError('This device does not support remote switching.', { deviceId: 'Device has no Zigbee IEEE binding.' });
    }
    const cap = resolveZigbeeCapability(device, 'power');
    const property = verifiedNativeProperty(cap, 'power');
    const onValue = typeof cap.mapping?.onValue === 'string' ? cap.mapping.onValue : 'ON';
    const offValue = typeof cap.mapping?.offValue === 'string' ? cap.mapping.offValue : 'OFF';
    return {
      kind: 'zigbee', target: device.ieeeAddress, property,
      ...(cap.endpoint ? { endpoint: cap.endpoint } : {}), onValue, offValue,
    };
  }
  const key = device.commandMapping?.power || device.commandKey;
  if (!device.commandTopic || !key) {
    throw validationError(
      authoritativeCapabilities(device)?.length
        ? 'This device has no configured power command path.'
        : 'This device does not support remote switching.',
      { deviceId: 'Device has no configured power command path.' }
    );
  }
  return { kind: 'mqtt', topic: device.commandTopic, key };
}

export function resolveLevelCommand(device: Device, rawLevel: unknown): LevelCommand {
  const level = validateLevelPercent(rawLevel);
  if (isTuyaControlDevice(device)) {
    const capability = resolveTuyaControlCapability(device, 'level');
    if (!capability) {
      throw new AppError(409, 'Conflict', 'Tuya control requires a verified writable brightness capability from Core.', 'tuya-control-unmapped');
    }
    let native: number = level;
    if (
      typeof capability.min === 'number' &&
      typeof capability.max === 'number' &&
      capability.max > capability.min
    ) {
      native = capability.min + (level / 100) * (capability.max - capability.min);
      if (capability.valueType === 'integer' || (capability.step ?? 0) >= 1) native = Math.round(native);
    }
    validateCapabilityRange(capability, native);
    return { kind: 'tuya', capability, value: native };
  }
  if (!deviceSupportsLevel(device)) {
    throw validationError('This device does not support level control.', { level: 'Device has no writable level capability.' });
  }
  const key = device.commandMapping?.level;
  const zigbeeAuthorized = device.protocol === 'zigbee2mqtt' && Boolean(device.ieeeAddress);
  const cap = zigbeeAuthorized ? resolveZigbeeCapability(device, 'level') : writableCapabilities(device, ['brightness', 'level'])[0];
  if (!zigbeeAuthorized && (!device.commandTopic || !key)) {
    throw validationError(
      cap ? 'This device has no configured level command path.' : 'This device does not support level control.',
      { level: 'Device has no configured level command path.' }
    );
  }
  const nativeProperty = zigbeeAuthorized ? verifiedNativeProperty(cap, 'level') : undefined;
  const range = nativeLevelRange(cap, device);
  const native = Math.round(range.min + (level / 100) * (range.max - range.min));
  const mapping = device.commandMapping;
  if (typeof mapping?.min === 'number' && native < mapping.min) {
    throw validationError(`Level below ${mapping.min} is not supported.`, { level: `Minimum is ${mapping.min}.` });
  }
  if (typeof mapping?.max === 'number' && native > mapping.max) {
    throw validationError(`Level above ${mapping.max} is not supported.`, { level: `Maximum is ${mapping.max}.` });
  }
  if (typeof mapping?.step === 'number' && mapping.step > 0 && native % mapping.step !== 0) {
    throw validationError(`Level does not match the ${mapping.step} step.`, { level: `Step is ${mapping.step}.` });
  }
  // Core percent conversions express capability range in 0..100 while the native device range
  // (e.g. Zigbee brightness 0..254) is carried in capability.mapping.
  if (cap && cap.mapping?.conversion !== 'percent') {
    validateCapabilityRange(cap, native);
  } else if (cap && typeof cap.step === 'number' && cap.step > 0) {
    const steps = level / cap.step;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) {
      throw validationError(`Level does not match the ${cap.step} step of ${cap.id}.`, { level: `Step is ${cap.step}.` });
    }
    validateCapabilityEnum(cap, level);
  }
  if (zigbeeAuthorized) {
    return {
      kind: 'zigbee', target: device.ieeeAddress!, property: nativeProperty!,
      ...(cap.endpoint ? { endpoint: cap.endpoint } : {}),
      payload: { [nativeProperty!]: native },
    };
  }
  return { kind: 'mqtt', topic: device.commandTopic!, payload: { [key!]: native } };
}

/** Submits an already-validated command; caller owns validation and reported-state semantics. */
export async function publishPowerCommand(
  core: IRuangKitCoreClient,
  command: Exclude<PowerCommand, { kind: 'tuya' }>,
  nextOn: boolean,
  traceparent: string
): Promise<void> {
  if (command.kind === 'zigbee') {
    const value = nextOn ? (command.onValue ?? 'ON') : (command.offValue ?? 'OFF');
    await core.sendZigbeeCommand(command.target, { [command.property]: value }, traceparent);
    return;
  }
  await core.publishMqtt(command.topic, { [command.key]: nextOn }, traceparent);
}
