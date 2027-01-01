import type { PostgresDatabase } from './PostgresDatabase.ts';

export interface DashboardHistorySource {
  sourceKey: string;
  targetType: string;
  coreId: string;
  adapterMode: string;
  targetId: string;
  propertyKey: string;
  endpoint: string;
  unit: string;
  kind: 'sensor' | 'energy';
}

export interface HourlySensorSample {
  bucketTimeIso: string;
  ownerId: string;
  sourceKey: string;
  valueAvg: number | null;
  valueMin: number | null;
  valueMax: number | null;
  valueLast: number | null;
  sampleCount: number;
  unit: string;
}

export interface HourlyEnergySample {
  bucketTimeIso: string;
  ownerId: string;
  sourceKey: string;
  wattsAvg: number | null;
  wattsMin: number | null;
  wattsMax: number | null;
  wattsLast: number | null;
  kwhDelta: number | null;
  counterStart: number | null;
  counterEnd: number | null;
  sampleCount: number;
  hasReset: boolean;
  hasGap: boolean;
}

export interface ActivityRecord {
  bucketTimeIso: string;
  ownerId: string;
  eventId: string;
  kind: string;
  title: string;
  detail: string;
  outcome: string;
  traceId?: string;
  sourceId?: string;
}

export class PostgresHistoryRepository {
  constructor(private readonly db: PostgresDatabase) {}

  recordWorkspaceSnapshot(_userId: string, _state: unknown): void {
    // No-op: #29 uses fresh observation ingestion rather than whole-workspace snapshot scanning.
  }

  async flushCompletedHours(): Promise<void> {
    // Hourly aggregation flush hook (populated in #29 observation ingestion).
  }

  async getDashboardHistorySources(ownerId: string): Promise<DashboardHistorySource[]> {
    const res = await this.db.query<{
      source_key: string;
      target_type: string;
      core_id: string;
      adapter_mode: string;
      target_id: string;
      property_key: string;
      endpoint: string;
      unit: string;
      kind: string;
    }>(
      `SELECT source_key, target_type, core_id, adapter_mode, target_id, property_key, endpoint, unit, kind
       FROM dashboard_history_sources
       WHERE owner_id = $1
       ORDER BY id ASC`,
      [ownerId]
    );
    return res.rows.map((r) => ({
      sourceKey: r.source_key,
      targetType: r.target_type,
      coreId: r.core_id,
      adapterMode: r.adapter_mode,
      targetId: r.target_id,
      propertyKey: r.property_key,
      endpoint: r.endpoint,
      unit: r.unit,
      kind: r.kind === 'energy' ? 'energy' : 'sensor',
    }));
  }

  async setDashboardHistorySources(ownerId: string, sources: DashboardHistorySource[]): Promise<void> {
    const deduped = new Map<string, DashboardHistorySource>();
    for (const src of sources) {
      if (!src.sourceKey || !src.targetType || !src.targetId || !src.propertyKey) {
        throw new Error('Invalid dashboard history source: missing required identity fields');
      }
      if (!deduped.has(src.sourceKey)) {
        deduped.set(src.sourceKey, src);
      }
    }

    await this.db.withTransaction(async (client) => {
      await client.query('DELETE FROM dashboard_history_sources WHERE owner_id = $1', [ownerId]);
      for (const src of deduped.values()) {
        await client.query(
          `INSERT INTO dashboard_history_sources
            (owner_id, source_key, target_type, core_id, adapter_mode, target_id, property_key, endpoint, unit, kind)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            ownerId,
            src.sourceKey,
            src.targetType,
            src.coreId,
            src.adapterMode,
            src.targetId,
            src.propertyKey,
            src.endpoint,
            src.unit,
            src.kind,
          ]
        );
      }
    });
  }

  async upsertHourlySensor(sample: HourlySensorSample): Promise<void> {
    await this.db.query(
      `INSERT INTO sensor_history_hourly
        (bucket_time, owner_id, source_key, value_avg, value_min, value_max, value_last, sample_count, unit)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (bucket_time, owner_id, source_key) DO UPDATE SET
         value_avg = EXCLUDED.value_avg,
         value_min = EXCLUDED.value_min,
         value_max = EXCLUDED.value_max,
         value_last = EXCLUDED.value_last,
         sample_count = EXCLUDED.sample_count,
         unit = EXCLUDED.unit`,
      [
        sample.bucketTimeIso,
        sample.ownerId,
        sample.sourceKey,
        sample.valueAvg,
        sample.valueMin,
        sample.valueMax,
        sample.valueLast,
        sample.sampleCount,
        sample.unit,
      ]
    );
  }

  async upsertHourlyEnergy(sample: HourlyEnergySample): Promise<void> {
    await this.db.query(
      `INSERT INTO energy_history
        (bucket_time, owner_id, source_key, watts_avg, watts_min, watts_max, watts_last, kwh_delta, counter_start, counter_end, sample_count, has_reset, has_gap)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (bucket_time, owner_id, source_key) DO UPDATE SET
         watts_avg = EXCLUDED.watts_avg,
         watts_min = EXCLUDED.watts_min,
         watts_max = EXCLUDED.watts_max,
         watts_last = EXCLUDED.watts_last,
         kwh_delta = EXCLUDED.kwh_delta,
         counter_start = EXCLUDED.counter_start,
         counter_end = EXCLUDED.counter_end,
         sample_count = EXCLUDED.sample_count,
         has_reset = EXCLUDED.has_reset,
         has_gap = EXCLUDED.has_gap`,
      [
        sample.bucketTimeIso,
        sample.ownerId,
        sample.sourceKey,
        sample.wattsAvg,
        sample.wattsMin,
        sample.wattsMax,
        sample.wattsLast,
        sample.kwhDelta,
        sample.counterStart,
        sample.counterEnd,
        sample.sampleCount,
        sample.hasReset,
        sample.hasGap,
      ]
    );
  }

  async recordActivity(entry: ActivityRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO activity_history (bucket_time, owner_id, event_id, kind, title, detail, outcome, trace_id, source_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (bucket_time, owner_id, event_id) DO NOTHING`,
      [
        entry.bucketTimeIso,
        entry.ownerId,
        entry.eventId,
        entry.kind,
        entry.title,
        entry.detail,
        entry.outcome,
        entry.traceId ?? null,
        entry.sourceId ?? null,
      ]
    );
  }

  async queryActivity(
    ownerId: string,
    opts: { from?: string; to?: string; source?: string; search?: string; page?: number; pageSize?: number }
  ): Promise<{ items: ActivityRecord[]; total: number; page: number; pageSize: number }> {
    const page = Math.max(1, opts.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 20));
    const offset = (page - 1) * pageSize;

    const conditions = ['owner_id = $1'];
    const params: unknown[] = [ownerId];
    let idx = 2;

    if (opts.from) {
      conditions.push(`bucket_time >= $${idx++}`);
      params.push(opts.from);
    }
    if (opts.to) {
      conditions.push(`bucket_time <= $${idx++}`);
      params.push(opts.to);
    }
    if (opts.source) {
      conditions.push(`source_id = $${idx++}`);
      params.push(opts.source);
    }
    if (opts.search) {
      conditions.push(`(title ILIKE $${idx} OR detail ILIKE $${idx})`);
      params.push(`%${opts.search}%`);
      idx++;
    }

    const where = conditions.join(' AND ');
    const countRes = await this.db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM activity_history WHERE ${where}`,
      params
    );
    const total = Number(countRes.rows[0]?.total ?? 0);

    const rowsRes = await this.db.query<{
      bucket_time: Date;
      owner_id: string;
      event_id: string;
      kind: string;
      title: string;
      detail: string;
      outcome: string;
      trace_id: string | null;
      source_id: string | null;
    }>(
      `SELECT bucket_time, owner_id, event_id, kind, title, detail, outcome, trace_id, source_id
       FROM activity_history
       WHERE ${where}
       ORDER BY bucket_time DESC, event_id DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, pageSize, offset]
    );

    return {
      items: rowsRes.rows.map((r) => ({
        bucketTimeIso: r.bucket_time.toISOString(),
        ownerId: r.owner_id,
        eventId: r.event_id,
        kind: r.kind,
        title: r.title,
        detail: r.detail,
        outcome: r.outcome,
        ...(r.trace_id ? { traceId: r.trace_id } : {}),
        ...(r.source_id ? { sourceId: r.source_id } : {}),
      })),
      total,
      page,
      pageSize,
    };
  }

  async queryEnergy(
    ownerId: string,
    opts: { from?: string; to?: string; sourceKey?: string; limit?: number }
  ): Promise<HourlyEnergySample[]> {
    const limit = Math.min(2000, Math.max(1, opts.limit ?? 720));
    const conditions = ['owner_id = $1'];
    const params: unknown[] = [ownerId];
    let idx = 2;

    if (opts.from) {
      conditions.push(`bucket_time >= $${idx++}`);
      params.push(opts.from);
    }
    if (opts.to) {
      conditions.push(`bucket_time <= $${idx++}`);
      params.push(opts.to);
    }
    if (opts.sourceKey) {
      conditions.push(`source_key = $${idx++}`);
      params.push(opts.sourceKey);
    }

    const res = await this.db.query<{
      bucket_time: Date;
      owner_id: string;
      source_key: string;
      watts_avg: number | null;
      watts_min: number | null;
      watts_max: number | null;
      watts_last: number | null;
      kwh_delta: number | null;
      counter_start: number | null;
      counter_end: number | null;
      sample_count: number;
      has_reset: boolean;
      has_gap: boolean;
    }>(
      `SELECT bucket_time, owner_id, source_key, watts_avg, watts_min, watts_max, watts_last,
              kwh_delta, counter_start, counter_end, sample_count, has_reset, has_gap
       FROM energy_history
       WHERE ${conditions.join(' AND ')}
       ORDER BY bucket_time ASC
       LIMIT $${idx}`,
      [...params, limit]
    );

    return res.rows.map((r) => ({
      bucketTimeIso: r.bucket_time.toISOString(),
      ownerId: r.owner_id,
      sourceKey: r.source_key,
      wattsAvg: r.watts_avg,
      wattsMin: r.watts_min,
      wattsMax: r.watts_max,
      wattsLast: r.watts_last,
      kwhDelta: r.kwh_delta,
      counterStart: r.counter_start,
      counterEnd: r.counter_end,
      sampleCount: r.sample_count,
      hasReset: r.has_reset,
      hasGap: r.has_gap,
    }));
  }
}
