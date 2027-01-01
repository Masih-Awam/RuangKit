import { formatIsoDate, formatIsoTime } from '@ruangkit/contracts';
import type { ActivityLog, Device, EnergyPoint } from '@ruangkit/contracts';

export function calculateActiveWatts(devices: Device[]): number {
  const meters = devices.filter((d) => d.category === 'meters');
  const meterSum = meters.reduce((sum, d) => sum + (d.wattage || 0), 0);
  if (meterSum > 0) return Math.round(meterSum);
  return Math.round(devices.reduce((sum, d) => (d.online && d.isOn ? sum + (d.wattage ?? 0) : sum), 0));
}

export function calculateEnergySummary(points: EnergyPoint[]): {
  latestKwh: number;
  latestWatt: number;
} {
  if (points.length === 0) return { latestKwh: 0, latestWatt: 0 };
  const latest = points[points.length - 1];
  return {
    latestKwh: Number(latest.kwh.toFixed(3)),
    latestWatt: Math.round(latest.watt),
  };
}

export function filterActivityLogs(
  logs: ActivityLog[],
  query: string,
  sourceFilter: string
): ActivityLog[] {
  const q = query.trim().toLowerCase();
  return logs.filter((log) => {
    const matchesSource =
      sourceFilter === 'all' || log.source.toLowerCase().includes(sourceFilter.toLowerCase());
    if (!matchesSource) return false;
    if (!q) return true;
    return (
      log.deviceOrPlace.toLowerCase().includes(q) ||
      log.roomName.toLowerCase().includes(q) ||
      log.source.toLowerCase().includes(q) ||
      log.sourceDetail.toLowerCase().includes(q) ||
      log.statusLabel.toLowerCase().includes(q) ||
      (log.traceparent?.toLowerCase().includes(q) ?? false)
    );
  });
}

export function formatCsvLogs(logs: ActivityLog[]): string {
  const header = ['Timestamp (ISO 8601)', 'Date', 'Time', 'Device', 'Room', 'Source', 'Detail', 'Status', 'Traceparent'];
  return serializeCsvRows([header, ...logs.map((l) => [
      l.timestamp,
      formatIsoDate(l.timestamp),
      formatIsoTime(l.timestamp),
      l.deviceOrPlace,
      l.roomName,
      l.source,
      l.sourceDetail,
      l.statusLabel,
      l.traceparent || '',
    ])]);
}

export function serializeCsvRows(rows: Array<Array<string | number>>): string {
  const escapeCell = (value: string | number): string => {
    let text = String(value);
    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return rows.map((row) => row.map(escapeCell).join(',')).join('\n');
}
