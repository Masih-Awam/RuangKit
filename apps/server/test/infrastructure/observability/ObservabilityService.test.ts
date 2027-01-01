import { describe, expect, it, vi } from 'vitest';
import { createTraceparent } from '@ruangkit/contracts';
import { ObservabilityService } from '../../../src/infrastructure/observability/ObservabilityService.ts';
import type { ObservabilityRepository } from '../../../src/infrastructure/observability/ObservabilityRepository.ts';

function createMockRepo() {
  const insertedLogs: unknown[] = [];
  const insertedSpans: unknown[] = [];
  const repo = {
    insertLogBatch: vi.fn(async (batch: unknown[]) => {
      insertedLogs.push(...batch);
    }),
    insertSpanBatch: vi.fn(async (batch: unknown[]) => {
      insertedSpans.push(...batch);
    }),
    enforceStorageCaps: vi.fn(async () => ({ deletedLogs: 0, deletedSpans: 0 })),
  } as unknown as ObservabilityRepository;
  return { repo, insertedLogs, insertedSpans };
}

describe('ObservabilityService', () => {
  it('prioritizes warn/error logs over info/debug when queue nears saturation', async () => {
    const { repo, insertedLogs } = createMockRepo();
    const svc = new ObservabilityService({
      repo,
      maxQueueSize: 50,
      batchSize: 50,
      flushIntervalMs: 60_000,
    });

    for (let i = 0; i < 45; i++) {
      svc.logEvent({
        severity: 'info',
        source: 'http',
        eventName: 'http.request',
        message: `info-${i}`,
        workspaceId: 'ws-1',
        emitStdout: false,
      });
    }
    svc.logEvent({
      severity: 'error',
      source: 'http',
      eventName: 'http.error',
      message: 'critical-500',
      workspaceId: 'ws-1',
      emitStdout: false,
    });

    await svc.flush();
    await svc.close();

    const stats = svc.getStats();
    expect(stats.droppedLogs).toBeGreaterThan(0);
    expect(insertedLogs.some((e) => (e as { message: string }).message === 'critical-500')).toBe(true);
  });

  it('handles DB outage non-blockingly without throwing or recursive logging', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const repo = {
      insertLogBatch: vi.fn(async () => {
        throw new Error('ECONNREFUSED postgres://u:secret@127.0.0.1:5432/db');
      }),
      insertSpanBatch: vi.fn(async () => {}),
      enforceStorageCaps: vi.fn(async () => ({ deletedLogs: 0, deletedSpans: 0 })),
    } as unknown as ObservabilityRepository;

    const svc = new ObservabilityService({
      repo,
      maxQueueSize: 50,
      batchSize: 10,
      flushIntervalMs: 60_000,
    });

    svc.logEvent({
      severity: 'error',
      source: 'app',
      eventName: 'app.test',
      message: 'boom',
      workspaceId: 'ws-1',
      emitStdout: false,
    });

    await expect(svc.flush()).resolves.toBeUndefined();
    expect(svc.getStats().droppedLogs).toBe(1);
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls[0].join(' ')).not.toContain('secret');
    errSpy.mockRestore();
    await svc.close();
  });

  it('records nested spans and correlates Core logs with source timestamps and valid traceparent', async () => {
    const { repo, insertedLogs, insertedSpans } = createMockRepo();
    const svc = new ObservabilityService({
      repo,
      maxQueueSize: 50,
      batchSize: 50,
      flushIntervalMs: 60_000,
    });

    const tp = createTraceparent();
    await svc.withSpan(
      { kind: 'http', name: 'POST /api/cores/c1/sync', traceparent: tp, workspaceId: 'ws-1' },
      async () => {
        await svc.withSpan({ kind: 'core_http', name: 'core GET /api/v1/state', isRemoteObserved: true }, async () => {
          svc.ingestCoreLog('ws-1', 'c1', {
            id: 'core-log-1',
            coreId: 'c1',
            timestamp: '2027-01-01T10:00:00.000Z',
            level: 'warn',
            module: 'mqtt',
            message: 'Reconnect scheduled',
            traceparent: tp,
          });
        });
      }
    );

    await svc.flush();
    await svc.close();

    expect(insertedSpans).toHaveLength(2);
    const [child, root] = insertedSpans as Array<{ parentSpanId?: string; spanId: string; isRemoteObserved?: boolean }>;
    expect(child.parentSpanId).toBe(root.spanId);
    expect(child.isRemoteObserved).toBe(true);

    expect(insertedLogs).toHaveLength(1);
    const log = insertedLogs[0] as { originLabel: string; occurredAt: string; dedupeKey: string };
    expect(log.originLabel).toBe('core_event');
    expect(log.occurredAt).toBe('2027-01-01T10:00:00.000Z');
    expect(log.dedupeKey).toBe('core:c1:core-log-1');
  });

  it('fails closed to operator scope when workspaceId is missing for workspace-scoped events', async () => {
    const { repo, insertedLogs } = createMockRepo();
    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    svc.logEvent({
      severity: 'error',
      source: 'http',
      eventName: 'http.unscoped',
      message: 'pre-auth error',
      scope: 'workspace',
      emitStdout: false,
    });
    await svc.flush();
    await svc.close();
    expect((insertedLogs[0] as { scope: string }).scope).toBe('operator');
  });
});
