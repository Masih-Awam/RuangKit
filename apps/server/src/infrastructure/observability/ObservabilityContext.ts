import { AsyncLocalStorage } from 'node:async_hooks';
import type { ObservabilityScope, ObservabilitySpan } from '@ruangkit/contracts';

export interface ObservabilityTraceContext {
  traceId: string;
  traceparent: string;
  spanId: string;
  requestId?: string;
  workspaceId?: string;
  actorUserId?: string;
  scope: ObservabilityScope;
}

const traceStorage = new AsyncLocalStorage<ObservabilityTraceContext>();
let spanRecorder: ((span: ObservabilitySpan) => void) | null = null;

export function setGlobalSpanRecorder(recorder: ((span: ObservabilitySpan) => void) | null): void {
  spanRecorder = recorder;
}

export function recordContextSpan(span: ObservabilitySpan): void {
  spanRecorder?.(span);
}

export function runWithTraceContext<T>(ctx: ObservabilityTraceContext, fn: () => T): T {
  return traceStorage.run(ctx, fn);
}

export function getTraceContext(): ObservabilityTraceContext | undefined {
  return traceStorage.getStore();
}

export function updateTraceContext(patch: Partial<ObservabilityTraceContext>): void {
  const current = traceStorage.getStore();
  if (!current) return;
  Object.assign(current, patch);
}

/**
 * Resolve effective observability scope fail-closed without widening explicit
 * `operator` or `actor` scopes even when `workspaceId` is present.
 */
export function resolveTraceScope(
  explicitScope: ObservabilityScope | undefined,
  workspaceId: string | undefined,
  actorUserId: string | undefined
): ObservabilityScope {
  if (explicitScope === 'operator') return 'operator';
  if (explicitScope === 'actor') return actorUserId ? 'actor' : 'operator';
  if (explicitScope === 'workspace') return workspaceId ? 'workspace' : 'operator';
  return workspaceId ? 'workspace' : actorUserId ? 'actor' : 'operator';
}
