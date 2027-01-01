import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../src/infrastructure/migrations/index.ts';
import { PostgresUserRepository } from '../../src/infrastructure/PostgresRepositories.ts';
import { PostgresHistoryRepository } from '../../src/infrastructure/PostgresHistoryRepository.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!TEST_DATABASE_URL)('PostgresHistoryRepository (TimescaleDB hypertables)', () => {
  let db: PostgresDatabase;
  let history: PostgresHistoryRepository;
  const schemaName = `test_hist_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE SCHEMA ${schemaName}`);
    await setupDb.close();

    const config = resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL });
    db = new PostgresDatabase({ ...config, searchPath: schemaName });
    await db.runMigrations(ALL_MIGRATIONS);

    const users = new PostgresUserRepository(db);
    await users.save({
      id: 'u-hist',
      name: 'History Owner',
      email: 'hist@example.com',
      passwordHash: 'h',
      role: 'Member',
    });
    history = new PostgresHistoryRepository(db);
  });

  afterAll(async () => {
    if (db) {
      await db.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => {});
      await db.close();
    }
  });

  it('persists and dedupes committed dashboard history sources', async () => {
    await history.setDashboardHistorySources('u-hist', [
      {
        sourceKey: 'device:core1:mqtt:dev1:temp',
        targetType: 'device',
        coreId: 'core1',
        adapterMode: 'mqtt',
        targetId: 'dev1',
        propertyKey: 'temp',
        endpoint: '',
        unit: 'C',
        kind: 'sensor',
      },
      {
        sourceKey: 'device:core1:mqtt:dev1:temp',
        targetType: 'device',
        coreId: 'core1',
        adapterMode: 'mqtt',
        targetId: 'dev1',
        propertyKey: 'temp',
        endpoint: '',
        unit: 'C',
        kind: 'sensor',
      },
    ]);

    const saved = await history.getDashboardHistorySources('u-hist');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.sourceKey).toBe('device:core1:mqtt:dev1:temp');
  });

  it('stores one hourly row for sensor & energy with reset/gap flags', async () => {
    const bucket = '2027-01-01T01:00:00.000Z';
    await history.upsertHourlySensor({
      bucketTimeIso: bucket,
      ownerId: 'u-hist',
      sourceKey: 'device:core1:mqtt:dev1:temp',
      valueAvg: 24.5,
      valueMin: 24.0,
      valueMax: 25.0,
      valueLast: 24.8,
      sampleCount: 3600,
      unit: 'C',
    });

    await history.upsertHourlyEnergy({
      bucketTimeIso: bucket,
      ownerId: 'u-hist',
      sourceKey: 'device:core1:mqtt:meter1:energy',
      wattsAvg: 120,
      wattsMin: 100,
      wattsMax: 150,
      wattsLast: 110,
      kwhDelta: 3,
      counterStart: 100,
      counterEnd: 2,
      sampleCount: 60,
      hasReset: true,
      hasGap: true,
    });

    const energy = await history.queryEnergy('u-hist', {
      sourceKey: 'device:core1:mqtt:meter1:energy',
      bucket: 'hour',
    });
    expect(energy.series).toHaveLength(1);
    expect(energy.series[0]?.kwhDelta).toBe(3);
    expect(energy.series[0]?.hasReset).toBe(true);
    expect(energy.series[0]?.hasGap).toBe(true);
  });

  it('paginates activity_history on server (>100 rows) with accurate total', async () => {
    for (let i = 0; i < 105; i++) {
      await history.recordActivity({
        bucketTimeIso: new Date(Date.UTC(2027, 0, 1, 0, 0, i)).toISOString(),
        ownerId: 'u-hist',
        eventId: `evt-${String(i).padStart(3, '0')}`,
        kind: 'command',
        title: `Event ${i}`,
        detail: 'ok',
        outcome: 'ok',
      });
    }

    const page1 = await history.queryActivity('u-hist', { page: 1, pageSize: 20 });
    expect(page1.total).toBe(105);
    expect(page1.items).toHaveLength(20);

    const page6 = await history.queryActivity('u-hist', { page: 6, pageSize: 20 });
    expect(page6.total).toBe(105);
    expect(page6.items).toHaveLength(5);
  });

  it('verifies TimescaleDB extension, retention policies, 3600-sample hourly aggregation, and energy query filtering', async () => {
    const ext = await db.query<{ extname: string; extversion: string }>(
      "SELECT extname, extversion FROM pg_extension WHERE extname = 'timescaledb'"
    );
    expect(ext.rows[0]?.extname).toBe('timescaledb');

    const retention = await db.query<{ hypertable_name: string; config: Record<string, unknown> }>(
      `SELECT hypertable_name, config
       FROM timescaledb_information.jobs
       WHERE proc_name = 'policy_retention'`
    );
    expect(retention.rows.length).toBeGreaterThanOrEqual(3);

    await history.setDashboardHistorySources('u-hist', [
      {
        sourceKey: 'device:c1:mqtt:temp1:temperature:',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'temp1',
        propertyKey: 'temperature',
        endpoint: '',
        unit: '°C',
        kind: 'sensor',
      },
      {
        sourceKey: 'device:c1:mqtt:plug1:wattage:',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'plug1',
        propertyKey: 'wattage',
        endpoint: '',
        unit: 'W',
        kind: 'energy',
      },
    ]);

    const t0 = Date.UTC(2027, 0, 2, 14, 0, 0);
    const samples = [];
    for (let i = 0; i < 3600; i++) {
      samples.push({
        targetType: 'device' as const,
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'temp1',
        propertyKey: 'temperature',
        value: 20 + (i % 5),
        observedAtIso: new Date(t0 + i * 1000).toISOString(),
      });
      samples.push({
        targetType: 'device' as const,
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'unselected-dev',
        propertyKey: 'temperature',
        value: 99,
        observedAtIso: new Date(t0 + i * 1000).toISOString(),
      });
    }
    samples.push({
      targetType: 'device' as const,
      coreId: 'c1',
      adapterMode: 'mqtt',
      targetId: 'plug1',
      propertyKey: 'wattage',
      value: 250,
      observedAtIso: new Date(t0 + 1000).toISOString(),
    });

    await history.recordObservedSamples('u-hist', samples);
    await history.flushCompletedHours(new Date(t0 + 3600_000).toISOString());

    const sensorRes = await history.querySensor('u-hist', {
      sourceKey: 'device:c1:mqtt:temp1:temperature:',
    });
    expect(sensorRes.series).toHaveLength(1);
    expect(sensorRes.series[0]?.sampleCount).toBe(3600);
    expect(sensorRes.series[0]?.valueMin).toBe(20);
    expect(sensorRes.series[0]?.valueMax).toBe(24);

    const plugEnergy = await history.queryEnergy('u-hist', {
      deviceId: 'plug1',
      bucket: 'hour',
    });
    expect(plugEnergy.series).toHaveLength(1);
    expect(plugEnergy.series[0]?.avgWatt).toBe(250);
    expect(plugEnergy.series[0]?.kwhDelta).toBeNull();
  });
});
