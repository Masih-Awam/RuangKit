import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTraceparent } from '@ruangkit/contracts';
import { PostgresDatabase } from '../../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../../src/infrastructure/migrations/index.ts';
import { ObservabilityRepository } from '../../../src/infrastructure/observability/ObservabilityRepository.ts';
import { ObservabilityService } from '../../../src/infrastructure/observability/ObservabilityService.ts';
import { createInitialAppState } from '../../../src/domain/workspaceFactory.ts';
import { ingestMqttPacketIntoState } from '../../../src/features/telemetry/telemetryMappers.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!TEST_DATABASE_URL)('Observability 4/4: retention, caps, and telemetry non-amplification', () => {
  let db: PostgresDatabase;
  let repo: ObservabilityRepository;
  const schemaName = `test_obs_ret_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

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

  it('drops expired >7d chunks via native TimescaleDB retention job while preserving fresh data and sensor history', async () => {
    const now = Date.now();
    const nineDaysAgo = new Date(now - 9 * 24 * 60 * 60 * 1000).toISOString();
    const freshNow = new Date(now - 60 * 1000).toISOString();

    // Seed an owning user + control sensor_history_hourly row (9 days old, 90d retention)
    await db.query(
      `INSERT INTO users (id, email, name, role) VALUES ('u-ret', 'ret@example.com', 'Ret', 'Member') ON CONFLICT DO NOTHING`
    );
    await db.query(
      `INSERT INTO sensor_history_hourly (bucket_time, owner_id, source_key, value_avg, sample_count)
       VALUES ($1, 'u-ret', 'temp:1', 24.5, 10)`,
      [nineDaysAgo]
    );

    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    const tpOld = createTraceparent();
    const tpFresh = createTraceparent();

    svc.logEvent({
      severity: 'error',
      source: 'http',
      eventName: 'http.old',
      message: 'Expired 9d log',
      occurredAt: nineDaysAgo,
      traceparent: tpOld,
      workspaceId: 'u-ret',
      scope: 'workspace',
      emitStdout: false,
    });
    svc.logEvent({
      severity: 'error',
      source: 'http',
      eventName: 'http.fresh',
      message: 'Fresh 1m log',
      occurredAt: freshNow,
      traceparent: tpFresh,
      workspaceId: 'u-ret',
      scope: 'workspace',
      emitStdout: false,
    });

    svc.recordSpan({
      spanId: 'oldspan000000001',
      traceId: tpOld.split('-')[1],
      workspaceId: 'u-ret',
      scope: 'workspace',
      kind: 'http',
      name: 'GET /old',
      status: 'error',
      startedAt: nineDaysAgo,
      endedAt: nineDaysAgo,
      durationMs: 12,
    });
    svc.recordSpan({
      spanId: 'freshspan0000001',
      traceId: tpFresh.split('-')[1],
      workspaceId: 'u-ret',
      scope: 'workspace',
      kind: 'http',
      name: 'GET /fresh',
      status: 'ok',
      startedAt: freshNow,
      endedAt: freshNow,
      durationMs: 8,
    });

    await svc.flush();
    await svc.close();

    // Run native TimescaleDB retention jobs for observability_logs and observability_spans
    const jobs = await db.query<{ job_id: number; hypertable_name: string }>(
      `SELECT job_id, hypertable_name FROM timescaledb_information.jobs
       WHERE hypertable_schema = $1
         AND hypertable_name IN ('observability_logs', 'observability_spans')
         AND application_name LIKE 'Retention Policy%'`,
      [schemaName]
    );
    expect(jobs.rows).toHaveLength(2);
    for (const job of jobs.rows) {
      await db.query(`CALL run_job($1)`, [job.job_id]);
    }

    const remainingLogs = await db.query<{ message: string }>(`SELECT message FROM observability_logs`);
    expect(remainingLogs.rows.map((r) => r.message)).toEqual(['Fresh 1m log']);

    const remainingSpans = await db.query<{ name: string }>(`SELECT name FROM observability_spans`);
    expect(remainingSpans.rows.map((r) => r.name)).toEqual(['GET /fresh']);

    // Sensor history 9-day-old row must remain untouched
    const sensorRows = await db.query<{ source_key: string }>(`SELECT source_key FROM sensor_history_hourly`);
    expect(sensorRows.rows).toHaveLength(1);
  });

  it('enforces per-workspace and global storage caps without blocking and emits zero records for routine telemetry', async () => {
    const svc = new ObservabilityService({ repo, flushIntervalMs: 60_000 });
    for (let i = 0; i < 15; i++) {
      svc.logEvent({
        severity: 'info',
        source: 'http',
        eventName: 'http.cap',
        message: `cap-log-${i}`,
        workspaceId: 'ws-cap',
        scope: 'workspace',
        emitStdout: false,
      });
    }
    await svc.flush();

    const deleted = await repo.enforceStorageCaps(
      { maxGlobalLogs: 100, maxWorkspaceLogs: 5, maxGlobalSpans: 100, maxWorkspaceSpans: 5 },
      ['ws-cap']
    );
    expect(deleted.deletedLogs).toBe(10);

    const afterCap = await repo.queryLogs({ userId: 'u-cap', workspaceId: 'ws-cap' });
    expect(afterCap.items).toHaveLength(5);

    // High-volume routine MQTT telemetry traffic must produce ZERO observability records
    const beforeCount = svc.getStats().queueDepth;
    let state = createInitialAppState({ name: 'Cap', email: 'cap@example.com' });
    for (let i = 0; i < 500; i++) {
      const res = ingestMqttPacketIntoState(state, {
        coreId: 'core-1',
        topic: 'zigbee2mqtt/sensor_1',
        payloadText: JSON.stringify({ temperature: 22.5 + (i % 5) * 0.1, humidity: 55 }),
        receivedAtIso: new Date().toISOString(),
      });
      if (res) state = res.nextState;
    }
    await svc.flush();
    await svc.close();

    expect(svc.getStats().queueDepth).toBe(beforeCount);
    const afterTelemetry = await repo.queryLogs({ userId: 'u-cap', workspaceId: 'ws-cap' });
    expect(afterTelemetry.items).toHaveLength(5);
  });
});
