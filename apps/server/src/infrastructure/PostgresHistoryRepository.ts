import type {
  ActivityLog,
  DashboardHistorySourceDto,
  HistoryActivityResponse,
  HistoryEnergyResponse,
  HistorySelectionResponse,
  HistorySensorPointDto,
  HistorySensorResponse,
} from '@ruangkit/contracts';
import { AppError } from '../domain/errors.ts';
import type {
  ActivityHistoryRecord,
  IHistoryRepository,
  ObservedHistorySample,
} from '../domain/ports.ts';
import type { PostgresDatabase } from './PostgresDatabase.ts';
import { executeEnergyQuery, normalizeActivityTone } from './historyAggregation.ts';

export type DashboardHistorySource = DashboardHistorySourceDto;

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

interface SensorAccumulator {
  ownerId: string;
  sourceKey: string;
  bucketTimeIso: string;
  bucketStartMs: number;
  min: number;
  max: number;
  sum: number;
  last: number;
  count: number;
  unit: string;
}

interface EnergyAccumulator {
  ownerId: string;
  sourceKey: string;
  bucketTimeIso: string;
  bucketStartMs: number;
  wattsMin: number | null;
  wattsMax: number | null;
  wattsSum: number;
  wattsCount: number;
  wattsLast: number | null;
  counterStart: number | null;
  counterEnd: number | null;
  lastCounter: number | null;
  kwhDelta: number | null;
  sampleCount: number;
  hasReset: boolean;
  hasGap: boolean;
}

const MAX_CACHED_OWNERS = 500;
const MAX_ACCUMULATORS = 5000;
const MAX_TRACKED_SOURCES = 5000;
const HOUR_MS = 3_600_000;

function utcHourStartMs(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number, onEvict?: (evictedKey: K) => void): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
    onEvict?.(oldest);
  }
}

export class PostgresHistoryRepository implements IHistoryRepository {
  private readonly selectionCache = new Map<string, Map<string, DashboardHistorySourceDto>>();
  private readonly selectionEpoch = new Map<string, number>();
  private readonly loadingSelections = new Map<string, Promise<Map<string, DashboardHistorySourceDto>>>();
  private readonly sensorAccumulators = new Map<string, SensorAccumulator>();
  private readonly energyAccumulators = new Map<string, EnergyAccumulator>();
  private readonly lastObservedAt = new Map<string, number>();
  private readonly lastFlushedBucket = new Map<string, number>();
  private readonly lastCounterBySource = new Map<string, { bucketStartMs: number; counter: number }>();
  private flushInFlight: Promise<void> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private overflowDrops = 0;
  private lastOverflowWarnAt = 0;

  private noteAccumulatorOverflow(): void {
    this.overflowDrops += 1;
    const now = Date.now();
    if (now - this.lastOverflowWarnAt >= 60_000) {
      console.warn(`[history] Accumulator buffer reached ${MAX_ACCUMULATORS}; evicted ${this.overflowDrops} oldest unflushed buckets.`);
      this.overflowDrops = 0;
      this.lastOverflowWarnAt = now;
    }
  }

  constructor(private readonly db: PostgresDatabase) {}

  startFlushTimer(intervalMs = 60_000): void {
    if (this.flushTimer) return;
    this.flushTimer = setInterval(() => {
      void this.flushCompletedHours().catch((err) => {
        console.error('Hourly history flush failed:', err instanceof Error ? err.message : String(err));
      });
    }, intervalMs);
    this.flushTimer.unref?.();
  }

  shutdown(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private async getSelectedMap(ownerId: string): Promise<Map<string, DashboardHistorySourceDto>> {
    const cached = this.selectionCache.get(ownerId);
    if (cached) return cached;
    const inflight = this.loadingSelections.get(ownerId);
    if (inflight) return inflight;
    const startEpoch = this.selectionEpoch.get(ownerId) ?? 0;
    const loadPromise = this.getDashboardHistorySources(ownerId)
      .then((sources) => {
        if ((this.selectionEpoch.get(ownerId) ?? 0) !== startEpoch) {
          return this.selectionCache.get(ownerId) ?? new Map(sources.map((s) => [s.sourceKey, s]));
        }
        const map = new Map(sources.map((s) => [s.sourceKey, s]));
        setBounded(this.selectionCache, ownerId, map, MAX_CACHED_OWNERS);
        return map;
      })
      .finally(() => {
        this.loadingSelections.delete(ownerId);
      });
    this.loadingSelections.set(ownerId, loadPromise);
    return loadPromise;
  }

  private matchSelectedSources(
    selected: Map<string, DashboardHistorySourceDto>,
    sample: ObservedHistorySample
  ): DashboardHistorySourceDto[] {
    const matches: DashboardHistorySourceDto[] = [];
    const sampleEndpoint = sample.endpoint ?? '';
    const sampleIsWatt = sample.propertyKey === 'wattage' || sample.propertyKey === 'power' || sample.propertyKey === 'watt';
    const sampleIsKwh = sample.propertyKey === 'kwh' || sample.propertyKey === 'energy' || sample.propertyKey === 'energy_total';

    const scopedEnergy = [...selected.values()].filter(
      (src) =>
        src.kind === 'energy' &&
        src.targetType === sample.targetType &&
        src.targetId === sample.targetId &&
        src.coreId === sample.coreId &&
        src.adapterMode === sample.adapterMode &&
        src.endpoint === sampleEndpoint
    );

    if (sampleIsWatt) {
      const wattTarget = scopedEnergy.find(
        (src) => src.propertyKey === sample.propertyKey || src.propertyKey === 'wattage' || src.propertyKey === 'power' || src.propertyKey === 'watt' || src.unit === 'W'
      );
      if (wattTarget) return [wattTarget];
    }

    if (sampleIsKwh) {
      // Route counter exclusively to one canonical energy source: prefer dedicated kWh source, else fallback to W meter card.
      const kwhTarget =
        scopedEnergy.find((src) => src.propertyKey === 'kwh' || src.propertyKey === 'energy' || src.propertyKey === 'energy_total' || src.unit === 'kWh') ??
        scopedEnergy.find((src) => src.propertyKey === 'wattage' || src.propertyKey === 'power' || src.propertyKey === 'watt' || src.unit === 'W');
      if (kwhTarget) return [kwhTarget];
    }

    for (const src of selected.values()) {
      if (src.targetType !== sample.targetType) continue;
      if (src.targetId !== sample.targetId) continue;
      if (src.coreId !== sample.coreId) continue;
      if (src.adapterMode !== sample.adapterMode) continue;
      if (src.endpoint !== sampleEndpoint) continue;
      if (src.propertyKey === sample.propertyKey) matches.push(src);
    }
    return matches;
  }

  async recordObservedSamples(ownerId: string, samples: readonly ObservedHistorySample[]): Promise<void> {
    if (!samples.length) return;
    const selected = await this.getSelectedMap(ownerId);
    if (selected.size === 0) return;

    for (const sample of samples) {
      if (!Number.isFinite(sample.value)) continue;
      const observedAtMs = Date.parse(sample.observedAtIso);
      if (!Number.isFinite(observedAtMs)) continue;

      const matched = this.matchSelectedSources(selected, sample);
      if (matched.length === 0) continue;

      const bucketStartMs = utcHourStartMs(observedAtMs);
      const bucketTimeIso = new Date(bucketStartMs).toISOString();

      for (const src of matched) {
        const dedupeKey = `${ownerId}\u0000${src.sourceKey}`;
        const isKwhOnlyProp = sample.propertyKey === 'kwh' || sample.propertyKey === 'energy' || sample.propertyKey === 'energy_total' || (src.targetType === 'virtualPin' && src.unit === 'kWh');
        const isWattsProp = sample.propertyKey === 'wattage' || sample.propertyKey === 'power' || sample.propertyKey === 'watt' || (src.targetType === 'virtualPin' && src.unit === 'W');
        const obsRoleKey = `${dedupeKey}\u0000${isKwhOnlyProp ? 'kwh' : 'val'}`;
        const prevObs = this.lastObservedAt.get(obsRoleKey);
        if (prevObs !== undefined && observedAtMs <= prevObs) continue;

        const lastFlushed = this.lastFlushedBucket.get(dedupeKey);
        if (lastFlushed !== undefined && bucketStartMs <= lastFlushed) continue;

        setBounded(this.lastObservedAt, obsRoleKey, observedAtMs, MAX_TRACKED_SOURCES);
        const accKey = `${dedupeKey}\u0000${bucketTimeIso}`;

        if (src.kind === 'sensor') {
          const existing = this.sensorAccumulators.get(accKey);
          if (existing) {
            existing.min = Math.min(existing.min, sample.value);
            existing.max = Math.max(existing.max, sample.value);
            existing.sum += sample.value;
            existing.last = sample.value;
            existing.count += 1;
          } else {
            const acc: SensorAccumulator = {
              ownerId,
              sourceKey: src.sourceKey,
              bucketTimeIso,
              bucketStartMs,
              min: sample.value,
              max: sample.value,
              sum: sample.value,
              last: sample.value,
              count: 1,
              unit: src.unit,
            };
            setBounded(this.sensorAccumulators, accKey, acc, MAX_ACCUMULATORS, () => this.noteAccumulatorOverflow());
          }
          continue;
        }

        // Energy source
        let acc = this.energyAccumulators.get(accKey);
        if (!acc) {
          acc = {
            ownerId,
            sourceKey: src.sourceKey,
            bucketTimeIso,
            bucketStartMs,
            wattsMin: null,
            wattsMax: null,
            wattsSum: 0,
            wattsCount: 0,
            wattsLast: null,
            counterStart: null,
            counterEnd: null,
            lastCounter: null,
            kwhDelta: null,
            sampleCount: 0,
            hasReset: false,
            hasGap: false,
          };
          setBounded(this.energyAccumulators, accKey, acc, MAX_ACCUMULATORS, () => this.noteAccumulatorOverflow());
        }

        if (isWattsProp) {
          acc.wattsMin = acc.wattsMin === null ? sample.value : Math.min(acc.wattsMin, sample.value);
          acc.wattsMax = acc.wattsMax === null ? sample.value : Math.max(acc.wattsMax, sample.value);
          acc.wattsSum += sample.value;
          acc.wattsCount += 1;
          acc.wattsLast = sample.value;
        }

        const kwhReading =
          sample.kwhCounter !== undefined && Number.isFinite(sample.kwhCounter)
            ? sample.kwhCounter
            : isKwhOnlyProp
              ? sample.value
              : undefined;

        if (kwhReading !== undefined) {
          if (acc.lastCounter === null) {
            const prevBaseline = this.lastCounterBySource.get(dedupeKey);
            if (prevBaseline && prevBaseline.bucketStartMs === bucketStartMs - HOUR_MS) {
              acc.counterStart = prevBaseline.counter;
              if (kwhReading >= prevBaseline.counter) {
                acc.kwhDelta = (acc.kwhDelta ?? 0) + (kwhReading - prevBaseline.counter);
              } else {
                acc.hasReset = true;
                acc.hasGap = true;
                acc.kwhDelta = (acc.kwhDelta ?? 0) + kwhReading;
              }
            } else {
              if (prevBaseline && prevBaseline.bucketStartMs < bucketStartMs - HOUR_MS) {
                acc.hasGap = true;
              }
              acc.counterStart = kwhReading;
              acc.kwhDelta = acc.kwhDelta ?? 0;
            }
          } else if (kwhReading >= acc.lastCounter) {
            acc.kwhDelta = (acc.kwhDelta ?? 0) + (kwhReading - acc.lastCounter);
          } else {
            acc.hasReset = true;
            acc.hasGap = true;
            acc.kwhDelta = (acc.kwhDelta ?? 0) + kwhReading;
          }
          acc.lastCounter = kwhReading;
          acc.counterEnd = kwhReading;
          setBounded(this.lastCounterBySource, dedupeKey, { bucketStartMs, counter: kwhReading }, MAX_TRACKED_SOURCES);
        }

        acc.sampleCount += 1;
      }
    }
  }

  async flushCompletedHours(nowIso = new Date().toISOString()): Promise<void> {
    if (this.flushInFlight) return this.flushInFlight;
    this.flushInFlight = (async () => {
      const nowMs = Date.parse(nowIso);
      if (!Number.isFinite(nowMs)) return;
      const currentHourStartMs = utcHourStartMs(nowMs);

      for (const [key, acc] of [...this.sensorAccumulators.entries()]) {
        if (acc.bucketStartMs >= currentHourStartMs) continue;
        await this.upsertHourlySensor({
          bucketTimeIso: acc.bucketTimeIso,
          ownerId: acc.ownerId,
          sourceKey: acc.sourceKey,
          valueAvg: acc.count > 0 ? acc.sum / acc.count : null,
          valueMin: acc.min,
          valueMax: acc.max,
          valueLast: acc.last,
          sampleCount: acc.count,
          unit: acc.unit,
        });
        this.sensorAccumulators.delete(key);
        const dedupeKey = `${acc.ownerId}\u0000${acc.sourceKey}`;
        const prev = this.lastFlushedBucket.get(dedupeKey) ?? -Infinity;
        setBounded(this.lastFlushedBucket, dedupeKey, Math.max(prev, acc.bucketStartMs), MAX_TRACKED_SOURCES);
      }

      for (const [key, acc] of [...this.energyAccumulators.entries()]) {
        if (acc.bucketStartMs >= currentHourStartMs) continue;
        await this.upsertHourlyEnergy({
          bucketTimeIso: acc.bucketTimeIso,
          ownerId: acc.ownerId,
          sourceKey: acc.sourceKey,
          wattsAvg: acc.wattsCount > 0 ? acc.wattsSum / acc.wattsCount : null,
          wattsMin: acc.wattsMin,
          wattsMax: acc.wattsMax,
          wattsLast: acc.wattsLast,
          kwhDelta: acc.kwhDelta,
          counterStart: acc.counterStart,
          counterEnd: acc.counterEnd,
          sampleCount: acc.sampleCount,
          hasReset: acc.hasReset,
          hasGap: acc.hasGap,
        });
        this.energyAccumulators.delete(key);
        const dedupeKey = `${acc.ownerId}\u0000${acc.sourceKey}`;
        const prev = this.lastFlushedBucket.get(dedupeKey) ?? -Infinity;
        setBounded(this.lastFlushedBucket, dedupeKey, Math.max(prev, acc.bucketStartMs), MAX_TRACKED_SOURCES);
      }
    })().finally(() => {
      this.flushInFlight = null;
    });
    return this.flushInFlight;
  }

  async getDashboardHistorySources(ownerId: string): Promise<DashboardHistorySourceDto[]> {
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
      targetType: r.target_type === 'virtualPin' ? 'virtualPin' : 'device',
      coreId: r.core_id,
      adapterMode: r.adapter_mode,
      targetId: r.target_id,
      propertyKey: r.property_key,
      endpoint: r.endpoint,
      unit: r.unit,
      kind: r.kind === 'energy' ? 'energy' : 'sensor',
    }));
  }

  async getDashboardHistorySelection(ownerId: string): Promise<HistorySelectionResponse> {
    return this.db.withTransaction(async (client) => {
      const revRes = await client.query<{ revision: string }>(
        'SELECT revision::text AS revision FROM dashboard_history_revisions WHERE owner_id = $1',
        [ownerId]
      );
      const srcRes = await client.query<{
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
      return {
        revision: Number(revRes.rows[0]?.revision ?? 0),
        sources: srcRes.rows.map((r) => ({
          sourceKey: r.source_key,
          targetType: r.target_type === 'virtualPin' ? 'virtualPin' : 'device',
          coreId: r.core_id,
          adapterMode: r.adapter_mode,
          targetId: r.target_id,
          propertyKey: r.property_key,
          endpoint: r.endpoint,
          unit: r.unit,
          kind: r.kind === 'energy' ? 'energy' : 'sensor',
        })),
      };
    });
  }

  async setDashboardHistorySources(
    ownerId: string,
    sources: DashboardHistorySourceDto[],
    expectedRevision?: number
  ): Promise<HistorySelectionResponse> {
    const deduped = new Map<string, DashboardHistorySourceDto>();
    for (const src of sources) {
      if (!src.sourceKey || !src.targetType || !src.targetId || !src.propertyKey) {
        throw new Error('Invalid dashboard history source: missing required identity fields');
      }
      if (!deduped.has(src.sourceKey)) {
        deduped.set(src.sourceKey, src);
      }
    }

    const nextRevision = await this.db.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO dashboard_history_revisions (owner_id, revision, updated_at)
         VALUES ($1, 0, NOW())
         ON CONFLICT (owner_id) DO NOTHING`,
        [ownerId]
      );
      const revRow = await client.query<{ revision: string }>(
        'SELECT revision::text AS revision FROM dashboard_history_revisions WHERE owner_id = $1 FOR UPDATE',
        [ownerId]
      );
      const currentRev = Number(revRow.rows[0]?.revision ?? 0);
      if (expectedRevision !== undefined && currentRev !== expectedRevision) {
        throw new AppError(
          409,
          'Conflict',
          'Dashboard history selection was updated by another session; reload and retry.',
          'history-selection-conflict'
        );
      }

      const upsertedRev = await client.query<{ revision: string }>(
        `UPDATE dashboard_history_revisions
         SET revision = revision + 1, updated_at = NOW()
         WHERE owner_id = $1
         RETURNING revision::text AS revision`,
        [ownerId]
      );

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
      return Number(upsertedRev.rows[0]?.revision ?? 1);
    });

    // Update cache and discard pending incomplete buckets for removed sources ONLY after commit.
    this.selectionEpoch.set(ownerId, (this.selectionEpoch.get(ownerId) ?? 0) + 1);
    setBounded(this.selectionCache, ownerId, deduped, MAX_CACHED_OWNERS);
    const prefix = `${ownerId}\u0000`;
    for (const [key, acc] of this.sensorAccumulators.entries()) {
      if (key.startsWith(prefix) && !deduped.has(acc.sourceKey)) {
        this.sensorAccumulators.delete(key);
      }
    }
    for (const [key, acc] of this.energyAccumulators.entries()) {
      if (key.startsWith(prefix) && !deduped.has(acc.sourceKey)) {
        this.energyAccumulators.delete(key);
      }
    }
    for (const key of this.lastObservedAt.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const sepIdx = rest.lastIndexOf('\u0000');
      const srcKey = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
      if (!deduped.has(srcKey)) {
        this.lastObservedAt.delete(key);
      }
    }
    for (const key of this.lastCounterBySource.keys()) {
      if (key.startsWith(prefix) && !deduped.has(key.slice(prefix.length))) {
        this.lastCounterBySource.delete(key);
        this.lastFlushedBucket.delete(key);
      }
    }

    return { revision: nextRevision, sources: [...deduped.values()] };
  }

  async upsertHourlySensor(sample: HourlySensorSample): Promise<void> {
    await this.db.query(
      `INSERT INTO sensor_history_hourly
        (bucket_time, owner_id, source_key, value_avg, value_min, value_max, value_last, sample_count, unit)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (bucket_time, owner_id, source_key) DO NOTHING`,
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
       ON CONFLICT (bucket_time, owner_id, source_key) DO NOTHING`,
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

  async recordActivity(entry: ActivityHistoryRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO activity_history (bucket_time, owner_id, event_id, kind, title, detail, outcome, trace_id, source_id, badge_tone)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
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
        entry.roomName ?? entry.sourceId ?? null,
        entry.badgeTone ?? null,
      ]
    );
  }

  async queryActivity(
    ownerId: string,
    opts: { from?: string; to?: string; source?: string; search?: string; page?: number; pageSize?: number; cursor?: string }
  ): Promise<HistoryActivityResponse> {
    const page = Math.max(1, opts.page ?? 1);
    const pageSize = Math.min(1000, Math.max(1, opts.pageSize ?? 20));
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
      conditions.push(`kind = $${idx++}`);
      params.push(opts.source);
    }
    if (opts.search) {
      conditions.push(`(title ILIKE $${idx} OR detail ILIKE $${idx} OR outcome ILIKE $${idx})`);
      params.push(`%${opts.search}%`);
      idx++;
    }

    const where = conditions.join(' AND ');
    const countRes = await this.db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM activity_history WHERE ${where}`,
      params
    );
    const total = Number(countRes.rows[0]?.total ?? 0);

    let cursorClause = '';
    const queryParams = [...params];
    if (opts.cursor && opts.cursor.includes('|')) {
      const sep = opts.cursor.indexOf('|');
      const cursorTs = opts.cursor.slice(0, sep);
      const cursorId = opts.cursor.slice(sep + 1);
      if (cursorTs && cursorId && !Number.isNaN(Date.parse(cursorTs))) {
        cursorClause = ` AND (bucket_time, event_id) < ($${idx}::timestamptz, $${idx + 1})`;
        queryParams.push(cursorTs, cursorId);
        idx += 2;
      }
    }

    const rowsRes = await this.db.query<{
      bucket_time: Date;
      event_id: string;
      kind: string;
      title: string;
      detail: string;
      outcome: string;
      trace_id: string | null;
      source_id: string | null;
      badge_tone: string | null;
    }>(
      cursorClause
        ? `SELECT bucket_time, event_id, kind, title, detail, outcome, trace_id, source_id, badge_tone
           FROM activity_history
           WHERE ${where}${cursorClause}
           ORDER BY bucket_time DESC, event_id DESC
           LIMIT $${idx}`
        : `SELECT bucket_time, event_id, kind, title, detail, outcome, trace_id, source_id, badge_tone
           FROM activity_history
           WHERE ${where}
           ORDER BY bucket_time DESC, event_id DESC
           LIMIT $${idx} OFFSET $${idx + 1}`,
      cursorClause ? [...queryParams, pageSize + 1] : [...queryParams, pageSize + 1, offset]
    );

    const hasMore = rowsRes.rows.length > pageSize;
    const slicedRows = hasMore ? rowsRes.rows.slice(0, pageSize) : rowsRes.rows;

    const items: ActivityLog[] = slicedRows.map((r) => ({
      id: r.event_id,
      timestamp: r.bucket_time.toISOString(),
      deviceOrPlace: r.title,
      roomName: r.source_id ?? '',
      source: r.kind,
      sourceDetail: r.detail,
      statusLabel: r.outcome,
      badgeTone: r.badge_tone
        ? normalizeActivityTone(r.badge_tone)
        : normalizeActivityTone(r.outcome.toLowerCase().includes('fail') || r.outcome.toLowerCase().includes('error') ? 'red' : r.outcome.toLowerCase().includes('skip') ? 'yellow' : 'green'),
      ...(r.trace_id ? { traceparent: r.trace_id } : {}),
    }));

    const last = items[items.length - 1];
    return {
      items,
      total,
      page,
      pageSize,
      nextCursor: hasMore && last ? `${last.timestamp}|${last.id}` : null,
    };
  }

  async querySensor(
    ownerId: string,
    opts: { from?: string; to?: string; sourceKey?: string; limit?: number }
  ): Promise<HistorySensorResponse> {
    const limit = Math.min(2000, Math.max(1, opts.limit ?? 720));
    const sources = (await this.getDashboardHistorySources(ownerId)).filter((s) => s.kind === 'sensor');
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
      source_key: string;
      value_avg: number | null;
      value_min: number | null;
      value_max: number | null;
      value_last: number | null;
      sample_count: number;
      unit: string;
    }>(
      `SELECT bucket_time, source_key, value_avg, value_min, value_max, value_last, sample_count, unit
       FROM sensor_history_hourly
       WHERE ${conditions.join(' AND ')}
       ORDER BY bucket_time ASC
       LIMIT $${idx}`,
      [...params, limit]
    );

    const series: HistorySensorPointDto[] = res.rows.map((r) => ({
      bucketTimeIso: r.bucket_time.toISOString(),
      sourceKey: r.source_key,
      valueAvg: r.value_avg,
      valueMin: r.value_min,
      valueMax: r.value_max,
      valueLast: r.value_last,
      sampleCount: r.sample_count,
      unit: r.unit,
    }));

    return {
      from: opts.from ?? (series[0]?.bucketTimeIso ?? new Date().toISOString()),
      to: opts.to ?? (series[series.length - 1]?.bucketTimeIso ?? new Date().toISOString()),
      sources,
      series,
    };
  }

  async queryEnergy(
    ownerId: string,
    opts: { from?: string; to?: string; sourceKey?: string; deviceId?: string; bucket?: 'hour' | 'day'; limit?: number }
  ): Promise<HistoryEnergyResponse> {
    const energySources = (await this.getDashboardHistorySources(ownerId)).filter((s) => s.kind === 'energy');
    return executeEnergyQuery(this.db, ownerId, energySources, opts);
  }
}
