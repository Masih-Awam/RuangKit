import { describe, it, expect } from 'vitest';
import { createInitialAppState } from '../../../src/domain/workspaceFactory.ts';
import { ingestMqttPacketIntoState } from '../../../src/features/telemetry/telemetryMappers.ts';
import { createTraceparent } from '@ruangkit/contracts';
import type { AppState } from '@ruangkit/contracts';

function makeBaseState(): AppState {
  return createInitialAppState({ name: 'Raka', email: 'raka@ruangkit.io' });
}

describe('server/domain/telemetryMappers', () => {
  it('keeps identical MQTT device and MCU sources isolated by Core', async () => {
    const base = makeBaseState();
    const coreA = ingestMqttPacketIntoState(base, {
      coreId: 'core-a', topic: 'gateway/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 10 }), receivedAtIso: '2026-01-01T00:00:00Z',
    });
    expect(coreA).not.toBeNull();
    const coreB = ingestMqttPacketIntoState(coreA!.nextState, {
      coreId: 'core-b', topic: 'gateway/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 20 }), receivedAtIso: '2026-01-01T00:00:01Z',
    });
    expect(coreB).not.toBeNull();
    expect(coreB!.nextState.devices.filter((device) => device.mqttTopic === 'gateway/shelly/data'))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'core-a-mqtt-shelly', coreId: 'core-a', wattage: 10 }),
        expect.objectContaining({ id: 'core-b-mqtt-shelly', coreId: 'core-b', wattage: 20 }),
      ]));
    expect(coreB!.nextState.microcontrollers.filter((mcu) => mcu.mqttTopic === 'gateway/shelly/data'))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'core-a-mcu-shelly', coreId: 'core-a' }),
        expect.objectContaining({ id: 'core-b-mcu-shelly', coreId: 'core-b' }),
      ]));
  });

  it('keeps only the 100 most recently seen MQTT topics', async () => {
    let state = makeBaseState();
    for (let index = 0; index < 105; index += 1) {
      const result = ingestMqttPacketIntoState(state, {
        topic: `sensors/topic-${index}`,
        payloadText: JSON.stringify({ value: index }),
        receivedAtIso: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}Z`,
      });
      expect(result).not.toBeNull();
      state = result!.nextState;
    }
    expect(state.mqttStatus.topicsSeen).toHaveLength(100);
    expect(state.mqttStatus.topicsSeen).not.toContain('sensors/topic-0');
    expect(state.mqttStatus.topicsSeen.at(-1)).toBe('sensors/topic-104');
  });

  it('returns null on invalid JSON, null, or array payloads', () => {
    const state = makeBaseState();
    expect(ingestMqttPacketIntoState(state, { topic: 'a/b', payloadText: '{bad', receivedAtIso: '2026-01-01T00:00:00Z' })).toBeNull();
    expect(ingestMqttPacketIntoState(state, { topic: 'a/b', payloadText: 'null', receivedAtIso: '2026-01-01T00:00:00Z' })).toBeNull();
    expect(ingestMqttPacketIntoState(state, { topic: 'a/b', payloadText: '[1,2]', receivedAtIso: '2026-01-01T00:00:00Z' })).toBeNull();
  });

  it('covers ShellyMapper full & partial updates, _trace traceparent, and energy append/update', () => {
    const tp = createTraceparent();
    const state0: AppState = {
      ...makeBaseState(),
      activeCoreId: '',
      rooms: [
        {
          id: 'r1',
          homeId: 'home-main',
          name: 'Main',
          floor: 'F1',
          targetTemp: 24,
          icon: 'sofa',
          mapX: 1,
          mapY: 1,
        },
      ],
      mqttStatus: undefined as unknown as AppState['mqttStatus'],
    };

    const r1 = ingestMqttPacketIntoState(state0, {
      topic: 'gw/shelly/data',
      receivedAtIso: '2026-01-01T10:00:00.000Z',
      payloadText: JSON.stringify({
        _trace: { traceparent: tp },
        Voltage_A: 229.5,
        Voltage_B: 230.2,
        Voltage_C: 228.1,
        Frequency_A: 50.01,
        Frequency_B: 50.0,
        Frequency_C: 49.99,
        Current_A: 1.5,
        Current_B: 2.0,
        Current_C: 0.5,
        total_aprt_power: 920.5,
        energy_kwh: 12.345,
        energy_returned_kwh: 1.2,
      }),
    })!;
    expect(r1.traceparent).toBe(tp);
    expect(r1.packetLog.summary).toContain('Voltage_A:229.5');
    expect(r1.nextState.energySeries).toHaveLength(1);
    expect(r1.nextState.devices.find((d) => d.id === 'core-primary-mqtt-shelly')?.wattage).toBe(920.5);

    const r2 = ingestMqttPacketIntoState(r1.nextState, {
      coreId: 'core-primary',
      topic: 'gw/shelly/data',
      receivedAtIso: '2026-01-01T10:00:02.000Z',
      payloadText: JSON.stringify({ _trace: 'not-obj' }),
    })!;
    expect(r2.packetLog.summary).toContain('230.2V · 12.345 kWh');
    expect(r2.nextState.energySeries).toHaveLength(1);

    const r3 = ingestMqttPacketIntoState(r2.nextState, {
      coreId: 'core-primary',
      topic: 'gw/shelly/data',
      receivedAtIso: '2026-01-01T10:05:00.000Z',
      payloadText: JSON.stringify({ total_act_power: 1500, total_current: 6.5 }),
    })!;
    expect(r3.nextState.energySeries).toHaveLength(2);
    expect(r3.nextState.devices.find((d) => d.id === 'core-primary-mqtt-shelly')?.metrics?.amp).toBe(6.5);

    // Non-matching prev metrics edge cases & blank gateway prefix & existing mcu missing pins
    const prevZeroState: AppState = {
      ...r3.nextState,
      energySeries: [
        { label: '09:50:00Z', kwh: 1, watt: 100, maxKwh: 120 },
        { label: '10:05:00Z', kwh: 12.345, watt: 1500, maxKwh: 120 },
      ],
      devices: r3.nextState.devices.map((d) =>
        d.id === 'core-primary-mqtt-shelly'
          ? { ...d, metrics: { Voltage_A: 0, volt: 0, watt: 1500 } }
          : d
      ),
      microcontrollers: r3.nextState.microcontrollers.map((m) =>
        m.id === 'core-primary-mcu-shelly' ? { ...m, pins: [] } : m
      ),
    };
    const r4 = ingestMqttPacketIntoState(prevZeroState, {
      topic: '/shelly/data',
      payloadText: JSON.stringify({}),
      receivedAtIso: '2026-01-01T10:05:01.000Z',
    })!;
    expect(r4.nextState.microcontrollers.find((m) => m.id === 'core-primary-mcu-shelly')?.ipAddress).toBe('mqtt');
    expect(r4.nextState.energySeries).toHaveLength(2);
  });

  it('covers PowerMeterMapper numbered, meter 2, non-numbered, and updates', () => {
    const base = makeBaseState();
    const r1 = ingestMqttPacketIntoState(base, {
      topic: 'gw/power-meter-2/data',
      receivedAtIso: '2026-01-01T10:00:00.000Z',
      payloadText: JSON.stringify({
        watt: 100,
        volt: 220,
        amp: 0.45,
        freq: 50,
        kwh: 2.5,
        VA: 110,
      }),
    })!;
    expect(r1.nextState.devices[0].name).toBe('Meter 2');
    expect(r1.nextState.microcontrollers[0].mapX).toBe(52);

    const r2 = ingestMqttPacketIntoState(r1.nextState, {
      topic: '/power-meter-custom/data',
      receivedAtIso: '2026-01-01T10:01:00.000Z',
      payloadText: JSON.stringify({}),
    })!;
    expect(r2.nextState.devices.find((d) => d.id === 'core-primary-mqtt-power-meter-custom')?.name).toBe(
      'power-meter-custom'
    );
    expect(r2.nextState.microcontrollers.find((m) => m.id === 'core-primary-mcu-power-meter-custom')?.mapX).toBe(
      41
    );

    const r3 = ingestMqttPacketIntoState(r2.nextState, {
      topic: 'gw/power-meter-2/data',
      receivedAtIso: '2026-01-01T10:02:00.000Z',
      payloadText: JSON.stringify({}),
    })!;
    expect(r3.nextState.devices.find((d) => d.id === 'core-primary-mqtt-power-meter-2')?.wattage).toBe(100);

    const r4 = ingestMqttPacketIntoState(base, {
      topic: '//power-meter-x/data',
      receivedAtIso: '',
      payloadText: JSON.stringify({}),
    })!;
    expect(r4.nextState.devices[0].id).toBe('core-primary-mqtt-power-meter');
  });

  it('covers PlcControlMapper coils, indicators, heartbeat fallback, and updates', () => {
    const base = makeBaseState();
    const r1 = ingestMqttPacketIntoState(base, {
      topic: 'gw/plc-control/data',
      payloadText: JSON.stringify({
        'P1 Coil': true,
        'P1 Indicator': true,
        'P2 Indicator': false,
        'P3 Coil': false,
      }),
      receivedAtIso: '2026-01-01T10:00:00.000Z',
    })!;
    expect(r1.packetLog.summary).toContain('P1:ON');
    expect(r1.packetLog.summary).toContain('P2:OFF');
    expect(r1.packetLog.summary).toContain('P3:OFF');

    const r2 = ingestMqttPacketIntoState(r1.nextState, {
      topic: '/plc-control/data',
      payloadText: JSON.stringify({}),
      receivedAtIso: '2026-01-01T10:01:00.000Z',
    })!;
    expect(r2.packetLog.summary).toBe('Heartbeat');
    expect(r2.nextState.devices.find((d) => d.id === 'core-primary-mqtt-plc-p1')?.isOn).toBe(true);
    expect(r2.nextState.microcontrollers[0].ipAddress).toBe('mqtt');
  });

  it('covers ZigbeeSensorMapper, GenericJsonMapper, and malformed device metrics fallbacks', () => {
    const base = makeBaseState();
    const z1 = ingestMqttPacketIntoState(base, {
      topic: 'gw/0xabcdef12/data',
      payloadText: JSON.stringify({
        temperature: 26.4,
        humidity: 60.2,
        co2: 520,
        pm25: 12,
        voc: 80,
        formaldehyd: 3,
        linkquality: 210,
        last_seen: '2026-01-01T11:00:00.000Z',
      }),
      receivedAtIso: '2026-01-01T11:00:00.000Z',
    })!;
    expect(z1.nextState.thermostat.currentTemp).toBe(26.4);
    expect(z1.nextState.devices[0].lastSeen).toBe('2026-01-01T11:00:00.000Z');

    const z2 = ingestMqttPacketIntoState(
      {
        ...z1.nextState,
        devices: z1.nextState.devices.map((d) => ({ ...d, metrics: { temperature: 0 } })),
      },
      {
        topic: 'gw/0xabcdef12/data',
        payloadText: JSON.stringify({}),
        receivedAtIso: '2026-01-01T11:01:00.000Z',
      }
    )!;
    expect(z2.nextState.devices[0].metrics?.temperature).toBe(0);

    const zZero = ingestMqttPacketIntoState(base, {
      topic: 'gw/0x00001111/data',
      payloadText: JSON.stringify({ temperature: 0 }),
      receivedAtIso: '2026-01-01T11:02:00.000Z',
    })!;
    expect(zZero.nextState.thermostat.currentTemp).toBe(0);

    // Pre-existing device without metrics hits `prev.metrics ?? {}` & preferredRoom missing fallback
    const withUndefinedMetrics: AppState = {
      ...base,
      devices: [
        {
          id: 'core-primary-mqtt-custom-room-node-data',
          name: 'Existing',
          roomId: 'deleted-room',
          category: 'sensors',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: true,
          online: true,
          wattage: 0,
          signalStrength: -50,
          lastSeen: '',
          metrics: undefined,
        },
        {
          id: 'core-primary-mqtt-shelly',
          name: 'Shelly 3EM',
          roomId: '',
          category: 'meters',
          protocol: 'mqtt',
          isOn: true,
          isFavorite: true,
          online: true,
          wattage: 0,
          signalStrength: -45,
          lastSeen: '',
          metrics: undefined,
        },
      ],
    };
    const sUndef = ingestMqttPacketIntoState(withUndefinedMetrics, {
      topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ Voltage_A: 230 }),
      receivedAtIso: '2026-01-01T11:03:00.000Z',
    })!;
    expect(sUndef.nextState.devices.find((d) => d.id === 'core-primary-mqtt-shelly')?.roomId).toBe('');

    const g1 = ingestMqttPacketIntoState(z2.nextState, {
      topic: 'custom/living/sensor/data',
      payloadText: JSON.stringify({
        _trace: { traceparent: 'invalid' },
        nested: { x: 1 },
        watt: 42,
        ok: true,
        label: 'hi',
      }),
      receivedAtIso: '2026-01-01T11:04:00.000Z',
    })!;
    expect(g1.packetLog.summary).toBe('watt: 42');
    expect(g1.nextState.devices.find((d) => d.id === 'core-primary-mqtt-custom-living-sensor-data')?.wattage).toBe(
      42
    );

    const g2 = ingestMqttPacketIntoState(base, {
      topic: 'rootonly',
      payloadText: JSON.stringify({ nested: { a: 1 } }),
      receivedAtIso: '2026-01-01T11:05:00.000Z',
    })!;
    expect(g2.packetLog.summary).toBe('Telemetry');
    expect(g2.nextState.devices[0].name).toBe('rootonly');
  });
});
