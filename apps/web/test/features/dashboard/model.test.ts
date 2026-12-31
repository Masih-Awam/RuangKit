import { describe, expect, it } from 'vitest';
import { buildDashboardModel } from '../../../src/features/dashboard/model.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('buildDashboardModel honest telemetry', () => {
  it('returns empty buckets and zero segments when no energy series or power source exists', () => {
    const state = createMockAppState({
      devices: [],
      energySeries: [],
    });
    const m = buildDashboardModel(state, 'all');
    expect(m.hasPowerSource).toBe(false);
    expect(m.filledPowerSegments).toBe(0);
    expect(m.hasEnergySeries).toBe(false);
    expect(m.energyBuckets).toEqual([]);
    expect(m.trendGroups).toEqual([]);
  });

  it('renders single measured bars per sample and exact zero height for zero values', () => {
    const state = createMockAppState({
      energySeries: [
        { label: '08:00', kwh: 0, watt: 0, maxKwh: 3 },
        { label: '09:00', kwh: 2, watt: 500, maxKwh: 3 },
      ],
    });
    const m = buildDashboardModel(state, 'all');
    expect(m.hasEnergySeries).toBe(true);
    expect(m.energyBuckets).toHaveLength(2);
    expect(m.energyBuckets[0].heights).toEqual([0]);
    expect(m.energyBuckets[1].heights).toEqual([100]);
    expect(m.trendGroups[0].bars).toEqual([0]);
    expect(m.trendGroups[1].bars).toEqual([100]);
  });

  it('flags offline and stale devices using existing online and lastSeen fields', () => {
    const state = createMockAppState();
    state.devices[2].online = false;
    state.devices.push({
      ...state.devices[0],
      id: 'meter-1',
      category: 'meters',
      online: true,
      lastSeen: '2020-01-01T00:00:00.000Z',
      metrics: { volt: 221 },
    });
    const m = buildDashboardModel(state, 'all');
    expect(m.sensorOffline).toBe(true);
    expect(m.sensorStale).toBe(false);
    expect(m.meterOffline).toBe(false);
    expect(m.meterStale).toBe(true);
  });
});
