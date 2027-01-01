import type {
  ActivityBadgeTone,
  HistoryEnergyPointDto,
} from '@ruangkit/contracts';

export function normalizeActivityTone(raw: string | null | undefined): ActivityBadgeTone {
  if (raw === 'yellow' || raw === 'green' || raw === 'neutral' || raw === 'red' || raw === 'blue') {
    return raw;
  }
  return 'neutral';
}

export function aggregateEnergyPointsByDay(rawSeries: readonly HistoryEnergyPointDto[]): HistoryEnergyPointDto[] {
  const grouped = new Map<string, HistoryEnergyPointDto & { wattSum: number; wattCount: number }>();
  for (const pt of rawSeries) {
    const key = `${pt.bucketKey}\u0000${pt.sourceKey}`;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        ...pt,
        wattSum: pt.avgWatt !== null ? pt.avgWatt : 0,
        wattCount: pt.avgWatt !== null ? 1 : 0,
      });
    } else {
      if (pt.avgWatt !== null) {
        existing.wattSum += pt.avgWatt;
        existing.wattCount += 1;
        existing.avgWatt = existing.wattSum / existing.wattCount;
      }
      if (pt.minWatt !== null) {
        existing.minWatt = existing.minWatt === null ? pt.minWatt : Math.min(existing.minWatt, pt.minWatt);
      }
      if (pt.maxWatt !== null) {
        existing.maxWatt = existing.maxWatt === null ? pt.maxWatt : Math.max(existing.maxWatt, pt.maxWatt);
      }
      existing.lastWatt = pt.lastWatt ?? existing.lastWatt;
      if (pt.kwhDelta !== null) {
        existing.kwhDelta = (existing.kwhDelta ?? 0) + pt.kwhDelta;
      }
      existing.sampleCount += pt.sampleCount;
      existing.hasReset = existing.hasReset || pt.hasReset;
      existing.hasGap = existing.hasGap || pt.hasGap;
    }
  }
  return [...grouped.values()].map(({ wattSum: _ws, wattCount: _wc, ...rest }) => rest);
}
