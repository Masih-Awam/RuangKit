import type { ObservabilitySeverity } from '@ruangkit/contracts';

export const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
export const MAX_CLIENT_ITEMS = 250;

export const TIME_WINDOWS = [
  { id: '15m', label: '15m', hours: 0.25 },
  { id: '1h', label: '1h', hours: 1 },
  { id: '6h', label: '6h', hours: 6 },
  { id: '24h', label: '24h', hours: 24 },
  { id: '7d', label: '7d', hours: 168 },
] as const;

export type WindowId = (typeof TIME_WINDOWS)[number]['id'];

export const SEVERITY_BADGES: Record<ObservabilitySeverity, string> = {
  fatal: 'bg-error-solid text-on-error',
  error: 'bg-error-bg text-error border border-error-border',
  warn: 'bg-warning-bg text-warning border border-warning-border',
  info: 'bg-info-bg text-info border border-info-border',
  debug: 'bg-secondary text-ink-muted',
};

export function mergeBoundedItems<T>(
  incoming: T[],
  existing: T[],
  getKey: (item: T) => string,
  append = false
): T[] {
  const seen = new Set<string>();
  const ordered = append ? [...existing, ...incoming] : [...incoming, ...existing];
  const merged: T[] = [];
  for (const item of ordered) {
    const key = getKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
    if (merged.length >= MAX_CLIENT_ITEMS) break;
  }
  return merged;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const rounded = Math.max(0, Math.round(ms));
  if (rounded < 1000) return `${rounded} ms`;
  if (rounded < 60_000) return `${(rounded / 1000).toFixed(2)} s`;
  const mins = Math.floor(rounded / 60_000);
  const secs = ((rounded % 60_000) / 1000).toFixed(1);
  return `${mins}m ${secs}s`;
}

export function formatLocalTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(11, 19);
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatLocalTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Strip workspace/container absolute path prefixes from stack frames so
 * developers see concise repo-relative paths (e.g. `apps/server/src/...`).
 */
export function formatRelativeStackTrace(stack: string): string {
  return stack
    .replace(/file:\/\/\/(?:[^\s/]+\/)*?(?:RuangKit|app)\//g, '')
    .replace(/\/(?:home|Users|srv|var|opt)\/[^\s:()]*?\/(?:RuangKit|app)\//g, '')
    .replace(/\/app\/(?=apps\/|packages\/|scripts\/|node_modules\/)/g, '');
}
