import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTraceparent, OBSERVABILITY_RETENTION_DAYS } from '@ruangkit/contracts';
import { PostgresDatabase } from '../../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../../src/infrastructure/migrations/index.ts';
import { ObservabilityRepository } from '../../../src/infrastructure/observability/ObservabilityRepository.ts';
import { ObservabilityService } from '../../../src/infrastructure/observability/ObservabilityService.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!TEST_DATABASE_URL)('Observability PostgreSQL + TimescaleDB (real DB)', () => {
  let db: PostgresDatabase;
  let repo: ObservabilityRepository;
  const schemaName = `test_obs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE SCHEMA ${schemaName}`);
    await setupDb.close();

    const config = resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL });
    db = new PostgresDatabase({ ...config, searchPath: schemaName });
    await db.runMigrations(ALL_MIGRATIONS);
    repo = new ObservabilityRepository(db);
  });

  afterAll(async () => {
    if (db) {
      await db.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => {});
      await db.close();
    }
  });

  it('registers observability_logs and observability_spans hypertables with native 7-day retention and preserves history policies', async () => {
    const hypertables = await db.query<{ hypertable_name: string }>(
      `SELECT hypertable_name FROM timescaledb_information.hypertables
       WHERE hypertable_schema = $1 ORDER BY hypertable_name`,
      [schemaName]
    );
    const names = hypertables.rows.map((r) => r.hypertable_name);
    expect(names).toContain('observability_logs');
    expect(names).toContain('observability_spans');
    expect(names).toContain('sensor_history_hourly');
    expect(names).toContain('energy_history');
    expect(names).toContain('activity_history');

    const jobs = await db.query<{ hypertable_name: string; config: { drop_after?: string } }>(
      `SELECT hypertable_name, config FROM timescaledb_information.jobs
       WHERE hypertable_schema = $1 AND application_name LIKE 'Retention Policy%'`,
      [schemaName]
    );
    const byTable = new Map(jobs.rows.map((r) => [r.hypertable_name, r.config.drop_after]));
    expect(byTable.get('observability_logs')).toBe('7 days');
    expect(byTable.get('observability_spans')).toBe('7 days');
    expect(byTable.get('sensor_history_hourly')).toBe('90 days');
    expect(byTable.get('energy_history')).toBe('90 days');
    expect(byTable.get('activity_history')).toBe('30 days');

    // Idempotent re-run
    await expect(db.runMigrations(ALL_MIGRATIONS)).resolves.toBeUndefined();
  });

  it('enforces workspace isolation, actor-only privacy, operator exclusion, Core deduplication, and 7-day read cutoff', async () => {
    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    const tpA = createTraceparent();
    const tpB = createTraceparent();
    const now = new Date();
    const eightDaysAgo = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000).toISOString();

    await svc.withSpan(
      { kind: 'http', name: 'GET /api/devices', traceparent: tpA, workspaceId: 'ws-a', actorUserId: 'user-a' },
      async () => {
        svc.logEvent({
          severity: 'error',
          source: 'http',
          eventName: 'http.error',
          message: 'Workspace A error',
          error: new Error('Boom A', { cause: new Error('Inner A') }),
          status: 500,
          emitStdout: false,
        });
      }
    );

    // Actor-private event for user-a in ws-a
    svc.logEvent({
      severity: 'info',
      source: 'nexus',
      eventName: 'auth.login',
      message: 'User A personal auth event',
      workspaceId: 'ws-a',
      actorUserId: 'user-a',
      scope: 'actor',
      emitStdout: false,
    });

    // Operator-only event
    svc.logEvent({
      severity: 'error',
      source: 'app',
      eventName: 'operator.startup',
      message: 'Global operator event',
      scope: 'operator',
      emitStdout: false,
    });

    // Workspace B event
    svc.logEvent({
      severity: 'error',
      source: 'http',
      eventName: 'http.error',
      message: 'Workspace B secret error',
      traceparent: tpB,
      workspaceId: 'ws-b',
      actorUserId: 'user-b',
      scope: 'workspace',
      emitStdout: false,
    });

    // Expired event (>7 days)
    svc.logEvent({
      severity: 'error',
      source: 'http',
      eventName: 'http.expired',
      message: 'Expired 8-day-old error',
      occurredAt: eightDaysAgo,
      workspaceId: 'ws-a',
      actorUserId: 'user-a',
      scope: 'workspace',
      emitStdout: false,
    });

    // Duplicate Core log
    svc.ingestCoreLog('ws-a', 'core-1', {
      id: 'c-log-1',
      coreId: 'core-1',
      timestamp: now.toISOString(),
      level: 'warn',
      module: 'mqtt',
      message: 'Core MQTT reconnect',
      traceparent: tpA,
    });
    svc.ingestCoreLog('ws-a', 'core-1', {
      id: 'c-log-1',
      coreId: 'core-1',
      timestamp: now.toISOString(),
      level: 'warn',
      module: 'mqtt',
      message: 'Core MQTT reconnect',
      traceparent: tpA,
    });

    await svc.flush();
    await svc.close();

    // Workspace A owner sees ws-a + own actor event + 1 deduplicated core log, never ws-b, operator, or expired
    const logsA = await repo.queryLogs({ userId: 'user-a', workspaceId: 'ws-a' }, {
      from: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(logsA.clampedToRetention).toBe(true);
    expect(logsA.retentionDays).toBe(OBSERVABILITY_RETENTION_DAYS);
    const messagesA = logsA.items.map((i) => i.message);
    expect(messagesA).toContain('Workspace A error');
    expect(messagesA).toContain('User A personal auth event');
    expect(messagesA.filter((m) => m === 'Core MQTT reconnect')).toHaveLength(1);
    expect(messagesA).not.toContain('Workspace B secret error');
    expect(messagesA).not.toContain('Global operator event');
    expect(messagesA).not.toContain('Expired 8-day-old error');

    // Invited collaborator user-c in ws-a sees workspace events but NOT user-a's actor-private event
    const logsC = await repo.queryLogs({ userId: 'user-c', workspaceId: 'ws-a' });
    const messagesC = logsC.items.map((i) => i.message);
    expect(messagesC).toContain('Workspace A error');
    expect(messagesC).not.toContain('User A personal auth event');

    // Workspace B cannot look up Workspace A trace by guessed traceId
    const traceFromB = await repo.getTraceDetail({ userId: 'user-b', workspaceId: 'ws-b' }, tpA.split('-')[1]);
    expect(traceFromB).toBeNull();

    // Workspace A can look up by 8-char prefix
    const traceFromA = await repo.getTraceDetail({ userId: 'user-a', workspaceId: 'ws-a' }, tpA.split('-')[1].slice(0, 8));
    expect(traceFromA).not.toBeNull();
    expect(traceFromA!.spans).toHaveLength(1);
    expect(traceFromA!.logs.some((l) => l.causeChain?.[0]?.message === 'Inner A')).toBe(true);
  });
});
