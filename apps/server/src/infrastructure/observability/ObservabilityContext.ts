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
