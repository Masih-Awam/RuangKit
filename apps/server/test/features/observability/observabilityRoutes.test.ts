import http from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTraceparent } from '@ruangkit/contracts';
import { PostgresDatabase } from '../../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../../src/infrastructure/migrations/index.ts';
import { ObservabilityRepository } from '../../../src/infrastructure/observability/ObservabilityRepository.ts';
import { ObservabilityService } from '../../../src/infrastructure/observability/ObservabilityService.ts';
import { registerObservabilityRoutes } from '../../../src/features/observability/observabilityRoutes.ts';
import { runWithTraceContext } from '../../../src/infrastructure/observability/ObservabilityContext.ts';
import { RuangKitCoreClient } from '../../../src/infrastructure/RuangKitCoreClient.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!TEST_DATABASE_URL)('observabilityRoutes integration & isolation (real DB)', () => {
  let db: PostgresDatabase;
  let server: http.Server;
  let baseUrl = '';
  let obsSvc: ObservabilityService;
  let obsRepo: ObservabilityRepository;
  let mockCoreServer: http.Server;
  let mockCoreClient: RuangKitCoreClient;
  const schemaName = `test_obs_routes_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const membershipMap = new Map<string, 'owner' | 'collaborator'>([
    ['ws-a:user-a', 'owner'],
    ['ws-a:user-collab', 'collaborator'],
    ['ws-b:user-b', 'owner'],
  ]);

  beforeAll(async () => {
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE SCHEMA ${schemaName}`);
    await setupDb.close();

    const config = resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL });
    db = new PostgresDatabase({ ...config, searchPath: schemaName });
    await db.runMigrations(ALL_MIGRATIONS);

    obsRepo = new ObservabilityRepository(db);
    obsSvc = new ObservabilityService({ repo: obsRepo, flushIntervalMs: 60_000 });

    const coreApp = express();
    coreApp.get('/api/v1/logs', (req, res) => {
      const tp = typeof req.headers.traceparent === 'string' ? req.headers.traceparent : '';
      res.json({
        logs: [
          {
            id: 'core-err-1',
            coreId: 'core-mock-1',
            timestamp: '2027-01-01T11:50:00.000Z',
            level: 'error',
            module: 'tuya_local',
            deviceId: 'dev-1',
            message: 'Tuya LAN socket reset by peer',
            traceparent: tp,
          },
          {
            id: 'core-info-2',
            coreId: 'core-mock-1',
            timestamp: '2027-01-01T11:49:58.000Z',
            level: 'info',
            module: 'mqtt',
            message: 'Local broker connected (no traceparent)',
            traceparent: '',
          },
        ],
      });
    });
    coreApp.get('/api/v1/state', (_req, res) => {
      res.status(500).json({ title: 'Core State Error', detail: 'SQLite busy on core_logs' });
    });
    await new Promise<void>((resolve) => {
      mockCoreServer = coreApp.listen(0, '127.0.0.1', () => {
        const addr = mockCoreServer.address() as { port: number };
        mockCoreClient = new RuangKitCoreClient({
          id: 'core-mock-1',
          name: 'Mock Core',
          url: `http://127.0.0.1:${addr.port}`,
          token: 'core-tok',
          transportMode: 'http',
          allowLoopbackForTest: true,
        });
        resolve();
      });
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const incoming = typeof req.headers.traceparent === 'string' && /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/i.test(req.headers.traceparent)
        ? req.headers.traceparent
        : createTraceparent();
      (req as express.Request & { traceparent?: string }).traceparent = incoming;
      runWithTraceContext(
        { traceId: incoming.split('-')[1], traceparent: incoming, spanId: incoming.split('-')[2], scope: 'operator' },
        next
      );
    });

    registerObservabilityRoutes(app, {
      authenticateBearer: vi.fn(async (token?: string) => {
        if (token === 'tok-a') return { id: 'user-a', email: 'a@example.com', name: 'A', role: 'Member' as const };
        if (token === 'tok-collab') return { id: 'user-collab', email: 'c@example.com', name: 'C', role: 'Member' as const };
        if (token === 'tok-b') return { id: 'user-b', email: 'b@example.com', name: 'B', role: 'Member' as const };
        return null;
      }),
      workspaceRepo: {
        getMemberRole: vi.fn(async (wsId: string, userId: string) => membershipMap.get(`${wsId}:${userId}`) ?? null),
      },
      observabilityRepo: obsRepo,
      observabilityService: obsSvc,
      coreRegistry: {
        getOwnerId: vi.fn((coreId: string) => (coreId === 'core-mock-1' ? 'ws-a' : undefined)),
        getClient: vi.fn((coreId: string) => (coreId === 'core-mock-1' ? mockCoreClient : undefined)),
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await obsSvc?.close().catch(() => {});
    if (mockCoreServer) await new Promise<void>((resolve) => mockCoreServer.close(() => resolve()));
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (db) {
      await db.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => {});
      await db.close();
    }
  });

  it('enforces auth, workspace isolation, invited collaborator access, revocation, client-error sanitization, and export', async () => {
    const tpA = createTraceparent();
    await obsSvc.withSpan(
      { kind: 'http', name: 'POST /api/devices/1/toggle', traceparent: tpA, workspaceId: 'ws-a', actorUserId: 'user-a' },
      async () => {
        obsSvc.logEvent({
          severity: 'error',
          source: 'http',
          eventName: 'http.error',
          message: 'Switch failed for device 1',
          error: new Error('Core timeout'),
          status: 502,
          emitStdout: false,
        });
      }
    );
    await obsSvc.flush();

    // Unauthenticated rejected
    const unauth = await fetch(`${baseUrl}/api/observability/logs`);
    expect(unauth.status).toBe(401);

    // Collaborator in ws-a can read logs & trace
    const collabLogs = await fetch(`${baseUrl}/api/observability/logs`, {
      headers: { Authorization: 'Bearer tok-collab', 'x-workspace-id': 'ws-a' },
    });
    expect(collabLogs.status).toBe(200);
    const collabJson = (await collabLogs.json()) as { items: Array<{ message: string }> };
    expect(collabJson.items.some((i) => i.message === 'Switch failed for device 1')).toBe(true);

    // User B cannot read ws-a logs or trace
    const bOnA = await fetch(`${baseUrl}/api/observability/logs`, {
      headers: { Authorization: 'Bearer tok-b', 'x-workspace-id': 'ws-a' },
    });
    expect(bOnA.status).toBe(403);

    const bTraceA = await fetch(`${baseUrl}/api/observability/traces/${tpA.split('-')[1]}`, {
      headers: { Authorization: 'Bearer tok-b', 'x-workspace-id': 'ws-b' },
    });
    expect(bTraceA.status).toBe(404);

    // Client error ingestion sanitizes secrets and labels browser_untrusted
    const clientErrRes = await fetch(`${baseUrl}/api/observability/client-errors`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-a',
        'x-workspace-id': 'ws-a',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: 'UI crash Bearer my-secret-token',
        name: 'TypeError',
        route: '/settings',
        component: 'ObservabilityTab',
        traceId: tpA.split('-')[1],
      }),
    });
    expect(clientErrRes.status).toBe(202);
    await obsSvc.flush();

    // Export returns bounded sanitized logs
    const exportRes = await fetch(`${baseUrl}/api/observability/export`, {
      headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a' },
    });
    expect(exportRes.status).toBe(200);
    const exportText = await exportRes.text();
    expect(exportText).not.toContain('my-secret-token');
    expect(exportText).toContain('browser_untrusted');

    // Membership revocation immediately blocks subsequent reads
    membershipMap.delete('ws-a:user-collab');
    const revokedRes = await fetch(`${baseUrl}/api/observability/logs`, {
      headers: { Authorization: 'Bearer tok-collab', 'x-workspace-id': 'ws-a' },
    });
    expect(revokedRes.status).toBe(403);
  });

  it('retrieves real Core logs on demand and correlates App-observed core_http error spans with Core logs', async () => {
    const tp = createTraceparent();
    const traceId = tp.split('-')[1];

    // 1. Trigger App-to-Core error (GET /api/v1/state -> 500) under traced workspace context
    await obsSvc.withSpan(
      { kind: 'http', name: 'POST /api/cores/core-mock-1/sync', traceparent: tp, workspaceId: 'ws-a', actorUserId: 'user-a' },
      async () => {
        await expect(mockCoreClient.syncState(tp)).rejects.toThrow();
      }
    );

    // 2. Pull actual Core logs on demand with the same traceparent
    const pullRes = await fetch(`${baseUrl}/api/observability/core-logs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-a',
        'x-workspace-id': 'ws-a',
        'Content-Type': 'application/json',
        traceparent: tp,
      },
      body: JSON.stringify({ coreId: 'core-mock-1', limit: 20 }),
    });
    expect(pullRes.status).toBe(200);
    const pullJson = (await pullRes.json()) as {
      available: boolean;
      fetched: number;
      queued: number;
      excluded: number;
    };
    expect(pullJson).toMatchObject({ available: true, fetched: 2, queued: 1, excluded: 1 });
    expect(pullJson).not.toHaveProperty('persisted');
    expect(pullJson).not.toHaveProperty('deduplicated');

    await obsSvc.flush();

    // 3. Inspect correlated trace: App http + App-observed core_http spans + real Core log event
    const detailRes = await fetch(`${baseUrl}/api/observability/traces/${traceId}`, {
      headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a' },
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      traceId: string;
      spans: Array<{ kind: string; name: string; status: string; isRemoteObserved?: boolean }>;
      logs: Array<{ source: string; originLabel?: string; message: string; occurredAt: string; ingestedAt?: string }>;
      incomplete: boolean;
      incompleteReasons: string[];
    };

    expect(detail.traceId).toBe(traceId);
    const coreHttpSpans = detail.spans.filter((s) => s.kind === 'core_http');
    expect(coreHttpSpans.length).toBeGreaterThanOrEqual(2);
    expect(coreHttpSpans.every((s) => s.isRemoteObserved === true)).toBe(true);
    expect(coreHttpSpans.some((s) => s.status === 'error' && s.name === 'core GET /api/v1/state')).toBe(true);

    const coreLogs = detail.logs.filter((l) => l.source === 'core');
    expect(coreLogs).toHaveLength(1);
    expect(coreLogs[0].originLabel).toBe('core_event');
    expect(coreLogs[0].occurredAt).toBe('2027-01-01T11:50:00.000Z');
    expect(coreLogs[0].message).toContain('Tuya LAN socket reset by peer');

    // Re-pulling the same Core logs deduplicates in DB without exposing global counts
    const rePullRes = await fetch(`${baseUrl}/api/observability/core-logs`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-a',
        'x-workspace-id': 'ws-a',
        'Content-Type': 'application/json',
        traceparent: tp,
      },
      body: JSON.stringify({ coreId: 'core-mock-1', limit: 20 }),
    });
    const rePullJson = (await rePullRes.json()) as { available: boolean; fetched: number; queued: number; excluded: number };
    expect(rePullJson).toMatchObject({ available: true, fetched: 2, queued: 1, excluded: 1 });
    expect(rePullJson).not.toHaveProperty('persisted');
    expect(rePullJson).not.toHaveProperty('deduplicated');

    // Concurrent pulls and DB outage return honest queued/excluded without misclassifying dropped writes
    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/api/observability/core-logs`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({ coreId: 'core-mock-1', limit: 20 }),
      }),
      fetch(`${baseUrl}/api/observability/core-logs`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({ coreId: 'core-mock-1', limit: 20 }),
      }),
    ]);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    const c1Json = (await c1.json()) as Record<string, unknown>;
    expect(c1Json).toMatchObject({ available: true, fetched: 2, queued: 1, excluded: 1 });
    expect(c1Json).not.toHaveProperty('persisted');
    expect(c1Json).not.toHaveProperty('deduplicated');

    const origInsert = obsRepo.insertLogBatch.bind(obsRepo);
    obsRepo.insertLogBatch = async () => {
      throw new Error('simulated DB outage');
    };
    try {
      const outageRes = await fetch(`${baseUrl}/api/observability/core-logs`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({ coreId: 'core-mock-1', limit: 20 }),
      });
      expect(outageRes.status).toBe(200);
      const outageJson = (await outageRes.json()) as Record<string, unknown>;
      expect(outageJson).toMatchObject({ available: true, fetched: 2, queued: 1, excluded: 1 });
      expect(outageJson).not.toHaveProperty('deduplicated');
    } finally {
      obsRepo.insertLogBatch = origInsert;
    }
  });

  it('hides global queue stats from summary, keeps actor-private spans hidden from collaborators, and masks Core pull errors', async () => {
    const sumRes = await fetch(`${baseUrl}/api/observability/summary`, {
      headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a' },
    });
    expect(sumRes.status).toBe(200);
    const sumJson = (await sumRes.json()) as Record<string, unknown>;
    expect(sumJson).not.toHaveProperty('droppedLogs');
    expect(sumJson).not.toHaveProperty('queueDepth');

    // Actor-private span & log for user-a in ws-a
    const tpActor = createTraceparent();
    obsSvc.recordSpan({
      spanId: 'actorspan0000001',
      traceId: tpActor.split('-')[1],
      workspaceId: 'ws-a',
      actorUserId: 'user-a',
      scope: 'actor',
      kind: 'auth',
      name: 'auth.session.refresh',
      status: 'error',
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 12,
    });
    await obsSvc.flush();

    // Collaborator cannot see user-a's actor-private span/trace
    membershipMap.set('ws-a:user-collab', 'collaborator');
    const collabTrace = await fetch(`${baseUrl}/api/observability/traces/${tpActor.split('-')[1]}`, {
      headers: { Authorization: 'Bearer tok-collab', 'x-workspace-id': 'ws-a' },
    });
    expect(collabTrace.status).toBe(404);

    // Owner user-a CAN see their own actor-private trace
    const ownerTrace = await fetch(`${baseUrl}/api/observability/traces/${tpActor.split('-')[1]}`, {
      headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a' },
    });
    expect(ownerTrace.status).toBe(200);

    // Client error defaults to actor-private (hidden from collaborator) and strips query strings
    const clientRes = await fetch(`${baseUrl}/api/observability/client-errors`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-a',
        'x-workspace-id': 'ws-a',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message: 'route test', route: '/settings/devices/bf1234567890abcdef?secret=leak_me' }),
    });
    expect(clientRes.status).toBe(202);
    await obsSvc.flush();
    const ownerLogsRes = await fetch(`${baseUrl}/api/observability/logs?source=browser`, {
      headers: { Authorization: 'Bearer tok-a', 'x-workspace-id': 'ws-a' },
    });
    const ownerLogsText = await ownerLogsRes.text();
    expect(ownerLogsText).not.toContain('leak_me');
    expect(ownerLogsText).toContain('/settings/devices/:id');

    const collabLogsRes = await fetch(`${baseUrl}/api/observability/logs?source=browser`, {
      headers: { Authorization: 'Bearer tok-collab', 'x-workspace-id': 'ws-a' },
    });
    const collabLogsJson = (await collabLogsRes.json()) as { items: Array<{ message: string }> };
    expect(collabLogsJson.items.some((i) => i.message.includes('route test'))).toBe(false);

    // Client error with a server-verified workspace traceId attaches to workspace scope
    const wsTraceTp = createTraceparent();
    const wsTraceId = wsTraceTp.split('-')[1];
    obsSvc.recordSpan({
      spanId: 'wsopspan00000001',
      traceId: wsTraceId,
      workspaceId: 'ws-a',
      actorUserId: 'user-a',
      scope: 'workspace',
      kind: 'http',
      name: 'POST /api/cores/:id/sync',
      status: 'error',
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 10,
    });
    await obsSvc.flush();

    const verifiedClientRes = await fetch(`${baseUrl}/api/observability/client-errors`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-a',
        'x-workspace-id': 'ws-a',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message: 'verified workspace ui failure', traceId: wsTraceId }),
    });
    expect(verifiedClientRes.status).toBe(202);
    await obsSvc.flush();

    const collabVerifiedRes = await fetch(`${baseUrl}/api/observability/logs?source=browser`, {
      headers: { Authorization: 'Bearer tok-collab', 'x-workspace-id': 'ws-a' },
    });
    const collabVerifiedJson = (await collabVerifiedRes.json()) as { items: Array<{ message: string }> };
    expect(collabVerifiedJson.items.some((i) => i.message.includes('verified workspace ui failure'))).toBe(true);
  });
});
