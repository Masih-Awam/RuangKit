import type {
  ActivityBadgeTone,
  DashboardHistorySourceDto,
  HistoryEnergyMeterDto,
  HistoryEnergyPointDto,
  HistoryEnergyResponse,
} from '@ruangkit/contracts';
import type { PostgresDatabase } from './PostgresDatabase.ts';

export function normalizeActivityTone(raw: string | null | undefined): ActivityBadgeTone {
  if (raw === 'yellow' || raw === 'green' || raw === 'neutral' || raw === 'red' || raw === 'blue') {
    return raw;
  }
  return 'neutral';
}

export async function executeEnergyQuery(
  db: PostgresDatabase,
  ownerId: string,
  energySources: readonly DashboardHistorySourceDto[],
  opts: { from?: string; to?: string; sourceKey?: string; deviceId?: string; bucket?: 'hour' | 'day'; limit?: number }
): Promise<HistoryEnergyResponse> {
  const limit = Math.min(2000, Math.max(1, opts.limit ?? 720));
  const bucket = opts.bucket === 'hour' ? 'hour' : 'day';

  const wsRes = await db.query<{ state_json: { devices?: Array<{ id: string; name?: string }>; microcontrollers?: Array<{ id: string; name?: string }> } }>(
    'SELECT state_json FROM workspaces WHERE user_id = $1',
    [ownerId]
  ).catch(() => ({ rows: [] }));
  const deviceNames = new Map<string, string>();
  const ws = wsRes.rows[0]?.state_json;
  for (const d of ws?.devices ?? []) {
    if (d.id && d.name) deviceNames.set(d.id, d.name);
  }
  for (const m of ws?.microcontrollers ?? []) {
    if (m.id && m.name) deviceNames.set(m.id, m.name);
  }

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
  } else if (opts.deviceId && opts.deviceId !== 'all') {
    const matchingKeys = energySources.filter((s) => s.targetId === opts.deviceId).map((s) => s.sourceKey);
    if (matchingKeys.length > 0) {
      conditions.push(`source_key = ANY($${idx++})`);
      params.push(matchingKeys);
    } else {
      conditions.push(`(source_key = $${idx} OR split_part(source_key, ':', 4) = $${idx})`);
      params.push(opts.deviceId);
      idx++;
    }
  }

  const where = conditions.join(' AND ');
  const sql =
    bucket === 'day'
      ? `SELECT (date_trunc('day', bucket_time AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS bucket_time,
                source_key,
                AVG(watts_avg) AS watts_avg,
                MIN(watts_min) AS watts_min,
                MAX(watts_max) AS watts_max,
                (ARRAY_AGG(watts_last ORDER BY bucket_time DESC))[1] AS watts_last,
                SUM(kwh_delta) AS kwh_delta,
                SUM(sample_count)::int AS sample_count,
                BOOL_OR(has_reset) AS has_reset,
                BOOL_OR(has_gap) AS has_gap
         FROM energy_history
         WHERE ${where}
         GROUP BY 1, source_key
         ORDER BY 1 ASC, source_key ASC
         LIMIT $${idx}`
      : `SELECT bucket_time, source_key, watts_avg, watts_min, watts_max, watts_last,
                kwh_delta, sample_count, has_reset, has_gap
         FROM energy_history
         WHERE ${where}
         ORDER BY bucket_time ASC, source_key ASC
         LIMIT $${idx}`;

  const res = await db.query<{
    bucket_time: Date;
    source_key: string;
    watts_avg: number | null;
    watts_min: number | null;
    watts_max: number | null;
    watts_last: number | null;
    kwh_delta: number | null;
    sample_count: number;
    has_reset: boolean;
    has_gap: boolean;
  }>(sql, [...params, limit]);

  const series: HistoryEnergyPointDto[] = res.rows.map((r) => {
    const iso = r.bucket_time.toISOString();
    return {
      bucketKey: bucket === 'hour' ? `${iso.slice(0, 13)}:00Z` : iso.slice(0, 10),
      timestamp: iso,
      sourceKey: r.source_key,
      avgWatt: r.watts_avg,
      minWatt: r.watts_min,
      maxWatt: r.watts_max,
      lastWatt: r.watts_last,
      kwhDelta: r.kwh_delta,
      sampleCount: r.sample_count,
      hasReset: r.has_reset,
      hasGap: r.has_gap,
    };
  });

  const metersMap = new Map<string, HistoryEnergyMeterDto>();
  for (const s of energySources) {
    metersMap.set(s.sourceKey, {
      sourceKey: s.sourceKey,
      deviceId: s.targetId,
      deviceName: deviceNames.get(s.targetId) ?? s.targetId,
      unit: s.unit || 'W',
    });
  }
  for (const pt of series) {
    if (!metersMap.has(pt.sourceKey)) {
      const parts = pt.sourceKey.split(':');
      const targetId = parts[3] || pt.sourceKey;
      metersMap.set(pt.sourceKey, {
        sourceKey: pt.sourceKey,
        deviceId: targetId,
        deviceName: deviceNames.get(targetId) ?? targetId,
        unit: 'W',
      });
    }
  }

  const validWatts = series.map((s) => s.avgWatt).filter((v): v is number => v !== null);
  const validMaxWatts = series.map((s) => s.maxWatt).filter((v): v is number => v !== null);
  const validKwh = series.map((s) => s.kwhDelta).filter((v): v is number => v !== null);

  return {
    from: opts.from ?? (series[0]?.timestamp ?? new Date().toISOString()),
    to: opts.to ?? (series[series.length - 1]?.timestamp ?? new Date().toISOString()),
    bucket,
    meters: [...metersMap.values()],
    summary: {
      avgWatt: validWatts.length > 0 ? validWatts.reduce((a, b) => a + b, 0) / validWatts.length : null,
      peakWatt: validMaxWatts.length > 0 ? Math.max(...validMaxWatts) : null,
      totalKwh: validKwh.length > 0 ? validKwh.reduce((a, b) => a + b, 0) : null,
      hasGap: series.some((s) => s.hasGap),
      hasReset: series.some((s) => s.hasReset),
    },
    series,
  };
}
