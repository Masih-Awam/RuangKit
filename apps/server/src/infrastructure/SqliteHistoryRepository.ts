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
  summary: { avgWatt: number; peakWatt: number; totalKwh: number; resetGaps?: number };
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
export interface DashboardHistorySource {
  targetType: 'device' | 'virtualPin';
  targetId: string;
  property: string;
  endpoint?: string;
}

interface HourlyAccumulator {
  userId: string;
  targetType: 'device' | 'virtualPin';
  targetId: string;
  targetName: string;
  property: string;
  endpoint: string;
  hourBucket: string;
  wattSum: number;
  wattCount: number;
  peakWatt: number;
  firstKwh?: number;
  lastKwh?: number;
}

export class SqliteHistoryRepository {
  private readonly db: DatabaseSync;
  private readonly hourlyBuffers = new Map<string, HourlyAccumulator>();
  private readonly lastMeterSeen = new Map<string, string>();

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private sourceKey(s: { targetId: string; property: string; endpoint?: string }): string {
    return `${s.targetId}:${s.property}:${s.endpoint ?? ''}`;
  }

  getDashboardHistorySources(userId: string): DashboardHistorySource[] {
    const rows = this.db
      .prepare(
        `SELECT target_type, target_id, property, endpoint
         FROM dashboard_history_sources WHERE user_id = ?`
      )
      .all(userId) as Array<{ target_type: 'device' | 'virtualPin'; target_id: string; property: string; endpoint: string }>;
    return rows.map((r) => ({
      targetType: r.target_type,
      targetId: r.target_id,
      property: r.property,
      ...(r.endpoint ? { endpoint: r.endpoint } : {}),
    }));
  }

  setDashboardHistorySources(userId: string, sources: DashboardHistorySource[]): void {
    const allowedKeys = new Set<string>();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.prepare('DELETE FROM dashboard_history_sources WHERE user_id = ?').run(userId);
      const insert = this.db.prepare(
        `INSERT OR IGNORE INTO dashboard_history_sources (user_id, source_key, target_type, target_id, property, endpoint)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const s of sources.slice(0, 64)) {
        const key = this.sourceKey(s);
        allowedKeys.add(key);
        insert.run(userId, key, s.targetType, s.targetId, s.property, s.endpoint ?? '');
      }
      this.db.exec('COMMIT;');
    } catch (error) {
      try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw error;
    }
    // Stop collecting & discard partial-hour buffers for removed sources without flushing.
    for (const bufKey of this.hourlyBuffers.keys()) {
      if (bufKey.startsWith(`${userId}:`) && !allowedKeys.has(bufKey.slice(userId.length + 1))) {
        this.hourlyBuffers.delete(bufKey);
      }
    }
  }

  isDashboardSourceEligible(userId: string, targetId: string, property: string, endpoint = ''): boolean {
    const key = this.sourceKey({ targetId, property, endpoint });
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM dashboard_history_sources WHERE user_id = ? AND source_key = ? LIMIT 1')
        .get(userId, key)
    );
  }

  private flushAccumulator(acc: HourlyAccumulator): void {
    const avgWatt = acc.wattCount > 0 ? Math.round((acc.wattSum / acc.wattCount) * 10) / 10 : 0;
    this.recordEnergySample(acc.userId, {
      id: `hr-${acc.targetType}-${acc.targetId}-${acc.property}-${acc.endpoint}-${acc.hourBucket}`,
      deviceId: acc.targetId,
      deviceName: acc.targetName,
      timestamp: acc.hourBucket,
      watt: avgWatt,
      kwhTotal: acc.lastKwh,
    });
  }

  /**
   * Accumulates fresh observations for dashboard-selected sensors at hourly resolution.
   * Flushes at most once per completed hour per source; never writes per-packet.
   */
  recordHourlyObservation(
    userId: string,
    obs: { targetType?: 'device' | 'virtualPin'; targetId: string; targetName: string; property: string; endpoint?: string; timestamp: string; value: number; kwhTotal?: number }
  ): void {
    if (!Number.isFinite(obs.value) || !obs.timestamp) return;
    if (!this.isDashboardSourceEligible(userId, obs.targetId, obs.property, obs.endpoint ?? '')) return;
    const hourBucket = `${obs.timestamp.slice(0, 13)}:00:00Z`;
    const bufKey = `${userId}:${this.sourceKey(obs)}`;
    const existing = this.hourlyBuffers.get(bufKey);
    if (existing) {
      if (hourBucket < existing.hourBucket) return;
      if (hourBucket > existing.hourBucket) {
        this.flushAccumulator(existing);
        this.hourlyBuffers.delete(bufKey);
      } else {
        existing.wattSum += obs.value;
        existing.wattCount += 1;
        existing.peakWatt = Math.max(existing.peakWatt, obs.value);
        if (obs.kwhTotal !== undefined && Number.isFinite(obs.kwhTotal)) {
          if (existing.firstKwh === undefined) existing.firstKwh = obs.kwhTotal;
          existing.lastKwh = obs.kwhTotal;
        }
        return;
      }
    }
    this.hourlyBuffers.set(bufKey, {
      userId,
      targetType: obs.targetType ?? 'device',
      targetId: obs.targetId,
      targetName: obs.targetName,
      property: obs.property,
      endpoint: obs.endpoint ?? '',
      hourBucket,
      wattSum: obs.value,
      wattCount: 1,
      peakWatt: obs.value,
      firstKwh: obs.kwhTotal,
      lastKwh: obs.kwhTotal,
    });
  }

  flushCompletedHours(nowIso = new Date().toISOString()): number {
    const currentHour = `${nowIso.slice(0, 13)}:00:00Z`;
    let flushed = 0;
    for (const [key, acc] of this.hourlyBuffers) {
      if (acc.hourBucket < currentHour) {
        this.flushAccumulator(acc);
        this.hourlyBuffers.delete(key);
        flushed += 1;
      }
    }
    return flushed;
  }

  recordWorkspaceSnapshot(userId: string, state: AppState): void {
    for (const entry of state.activityLogs) {
      this.recordActivity(userId, entry, state.lastCommandFeedback?.traceparent);
    }
    for (const dev of state.devices) {
      if (dev.category === 'meters' && typeof dev.wattage === 'number' && dev.lastSeen) {
        const seenKey = `${userId}:${dev.id}`;
        if (this.lastMeterSeen.get(seenKey) === dev.lastSeen) continue;
        this.lastMeterSeen.set(seenKey, dev.lastSeen);
        const kwh = typeof dev.metrics?.kwh === 'number' ? dev.metrics.kwh : undefined;
        this.recordHourlyObservation(userId, {
          targetType: 'device',
          targetId: dev.id,
          targetName: dev.name,
          property: 'power_consumption',
          timestamp: dev.lastSeen,
          value: dev.wattage,
          kwhTotal: kwh,
        });
      }
    }
    for (const mcu of state.microcontrollers) {
      for (const pin of mcu.pins) {
        if (typeof pin.value !== 'number' || !Number.isFinite(pin.value) || !pin.lastUpdated) continue;
        const seenKey = `${userId}:pin:${mcu.id}:${pin.pin}`;
        if (this.lastMeterSeen.get(seenKey) === pin.lastUpdated) continue;
        this.lastMeterSeen.set(seenKey, pin.lastUpdated);
        this.recordHourlyObservation(userId, {
          targetType: 'virtualPin',
          targetId: mcu.id,
          targetName: `${mcu.name} · ${pin.label || pin.pin}`,
          property: pin.pin,
          timestamp: pin.lastUpdated,
          value: pin.value,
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
        kwhDelta: number;
      }
    >();
    const prevKwhByDevice = new Map<string, number>();
    let totalWattSum = 0;
    let totalPeakWatt = 0;
    let totalKwh = 0;
    let resetGaps = 0;

    for (const row of rows) {
      const key = bucket === 'hour' ? row.timestamp.slice(0, 13) : row.timestamp.slice(0, 10);
      let entry = bucketMap.get(key);
      if (!entry) {
        entry = {
          timestamp: bucket === 'hour' ? `${key}:00:00Z` : `${key}T00:00:00Z`,
          wattSum: 0,
          peakWatt: 0,
          sampleCount: 0,
          kwhDelta: 0,
        };
        bucketMap.set(key, entry);
      }
      entry.wattSum += row.watt;
      entry.peakWatt = Math.max(entry.peakWatt, row.watt);
      entry.sampleCount += 1;

      totalWattSum += row.watt;
      totalPeakWatt = Math.max(totalPeakWatt, row.watt);

      if (typeof row.kwh_total === 'number' && Number.isFinite(row.kwh_total)) {
        const prev = prevKwhByDevice.get(row.device_id);
        if (prev !== undefined) {
          if (row.kwh_total >= prev) {
            const delta = row.kwh_total - prev;
            entry.kwhDelta += delta;
            totalKwh += delta;
          } else {
            resetGaps += 1;
          }
        }
        prevKwhByDevice.set(row.device_id, row.kwh_total);
      }
    }

    const round = (val: number, d = 2) => Math.round(val * 10 ** d) / 10 ** d;
    const series: EnergyHistoryBucket[] = Array.from(bucketMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([bucketKey, entry]) => ({
        bucketKey,
        timestamp: entry.timestamp,
        avgWatt: round(entry.wattSum / entry.sampleCount, 1),
        peakWatt: round(entry.peakWatt, 1),
        kwh: round(entry.kwhDelta, 3),
        sampleCount: entry.sampleCount,
      }));

    return {
      from,
      to,
      bucket,
      meters: meterRows.map((m) => ({ deviceId: m.device_id, deviceName: m.device_name })),
      summary: {
        avgWatt: rows.length > 0 ? round(totalWattSum / rows.length, 1) : 0,
        peakWatt: round(totalPeakWatt, 1),
        totalKwh: round(totalKwh, 3),
        ...(resetGaps > 0 ? { resetGaps } : {}),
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
