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

  it('paginates activity with keyset cursor across duplicate timestamps, concurrent inserts, filters, isolation, and rejects malformed cursors', async () => {
    const users = new PostgresUserRepository(db);
    await users.save({
      id: 'u-hist-cursor',
      name: 'Cursor Owner',
      email: 'hist-cursor@example.com',
      passwordHash: 'h',
      role: 'Member',
    });
    await users.save({
      id: 'u-hist-b',
      name: 'Other Owner',
      email: 'hist-b@example.com',
      passwordHash: 'h',
      role: 'Member',
    });

    const dupTs = '2027-01-01T05:00:00.000Z';
    // Insert 3 events with identical timestamp and 1 older event, plus 1 in workspace B
    await history.recordActivity({
      ownerId: 'u-hist-cursor',
      eventId: 'ev-a1',
      bucketTimeIso: dupTs,
      title: 'Lamp 1',
      roomName: 'Room A',
      kind: 'MQTT',
      detail: 't/1',
      outcome: 'On',
      badgeTone: 'green',
    });
    await history.recordActivity({
      ownerId: 'u-hist-cursor',
      eventId: 'ev-a2',
      bucketTimeIso: dupTs,
      title: 'Lamp 2',
      roomName: 'Room A',
      kind: 'MQTT',
      detail: 't/2',
      outcome: 'On',
      badgeTone: 'green',
    });
    await history.recordActivity({
      ownerId: 'u-hist-cursor',
      eventId: 'ev-a3',
      bucketTimeIso: dupTs,
      title: 'Scene Morning',
      roomName: 'Room A',
      kind: 'Scene',
      detail: 'morning',
      outcome: 'Run',
      badgeTone: 'blue',
    });
    await history.recordActivity({
      ownerId: 'u-hist-cursor',
      eventId: 'ev-a0',
      bucketTimeIso: '2027-01-01T04:00:00.000Z',
      title: 'Lamp 0',
      roomName: 'Room A',
      kind: 'MQTT',
      detail: 't/0',
      outcome: 'Off',
      badgeTone: 'neutral',
    });
    await history.recordActivity({
      ownerId: 'u-hist-b',
      eventId: 'ev-b1',
      bucketTimeIso: dupTs,
      title: 'Secret Workspace B',
      roomName: 'Room B',
      kind: 'MQTT',
      detail: 't/b',
      outcome: 'On',
      badgeTone: 'green',
    });

    // Page 1 (pageSize=2)
    const p1 = await history.queryActivity('u-hist-cursor', { pageSize: 2 });
    expect(p1.items.map((i) => i.id)).toEqual(['ev-a3', 'ev-a2']);
    expect(p1.nextCursor).toBeTruthy();

    // Concurrent newer insert arrives before fetching page 2
    await history.recordActivity({
      ownerId: 'u-hist-cursor',
      eventId: 'ev-a4-new',
      bucketTimeIso: '2027-01-01T06:00:00.000Z',
      title: 'Lamp 4',
      roomName: 'Room A',
      kind: 'MQTT',
      detail: 't/4',
      outcome: 'On',
      badgeTone: 'green',
    });

    // Cursor page 2 must NOT duplicate ev-a2 or skip ev-a1 despite concurrent insert & duplicate timestamps
    const p2 = await history.queryActivity('u-hist-cursor', { pageSize: 2, cursor: p1.nextCursor! });
    expect(p2.items.map((i) => i.id)).toEqual(['ev-a1', 'ev-a0']);
    expect(p2.nextCursor).toBeNull();

    // Filtering + workspace isolation
    const filtered = await history.queryActivity('u-hist-cursor', { source: 'MQTT', search: 'Lamp', pageSize: 10 });
    expect(filtered.items.some((i) => i.id === 'ev-b1')).toBe(false);
    expect(filtered.items.some((i) => i.id === 'ev-a3')).toBe(false);
    expect(filtered.items).toHaveLength(4);

    // HTTP route rejects malformed cursor with 422
    const express = (await import('express')).default;
    const { registerHistoryRoutes } = await import('../../src/features/history/historyRoutes.ts');
    const { TraceErrorLogger } = await import('../../src/infrastructure/TraceErrorLogger.ts');
    const app = express();
    registerHistoryRoutes(app, {
      authenticateBearer: async () => ({ id: 'u-hist-cursor' }),
      historyRepo: history,
      traceLogger: new TraceErrorLogger(),
    });
    const srv = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (srv.address() as { port: number }).port;
      const badRes = await fetch(`http://127.0.0.1:${port}/api/v1/history/activity?cursor=not-a-valid-cursor`, {
        headers: { Authorization: 'Bearer tok' },
      });
      expect(badRes.status).toBe(422);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
