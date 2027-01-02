import type { ObservabilityErrorCause, ObservabilityMetadata } from '@ruangkit/contracts';

export const MAX_DIAGNOSTIC_MESSAGE_CHARS = 1000;
export const MAX_DIAGNOSTIC_STACK_CHARS = 4000;
export const MAX_CAUSE_CHAIN_DEPTH = 5;
export const MAX_METADATA_KEYS = 24;
export const MAX_METADATA_VALUE_CHARS = 256;

const SENSITIVE_KEY_RE =
  /^(?:password|pass|passwd|secret|client_?secret|local_?key|token|access_?token|refresh_?token|id_?token|auth(?:orization)?|cookie|set-cookie|raw_?code|device_?code|user_?code|private_?key|api_?key|core_?key|command_?key|jwt|jwk|session_?id|database_?url)$/i;

const ALLOWED_METADATA_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;

export function sanitizeDiagnosticText(raw: string, maxChars = MAX_DIAGNOSTIC_MESSAGE_CHARS): string {
  const redacted = raw
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/((?:postgres|postgresql|mqtt|mqtts|ws|wss|http|https):\/\/)([^:\s/@]+):([^@\s/]+)@/gi, '$1***:***@')
    .replace(/rksec:v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+/g, 'rksec:v1:[REDACTED]')
    .replace(/([?&][^=&\s]+=)([^&\s]+)/g, '$1[REDACTED]')
    .replace(
      /(["']?(?:dps_?json|dps|payload|payload_?text|raw_?payload|readings|sensor_?readings)["']?\s*[:=]\s*)(?:\{[^}]{0,1000}\}|\[[^\]]{0,1000}\]|"[^"]*"|'[^']*'|[^\s,}]+)/gi,
      '$1[REDACTED]'
    )
    .replace(
      /(["']?(?:password|client_?secret|local_?key|secret|token|access_?token|refresh_?token|authorization|cookie|raw_?code|device_?code|private_?key|api_?key|core_?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi,
      '$1[REDACTED]'
    );
  return redacted.length > maxChars ? `${redacted.slice(0, maxChars)}…` : redacted;
}

/**
 * Redact private IPv4 addresses and internal/local hostnames in addition to
 * credentials/tokens before sending actionable upstream error details to clients.
 */
export function sanitizeClientErrorDetail(raw: string, maxChars = 300): string {
  const base = sanitizeDiagnosticText(raw, MAX_DIAGNOSTIC_MESSAGE_CHARS);
  const scrubbed = base
    .replace(
      /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::\d+)?\b/g,
      '[REDACTED_PRIVATE_HOST]'
    )
    .replace(
      /\b[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:local|internal|lan|home\.arpa)(?::\d+)?\b/gi,
      '[REDACTED_PRIVATE_HOST]'
    );
  return scrubbed.length > maxChars ? `${scrubbed.slice(0, maxChars)}…` : scrubbed;
}

/**
 * Normalize a raw URL path into a low-cardinality route template by replacing
 * dynamic ID segments (UUIDs, long hex/alphanumeric IDs, numeric IDs) with `:id`.
 */
export function toRouteTemplate(rawPath: string, maxChars = 200): string {
  const pathOnly = rawPath.split('?')[0].trim();
  if (!pathOnly) return '/';
  const normalized = pathOnly
    .split('/')
    .map((seg) => {
      if (!seg || seg.startsWith(':')) return seg;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
      if (/^[0-9a-f]{8,}$/i.test(seg)) return ':id';
      if (/^\d+$/.test(seg)) return ':id';
      if (/^(?:bf[0-9a-f]{8,}|(?:vdevo|dev|ws|usr|core|rule|scene)[-_0-9][a-zA-Z0-9_-]{2,})$/i.test(seg)) return ':id';
      if (seg.length >= 16 && /[0-9]/.test(seg) && /^[a-zA-Z0-9_-]+$/.test(seg)) return ':id';
      return seg;
    })
    .join('/');
  return sanitizeDiagnosticText(normalized || '/', maxChars);
}

export function sanitizeMetadata(
  raw: unknown,
  allowlist?: ReadonlySet<string>
): ObservabilityMetadata | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const result: ObservabilityMetadata = {};
  let count = 0;

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_METADATA_KEYS) break;
    if (!ALLOWED_METADATA_KEY_RE.test(key)) continue;
    if (allowlist && !allowlist.has(key)) continue;
    if (SENSITIVE_KEY_RE.test(key)) {
      result[key] = '[REDACTED]';
      count += 1;
      continue;
    }

    if (value === null) {
      result[key] = null;
      count += 1;
    } else if (typeof value === 'boolean') {
      result[key] = value;
      count += 1;
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        result[key] = value;
        count += 1;
      }
    } else if (typeof value === 'string') {
      result[key] = sanitizeDiagnosticText(value, MAX_METADATA_VALUE_CHARS);
      count += 1;
    }
  }

  return count > 0 ? result : undefined;
}

export interface ExtractedErrorDetails {
  errorType: string;
  message: string;
  causeChain: ObservabilityErrorCause[];
  stack?: string;
}

export function extractErrorDetails(err: unknown): ExtractedErrorDetails {
  const seen = new Set<unknown>();
  const primary = err instanceof Error ? err : new Error(typeof err === 'string' ? err : String(err ?? 'Unknown error'));
  const errorType = sanitizeDiagnosticText(primary.name || 'Error', 120);
  const message = sanitizeDiagnosticText(primary.message || 'Unknown error', MAX_DIAGNOSTIC_MESSAGE_CHARS);
  const stack = primary.stack ? sanitizeDiagnosticText(primary.stack, MAX_DIAGNOSTIC_STACK_CHARS) : undefined;

  const causeChain: ObservabilityErrorCause[] = [];
  seen.add(primary);
  let cursor: unknown = (primary as Error & { cause?: unknown }).cause;
  while (cursor !== undefined && cursor !== null && causeChain.length < MAX_CAUSE_CHAIN_DEPTH) {
    if (seen.has(cursor)) {
      causeChain.push({ type: 'CircularCause', message: '[Circular]' });
      break;
    }
    seen.add(cursor);
    if (cursor instanceof Error) {
      causeChain.push({
        type: sanitizeDiagnosticText(cursor.name || 'Error', 120),
        message: sanitizeDiagnosticText(cursor.message || 'Unknown cause', 400),
      });
      cursor = (cursor as Error & { cause?: unknown }).cause;
    } else {
      causeChain.push({
        type: typeof cursor,
        message: sanitizeDiagnosticText(String(cursor), 400),
      });
      break;
    }
  }

  return { errorType, message, causeChain, stack };
}
