import { AsyncLocalStorage } from 'node:async_hooks';
import type { ObservabilityScope } from '@ruangkit/contracts';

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
