/**
 * Shared W3C, RFC, and ISO standard helpers (DRY domain layer).
 * Zero framework dependencies.
 */

export type IsoTimestamp = string & { readonly __iso8601?: unique symbol };

/** ISO 8601 UTC timestamp (YYYY-MM-DDTHH:mm:ss.sssZ) */
export function nowIso(date: Date = new Date()): IsoTimestamp {
  return date.toISOString() as IsoTimestamp;
}

export function formatIsoDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

export function formatIsoTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(11, 19) + 'Z';
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  const cryptoApi = (globalThis as {
    crypto?: { getRandomValues?: (target: Uint8Array) => Uint8Array };
  }).crypto;
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** W3C Trace Context traceparent (version 00) */
export function createTraceparent(): string {
  return `00-${randomHex(16)}-${randomHex(8)}-01`;
}

export function isValidTraceparent(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/i.test(value)
  );
}

export function extractTraceId(traceparent?: string): string {
  if (!traceparent) return '--------';
  const parts = traceparent.split('-');
  return parts.length >= 2 ? parts[1].slice(0, 8) : traceparent.slice(0, 8);
}

export function extractFullTraceId(traceparent?: string): string {
  if (!traceparent) return '';
  const parts = traceparent.split('-');
  return parts.length >= 2 && /^[0-9a-f]{32}$/i.test(parts[1]) ? parts[1].toLowerCase() : '';
}

export function extractSpanId(traceparent?: string): string {
  if (!traceparent) return '';
  const parts = traceparent.split('-');
  return parts.length >= 3 && /^[0-9a-f]{16}$/i.test(parts[2]) ? parts[2].toLowerCase() : '';
}

/** RFC 9457 Problem Details */
export interface ProblemDetail {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  traceId?: string;
  errorCode?: string;
  stage?: string;
  retryable?: boolean;
  fieldErrors?: Record<string, string>;
}

const PRESERVE_5XX_DETAIL_SLUGS = new Set([
  'upstream-core-error',
  'core-client-error',
  'core-offline',
]);

export function createProblem(
  status: number,
  title: string,
  detail: string,
  typeSlug = 'request-error',
  instance?: string,
  traceparent?: string,
  fieldErrors?: Record<string, string>
): ProblemDetail {
  const preserveDetail =
    status < 500 || PRESERVE_5XX_DETAIL_SLUGS.has(typeSlug) || typeSlug.startsWith('ws-');
  return {
    type: `https://ruangkit.io/problems/${typeSlug}`,
    title,
    status,
    detail: preserveDetail
      ? detail
      : 'Internal service error. Check server logs using Trace ID.',
    ...(instance ? { instance } : {}),
    ...(traceparent ? { traceId: extractTraceId(traceparent) } : {}),
    ...(fieldErrors && Object.keys(fieldErrors).length > 0 ? { fieldErrors } : {}),
  };
}

/** RFC 6455 WebSocket Wire Envelopes */
export const WS_CLIENT_ACTIONS = [
  'workspace:select',
  'home:select',
  'core:select',
  'core:add',
  'core:remove',
  'core:configure',
  'core:sync',
  'core:logs:clear',
  'device:toggle',
  'device:level',
  'device:favorite',
  'device:delete',
  'device:update',
  'device:provision',
  'device:reimport',
  'group:toggle',
  'group:add',
  'group:delete',
  'thermostat:set',
  'thermostat:toggle',
  'security:set',
  'mcu:pin:set',
  'widget:add',
  'widget:update',
  'widget:delete',
  'scene:run',
  'scene:add',
  'scene:update',
  'scene:delete',
  'automation:toggle',
  'automation:test',
  'automation:add',
  'automation:update',
  'automation:delete',
  'room:add',
  'room:delete',
  'member:add',
  'member:delete',
  'profile:update',
  'notifications:read-all',
  'mqtt:publish',
  'cloud-mqtt:configure',
  'cloud-mqtt:sync',
  'zigbee:permit-join',
  'tuya:cloud:configure',
  'tuya:cloud:sync',
  'tuya:cloud:refresh',
  'tuya:local:connect',
  'tuya:local:discover',
  'tuya:mode:switch',
  'workspace:reset',
] as const;

export type WsClientAction = (typeof WS_CLIENT_ACTIONS)[number];

export interface WsClientFrame {
  id: string;
  type: 'auth' | 'ping' | 'state:sync' | 'command';
  traceparent: string;
  payload?: {
    token?: string;
    action?: WsClientAction;
    data?: Record<string, unknown>;
  };
}

export interface WsServerFrame {
  type: 'auth:ok' | 'pong' | 'state:snapshot' | 'telemetry:delta' | 'command:ok' | 'problem';
  timestamp: IsoTimestamp;
  traceparent: string;
  replyTo?: string;
  payload: unknown;
}
