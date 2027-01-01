import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import { createInitialAppState } from '../../../src/domain/workspaceFactory.ts';
import { extractObservedHistorySamples } from '../../../src/domain/historyObservationExtractor.ts';
import { PostgresHistoryRepository } from '../../../src/infrastructure/PostgresHistoryRepository.ts';
import { registerHistoryRoutes } from '../../../src/features/history/historyRoutes.ts';
import { TraceErrorLogger } from '../../../src/infrastructure/TraceErrorLogger.ts';
import { WorkspaceRuntimeUseCases } from '../../../src/features/workspace/WorkspaceRuntimeUseCases.ts';
import type { ICoreRegistry, IUserRepository, IWorkspaceRepository, ObservedHistorySample } from '../../../src/domain/ports.ts';
import type { PostgresDatabase } from '../../../src/infrastructure/PostgresDatabase.ts';

function createMockHistoryDb(opts: { failNextUpsert?: boolean } = {}) {
  const selections = new Map<string, Array<Record<string, unknown>>>();
  const revisions = new Map<string, number>();
  const sensorRows: Array<Record<string, unknown>> = [];
  const energyRows: Array<Record<string, unknown>> = [];
  const activityRows: Array<Record<string, unknown>> = [];
  let failUpsert = Boolean(opts.failNextUpsert);

  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('SELECT revision::text AS revision FROM dashboard_history_revisions')) {
        const rev = revisions.get(params[0] as string) ?? 0;
        return { rows: rev ? [{ revision: String(rev) }] : [] };
      }
      if (sql.includes('INSERT INTO dashboard_history_revisions')) {
        const ownerId = params[0] as string;
        const nextRev = (revisions.get(ownerId) ?? 0) + 1;
        revisions.set(ownerId, nextRev);
        return { rows: [{ revision: String(nextRev) }] };
      }
      if (sql.includes('DELETE FROM dashboard_history_sources')) {
        selections.set(params[0] as string, []);
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO dashboard_history_sources')) {
        const [owner_id, source_key, target_type, core_id, adapter_mode, target_id, property_key, endpoint, unit, kind] = params;
        const list = selections.get(owner_id as string) ?? [];
        list.push({ source_key, target_type, core_id, adapter_mode, target_id, property_key, endpoint, unit, kind });
        selections.set(owner_id as string, list);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const db = {
    withTransaction: async <T>(fn: (c: typeof client) => Promise<T>): Promise<T> => fn(client),
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM dashboard_history_sources')) {
        return { rows: selections.get(params[0] as string) ?? [] };
      }
      if (sql.includes('FROM dashboard_history_revisions')) {
        const rev = revisions.get(params[0] as string) ?? 0;
        return { rows: rev ? [{ revision: String(rev) }] : [] };
      }
      if (sql.includes('INSERT INTO sensor_history_hourly')) {
        if (failUpsert) {
          failUpsert = false;
          throw new Error('simulated DB outage');
        }
        const [bucket_time, owner_id, source_key, value_avg, value_min, value_max, value_last, sample_count, unit] = params;
        const exists = sensorRows.some((r) => r.bucket_time === bucket_time && r.owner_id === owner_id && r.source_key === source_key);
        if (!exists) {
          sensorRows.push({ bucket_time, owner_id, source_key, value_avg, value_min, value_max, value_last, sample_count, unit });
        }
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO energy_history')) {
        if (failUpsert) {
          failUpsert = false;
          throw new Error('simulated DB outage');
        }
        const [bucket_time, owner_id, source_key, watts_avg, watts_min, watts_max, watts_last, kwh_delta, counter_start, counter_end, sample_count, has_reset, has_gap] = params;
        const exists = energyRows.some((r) => r.bucket_time === bucket_time && r.owner_id === owner_id && r.source_key === source_key);
        if (!exists) {
          energyRows.push({ bucket_time, owner_id, source_key, watts_avg, watts_min, watts_max, watts_last, kwh_delta, counter_start, counter_end, sample_count, has_reset, has_gap });
        }
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO activity_history')) {
        const [bucket_time, owner_id, event_id, kind, title, detail, outcome, trace_id, source_id] = params;
        if (!activityRows.some((r) => r.bucket_time === bucket_time && r.owner_id === owner_id && r.event_id === event_id)) {
          activityRows.push({ bucket_time, owner_id, event_id, kind, title, detail, outcome, trace_id, source_id });
        }
        return { rows: [] };
      }
      return { rows: [] };
    },
  } as unknown as PostgresDatabase;

  return { db, sensorRows, energyRows, activityRows, setFailUpsert: (v: boolean) => { failUpsert = v; } };
}

describe('HistoryIngestion & selection policy', () => {
  it('ingests 3600 fresh selected samples into 1 hourly row, ignores unselected, stale, duplicate, and records zero', async () => {
    const { db, sensorRows } = createMockHistoryDb();
    const repo = new PostgresHistoryRepository(db);

    await repo.setDashboardHistorySources('u1', [
      {
        sourceKey: 'device:c1:mqtt:dev-temp:temperature:',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'dev-temp',
        propertyKey: 'temperature',
        endpoint: '',
        unit: '°C',
        kind: 'sensor',
      },
    ]);

    const t0 = Date.UTC(2027, 0, 1, 10, 0, 0);
    const samples: ObservedHistorySample[] = [];
    for (let i = 0; i < 3600; i++) {
      samples.push({
        targetType: 'device' as const,
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'dev-temp',
        propertyKey: 'temperature',
        value: i === 0 ? 0 : 20 + (i % 10),
        observedAtIso: new Date(t0 + i * 1000).toISOString(),
      });
      // Unselected device: must produce 0 rows
      samples.push({
        targetType: 'device' as const,
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'dev-unselected',
        propertyKey: 'temperature',
        value: 99,
        observedAtIso: new Date(t0 + i * 1000).toISOString(),
      });
    }
    // Duplicate & out-of-order stale & NaN
    samples.push({
      targetType: 'device',
      coreId: 'c1',
      adapterMode: 'mqtt',
      targetId: 'dev-temp',
      propertyKey: 'temperature',
      value: 50,
      observedAtIso: new Date(t0 + 1000).toISOString(),
    });
    samples.push({
      targetType: 'device',
      coreId: 'c1',
      adapterMode: 'mqtt',
      targetId: 'dev-temp',
      propertyKey: 'temperature',
      value: Number.NaN,
      observedAtIso: new Date(t0 + 3600_000 - 500).toISOString(),
    });

    await repo.recordObservedSamples('u1', samples);
    // Flush without any next packet
    await repo.flushCompletedHours(new Date(Date.UTC(2027, 0, 1, 11, 0, 0)).toISOString());

    expect(sensorRows).toHaveLength(1);
    expect(sensorRows[0]?.sample_count).toBe(3600);
    expect(sensorRows[0]?.value_min).toBe(0);
    expect(sensorRows[0]?.value_max).toBe(29);
    expect(sensorRows[0]?.source_key).toBe('device:c1:mqtt:dev-temp:temperature:');
  });

  it('handles W-only null kWh, counter reset 100->101->0->2, cross-hour baseline, and DB retry', async () => {
    const { db, energyRows, setFailUpsert } = createMockHistoryDb();
    const repo = new PostgresHistoryRepository(db);

    await repo.setDashboardHistorySources('u1', [
      {
        sourceKey: 'device:c1:tuya_local:plug-w:wattage:',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'tuya_local',
        targetId: 'plug-w',
        propertyKey: 'wattage',
        endpoint: '',
        unit: 'W',
        kind: 'energy',
      },
      {
        sourceKey: 'device:c1:mqtt:meter-1:wattage:',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 'meter-1',
        propertyKey: 'wattage',
        endpoint: '',
        unit: 'W',
        kind: 'energy',
      },
    ]);

    const h1 = Date.UTC(2027, 0, 1, 10, 0, 0);
    await repo.recordObservedSamples('u1', [
      { targetType: 'device', coreId: 'c1', adapterMode: 'tuya_local', targetId: 'plug-w', propertyKey: 'wattage', value: 120, observedAtIso: new Date(h1 + 1000).toISOString() },
      { targetType: 'device', coreId: 'c1', adapterMode: 'mqtt', targetId: 'meter-1', propertyKey: 'wattage', value: 500, kwhCounter: 100, observedAtIso: new Date(h1 + 1000).toISOString() },
      { targetType: 'device', coreId: 'c1', adapterMode: 'mqtt', targetId: 'meter-1', propertyKey: 'wattage', value: 500, kwhCounter: 101, observedAtIso: new Date(h1 + 2000).toISOString() },
      { targetType: 'device', coreId: 'c1', adapterMode: 'mqtt', targetId: 'meter-1', propertyKey: 'wattage', value: 500, kwhCounter: 0, observedAtIso: new Date(h1 + 3000).toISOString() },
      { targetType: 'device', coreId: 'c1', adapterMode: 'mqtt', targetId: 'meter-1', propertyKey: 'wattage', value: 500, kwhCounter: 2, observedAtIso: new Date(h1 + 4000).toISOString() },
    ]);

    // Simulate DB outage on first flush, then retry
    setFailUpsert(true);
    await expect(repo.flushCompletedHours(new Date(h1 + 3600_000).toISOString())).rejects.toThrow(/simulated DB outage/);
    expect(energyRows).toHaveLength(0);

    await repo.flushCompletedHours(new Date(h1 + 3600_000).toISOString());
    expect(energyRows).toHaveLength(2);

    const wOnly = energyRows.find((r) => r.source_key === 'device:c1:tuya_local:plug-w:wattage:');
    expect(wOnly?.kwh_delta).toBeNull();
    expect(wOnly?.counter_start).toBeNull();
    expect(wOnly?.counter_end).toBeNull();

    const meter = energyRows.find((r) => r.source_key === 'device:c1:mqtt:meter-1:wattage:');
    expect(meter?.kwh_delta).toBe(3);
    expect(meter?.has_reset).toBe(true);
    expect(meter?.has_gap).toBe(true);
  });

  it('discards incomplete bucket on removal, does not backfill on re-add, and does not write on workspace.set', async () => {
    const { db, sensorRows } = createMockHistoryDb();
    const repo = new PostgresHistoryRepository(db);

    const baseState = createInitialAppState({ name: 'U1', email: 'u1@test.com' }, []);
    const workspaces = new Map([['u1', baseState]]);
    const workspaceRepo: IWorkspaceRepository = {
      get: async (id) => workspaces.get(id),
      set: async (id, st) => { workspaces.set(id, st); },
      entries: async () => [...workspaces.entries()].map(([userId, state]) => ({ userId, state })),
    };
    const userRepo: IUserRepository = {
      findByEmail: async () => undefined,
      findById: async () => undefined,
      hasAdministrator: async () => false,
      createAdministratorIfNone: async () => false,
      save: async () => undefined,
    };
    const coreRegistry = {
      listNodes: () => [],
      getClient: () => undefined,
      findClientByCoreKey: () => undefined,
      getDefaultCoreId: () => 'c1',
      addOrConfigureCore: vi.fn(),
      removeCore: vi.fn(),
      getAllCachedLogs: async () => [],
      clearAllCachedLogs: async () => undefined,
      onStatus: () => () => undefined,
      onLog: () => () => undefined,
      onMqttPacket: () => () => undefined,
      onMqttStatus: () => () => undefined,
      onTuyaLocalData: () => () => undefined,
      onTuyaLocalConnection: () => () => undefined,
      onZigbeeData: () => () => undefined,
      onSnapshot: () => () => undefined,
    } as unknown as ICoreRegistry;

    const runtime = new WorkspaceRuntimeUseCases(workspaceRepo, userRepo, coreRegistry, undefined, repo);

    await repo.setDashboardHistorySources('u1', [
      {
        sourceKey: 'device:c1:mqtt:s1:temperature:',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 's1',
        propertyKey: 'temperature',
        endpoint: '',
        unit: '°C',
        kind: 'sensor',
      },
    ]);

    // Profile/status save via workspaceRepo.set must produce 0 samples
    await runtime.workspaceRepo.set('u1', { ...baseState, profile: { ...baseState.profile, name: 'Updated' } });

    const h1 = Date.UTC(2027, 0, 1, 10, 0, 0);
    await repo.recordObservedSamples('u1', [
      { targetType: 'device', coreId: 'c1', adapterMode: 'mqtt', targetId: 's1', propertyKey: 'temperature', value: 22, observedAtIso: new Date(h1 + 1000).toISOString() },
    ]);

    // Remove source before hour completes -> pending buffer discarded
    await repo.setDashboardHistorySources('u1', []);
    await repo.flushCompletedHours(new Date(h1 + 3600_000).toISOString());
    expect(sensorRows).toHaveLength(0);

    // Re-add source -> no backfill of old hour
    await repo.setDashboardHistorySources('u1', [
      {
        sourceKey: 'device:c1:mqtt:s1:temperature:',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'mqtt',
        targetId: 's1',
        propertyKey: 'temperature',
        endpoint: '',
        unit: '°C',
        kind: 'sensor',
      },
    ]);
    await repo.flushCompletedHours(new Date(h1 + 3600_000).toISOString());
    expect(sensorRows).toHaveLength(0);
  });

  it('validates catalog sources, rejects invalid/write-only/non-numeric, and enforces revision conflicts on PUT /selection', async () => {
    const { db } = createMockHistoryDb();
    const repo = new PostgresHistoryRepository(db);
    const state = createInitialAppState({ name: 'U1', email: 'u1@test.com' }, []);
    state.devices.push({
      id: 'd1',
      name: 'Meter',
      roomId: 'r1',
      category: 'meters',
      protocol: 'mqtt',
      isOn: true,
      isFavorite: false,
      online: true,
      wattage: 100,
      lastSeen: new Date().toISOString(),
      coreId: 'c1',
      metrics: { volt: 230 },
    });
    state.microcontrollers.push({
      id: 'mcu-1',
      name: 'MCU',
      boardModel: 'ESP32-S3',
      roomId: 'r1',
      firmware: '1.0',
      ipAddress: '10.0.0.1',
      macAddress: 'AA:BB:CC:DD:EE:FF',
      authToken: 'tok',
      online: true,
      rssi: -50,
      uptime: '1h',
      freeHeapKb: 100,
      coreId: 'c1',
      mapX: 0,
      mapY: 0,
      pins: [
        { pin: 'V1', label: 'Temp', dataType: 'float', direction: 'input', value: 25, unit: '°C', lastUpdated: new Date().toISOString() },
        { pin: 'V2', label: 'Relay', dataType: 'boolean', direction: 'output', value: false, lastUpdated: new Date().toISOString() },
      ],
    });

    const app = express();
    app.use(express.json());
    registerHistoryRoutes(app, {
      authenticateBearer: async (tok) => (tok === 'valid' ? { id: 'u1' } : null),
      historyRepo: repo,
      workspaceRepo: { get: async (id) => (id === 'u1' ? state : undefined), set: async () => undefined, entries: async () => [] },
      traceLogger: new TraceErrorLogger(),
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // Reject write-only/boolean pin
      const badRes = await fetch(`${baseUrl}/api/v1/history/selection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        body: JSON.stringify({ sources: [{ targetType: 'virtualPin', targetId: 'mcu-1', propertyKey: 'V2' }] }),
      });
      expect(badRes.status).toBe(422);

      // Reject unknown device
      const unknownRes = await fetch(`${baseUrl}/api/v1/history/selection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        body: JSON.stringify({ sources: [{ targetType: 'device', targetId: 'foreign-dev', propertyKey: 'wattage' }] }),
      });
      expect(unknownRes.status).toBe(422);

      // Accept valid catalog sources
      const okRes = await fetch(`${baseUrl}/api/v1/history/selection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        body: JSON.stringify({
          sources: [
            { targetType: 'device', targetId: 'd1', propertyKey: 'wattage' },
            { targetType: 'virtualPin', targetId: 'mcu-1', propertyKey: 'V1' },
          ],
        }),
      });
      expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { revision: number; sources: Array<{ kind: string }> };
    expect(okBody.revision).toBe(1);
    expect(okBody.sources).toHaveLength(2);
    expect(okBody.sources[0].kind).toBe('energy');
    expect(okBody.sources[1].kind).toBe('sensor');

    // Concurrent/stale revision conflict -> 409
    const conflictRes = await fetch(`${baseUrl}/api/v1/history/selection`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      body: JSON.stringify({ sources: [], expectedRevision: 0 }),
    });
    expect(conflictRes.status).toBe(409);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  });

  it('enforces exact coreId + adapterMode + endpoint identity and rejects un-scoped cached samples', async () => {
    const { db, energyRows } = createMockHistoryDb();
    const repo = new PostgresHistoryRepository(db);

    await repo.setDashboardHistorySources('u1', [
      {
        sourceKey: 'device:c1:tuya_local:dev-1:wattage:ep1',
        targetType: 'device',
        coreId: 'c1',
        adapterMode: 'tuya_local',
        targetId: 'dev-1',
        propertyKey: 'wattage',
        endpoint: 'ep1',
        unit: 'W',
        kind: 'energy',
      },
    ]);

    const h1 = Date.UTC(2027, 0, 1, 12, 0, 0);
    await repo.recordObservedSamples('u1', [
      // Wrong adapterMode (tuya_cloud instead of tuya_local) -> ignored
      { targetType: 'device', coreId: 'c1', adapterMode: 'tuya_cloud', targetId: 'dev-1', propertyKey: 'wattage', endpoint: 'ep1', value: 999, observedAtIso: new Date(h1 + 1000).toISOString() },
      // Wrong/missing endpoint -> ignored
      { targetType: 'device', coreId: 'c1', adapterMode: 'tuya_local', targetId: 'dev-1', propertyKey: 'wattage', endpoint: '', value: 888, observedAtIso: new Date(h1 + 2000).toISOString() },
      // Exact match: W and kWh attached to wattage observations (only wattage selected)
      { targetType: 'device', coreId: 'c1', adapterMode: 'tuya_local', targetId: 'dev-1', propertyKey: 'wattage', endpoint: 'ep1', value: 150, observedAtIso: new Date(h1 + 3000).toISOString() },
      { targetType: 'device', coreId: 'c1', adapterMode: 'tuya_local', targetId: 'dev-1', propertyKey: 'kwh', endpoint: 'ep1', value: 10.5, kwhCounter: 10.5, observedAtIso: new Date(h1 + 3000).toISOString() },
      { targetType: 'device', coreId: 'c1', adapterMode: 'tuya_local', targetId: 'dev-1', propertyKey: 'kwh', endpoint: 'ep1', value: 12.0, kwhCounter: 12.0, observedAtIso: new Date(h1 + 4000).toISOString() },
    ]);

    await repo.flushCompletedHours(new Date(h1 + 3600_000).toISOString());
    expect(energyRows).toHaveLength(1);
    expect(energyRows[0]?.watts_avg).toBe(150);
    expect(energyRows[0]?.kwh_delta).toBe(1.5);
  });

  it('routes -> extractor -> repository end-to-end for Tuya Local/Cloud, endpoint, metrics.watt, interleaved W+kWh, and ambiguous endpoint fail-closed', async () => {
    const { db, energyRows } = createMockHistoryDb();
    const repo = new PostgresHistoryRepository(db);
    const state = createInitialAppState({ name: 'U1', email: 'u1@test.com' }, []);
    state.devices.push(
      {
        id: 'tuya-loc',
        name: 'Local Plug',
        roomId: 'r1',
        category: 'meters',
        protocol: 'tuya_local',
        tuyaMode: 'local',
        tuyaCanonicalCoreId: 'c1',
        isOn: true,
        isFavorite: false,
        online: true,
        lastSeen: '',
        capabilities: [{ id: 'watt', endpoint: 'ep1', kind: 'sensor', access: 'r', valueType: 'float', unit: 'W' }],
        metrics: { watt: 210, kwh: 5 },
      },
      {
        id: 'tuya-cld',
        name: 'Cloud Plug',
        roomId: 'r1',
        category: 'meters',
        protocol: 'tuya_cloud',
        tuyaMode: 'cloud',
        tuyaSource: 'cloud',
        tuyaCanonicalCoreId: 'c1',
        isOn: true,
        isFavorite: false,
        online: true,
        lastSeen: '',
        metrics: { kwh: 10 },
      },
      {
        id: 'ambig-dev',
        name: 'Ambiguous Dual Meter',
        roomId: 'r1',
        category: 'meters',
        protocol: 'mqtt',
        coreId: 'c1',
        isOn: true,
        isFavorite: false,
        online: true,
        lastSeen: '',
        capabilities: [
          { id: 'watt', endpoint: 'ep1', kind: 'sensor', access: 'r', valueType: 'float', unit: 'W' },
          { id: 'watt', endpoint: 'ep2', kind: 'sensor', access: 'r', valueType: 'float', unit: 'W' },
        ],
        metrics: { watt: 100 },
      }
    );

    const app = express();
    app.use(express.json());
    registerHistoryRoutes(app, {
      authenticateBearer: async () => ({ id: 'u1' }),
      historyRepo: repo,
      workspaceRepo: { get: async () => state, set: async () => undefined, entries: async () => [] },
      traceLogger: new TraceErrorLogger(),
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const selRes = await fetch(`${baseUrl}/api/v1/history/selection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
        body: JSON.stringify({
          sources: [
            { targetType: 'device', targetId: 'tuya-loc', propertyKey: 'watt', endpoint: 'ep1' },
            { targetType: 'device', targetId: 'tuya-loc', propertyKey: 'kwh' },
            { targetType: 'device', targetId: 'tuya-cld', propertyKey: 'kwh' },
          ],
        }),
      });
      expect(selRes.status).toBe(200);

      const h1 = Date.UTC(2027, 0, 1, 15, 0, 0);
      // 1. Combined watt + kwh
      const samples1 = extractObservedHistorySamples(state, new Date(h1 + 1000).toISOString(), 'c1', {
        targetIds: new Set(['tuya-loc', 'tuya-cld', 'ambig-dev']),
        observedKeys: new Set(['watt', 'kwh']),
      });
      // Ambiguous multi-endpoint device must fail closed (0 samples emitted for ambig-dev)
      expect(samples1.some((s) => s.targetId === 'ambig-dev')).toBe(false);
      await repo.recordObservedSamples('u1', samples1);

      // 2. Counter-only kwh packet
      state.devices[0]!.metrics = { watt: 210, kwh: 6.0 };
      const samples2 = extractObservedHistorySamples(state, new Date(h1 + 2000).toISOString(), 'c1', {
        targetIds: new Set(['tuya-loc']),
        observedKeys: new Set(['kwh']),
      });
      await repo.recordObservedSamples('u1', samples2);

      // 3. Combined watt + kwh again
      state.devices[0]!.metrics = { watt: 230, kwh: 6.5 };
      state.devices[1]!.metrics = { kwh: 12.0 };
      const samples3 = extractObservedHistorySamples(state, new Date(h1 + 3000).toISOString(), 'c1', {
        targetIds: new Set(['tuya-loc', 'tuya-cld']),
        observedKeys: new Set(['watt', 'kwh']),
      });
      await repo.recordObservedSamples('u1', samples3);

      await repo.flushCompletedHours(new Date(h1 + 3600_000).toISOString());
      expect(energyRows).toHaveLength(3);
      const locWatt = energyRows.find((r) => r.source_key === 'device:c1:tuya_local:tuya-loc:watt:ep1');
      const locKwh = energyRows.find((r) => r.source_key === 'device:c1:tuya_local:tuya-loc:kwh:');
      const cldRow = energyRows.find((r) => r.source_key === 'device:c1:tuya_cloud:tuya-cld:kwh:');
      expect(locWatt?.watts_avg).toBe(220);
      expect(locWatt?.kwh_delta).toBeNull();
      expect(locKwh?.kwh_delta).toBe(1.5);
      expect(cldRow?.watts_avg).toBeNull();
      expect(cldRow?.kwh_delta).toBe(2.0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
