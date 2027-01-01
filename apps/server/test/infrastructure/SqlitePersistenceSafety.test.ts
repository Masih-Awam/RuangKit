import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { BACKEND_SCHEMA_VERSION, openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import { createInitialAppState } from '../../src/domain/workspaceFactory.ts';
import { SqliteHistoryRepository } from '../../src/infrastructure/SqliteHistoryRepository.ts';
import { SqliteUserRepository, SqliteWorkspaceRepository } from '../../src/infrastructure/repositories.ts';

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sqlite-safety-'));
  tempDirs.push(dir);
  return path.join(dir, 'ruangkit.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('SQLite schema safety, corrupt workspace isolation, and durable history', () => {
  it('sets BACKEND_SCHEMA_VERSION, migrates idempotently, and refuses newer schemas without modifying them', () => {
    const dbPath = makeTempDbPath();
    const db1 = openSqliteDatabase(dbPath);
    const ver1 = db1.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(ver1.user_version).toBe(BACKEND_SCHEMA_VERSION);
    db1.close();

    // Re-opening is idempotent.
    const db2 = openSqliteDatabase(dbPath);
    const ver2 = db2.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(ver2.user_version).toBe(BACKEND_SCHEMA_VERSION);
    db2.exec(`PRAGMA user_version = ${BACKEND_SCHEMA_VERSION + 5};`);
    db2.close();

    // Newer schema version must fail closed without modifying user_version.
    expect(() => openSqliteDatabase(dbPath)).toThrow(/Unsupported newer backend database schema version/);
    const raw = new DatabaseSync(dbPath, { readOnly: true });
    const verAfter = raw.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(verAfter.user_version).toBe(BACKEND_SCHEMA_VERSION + 5);
    raw.close();
  });

  it('rejects corrupt workspace JSON without overwriting it and isolates healthy workspaces', async () => {
    const dbPath = makeTempDbPath();
    const db = openSqliteDatabase(dbPath);
    const users = new SqliteUserRepository(db);
    const workspaces = new SqliteWorkspaceRepository(db);

    users.save({ id: 'u-bad', name: 'Bad', email: 'bad@rk.io', passwordHash: 'h', role: 'Member' });
    users.save({ id: 'u-ok', name: 'Ok', email: 'ok@rk.io', passwordHash: 'h', role: 'Member' });
    db.prepare('INSERT INTO workspaces (user_id, state_json, updated_at) VALUES (?, ?, ?)')
      .run('u-bad', '{corrupt-json', '2026-01-01T00:00:00Z');
    await workspaces.set('u-ok', createInitialAppState({ name: 'Ok', email: 'ok@rk.io' }, [], ''));

    await expect(workspaces.get('u-bad')).rejects.toThrow(/corrupt/);
    const entries = await workspaces.entries();
    expect(entries.map((e) => e.userId)).toEqual(['u-ok']);
    db.close();
  });

  it('persists activity/energy history, computes counter deltas (not sums), and prunes retention', () => {
    const dbPath = makeTempDbPath();
    const db = openSqliteDatabase(dbPath);
    const users = new SqliteUserRepository(db);
    users.save({ id: 'u1', name: 'Owner', email: 'owner@rk.io', passwordHash: 'h', role: 'Administrator' });
    const history = new SqliteHistoryRepository(db);

    history.recordActivity('u1', {
      id: 'act-1', timestamp: '2026-01-01T10:00:00Z', deviceOrPlace: 'Plug', roomName: 'Living',
      source: 'Automation', sourceDetail: 'Rule 1', statusLabel: 'Submitted', badgeTone: 'green',
    });
    history.recordActivity('u1', {
      id: 'act-2', timestamp: '2026-01-02T10:00:00Z', deviceOrPlace: 'Lamp', roomName: 'Bed',
      source: 'Web', sourceDetail: 'Manual', statusLabel: 'OK', badgeTone: 'blue',
    });

    const page = history.queryActivity('u1', { source: 'Automation', page: 1, pageSize: 10 });
    expect(page.total).toBe(1);
    expect(page.items[0]?.id).toBe('act-1');

    // Monotonic kWh counter: 100.0 -> 101.5 -> 103.0 => delta is 3.0 kWh, NOT 304.5!
    history.recordEnergySample('u1', { deviceId: 'm1', deviceName: 'Meter 1', timestamp: '2026-01-02T01:00:00Z', watt: 200, kwhTotal: 100.0 });
    history.recordEnergySample('u1', { deviceId: 'm1', deviceName: 'Meter 1', timestamp: '2026-01-02T02:00:00Z', watt: 400, kwhTotal: 101.5 });
    history.recordEnergySample('u1', { deviceId: 'm1', deviceName: 'Meter 1', timestamp: '2026-01-02T03:00:00Z', watt: 300, kwhTotal: 103.0 });

    const energy = history.queryEnergy('u1', { from: '2026-01-02T00:00:00Z', to: '2026-01-02T23:59:59Z', bucket: 'day' });
    expect(energy.summary.totalKwh).toBe(3);
    expect(energy.summary.avgWatt).toBe(300);
    expect(energy.summary.peakWatt).toBe(400);

    const pruned = history.pruneRetention(Date.parse('2026-06-01T00:00:00Z'), { activityMaxDays: 30, energyMaxDays: 30 });
    expect(pruned.activityDeleted).toBe(2);
    expect(pruned.energyDeleted).toBe(3);

    // Multi-owner same-ID isolation and chronological counter reset (100 -> 101 -> 0 -> 2 => 3 kWh, 1 resetGap).
    users.save({ id: 'u2', name: 'Other', email: 'other@rk.io', passwordHash: 'h', role: 'Member' });
    history.recordActivity('u1', {
      id: 'shared-id', timestamp: '2026-02-01T00:00:00Z', deviceOrPlace: 'A', roomName: 'R1',
      source: 'Web', sourceDetail: 'U1', statusLabel: 'OK', badgeTone: 'green',
    });
    history.recordActivity('u2', {
      id: 'shared-id', timestamp: '2026-02-01T00:00:00Z', deviceOrPlace: 'B', roomName: 'R2',
      source: 'Web', sourceDetail: 'U2', statusLabel: 'OK', badgeTone: 'blue',
    });
    expect(history.queryActivity('u1').items[0]?.sourceDetail).toBe('U1');
    expect(history.queryActivity('u2').items[0]?.sourceDetail).toBe('U2');

    history.recordEnergySample('u2', { id: 'e1', deviceId: 'm1', deviceName: 'M1', timestamp: '2026-02-01T01:00:00Z', watt: 100, kwhTotal: 100 });
    history.recordEnergySample('u2', { id: 'e2', deviceId: 'm1', deviceName: 'M1', timestamp: '2026-02-01T02:00:00Z', watt: 100, kwhTotal: 101 });
    history.recordEnergySample('u2', { id: 'e3', deviceId: 'm1', deviceName: 'M1', timestamp: '2026-02-01T03:00:00Z', watt: 100, kwhTotal: 0 });
    history.recordEnergySample('u2', { id: 'e4', deviceId: 'm1', deviceName: 'M1', timestamp: '2026-02-01T04:00:00Z', watt: 100, kwhTotal: 2 });
    const resetEnergy = history.queryEnergy('u2', { from: '2026-02-01T00:00:00Z', to: '2026-02-01T23:59:59Z', bucket: 'day' });
    expect(resetEnergy.summary.totalKwh).toBe(3);
    expect(resetEnergy.summary.resetGaps).toBe(1);

    // Hourly dashboard-selected sensor history: 3600 observations in 1 hour -> 1 row; unselected -> 0 rows.
    history.setDashboardHistorySources('u1', [
      { targetType: 'device', targetId: 'meter-selected', property: 'power_consumption' },
    ]);
    for (let i = 0; i < 3600; i += 1) {
      const min = String(Math.floor(i / 60)).padStart(2, '0');
      const sec = String(i % 60).padStart(2, '0');
      history.recordHourlyObservation('u1', {
        targetId: 'meter-selected', targetName: 'Selected Meter', property: 'power_consumption',
        timestamp: `2026-03-01T10:${min}:${sec}Z`, value: 100 + (i % 10), kwhTotal: 10 + i * 0.001,
      });
      history.recordHourlyObservation('u1', {
        targetId: 'meter-unselected', targetName: 'Unselected Meter', property: 'power_consumption',
        timestamp: `2026-03-01T10:${min}:${sec}Z`, value: 200, kwhTotal: 50,
      });
    }
    expect(history.flushCompletedHours('2026-03-01T11:00:00Z')).toBe(1);
    const hourly = history.queryEnergy('u1', { from: '2026-03-01T00:00:00Z', to: '2026-03-01T23:59:59Z', bucket: 'hour' });
    expect(hourly.series).toHaveLength(1);
    expect(hourly.meters.map((m) => m.deviceId)).toEqual(['meter-selected']);

    // Removing source mid-hour stops collecting and does not flush partial buffer.
    history.recordHourlyObservation('u1', {
      targetId: 'meter-selected', targetName: 'Selected Meter', property: 'power_consumption',
      timestamp: '2026-03-01T11:05:00Z', value: 150,
    });
    history.setDashboardHistorySources('u1', []);
    expect(history.flushCompletedHours('2026-03-01T12:00:00Z')).toBe(0);
    db.close();
  });
});
