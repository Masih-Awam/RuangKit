import { describe, it, expect } from 'vitest';
import {
  calculateActiveWatts,
  calculateEnergySummary,
  filterActivityLogs,
  formatCsvLogs,
  serializeCsvRows,
} from '../../../../src/utils/iotHelpers.ts';
import type { ActivityLog, Device } from '../../../../src/types/iot.ts';

describe('src/utils/iotHelpers', () => {
  it('calculates active watts preferring live meter readings over switched loads', () => {
    const meterZero: Device = {
      id: 'm0',
      name: 'Meter',
      roomId: '',
      category: 'meters',
      protocol: 'mqtt',
      isOn: true,
      isFavorite: false,
      online: true,
      wattage: 0,
      signalStrength: -40,
      lastSeen: '',
    };
    const bulbOn: Device = {
      ...meterZero,
      id: 'b1',
      category: 'lighting',
      wattage: 15.4,
    };
    const bulbOff: Device = { ...bulbOn, id: 'b2', isOn: false, wattage: 20 };

    expect(calculateActiveWatts([meterZero, bulbOn, bulbOff])).toBe(15);

    const meterLive: Device = { ...meterZero, wattage: 250.6 };
    expect(calculateActiveWatts([meterLive, bulbOn])).toBe(251);
  });

  it('computes energy summary for empty and populated series', () => {
    expect(calculateEnergySummary([])).toEqual({ latestKwh: 0, latestWatt: 0 });
    expect(
      calculateEnergySummary([{ label: '10:00', kwh: 1.23456, watt: 100.7, maxKwh: 120 }])
    ).toEqual({ latestKwh: 1.235, latestWatt: 101 });
  });

  it('filters activity logs across all fields and formats CSV with escaping', () => {
    const logs: ActivityLog[] = [
      {
        id: '1',
        timestamp: '2026-01-01T00:00:00.000Z',
        deviceOrPlace: 'Lamp',
        roomName: 'Living Room',
        source: 'MQTT',
        sourceDetail: 't/1',
        statusLabel: 'On',
        badgeTone: 'green',
        traceparent: '00-abcd1234',
      },
      {
        id: '2',
        timestamp: '2026-01-01T00:01:00.000Z',
        deviceOrPlace: 'Heater "Pro"',
        roomName: 'Bedroom',
        source: 'Tuya',
        sourceDetail: 'local',
        statusLabel: 'Off',
        badgeTone: 'neutral',
      },
    ];

    expect(filterActivityLogs(logs, '', 'all')).toHaveLength(2);
    expect(filterActivityLogs(logs, '', 'mqtt')).toHaveLength(1);
    expect(filterActivityLogs(logs, 'lamp', 'all')).toHaveLength(1);
    expect(filterActivityLogs(logs, 'bedroom', 'all')).toHaveLength(1);
    expect(filterActivityLogs(logs, 'mqtt', 'all')).toHaveLength(1);
    expect(filterActivityLogs(logs, 'local', 'all')).toHaveLength(1);
    expect(filterActivityLogs(logs, 'off', 'all')).toHaveLength(1);
    expect(filterActivityLogs(logs, 'abcd1234', 'all')).toHaveLength(1);
    expect(filterActivityLogs(logs, 'notfound', 'all')).toHaveLength(0);

    const csv = formatCsvLogs(logs);
    expect(csv).toContain('"Heater ""Pro"""');
    expect(csv).toContain('"00-abcd1234"');
    expect(serializeCsvRows([['=1+1', '+cmd', '-1', '@SUM(A1)', 'safe,"quoted"']])).toBe(
      `"'=1+1","'+cmd","'-1","'@SUM(A1)","safe,""quoted"""`
    );
  });
});
