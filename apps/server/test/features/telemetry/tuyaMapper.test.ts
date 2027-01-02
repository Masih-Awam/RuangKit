import { describe, it, expect } from 'vitest';
import { createInitialAppState, DEFAULT_MQTT_STATUS } from '../../../src/domain/workspaceFactory.ts';
import {
  mapTuyaCategory,
  extractMetricsFromCloudStatus,
  extractMetricsFromLocalDps,
  upsertTuyaCloudDevices,
  applyTuyaCloudEventToState,
  applyTuyaLocalDataToState,
  applyCoreZigbeeDataToState,
  applyCoreSnapshotToState,
} from '../../../src/features/telemetry/tuyaMapper.ts';
import type { AppState } from '@ruangkit/contracts';

function makeBaseState(): AppState {
  return createInitialAppState({ name: 'Raka', email: 'raka@ruangkit.io' });
}

describe('server/domain/tuyaMapper', () => {
  it('keeps a repeated Tuya device ID separate across Cores', async () => {
    const base = makeBaseState();
    const first = applyTuyaLocalDataToState(base, {
      coreId: 'core-a', deviceId: 'same-device', dps: { '1': true }, online: true, receivedAtIso: '2026-01-01T00:00:00Z',
    }).nextState;
    const second = applyTuyaLocalDataToState(first, {
      coreId: 'core-b', deviceId: 'same-device', dps: { '1': false }, online: false, receivedAtIso: '2026-01-01T00:00:01Z',
    }).nextState;
    expect(second.devices.filter((device) => device.tuyaDeviceId === 'same-device'))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'core-a-tuya-local-same-device', coreId: 'core-a', isOn: true }),
        expect.objectContaining({ id: 'core-b-tuya-local-same-device', coreId: 'core-b', isOn: false }),
      ]));
  });

  it('applies a Tuya Cloud event only to the matching Core', async () => {
    const base = makeBaseState();
    const seeded = upsertTuyaCloudDevices(base, [
      { id: 'same-cloud-id', name: 'Cloud A', category: 'cz', online: true, status: [] },
    ], () => false, undefined, 'core-a');
    const both = upsertTuyaCloudDevices(seeded, [
      { id: 'same-cloud-id', name: 'Cloud B', category: 'cz', online: true, status: [] },
    ], () => false, undefined, 'core-b');
    const updated = applyTuyaCloudEventToState(both, {
      coreId: 'core-a', deviceId: 'same-cloud-id', online: false, status: [], receivedAtIso: '2026-01-01T00:00:02Z',
    }).nextState;
    expect(updated.devices.find((device) => device.coreId === 'core-a' && device.tuyaDeviceId === 'same-cloud-id')?.online)
      .toBe(false);
    expect(updated.devices.find((device) => device.coreId === 'core-b' && device.tuyaDeviceId === 'same-cloud-id')?.online)
      .toBe(true);
  });

  it('maps Tuya categories and extracts cloud status and local DPS metrics', async () => {
    expect(mapTuyaCategory('DJ')).toBe('lighting');
    expect(mapTuyaCategory('unknown_cat')).toBe('switches');

    expect(extractMetricsFromCloudStatus(null)).toEqual({
      isOn: undefined,
      dpCode: undefined,
      level: undefined,
      wattage: undefined,
      metrics: {},
    });

    const parsed = extractMetricsFromCloudStatus([
      null as unknown as { code: string; value: unknown },
      { code: 'ignored_obj', value: { nested: true } },
      { code: 'switch_other', value: true },
      { code: 'switch_1', value: false },
      { code: 'cur_power', value: 125 },
      { code: 'cur_voltage', value: 2295 },
      { code: 'cur_current', value: 550 },
      { code: 'bright_value', value: 128 },
      { code: 'bright_value_v2', value: 500 },
      { code: 'temp_current', value: 245 },
      { code: 'va_humidity', value: 58 },
      { code: 'label', value: 'warm' },
    ]);
    expect(parsed.isOn).toBe(false);
    expect(parsed.dpCode).toBe('switch_1');
    expect(parsed.wattage).toBe(12.5);
    expect(parsed.metrics.volt).toBe(229.5);
    expect(parsed.metrics.amp).toBe(0.55);
    expect(parsed.level).toBe(50);
    expect(parsed.metrics.temperature).toBe(24.5);
    expect(parsed.metrics.humidity).toBe(58);
    expect(parsed.metrics.label).toBe('warm');

    const fallbackSw = extractMetricsFromCloudStatus([
      { code: 'switch', value: false },
      { code: 'switch_led', value: true },
      { code: 'switch_socket', value: false },
      { code: 'va_temperature', value: 210 },
      { code: 'humidity_value', value: 44 },
    ]);
    expect(fallbackSw.isOn).toBe(true);
    expect(fallbackSw.dpCode).toBe('switch_led');

    expect(extractMetricsFromLocalDps(null).dpIndex).toBeUndefined();
    expect(extractMetricsFromLocalDps([] as unknown as Record<string, unknown>).dpIndex).toBeUndefined();

    const localParsed = extractMetricsFromLocalDps({
      '20': true,
      '19': 250,
      '18': 1100,
      obj: { nested: true },
      mode: 'manual',
    });
    expect(localParsed.isOn).toBe(true);
    expect(localParsed.dpIndex).toBe(20);
    expect(localParsed.wattage).toBe(25);
    expect(localParsed.metrics.amp).toBe(1.1);

    const voltParsed = extractMetricsFromLocalDps({ '1': false, '20': 2300 });
    expect(voltParsed.isOn).toBe(false);
    expect(voltParsed.metrics.volt).toBe(230);
    expect(voltParsed.wattage).toBeUndefined();
  });

  it('covers upsertTuyaCloudDevices, cloud/local events, Zigbee, and applyCoreSnapshotToState with null-safety', () => {
    const base: AppState = {
      ...makeBaseState(),
      rooms: [
        {
          id: 'room-1',
          homeId: 'home-main',
          name: 'Office',
          floor: 'F1',
          targetTemp: 24,
          icon: 'sofa',
          mapX: 10,
          mapY: 10,
        },
      ],
    };

    expect(upsertTuyaCloudDevices(base, null, () => false)).toBe(base);
    expect(upsertTuyaCloudDevices(base, [], () => false)).toBe(base);

    const s1 = upsertTuyaCloudDevices(
      base,
      [
        null as unknown as { id: string; name: string; category: string; status: []; online: boolean },
        { id: '   ', name: '', category: '', status: [], online: false },
        {
          id: 'dev001',
          name: '',
          productName: 'Smart Plug',
          category: 'cz',
          online: true,
          ip: '192.168.1.20',
          status: [{ code: 'switch_1', value: true }],
        },
        {
          id: 'dev002',
          name: '',
          online: false,
          category: 99 as unknown as string,
          status: [],
        },
      ],
      (id) => id === 'dev001'
    );
    expect(s1.devices).toHaveLength(2);
    expect(s1.devices[0].name).toBe('Smart Plug');
    expect(s1.devices[1].name).toBe('Tuya v002');

    // Update existing device with empty activeCoreId and local mode + missing prev.metrics
    const localMarked: AppState = {
      ...s1,
      activeCoreId: '',
      devices: s1.devices.map((d) =>
        d.tuyaDeviceId === 'dev001'
          ? { ...d, tuyaMode: 'local', protocol: 'tuya_local', metrics: undefined }
          : d
      ),
    };
    const s2 = upsertTuyaCloudDevices(
      localMarked,
      [{ id: 'dev001', name: 'Smart Plug', category: 'cz', online: true, status: [] }],
      () => false
    );
    expect(s2.devices.find((d) => d.id === s1.devices[0].id)?.protocol).toBe('tuya_local');
    expect(s2.devices.some((d) => d.tuyaSource === 'cloud' && d.id !== s1.devices[0].id)).toBe(true);

    // Upsert into workspace with empty rooms triggers '' roomId fallback
    const noRoomCloud = upsertTuyaCloudDevices(
      { ...base, rooms: [] },
      [{ id: 'dev-noroom', name: 'NoRoom', category: 'cz', online: true, status: [] }],
      () => false
    );
    expect(noRoomCloud.devices[0].roomId).toBe('');

    // Cloud event updates matching & non-matching devices + metrics/coreId undefined & empty receivedAtIso branches
    const evtRes1 = applyTuyaCloudEventToState(s2, {
      deviceId: 'dev001',
      online: false,
      status: null as unknown as [],
      receivedAtIso: '2026-01-01T00:00:00Z',
    });
    expect(evtRes1.eventLog.summary).toBe('offline');

    const evtResOnlineEmpty = applyTuyaCloudEventToState(
      {
        ...evtRes1.nextState,
        devices: evtRes1.nextState.devices.map((d) => ({ ...d, coreId: undefined })),
      },
      {
        deviceId: 'dev001',
        online: true,
        status: [],
        receivedAtIso: '',
      }
    );
    expect(evtResOnlineEmpty.eventLog.summary).toBe('online');

    const evtRes2 = applyTuyaCloudEventToState(
      { ...evtRes1.nextState, devices: evtRes1.nextState.devices.map((d) => ({ ...d, metrics: undefined })) },
      {
        coreId: 'core-primary',
        deviceId: 'dev001',
        status: [
          { code: 'switch_1', value: false },
          { code: 'switch', value: true },
        ],
        receivedAtIso: '2026-01-01T00:00:00Z',
      }
    );
    expect(evtRes2.eventLog.summary).toBe('switch_1:false · switch:true');
    expect(evtRes2.nextState.devices[0].online).toBe(true);

    // applyCoreSnapshotToState with zigbeeOnline:false & undefined optionals
    const snapOptional = applyCoreSnapshotToState(
      { ...base, activeCoreId: 'core-opt' },
      {
        version: '1.3.0',
        coreKey: 'k-opt',
        coreName: 'Opt',
        uptimeSec: 1,
        tuyaDevices: [],
        zigbeeOnline: false,
        zigbeeDevices: [],
        logs: [],
      } as unknown as Parameters<typeof applyCoreSnapshotToState>[1],
      'core-opt'
    );
    expect(snapOptional.zigbee.permitJoinSeconds).toBe(0);

    // Local DPS new & existing
    const loc1 = applyTuyaLocalDataToState(
      base,
      { coreId: '', deviceId: 'loc9999', dps: { '1': true }, online: true, receivedAtIso: '2026-01-01T00:00:00Z' },
      undefined
    );
    expect(loc1.eventLog.summary).toBe('dp1:true');

    const loc2 = applyTuyaLocalDataToState(
      {
        ...loc1.nextState,
        devices: loc1.nextState.devices.map((d) => ({
          ...d,
          tuyaLocalDpIndex: undefined,
          metrics: undefined,
        })),
      },
      {
        coreId: 'core-primary',
        deviceId: 'loc9999',
        dps: null as unknown as Record<string, unknown>,
        online: false,
        receivedAtIso: '2026-01-01T00:00:01Z',
      },
      { ip: '192.168.1.99', version: '3.4' }
    );
    expect(loc2.eventLog.summary).toBe('Local DPS');

    // Zigbee data (new sensor, update existing without friendlyName & metrics/commandTopic, lighting, switch)
    const zb1 = applyCoreZigbeeDataToState(base, {
      coreId: '',
      ieeeAddress: '0x11223344',
      friendlyName: '',
      online: true,
      metrics: { state: 'ON', power: 15.2, temperature: 25.1, linkquality: 180, nested: { a: 1 } as unknown as string },
      receivedAtIso: '2026-01-01T00:00:00Z',
    });
    expect(zb1.nextState.devices[0].category).toBe('sensors');

    const zb2 = applyCoreZigbeeDataToState(
      {
        ...zb1.nextState,
        devices: zb1.nextState.devices.map((d) => ({
          ...d,
          commandTopic: '',
          metrics: undefined,
        })),
      },
      {
        coreId: 'core-primary',
        ieeeAddress: '0x11223344',
        friendlyName: '',
        online: false,
        metrics: { state: false, watt: 8.5, brightness: 200 },
        receivedAtIso: '2026-01-01T00:00:01Z',
      }
    );
    expect(zb2.nextState.devices[0].isOn).toBe(false);

    const zb3 = applyCoreZigbeeDataToState(base, {
      coreId: 'core-primary',
      ieeeAddress: '0x55667788',
      friendlyName: 'Bulb',
      online: true,
      metrics: { brightness: 100 },
      receivedAtIso: '2026-01-01T00:00:00Z',
    });
    expect(zb3.nextState.devices[0].category).toBe('lighting');

    const zb4 = applyCoreZigbeeDataToState(
      {
        ...base,
        devices: [
          {
            id: 'custom-zb-id',
            name: 'Existing Relay',
            roomId: '',
            category: 'switches',
            protocol: 'zigbee2mqtt',
            isOn: true,
            isFavorite: true,
            online: true,
            wattage: 0,
            ieeeAddress: '0x99aabbcc',
            signalStrength: -50,
            lastSeen: '',
          },
        ],
      },
      {
        coreId: 'core-primary',
        ieeeAddress: '0x99aabbcc',
        friendlyName: 'Relay',
        online: true,
        metrics: null as unknown as Record<string, string | number | boolean>,
        receivedAtIso: '2026-01-01T00:00:00Z',
      }
    );
    expect(zb4.eventLog.summary).toBe('Zigbee Core');
    expect(zb4.nextState.devices[0].isOn).toBe(true);

    // applyCoreSnapshotToState all branches including null slices & non-array logs
    expect(applyCoreSnapshotToState(base, null)).toBe(base);
    const withExistingLogs: AppState = {
      ...base,
      activeCoreId: 'core-primary',
      coreLogs: [
        {
          id: 'old1',
          coreId: 'core-other',
          timestamp: '2026-01-01T00:05:00Z',
          level: 'info',
          module: 'system',
          message: 'other',
        },
        {
          id: 'old2',
          coreId: 'core-primary',
          timestamp: '2026-01-01T00:01:00Z',
          level: 'info',
          module: 'system',
          message: 'old',
        },
      ],
    };
    const snapped = applyCoreSnapshotToState(
      withExistingLogs,
      {
        version: '1.3.0',
        coreKey: 'c1',
        coreName: 'Core 1',
        uptimeSec: 10,
        mqttPackets: [
          null as unknown as { topic: string; payloadText: string; receivedAtIso: string },
          { topic: 'a/b', payloadText: '{bad', receivedAtIso: '2026-01-01T00:00:00Z' },
          { topic: 'a/b', payloadText: '{"ok":true}', receivedAtIso: '2026-01-01T00:00:01Z' },
        ],
        mqttStatus: {
          ...DEFAULT_MQTT_STATUS,
          status: 'connected',
          topicsSeen: undefined as unknown as string[],
        },
        tuyaCloudStatus: {
          cloudStatus: 'connected',
          region: 'sg',
          pulsarStatus: 'connected',
          clientIdSet: true,
        },
        tuyaCloudDevices: [{ id: 'tc1', name: 'TC1', category: 'cz', status: [], online: true }],
        tuyaLocalOnline: 1,
        discoveredLan: 'not-array' as unknown as [],
        tuyaDevices: [
          null as unknown as { deviceId: string; dps: Record<string, unknown>; online: boolean; version: '3.3' },
          { deviceId: 'tl1', dps: null as unknown as Record<string, unknown>, online: true, version: '3.3' },
          { deviceId: 'tl2', dps: { '1': true }, online: true, version: '3.3' },
        ],
        zigbeeOnline: true,
        zigbeePermitJoinSeconds: 30,
        zigbeeDevices: [
          null as unknown as {
            ieeeAddress: string;
            friendlyName: string;
            online: boolean;
            metrics: Record<string, string | number | boolean>;
            receivedAtIso: string;
          },
          { ieeeAddress: '0x1111', friendlyName: 'Z1', online: true, metrics: {}, receivedAtIso: '2026-01-01T00:00:00Z' },
        ],
        logs: [
          null as unknown as AppState['coreLogs'][number],
          { id: 'l1', timestamp: '2026-01-01T00:02:00Z', level: 'info', module: 'system', message: 'new' },
          { id: 'l2', timestamp: '2026-01-01T00:03:00Z', level: 'info', module: 'system', message: 'newer' },
        ],
      },
      undefined,
      'core-primary'
    );
    expect(snapped.mqttStatus.topicsSeen).toEqual([]);
    expect(snapped.zigbee.connected).toBe(true);
    expect(snapped.coreLogs.map((l) => l.id)).toEqual(['old1', 'l2', 'l1']);

    const snappedOther = applyCoreSnapshotToState(
      snapped,
      {
        version: '1.3.0',
        coreKey: 'c2',
        coreName: 'Core 2',
        uptimeSec: 5,
        mqttStatus: { ...DEFAULT_MQTT_STATUS, status: 'error', topicsSeen: ['x'] },
        tuyaLocalOnline: 9,
        discoveredLan: [],
        tuyaDevices: undefined as unknown as [],
        zigbeeOnline: false,
        zigbeePermitJoinSeconds: 0,
        zigbeeDevices: undefined as unknown as [],
        logs: undefined as unknown as [],
      },
      undefined,
      'core-other'
    );
    expect(snappedOther.zigbee.connected).toBe(true);
    expect(snappedOther.tuyaStatus.localDevicesOnline).toBe(1);

    const snappedMissingOptionals = applyCoreSnapshotToState(
      base,
      {
        version: '1.3.0',
        coreKey: 'c3',
        coreName: 'Core 3',
        uptimeSec: 1,
        tuyaLocalOnline: undefined as unknown as number,
        discoveredLan: [],
        tuyaDevices: [],
        zigbeeOnline: false,
        zigbeePermitJoinSeconds: undefined as unknown as number,
        zigbeeDevices: [],
        logs: [],
      },
      undefined,
      'core-primary'
    );
    expect(snappedMissingOptionals.zigbee.permitJoinSeconds).toBe(0);
  });
});

describe('Tuya Local/Cloud canonical identity mapping', () => {
  it('keeps Local and Cloud with the same native ID distinct and carries canonical IR identity', async () => {
    const base = makeBaseState();
    const cloud = upsertTuyaCloudDevices(base, [
      { id: 'native-same', name: 'Cloud Same', category: 'cz', online: true, status: [] },
    ], () => false, undefined, 'core-a');
    const local = applyTuyaLocalDataToState(
      cloud,
      { coreId: 'core-a', deviceId: 'native-same', dps: { '1': true }, online: true, receivedAtIso: '2026-01-01T00:00:00Z' },
      {
        name: 'Local Same',
        canonicalDeviceId: 'd_0123456789abcdef01234567',
        canonicalCoreId: 'core-a',
        irProfile: 'wifi_system_dp201_202_v1',
      }
    ).nextState;
    const sameNative = local.devices.filter((device) => device.tuyaDeviceId === 'native-same');
    expect(sameNative).toHaveLength(2);
    const localDevice = sameNative.find((device) => device.tuyaMode === 'local');
    const cloudDevice = sameNative.find((device) => device.tuyaMode === 'cloud');
    expect(localDevice).toMatchObject({
      id: 'core-a-tuya-local-native-same',
      tuyaSource: 'local',
      tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
      tuyaCanonicalCoreId: 'core-a',
      tuyaIrProfile: 'wifi_system_dp201_202_v1',
      tuyaIrCapable: true,
    });
    expect(cloudDevice).toMatchObject({
      id: 'core-a-tuya-native-same',
      tuyaSource: 'cloud',
      tuyaIrCapable: false,
    });
    // Re-applying a Local update never mutates the Cloud row.
    const updated = applyTuyaLocalDataToState(
      local,
      { coreId: 'core-a', deviceId: 'native-same', dps: { '1': false }, online: false, receivedAtIso: '2026-01-01T00:00:02Z' },
      { canonicalDeviceId: 'd_0123456789abcdef01234567', canonicalCoreId: 'core-a', irProfile: 'wifi_system_dp201_202_v1' }
    ).nextState;
    expect(updated.devices.find((d) => d.id === 'core-a-tuya-native-same')?.tuyaMode).toBe('cloud');
    expect(updated.devices.find((d) => d.id === 'core-a-tuya-local-native-same')?.isOn).toBe(false);
  });

  it('preserves IR metadata across metadata-free deltas and reconciles snapshot removals authoritatively', async () => {
    const base = makeBaseState();
    const first = applyTuyaLocalDataToState(
      base,
      { coreId: 'core-a', deviceId: 'meta-delta', dps: { '1': true }, online: true, receivedAtIso: '2026-01-01T00:00:00Z' },
      { canonicalDeviceId: 'd_0123456789abcdef01234567', canonicalCoreId: 'core-a', irProfile: 'wifi_system_dp201_202_v1' }
    ).nextState;
    const delta = applyTuyaLocalDataToState(
      first,
      { coreId: 'core-a', deviceId: 'meta-delta', dps: { '1': false }, online: true, receivedAtIso: '2026-01-01T00:00:01Z' },
      undefined
    ).nextState;
    const local = delta.devices.find((d) => d.tuyaDeviceId === 'meta-delta')!;
    expect(local.tuyaCanonicalDeviceId).toBe('d_0123456789abcdef01234567');
    expect(local.tuyaIrProfile).toBe('wifi_system_dp201_202_v1');
    expect(local.tuyaIrCapable).toBe(true);
    const snapWith = applyCoreSnapshotToState(
      delta,
      {
        version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 1,
        tuyaDevices: [{ deviceId: 'meta-delta', canonicalDeviceId: 'd_0123456789abcdef01234567', irProfile: 'wifi_system_dp201_202_v1', online: true, dps: { '1': true }, version: '3.3' }],
        zigbeeOnline: false, zigbeeDevices: [], logs: [],
      } as unknown as Parameters<typeof applyCoreSnapshotToState>[1],
      '',
      'core-a'
    );
    const snapRemoved = applyCoreSnapshotToState(
      snapWith,
      {
        version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 1,
        tuyaDevices: [{ deviceId: 'meta-delta', online: true, dps: { '1': true }, version: '3.3' }],
        zigbeeOnline: false, zigbeeDevices: [], logs: [],
      } as unknown as Parameters<typeof applyCoreSnapshotToState>[1],
      '',
      'core-a'
    );
    const removed = snapRemoved.devices.find((d) => d.tuyaDeviceId === 'meta-delta')!;
    expect(removed.tuyaCanonicalDeviceId).toBeUndefined();
    expect(removed.tuyaIrProfile).toBeUndefined();
    expect(removed.tuyaIrCapable).toBe(false);
  });

  it('applies Cloud events only to Cloud rows and ignores events without Core owner', async () => {
    const base = makeBaseState();
    const cloud = upsertTuyaCloudDevices(base, [
      { id: 'same-native', name: 'Cloud', category: 'cz', online: true, status: [] },
    ], () => false, undefined, 'core-a');
    const both = applyTuyaLocalDataToState(
      cloud,
      { coreId: 'core-a', deviceId: 'same-native', dps: { '1': true }, online: true, receivedAtIso: '2026-01-01T00:00:00Z' },
      { canonicalDeviceId: 'd_0123456789abcdef01234567', canonicalCoreId: 'core-a' }
    ).nextState;
    const updated = applyTuyaCloudEventToState(both, {
      coreId: 'core-a', deviceId: 'same-native', online: false, status: [], receivedAtIso: '2026-01-01T00:00:01Z',
    }).nextState;
    expect(updated.devices.find((d) => d.tuyaSource === 'cloud')?.online).toBe(false);
    expect(updated.devices.find((d) => d.tuyaSource === 'local')?.online).toBe(true);
    const noOwner = applyTuyaCloudEventToState(updated, {
      deviceId: 'same-native', online: true, status: [], receivedAtIso: '2026-01-01T00:00:02Z',
    }).nextState;
    expect(noOwner.devices.find((d) => d.tuyaSource === 'cloud')?.online).toBe(false);
  });

  it('CP05: projects tuyaCategory onto existing Cloud IR records via Core snapshot without vendor calls', () => {
    const base = makeBaseState();
    const existing = {
      ...base,
      devices: [
        {
          id: 'core-a-tuya-cloud-a36d8e212f67a0ea2dbgnl',
          name: 'IR AC Rumah',
          roomId: 'room-1',
          category: 'switches' as const,
          protocol: 'tuya_cloud' as const,
          isOn: false,
          isFavorite: true,
          online: true,
          lastSeen: '2027-01-01T14:39:54.743Z',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          tuyaMode: 'cloud' as const,
          tuyaSource: 'cloud' as const,
          coreId: 'core-a',
        },
      ],
    };
    const synced = applyCoreSnapshotToState(
      existing,
      {
        version: '1.3.0',
        uptimeSec: 10,
        tuyaLocalOnline: 0,
        discoveredLan: [],
        tuyaDevices: [],
        tuyaCloudDevices: [
          {
            id: 'a36d8e212f67a0ea2dbgnl',
            canonicalDeviceId: 'd_d426527d4c82e6134bf426e4',
            capabilities: [],
            name: 'IR AC Rumah',
            category: 'wnykq',
            online: true,
            status: [],
          },
        ],
        zigbeeOnline: false,
        zigbeePermitJoinSeconds: 0,
        zigbeeDevices: [],
        logs: [],
      },
      undefined,
      'core-a'
    );
    const updated = synced.devices.find((d) => d.tuyaDeviceId === 'a36d8e212f67a0ea2dbgnl')!;
    expect(updated.tuyaCategory).toBe('wnykq');
    expect(updated.category).toBe('switches');
    expect(updated.capabilities).toEqual([]);
  });

  it('CP08: preserves previous tuyaCategory when an incoming snapshot omits category', () => {
    const base = makeBaseState();
    const withCategory = upsertTuyaCloudDevices(
      base,
      [{ id: 'a36d8e212f67a0ea2dbgnl', name: 'IR AC Rumah', category: 'wnykq', online: true, status: [] }],
      () => false,
      undefined,
      'core-a'
    );
    const omittedCategory = upsertTuyaCloudDevices(
      withCategory,
      [{ id: 'a36d8e212f67a0ea2dbgnl', name: 'IR AC Rumah', online: true, status: [] } as never],
      () => false,
      undefined,
      'core-a'
    );
    const updated = omittedCategory.devices.find((d) => d.tuyaDeviceId === 'a36d8e212f67a0ea2dbgnl')!;
    expect(updated.tuyaCategory).toBe('wnykq');
  });
});
