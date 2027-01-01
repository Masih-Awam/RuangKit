import type { DatabaseSync } from 'node:sqlite';
import type { ActivityBadgeTone, ActivityLog, AppState } from '@ruangkit/contracts';

export interface ActivityHistoryQuery {
  from?: string;
  to?: string;
  source?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface ActivityHistoryPage {
  items: ActivityLog[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EnergySampleInput {
  id?: string;
  deviceId: string;
  deviceName: string;
  timestamp: string;
  watt: number;
  kwhTotal?: number;
}

export interface EnergyHistoryQuery {
  from?: string;
  to?: string;
  deviceId?: string;
  bucket?: 'hour' | 'day';
}

export interface EnergyHistoryBucket {
  bucketKey: string;
  timestamp: string;
  avgWatt: number;
  peakWatt: number;
  kwh: number;
  sampleCount: number;
}

export interface EnergyHistoryResult {
  from: string;
  to: string;
  bucket: 'hour' | 'day';
  meters: Array<{ deviceId: string; deviceName: string }>;
  summary: { avgWatt: number; peakWatt: number; totalKwh: number };
  series: EnergyHistoryBucket[];
}

export interface RetentionPolicy {
  activityMaxDays?: number;
  energyMaxDays?: number;
  maxActivityRowsPerUser?: number;
  maxEnergyRowsPerUser?: number;
}

/**
 * Durable SQLite-backed history for Activity logs and Energy meter samples.
 * Bounded by explicit retention rules; never sums cumulative kWh counters.
 */
export class SqliteHistoryRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  recordWorkspaceSnapshot(userId: string, state: AppState): void {
    const latestActivity = state.activityLogs[0];
    if (latestActivity) this.recordActivity(userId, latestActivity, state.lastCommandFeedback?.traceparent);
    for (const dev of state.devices) {
      if (dev.category === 'meters' && typeof dev.wattage === 'number' && dev.lastSeen) {
        const kwh = typeof dev.metrics?.kwh === 'number' ? dev.metrics.kwh : undefined;
        this.recordEnergySample(userId, {
          deviceId: dev.id,
          deviceName: dev.name,
          timestamp: dev.lastSeen,
          watt: dev.wattage,
          kwhTotal: kwh,
        });
      }
    }
  }

  recordActivity(userId: string, entry: ActivityLog, traceparent?: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO activity_history
         (id, user_id, timestamp, device_or_place, room_name, source, source_detail, status_label, badge_tone, traceparent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        userId,
        entry.timestamp,
        entry.deviceOrPlace,
        entry.roomName,
        entry.source,
        entry.sourceDetail,
        entry.statusLabel,
        entry.badgeTone,
        traceparent ?? null
      );
  }

  queryActivity(userId: string, query: ActivityHistoryQuery = {}): ActivityHistoryPage {
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 20)));
    const conditions = ['user_id = ?'];
    const params: Array<string | number> = [userId];

    if (query.from) {
      conditions.push('timestamp >= ?');
      params.push(query.from);
    }
    if (query.to) {
      conditions.push('timestamp <= ?');
      params.push(query.to);
    }
    if (query.source && query.source !== 'all') {
      conditions.push('lower(source) = lower(?)');
      params.push(query.source);
    }
    if (query.search && query.search.trim()) {
      const pattern = `%${query.search.trim().toLowerCase()}%`;
      conditions.push(
        '(lower(device_or_place) LIKE ? OR lower(room_name) LIKE ? OR lower(source_detail) LIKE ? OR lower(status_label) LIKE ?)'
      );
      params.push(pattern, pattern, pattern, pattern);
    }

    const where = conditions.join(' AND ');
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM activity_history WHERE ${where}`)
      .get(...params) as { cnt: number } | undefined;
    const total = Number(countRow?.cnt ?? 0);

    const rows = this.db
      .prepare(
        `SELECT id, timestamp, device_or_place, room_name, source, source_detail, status_label, badge_tone
         FROM activity_history
         WHERE ${where}
         ORDER BY timestamp DESC, id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, (page - 1) * pageSize) as Array<{
      id: string;
      timestamp: string;
      device_or_place: string;
      room_name: string;
      source: string;
      source_detail: string;
      status_label: string;
      badge_tone: ActivityBadgeTone;
    }>;

    return {
      items: rows.map((row) => ({
        id: row.id,
        timestamp: row.timestamp,
        deviceOrPlace: row.device_or_place,
        roomName: row.room_name,
        source: row.source,
        sourceDetail: row.source_detail,
        statusLabel: row.status_label,
        badgeTone: row.badge_tone,
      })),
      total,
      page,
      pageSize,
    };
  }

  recordEnergySample(userId: string, sample: EnergySampleInput): void {
    if (!Number.isFinite(sample.watt)) return;
    const kwh = sample.kwhTotal !== undefined && Number.isFinite(sample.kwhTotal) ? sample.kwhTotal : null;
    const id = sample.id ?? `eng-${sample.deviceId}-${sample.timestamp}`;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO energy_history
         (id, user_id, device_id, device_name, timestamp, watt, kwh_total)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, userId, sample.deviceId, sample.deviceName, sample.timestamp, sample.watt, kwh);
  }

  queryEnergy(userId: string, query: EnergyHistoryQuery = {}): EnergyHistoryResult {
    const bucket: 'hour' | 'day' = query.bucket === 'hour' ? 'hour' : 'day';
    const to = query.to || new Date().toISOString();
    const from = query.from || new Date(Date.now() - 7 * 86_400_000).toISOString();

    const meterRows = this.db
      .prepare(
        `SELECT DISTINCT device_id, device_name
         FROM energy_history
         WHERE user_id = ? AND timestamp >= ? AND timestamp <= ?
         ORDER BY device_name ASC`
      )
      .all(userId, from, to) as Array<{ device_id: string; device_name: string }>;

    const conditions = ['user_id = ?', 'timestamp >= ?', 'timestamp <= ?'];
    const params: Array<string> = [userId, from, to];
    if (query.deviceId && query.deviceId !== 'all') {
      conditions.push('device_id = ?');
      params.push(query.deviceId);
    }

    const rows = this.db
      .prepare(
        `SELECT device_id, timestamp, watt, kwh_total
         FROM energy_history
         WHERE ${conditions.join(' AND ')}
         ORDER BY timestamp ASC, id ASC`
      )
      .all(...params) as Array<{
      device_id: string;
      timestamp: string;
      watt: number;
      kwh_total: number | null;
    }>;

    const bucketMap = new Map<
      string,
      {
        timestamp: string;
        wattSum: number;
        peakWatt: number;
        sampleCount: number;
        countersByDevice: Map<string, { min: number; max: number }>;
      }
    >();
    const totalCountersByDevice = new Map<string, { min: number; max: number }>();
    let totalWattSum = 0;
    let totalPeakWatt = 0;

    for (const row of rows) {
      const key = bucket === 'hour' ? row.timestamp.slice(0, 13) : row.timestamp.slice(0, 10);
      let entry = bucketMap.get(key);
      if (!entry) {
        entry = {
          timestamp: bucket === 'hour' ? `${key}:00:00Z` : `${key}T00:00:00Z`,
          wattSum: 0,
          peakWatt: 0,
          sampleCount: 0,
          countersByDevice: new Map(),
        };
        bucketMap.set(key, entry);
      }
      entry.wattSum += row.watt;
      entry.peakWatt = Math.max(entry.peakWatt, row.watt);
      entry.sampleCount += 1;

      totalWattSum += row.watt;
      totalPeakWatt = Math.max(totalPeakWatt, row.watt);

      if (typeof row.kwh_total === 'number' && Number.isFinite(row.kwh_total)) {
        const bRange = entry.countersByDevice.get(row.device_id);
        if (!bRange) entry.countersByDevice.set(row.device_id, { min: row.kwh_total, max: row.kwh_total });
        else {
          bRange.min = Math.min(bRange.min, row.kwh_total);
          bRange.max = Math.max(bRange.max, row.kwh_total);
        }
        const tRange = totalCountersByDevice.get(row.device_id);
        if (!tRange) totalCountersByDevice.set(row.device_id, { min: row.kwh_total, max: row.kwh_total });
        else {
          tRange.min = Math.min(tRange.min, row.kwh_total);
          tRange.max = Math.max(tRange.max, row.kwh_total);
        }
      }
    }

    const round = (val: number, d = 2) => Math.round(val * 10 ** d) / 10 ** d;
    const series: EnergyHistoryBucket[] = Array.from(bucketMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([bucketKey, entry]) => {
        let kwh = 0;
        for (const range of entry.countersByDevice.values()) {
          kwh += Math.max(0, range.max - range.min);
        }
        return {
          bucketKey,
          timestamp: entry.timestamp,
          avgWatt: round(entry.wattSum / entry.sampleCount, 1),
          peakWatt: round(entry.peakWatt, 1),
          kwh: round(kwh, 3),
          sampleCount: entry.sampleCount,
        };
      });

    let totalKwh = 0;
    for (const range of totalCountersByDevice.values()) {
      totalKwh += Math.max(0, range.max - range.min);
    }

    return {
      from,
      to,
      bucket,
      meters: meterRows.map((m) => ({ deviceId: m.device_id, deviceName: m.device_name })),
      summary: {
        avgWatt: rows.length > 0 ? round(totalWattSum / rows.length, 1) : 0,
        peakWatt: round(totalPeakWatt, 1),
        totalKwh: round(totalKwh, 3),
      },
      series,
    };
  }

  /** Single cohesive retention cleanup for activity & energy history. */
  pruneRetention(nowMs = Date.now(), policy: RetentionPolicy = {}): { activityDeleted: number; energyDeleted: number } {
    const activityCutoff = new Date(nowMs - (policy.activityMaxDays ?? 90) * 86_400_000).toISOString();
    const energyCutoff = new Date(nowMs - (policy.energyMaxDays ?? 90) * 86_400_000).toISOString();
    const maxActivity = policy.maxActivityRowsPerUser ?? 10_000;
    const maxEnergy = policy.maxEnergyRowsPerUser ?? 10_000;

    let activityDeleted = Number(
      this.db.prepare('DELETE FROM activity_history WHERE timestamp < ?').run(activityCutoff).changes
    );
    let energyDeleted = Number(
      this.db.prepare('DELETE FROM energy_history WHERE timestamp < ?').run(energyCutoff).changes
    );

    const users = this.db.prepare('SELECT id FROM users').all() as Array<{ id: string }>;
    for (const { id: userId } of users) {
      activityDeleted += Number(
        this.db
          .prepare(
            `DELETE FROM activity_history
             WHERE user_id = ? AND id NOT IN (
               SELECT id FROM activity_history WHERE user_id = ? ORDER BY timestamp DESC, id DESC LIMIT ?
             )`
          )
          .run(userId, userId, maxActivity).changes
      );
      energyDeleted += Number(
        this.db
          .prepare(
            `DELETE FROM energy_history
             WHERE user_id = ? AND id NOT IN (
               SELECT id FROM energy_history WHERE user_id = ? ORDER BY timestamp DESC, id DESC LIMIT ?
             )`
          )
          .run(userId, userId, maxEnergy).changes
      );
    }

    return { activityDeleted, energyDeleted };
  }
}
