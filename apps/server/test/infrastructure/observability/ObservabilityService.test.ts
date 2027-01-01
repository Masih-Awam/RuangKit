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

    await expect(svc.flush()).resolves.toEqual({ persistedLogs: 0 });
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
    expect(log.dedupeKey).toMatch(/^core:c1:[0-9a-f]{32}$/);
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

  it('sanitizes spans centrally in recordSpan, respects sampleRate, and generates child traceparent in withSpan', async () => {
    const { repo, insertedSpans } = createMockRepo();
    const svc = new ObservabilityService({ repo, sampleRate: 0, flushIntervalMs: 60_000 });
    const tp = createTraceparent();
    const traceId = tp.split('-')[1];
    const rootSpanId = tp.split('-')[2];

    // ok span dropped when sampleRate = 0
    svc.recordSpan({
      spanId: 'okspan0000000001',
      traceId,
      workspaceId: 'ws-1',
      scope: 'workspace',
      kind: 'http',
      name: 'GET /ok',
      status: 'ok',
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 5,
    });

    // error span kept even when sampleRate = 0, and secrets/query strings sanitized
    svc.recordSpan({
      spanId: 'errspan000000001',
      traceId,
      workspaceId: 'ws-1',
      scope: 'workspace',
      kind: 'core_http',
      name: 'core GET /api/v1/state?token=secret123',
      status: 'error',
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 15,
      errorMessage: 'Failed with Bearer my-secret-bearer-tok',
      attributes: { path: '/api/v1/state?code=oauth_secret', authorization: 'Bearer abc' },
    });

    // withSpan generates fresh child spanId & child traceparent
    let childTp = '';
    await expect(
      svc.withSpan({ kind: 'http', name: 'POST /test', traceparent: tp, workspaceId: 'ws-1' }, async () => {
        const { getTraceContext } = await import('../../../src/infrastructure/observability/ObservabilityContext.ts');
        childTp = getTraceContext()?.traceparent ?? '';
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    await svc.flush();
    await svc.close();

    expect(childTp).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    expect(childTp.split('-')[2]).not.toBe(rootSpanId);

    expect(insertedSpans).toHaveLength(2);
    const errSpan = insertedSpans[0] as { errorMessage: string; attributes: Record<string, unknown> };
    expect(errSpan.errorMessage).not.toContain('my-secret-bearer-tok');
    expect(errSpan.attributes.routeTemplate).toBe('/api/v1/state');
    expect(errSpan.attributes.authorization).toBeUndefined();
  });

  it('excludes routine Core telemetry, expired/future timestamps, rate-limits failure storms, and hashes dedupeKey', async () => {
    const { repo, insertedLogs } = createMockRepo();
    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    const now = Date.now();

    // Routine telemetry excluded
    expect(
      svc.ingestCoreLogDetailed('ws-1', 'c1', {
        id: 't1',
        coreId: 'c1',
        timestamp: new Date(now).toISOString(),
        level: 'info',
        module: 'mqtt',
        message: 'Periodic state synced',
        traceparent: '',
      }).status
    ).toBe('excluded');

    // Expired >7d excluded
    expect(
      svc.ingestCoreLogDetailed('ws-1', 'c1', {
        id: 't2',
        coreId: 'c1',
        timestamp: new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString(),
        level: 'error',
        module: 'mqtt',
        message: 'Old error',
        traceparent: '',
      }).status
    ).toBe('excluded');

    // Actionable error queued with hashed dedupeKey (no raw message in dedupeKey)
    const okRes = svc.ingestCoreLogDetailed('ws-1', 'c1', {
      id: '',
      coreId: 'c1',
      timestamp: new Date(now).toISOString(),
      level: 'error',
      module: 'tuya-local',
      message: 'Sensitive device failure detail',
      traceparent: '',
    });
    expect(okRes.status).toBe('queued');
    expect((okRes.event as { dedupeKey?: string }).dedupeKey).toMatch(/^core:c1:[0-9a-f]{32}$/);
    expect((okRes.event as { dedupeKey?: string }).dedupeKey).not.toContain('Sensitive');

    // Rate-limits >10 identical failure storms per minute
    let rateLimited = 0;
    for (let i = 0; i < 12; i++) {
      const r = svc.ingestCoreLogDetailed('ws-1', 'c1', {
        id: `storm-${i}`,
        coreId: 'c1',
        timestamp: new Date(now).toISOString(),
        level: 'error',
        module: 'tuya-local',
        message: 'Repeated socket failure',
        traceparent: '',
      });
      if (r.status === 'rate_limited') rateLimited += 1;
    }
    expect(rateLimited).toBeGreaterThan(0);

    await svc.flush();
    await svc.close();
    expect(insertedLogs.length).toBeLessThanOrEqual(10);
  });

  it('excludes Core mqtt/zigbee packet info logs, redacts raw payloads on failures, and enforces metadata allowlist + route templates', async () => {
    const { repo, insertedLogs, insertedSpans } = createMockRepo();
    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    const now = new Date().toISOString();

    // Routine Core mqtt/zigbee packet info logs from ruangkit-core insert_core_log are excluded
    expect(
      svc.ingestCoreLogDetailed('ws-1', 'c1', {
        id: 'm1',
        coreId: 'c1',
        timestamp: now,
        level: 'info',
        module: 'mqtt',
        message: 'topic=zigbee2mqtt/plug1 payloadBytes=48',
        traceparent: '',
      }).status
    ).toBe('excluded');
    expect(
      svc.ingestCoreLogDetailed('ws-1', 'c1', {
        id: 'z1',
        coreId: 'c1',
        timestamp: now,
        level: 'info',
        module: 'zigbee',
        message: 'topic=zigbee2mqtt/sensor1 payloadBytes=32',
        traceparent: '',
      }).status
    ).toBe('excluded');

    // Core failure from mqtt/tuya_local is kept, with raw dps/payload/readings redacted
    const failRes = svc.ingestCoreLogDetailed('ws-1', 'c1', {
      id: 'f1',
      coreId: 'c1',
      timestamp: now,
      level: 'error',
      module: 'tuya_local' as unknown as 'tuya-local',
      message: 'code=timeout stage=dps message=failed dps={"1":true,"20":220} payload={"secret":"abc"}',
      traceparent: '',
    });
    expect(failRes.status).toBe('queued');
    expect(failRes.event?.message).not.toContain('"20":220');
    expect(failRes.event?.message).not.toContain('"secret":"abc"');
    expect(failRes.event?.message).toContain('[REDACTED]');

    // Central logEvent & recordSpan strip arbitrary/sensitive metadata keys and normalize dynamic paths
    const ev = svc.logEvent({
      severity: 'error',
      source: 'http',
      eventName: 'http.error',
      message: 'Route failed',
      workspaceId: 'ws-1',
      routeTemplate: '/api/devices/bf1234567890abcdef/command?token=secret123',
      metadata: {
        errorCode: 'E_UPSTREAM',
        arbitrarySecret: 'should-be-stripped',
        password: 'nope',
        rawBody: '{"pin":"1234"}',
      },
      emitStdout: false,
    });
    expect(ev.routeTemplate).toBe('/api/devices/:id/command');
    expect(ev.metadata).toEqual({ errorCode: 'E_UPSTREAM' });

    const tp = '00-0123456789abcdef0123456789abcdef-1111111111111111-01';
    svc.recordSpan({
      spanId: '2222222222222222',
      traceId: '0123456789abcdef0123456789abcdef',
      traceparent: tp,
      workspaceId: 'ws-1',
      scope: 'workspace',
      kind: 'http',
      name: 'GET /api/cores/550e8400-e29b-41d4-a716-446655440000/state',
      status: 'ok',
      startedAt: now,
      endedAt: now,
      durationMs: 5,
      attributes: {
        method: 'GET',
        path: '/api/cores/550e8400-e29b-41d4-a716-446655440000/state',
        arbitraryField: 'drop-me',
        token: 'drop-me-too',
      },
    });

    await svc.flush();
    await svc.close();
    expect(insertedLogs.length).toBeGreaterThanOrEqual(2);
    expect(insertedSpans).toHaveLength(1);
    expect((insertedSpans[0] as { attributes: Record<string, unknown> }).attributes).toEqual({
      method: 'GET',
      routeTemplate: '/api/cores/:id/state',
    });
  });

  it('preserves explicit operator and actor scope even when workspaceId is present and fails closed', async () => {
    const { resolveTraceScope } = await import('../../../src/infrastructure/observability/ObservabilityContext.ts');
    expect(resolveTraceScope('operator', 'ws-1', 'user-1')).toBe('operator');
    expect(resolveTraceScope('actor', 'ws-1', 'user-1')).toBe('actor');
    expect(resolveTraceScope('actor', 'ws-1', undefined)).toBe('operator');
    expect(resolveTraceScope('workspace', undefined, 'user-1')).toBe('operator');
    expect(resolveTraceScope('workspace', 'ws-1', 'user-1')).toBe('workspace');
    expect(resolveTraceScope(undefined, 'ws-1', 'user-1')).toBe('workspace');
    expect(resolveTraceScope(undefined, undefined, 'user-1')).toBe('actor');
  });

  it('propagates matching client span traceparent in performCoreHttpRequest and captures response-body failures', async () => {
    const { repo, insertedSpans } = createMockRepo();
    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    const { performCoreHttpRequest } = await import('../../../src/infrastructure/coreClient/http.ts');
    const { runWithTraceContext } = await import('../../../src/infrastructure/observability/ObservabilityContext.ts');

    const traceId = 'abcdefabcdefabcdefabcdefabcdefab';
    const appSpanId = '1111222233334444';
    const appTp = `00-${traceId}-${appSpanId}-01`;

    const seenHeaders: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      if (hdrs?.traceparent) seenHeaders.push(hdrs.traceparent);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    try {
      await runWithTraceContext(
        { traceId, traceparent: appTp, spanId: appSpanId, workspaceId: 'ws-1', actorUserId: 'u-1', scope: 'workspace' },
        async () => {
          await performCoreHttpRequest({
            baseUrl: 'http://127.0.0.1:41999',
            token: 'core-tok',
            name: 'Core1',
            allowLoopbackForTest: true,
            method: 'GET',
            path: '/api/v1/tuya/local/devices/bf1234567890abcdef/dps',
            traceparent: appTp,
            timeoutMs: 2000,
          });
        }
      );

      // Response-body read failure is captured as core_http error span
      globalThis.fetch = (async () =>
        ({
          ok: true,
          status: 200,
          text: async () => {
            throw new Error('stream aborted');
          },
        }) as unknown as Response) as typeof fetch;

      await expect(
        runWithTraceContext(
          { traceId, traceparent: appTp, spanId: appSpanId, workspaceId: 'ws-1', actorUserId: 'u-1', scope: 'workspace' },
          async () => {
            await performCoreHttpRequest({
              baseUrl: 'http://127.0.0.1:41999',
              token: 'core-tok',
              name: 'Core1',
              allowLoopbackForTest: true,
              method: 'GET',
              path: '/api/v1/state',
              traceparent: appTp,
              timeoutMs: 2000,
            });
          }
        )
      ).rejects.toThrow('response body error');
    } finally {
      globalThis.fetch = origFetch;
    }

    await svc.flush();
    await svc.close();

    expect(seenHeaders).toHaveLength(1);
    expect(insertedSpans).toHaveLength(2);
    const okSpan = insertedSpans[0] as {
      spanId: string;
      parentSpanId?: string;
      traceparent?: string;
      name: string;
      attributes?: Record<string, unknown>;
    };
    expect(okSpan.parentSpanId).toBe(appSpanId);
    expect(okSpan.spanId).not.toBe(appSpanId);
    expect(okSpan.traceparent).toBe(seenHeaders[0]);
    expect(okSpan.traceparent).toBe(`00-${traceId}-${okSpan.spanId}-01`);
    expect(okSpan.name).toBe('core GET /api/v1/tuya/local/devices/:id/dps');
    expect(okSpan.attributes?.routeTemplate).toBe('/api/v1/tuya/local/devices/:id/dps');

    const bodyErrSpan = insertedSpans[1] as { status: string; errorType?: string; errorMessage?: string };
    expect(bodyErrSpan.status).toBe('error');
    expect(bodyErrSpan.errorType).toBe('CoreHttpBodyError');
    expect(bodyErrSpan.errorMessage).toContain('stream aborted');
  });

  it('preserves nested cause chain on CoreHttpTransportError and core_http span errorMessage', async () => {
    const { repo, insertedSpans } = createMockRepo();
    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    const { performCoreHttpRequest } = await import('../../../src/infrastructure/coreClient/http.ts');
    const { runWithTraceContext } = await import('../../../src/infrastructure/observability/ObservabilityContext.ts');
    const { extractErrorDetails } = await import('../../../src/infrastructure/observability/redaction.ts');

    const traceId = '11111111111111112222222222222222';
    const appSpanId = '3333333344444444';
    const appTp = `00-${traceId}-${appSpanId}-01`;

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const rootCause = Object.assign(new Error('invalid onRequestStart method'), { name: 'InvalidArgumentError' });
      throw new TypeError('fetch failed', { cause: rootCause });
    }) as typeof fetch;

    let caught: unknown;
    try {
      await runWithTraceContext(
        { traceId, traceparent: appTp, spanId: appSpanId, workspaceId: 'ws-1', actorUserId: 'u-1', scope: 'workspace' },
        async () => {
          await performCoreHttpRequest({
            baseUrl: 'http://127.0.0.1:41999',
            token: 'core-tok',
            name: 'Home',
            allowLoopbackForTest: true,
            method: 'GET',
            path: '/api/v1/state',
            traceparent: appTp,
            timeoutMs: 2000,
          });
        }
      );
    } catch (err) {
      caught = err;
    } finally {
      globalThis.fetch = origFetch;
    }

    await svc.flush();
    await svc.close();

    const details = extractErrorDetails(caught);
    expect(details.errorType).toBe('CoreHttpTransportError');
    expect(details.causeChain).toEqual([
      { type: 'TypeError', message: 'fetch failed' },
      { type: 'InvalidArgumentError', message: 'invalid onRequestStart method' },
    ]);
    expect(insertedSpans).toHaveLength(1);
    const span = insertedSpans[0] as { errorMessage?: string };
    expect(span.errorMessage).toContain('InvalidArgumentError: invalid onRequestStart method');
  });
});
