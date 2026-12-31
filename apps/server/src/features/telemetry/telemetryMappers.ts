import {
  createTraceparent,
  deviceRemovalKey,
  isValidTraceparent,
  nowIso,
} from '@ruangkit/contracts';
import type {
  AppState,
  Device,
  EnergyBreakdownItem,
  Microcontroller,
  MqttPacketLog,
  VirtualPin,
} from '@ruangkit/contracts';
import type { IncomingMqttPacket } from '../../domain/ports.ts';

export interface TelemetryPatchResult {
  nextState: AppState;
  packetLog: MqttPacketLog;
  traceparent: string;
}

interface TelemetryMapperStrategy {
  matches(topic: string, payload: Record<string, unknown>): boolean;
  apply(
    state: AppState,
    topic: string,
    payload: Record<string, unknown>,
    traceparent: string,
    timestamp: string,
    coreId: string
  ): { nextState: AppState; deviceId: string; summary: string; metrics: Record<string, number | boolean | string> };
}

function extractTraceparentFromPayload(payload: Record<string, unknown>): string {
  const trace = payload._trace;
  if (trace && typeof trace === 'object' && !Array.isArray(trace)) {
    const tp = (trace as Record<string, unknown>).traceparent;
    if (isValidTraceparent(tp)) return tp;
  }
  return createTraceparent();
}

function upsertDevice(devices: Device[], incoming: Device): Device[] {
  const idx = devices.findIndex((d) => d.id === incoming.id);
  if (idx === -1) return [...devices, incoming];
  const prev = devices[idx];
  const next = [...devices];
  next[idx] = {
    ...prev,
    ...incoming,
    id: prev.id,
    name: prev.name || incoming.name,
    category: prev.category,
    isFavorite: prev.isFavorite,
    roomId: prev.roomId || incoming.roomId,
    configuredWattage: prev.configuredWattage ?? incoming.configuredWattage,
    commandTopic: prev.commandTopic || incoming.commandTopic,
    commandKey: prev.commandKey ?? incoming.commandKey,
    commandMapping: prev.commandMapping ?? incoming.commandMapping,
    capabilities: prev.capabilities ?? incoming.capabilities,
    tuyaCapabilities: prev.tuyaCapabilities ?? incoming.tuyaCapabilities,
    metrics: { ...(prev.metrics ?? {}), ...incoming.metrics },
  };
  return next;
}

function upsertMcu(mcus: Microcontroller[], incoming: Microcontroller): Microcontroller[] {
  const idx = mcus.findIndex((m) => m.id === incoming.id);
  if (idx === -1) return [...mcus, incoming];
  const prev = mcus[idx];
  const pinMap = new Map<string, VirtualPin>();
  for (const p of prev.pins) pinMap.set(p.pin, p);
  for (const p of incoming.pins) {
    const existing = pinMap.get(p.pin);
    pinMap.set(p.pin, existing ? { ...existing, ...p } : p);
  }
  const next = [...mcus];
  next[idx] = {
    ...prev,
    ...incoming,
    roomId: prev.roomId || incoming.roomId,
    pins: Array.from(pinMap.values()),
  };
  return next;
}

function num(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function round(val: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function resolveRoomId(state: AppState, preferredId?: string): string {
  if (preferredId && state.rooms.some((r) => r.id === preferredId)) {
    return preferredId;
  }
  return state.rooms[0]?.id ?? '';
}

function updateEnergyFromState(state: AppState, timestamp: string): AppState {
  const meters = state.devices.filter((d) => d.category === 'meters');
  const totalWatt = round(
    meters.reduce((sum, d) => sum + (d.wattage || 0), 0),
    1
  );
  const totalKwh = round(
    meters.reduce((sum, d) => sum + (Number(d.metrics?.kwh) || 0), 0),
    3
  );

  const label = timestamp.slice(11, 19) + 'Z';
  const prevSeries = state.energySeries;
  const lastPoint = prevSeries[prevSeries.length - 1];
  const shouldAppend =
    !lastPoint || lastPoint.label.slice(0, 7) !== label.slice(0, 7) || Math.abs(lastPoint.watt - totalWatt) >= 1;

  const maxKwh = Math.max(120, Math.ceil(totalKwh * 1.2));
  const nextSeries = shouldAppend
    ? [...prevSeries.slice(-11), { label, kwh: totalKwh, watt: totalWatt, maxKwh }]
    : prevSeries.map((pt, i) =>
        i === prevSeries.length - 1 ? { ...pt, kwh: totalKwh, watt: totalWatt, maxKwh } : pt
      );

  const palette = ['#4B76F2', '#F6D54A', '#22C55E', '#F98B2B', '#8B5CF6'];
  const breakdown: EnergyBreakdownItem[] = meters.map((m, idx) => ({
    id: m.id,
    name: m.name,
    color: palette[idx % palette.length],
    kwhTotal: round(Number(m.metrics?.kwh) || 0, 3),
    wattNow: round(m.wattage || 0, 1),
  }));

  return {
    ...state,
    energySeries: nextSeries,
    energyBreakdown: breakdown,
  };
}

/** Strategy 1: Shelly 3EM (gateway-01/shelly/data) */
const ShellyMapper: TelemetryMapperStrategy = {
  matches: (topic) => /\/shelly\/data$/i.test(topic),
  apply: (state, topic, payload, traceparent, timestamp, coreId) => {
    const prevDev = state.devices.find((d) => d.id === `${coreId}-mqtt-shelly`);
    const prev = prevDev?.metrics ?? {};

    const vA = num(payload.Voltage_A) ?? (Number(prev.Voltage_A) || 0);
    const vB = num(payload.Voltage_B) ?? (Number(prev.Voltage_B) || 0);
    const vC = num(payload.Voltage_C) ?? (Number(prev.Voltage_C) || 0);
    const fA = num(payload.Frequency_A) ?? (Number(prev.Frequency_A) || 0);
    const fB = num(payload.Frequency_B) ?? (Number(prev.Frequency_B) || 0);
    const fC = num(payload.Frequency_C) ?? (Number(prev.Frequency_C) || 0);
    const cA = num(payload.Current_A) ?? (Number(prev.Current_A) || 0);
    const cB = num(payload.Current_B) ?? (Number(prev.Current_B) || 0);
    const cC = num(payload.Current_C) ?? (Number(prev.Current_C) || 0);

    const watt = round(
      num(payload.total_act_power) ?? num(payload.total_aprt_power) ?? (Number(prev.watt) || 0),
      1
    );
    const volt = round(Math.max(vA, vB, vC) || (Number(prev.volt) || 0), 1);
    const amp = round(num(payload.total_current) ?? (Number(prev.amp) || round(cA + cB + cC, 3)), 3);
    const freq = round(Math.max(fA, fB, fC) || (Number(prev.freq) || 0), 2);
    const kwh = round(num(payload.energy_kwh) ?? (Number(prev.kwh) || 0), 3);
    const returnedKwh = round(num(payload.energy_returned_kwh) ?? (Number(prev.returned_kwh) || 0), 3);

    const mergedMetrics: Record<string, number | boolean | string> = {
      ...prev,
      Voltage_A: vA,
      Voltage_B: vB,
      Voltage_C: vC,
      Frequency_A: fA,
      Frequency_B: fB,
      Frequency_C: fC,
      Current_A: cA,
      Current_B: cB,
      Current_C: cC,
      watt,
      volt,
      amp,
      freq,
      kwh,
      returned_kwh: returnedKwh,
    };

    const targetRoomId = resolveRoomId(state, prevDev?.roomId);
    const dev: Device = {
      id: `${coreId}-mqtt-shelly`,
      name: 'Shelly 3EM',
      roomId: targetRoomId,
      category: 'meters',
      protocol: 'mqtt',
      isOn: true,
      isFavorite: true,
      online: true,
      wattage: watt,
      level: volt,
      unit: 'V',
      mcuId: `${coreId}-mcu-shelly`,
      signalStrength: undefined,
      lastSeen: timestamp,
      mqttTopic: topic,
      traceparent,
      metrics: mergedMetrics,
    };

    const mcu: Microcontroller = {
      id: `${coreId}-mcu-shelly`,
      name: 'Shelly 3EM',
      boardModel: 'Gateway MQTT',
      roomId: targetRoomId,
      firmware: 'MQTT 5.0',
      ipAddress: topic.split('/')[0] || 'mqtt',
      macAddress: 'SHELLY-3EM',
      authToken: 'mqtt-tls',
      online: true,
      rssi: -45,
      uptime: 'Live',
      freeHeapKb: 128,
      mqttTopic: topic,
      mapX: 47,
      mapY: 22,
      pins: [
        { pin: 'W', label: 'Power', dataType: 'float', direction: 'input', value: watt, unit: 'W', lastUpdated: timestamp },
        { pin: 'V', label: 'Voltage', dataType: 'float', direction: 'input', value: volt, unit: 'V', lastUpdated: timestamp },
        { pin: 'A', label: 'Current', dataType: 'float', direction: 'input', value: amp, unit: 'A', lastUpdated: timestamp },
        { pin: 'Hz', label: 'Frequency', dataType: 'float', direction: 'input', value: freq, unit: 'Hz', lastUpdated: timestamp },
        { pin: 'kWh', label: 'Energy', dataType: 'float', direction: 'input', value: kwh, unit: 'kWh', lastUpdated: timestamp },
      ],
    };

    const nextState = updateEnergyFromState(
      {
        ...state,
        devices: upsertDevice(state.devices, dev),
        microcontrollers: upsertMcu(state.microcontrollers, mcu),
      },
      timestamp
    );

    const changedPairs = Object.entries(payload)
      .filter(([k]) => k !== '_trace')
      .slice(0, 2)
      .map(([k, v]) => `${k}:${v}`);

    return {
      nextState,
      deviceId: dev.id,
      summary: changedPairs.join(' · ') || `${volt}V · ${kwh} kWh`,
      metrics: mergedMetrics,
    };
  },
};

/** Strategy 2: Power Meters (gateway-01/power-meter-+/data) */
const PowerMeterMapper: TelemetryMapperStrategy = {
  matches: (topic) => /\/power-meter-[^/]+\/data$/i.test(topic),
  apply: (state, topic, payload, traceparent, timestamp, coreId) => {
    const slug = topic.split('/')[1] || 'power-meter';
    const numMatch = slug.match(/(\d+)$/);
    const label = numMatch ? `Meter ${numMatch[1]}` : slug;
    const id = `${coreId}-mqtt-${slug}`;
    const mcuId = `${coreId}-mcu-${slug}`;

    const prevDev = state.devices.find((d) => d.id === id);
    const watt = round(num(payload.watt) ?? (Number(prevDev?.metrics?.watt) || 0), 1);
    const volt = round(num(payload.volt) ?? (Number(prevDev?.metrics?.volt) || 0), 1);
    const amp = round(num(payload.amp) ?? (Number(prevDev?.metrics?.amp) || 0), 2);
    const freq = round(num(payload.freq) ?? (Number(prevDev?.metrics?.freq) || 0), 2);
    const kwh = round(num(payload.kwh) ?? (Number(prevDev?.metrics?.kwh) || 0), 3);
    const va = round(num(payload.VA) ?? (Number(prevDev?.metrics?.VA) || 0), 1);

    const mergedMetrics: Record<string, number | boolean | string> = {
      ...(prevDev?.metrics ?? {}),
      watt,
      volt,
      amp,
      freq,
      kwh,
      VA: va,
    };

    const targetRoomId = resolveRoomId(state, prevDev?.roomId);
    const dev: Device = {
      id,
      name: label,
      roomId: targetRoomId,
      category: 'meters',
      protocol: 'mqtt',
      isOn: true,
      isFavorite: true,
      online: true,
      wattage: watt,
      level: volt,
      unit: 'V',
      mcuId,
      signalStrength: undefined,
      lastSeen: timestamp,
      mqttTopic: topic,
      traceparent,
      metrics: mergedMetrics,
    };

    const isMeter2 = slug.endsWith('2');
    const mcu: Microcontroller = {
      id: mcuId,
      name: label,
      boardModel: 'Gateway MQTT',
      roomId: targetRoomId,
      firmware: 'MQTT 5.0',
      ipAddress: topic.split('/')[0] || 'mqtt',
      macAddress: slug.toUpperCase(),
      authToken: 'mqtt-tls',
      online: true,
      rssi: -48,
      uptime: 'Live',
      freeHeapKb: 96,
      mqttTopic: topic,
      mapX: isMeter2 ? 52 : 41,
      mapY: isMeter2 ? 43 : 44,
      pins: [
        { pin: 'W', label: 'Power', dataType: 'float', direction: 'input', value: watt, unit: 'W', lastUpdated: timestamp },
        { pin: 'V', label: 'Voltage', dataType: 'float', direction: 'input', value: volt, unit: 'V', lastUpdated: timestamp },
        { pin: 'A', label: 'Current', dataType: 'float', direction: 'input', value: amp, unit: 'A', lastUpdated: timestamp },
        { pin: 'kWh', label: 'Energy', dataType: 'float', direction: 'input', value: kwh, unit: 'kWh', lastUpdated: timestamp },
      ],
    };

    const nextState = updateEnergyFromState(
      {
        ...state,
        devices: upsertDevice(state.devices, dev),
        microcontrollers: upsertMcu(state.microcontrollers, mcu),
      },
      timestamp
    );

    return {
      nextState,
      deviceId: id,
      summary: `${volt}V · ${watt}W`,
      metrics: mergedMetrics,
    };
  },
};

/** Strategy 3: PLC Control Coils & Indicators (gateway-01/plc-control/data) */
const PlcControlMapper: TelemetryMapperStrategy = {
  matches: (topic) => /\/plc-control\/data$/i.test(topic),
  apply: (state, topic, payload, traceparent, timestamp, coreId) => {
    const commandTopic = topic.replace(/\/data$/i, '/set');
    const channels = [1, 2, 3];
    let devices = [...state.devices];

    const pins: VirtualPin[] = [];
    const summaryParts: string[] = [];
    const mergedMetrics: Record<string, number | boolean | string> = {};

    for (const ch of channels) {
      const coilKey = `P${ch} Coil`;
      const indKey = `P${ch} Indicator`;
      const devId = `${coreId}-mqtt-plc-p${ch}`;
      const existing = devices.find((d) => d.id === devId);

      const coilVal =
        typeof payload[coilKey] === 'boolean'
          ? (payload[coilKey] as boolean)
          : existing?.isOn ?? false;
      const indVal =
        typeof payload[indKey] === 'boolean'
          ? (payload[indKey] as boolean)
          : Boolean(existing?.metrics?.indicator ?? coilVal);

      mergedMetrics[coilKey] = coilVal;
      mergedMetrics[indKey] = indVal;
      if (typeof payload[coilKey] === 'boolean' || typeof payload[indKey] === 'boolean') {
        summaryParts.push(`P${ch}:${coilVal || indVal ? 'ON' : 'OFF'}`);
      }

      const targetRoomId = resolveRoomId(state, existing?.roomId);
      devices = upsertDevice(devices, {
        id: devId,
        name: `PLC P${ch}`,
        roomId: targetRoomId,
        category: 'switches',
        protocol: 'mqtt',
        isOn: coilVal,
        isFavorite: ch <= 2,
        online: true,
        wattage: typeof payload.watt === 'number' ? payload.watt : existing?.wattage,
        mcuId: `${coreId}-mcu-plc-control`,
        virtualPin: `P${ch}`,
        signalStrength: undefined,
        lastSeen: timestamp,
        mqttTopic: topic,
        commandTopic,
        commandKey: coilKey,
        traceparent,
        metrics: { coil: coilVal, indicator: indVal },
      });

      pins.push({
        pin: `P${ch}`,
        label: `Coil P${ch}`,
        dataType: 'boolean',
        direction: 'bidirectional',
        value: coilVal,
        lastUpdated: timestamp,
        commandTopic,
        commandKey: coilKey,
      });
      pins.push({
        pin: `IND${ch}`,
        label: `Indicator P${ch}`,
        dataType: 'boolean',
        direction: 'input',
        value: indVal,
        lastUpdated: timestamp,
      });
    }

    const mcu: Microcontroller = {
      id: `${coreId}-mcu-plc-control`,
      name: 'PLC Control',
      boardModel: 'PLC Node',
      roomId: resolveRoomId(state),
      firmware: 'MQTT 5.0',
      ipAddress: topic.split('/')[0] || 'mqtt',
      macAddress: 'PLC-01',
      authToken: 'mqtt-tls',
      online: true,
      rssi: -42,
      uptime: 'Live',
      freeHeapKb: 64,
      mqttTopic: topic,
      commandTopic,
      mapX: 20,
      mapY: 75,
      pins,
    };

    return {
      nextState: {
        ...state,
        devices,
        microcontrollers: upsertMcu(state.microcontrollers, mcu),
      },
      deviceId: `${coreId}-mcu-plc-control`,
      summary: summaryParts.join(' · ') || 'Heartbeat',
      metrics: mergedMetrics,
    };
  },
};

/** Strategy 4: Zigbee2MQTT Sensor (gateway-01/0x.../data) */
const ZigbeeSensorMapper: TelemetryMapperStrategy = {
  matches: (topic) => /\/0x[0-9a-f]+\/data$/i.test(topic),
  apply: (state, topic, payload, traceparent, timestamp, coreId) => {
    const ieee = topic.split('/').find((seg) => /^0x[0-9a-f]+$/i.test(seg))!;
    const shortId = ieee.slice(-4).toUpperCase();
    const id = `${coreId}-mqtt-zigbee-${ieee.toLowerCase()}`;
    const mcuId = `${coreId}-mcu-zigbee-${ieee.toLowerCase()}`;

    const prev = state.devices.find((d) => d.id === id);
    const temp = round(num(payload.temperature) ?? (Number(prev?.metrics?.temperature) || 0), 1);
    const humidity = round(num(payload.humidity) ?? (Number(prev?.metrics?.humidity) || 0), 1);
    const co2 = Math.round(num(payload.co2) ?? (Number(prev?.metrics?.co2) || 0));
    const pm25 = Math.round(num(payload.pm25) ?? (Number(prev?.metrics?.pm25) || 0));
    const voc = Math.round(num(payload.voc) ?? (Number(prev?.metrics?.voc) || 0));
    const formaldehyd = Math.round(num(payload.formaldehyd) ?? (Number(prev?.metrics?.formaldehyd) || 0));
    const lqi = Math.round(num(payload.linkquality) ?? prev?.signalStrength ?? 192);
    const lastSeen = typeof payload.last_seen === 'string' ? payload.last_seen : timestamp;

    const metrics: Record<string, number | boolean | string> = {
      temperature: temp,
      humidity,
      co2,
      pm25,
      voc,
      formaldehyd,
      linkquality: lqi,
    };

    const targetRoomId = resolveRoomId(state, prev?.roomId);
    const dev: Device = {
      id,
      name: `Air Sensor ${shortId}`,
      roomId: targetRoomId,
      category: 'sensors',
      protocol: 'zigbee2mqtt',
      isOn: true,
      isFavorite: true,
      online: true,
      wattage: undefined,
      level: temp,
      unit: '°C',
      mcuId,
      signalStrength: lqi,
      lastSeen,
      ieeeAddress: ieee,
      mqttTopic: topic,
      traceparent,
      metrics,
    };

    const mcu: Microcontroller = {
      id: mcuId,
      name: `Zigbee ${shortId}`,
      boardModel: 'Zigbee2MQTT',
      roomId: targetRoomId,
      firmware: 'Zigbee 3.0',
      ipAddress: ieee,
      macAddress: ieee,
      authToken: 'z2m-bridge',
      online: true,
      rssi: lqi,
      uptime: 'Live',
      freeHeapKb: 64,
      mqttTopic: topic,
      mapX: 14,
      mapY: 42,
      pins: [
        { pin: 'TEMP', label: 'Temp', dataType: 'float', direction: 'input', value: temp, unit: '°C', lastUpdated: lastSeen },
        { pin: 'HUM', label: 'Humidity', dataType: 'float', direction: 'input', value: humidity, unit: '%', lastUpdated: lastSeen },
        { pin: 'CO2', label: 'CO₂', dataType: 'integer', direction: 'input', value: co2, unit: 'ppm', lastUpdated: lastSeen },
        { pin: 'PM25', label: 'PM2.5', dataType: 'integer', direction: 'input', value: pm25, unit: 'µg/m³', lastUpdated: lastSeen },
        { pin: 'VOC', label: 'VOC', dataType: 'integer', direction: 'input', value: voc, unit: 'ppb', lastUpdated: lastSeen },
      ],
    };

    return {
      nextState: {
        ...state,
        devices: upsertDevice(state.devices, dev),
        microcontrollers: upsertMcu(state.microcontrollers, mcu),
        thermostat: {
          ...state.thermostat,
          currentTemp: temp || state.thermostat.currentTemp,
        },
      },
      deviceId: id,
      summary: `${temp}°C · ${humidity}% · CO₂ ${co2}`,
      metrics,
    };
  },
};

/** Strategy 5: Generic MQTT JSON fallback (OCP extensible) */
const GenericJsonMapper: TelemetryMapperStrategy = {
  matches: () => true,
  apply: (state, topic, payload, traceparent, timestamp, coreId) => {
    const cleanSlug = topic.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
    const id = `${coreId}-mqtt-${cleanSlug}`;
    const shortName = topic.split('/').filter(Boolean).slice(-2, -1)[0] || topic;

    const cleanMetrics: Record<string, number | boolean | string> = {};
    let firstSummary = 'Telemetry';
    for (const [k, v] of Object.entries(payload)) {
      if (k === '_trace') continue;
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
        cleanMetrics[k] = v;
        if (firstSummary === 'Telemetry') {
          firstSummary = `${k}: ${String(v)}`;
        }
      }
    }

    const dev: Device = {
      id,
      name: shortName,
      roomId: resolveRoomId(state),
      category: 'sensors',
      protocol: 'mqtt',
      isOn: true,
      isFavorite: false,
      online: true,
      wattage: typeof cleanMetrics.watt === 'number' ? cleanMetrics.watt : undefined,
      signalStrength: undefined,
      lastSeen: timestamp,
      mqttTopic: topic,
      traceparent,
      metrics: cleanMetrics,
    };

    return {
      nextState: {
        ...state,
        devices: upsertDevice(state.devices, dev),
      },
      deviceId: id,
      summary: firstSummary,
      metrics: cleanMetrics,
    };
  },
};

const MAPPERS: TelemetryMapperStrategy[] = [
  ShellyMapper,
  PowerMeterMapper,
  PlcControlMapper,
  ZigbeeSensorMapper,
  GenericJsonMapper,
];

export function ingestMqttPacketIntoState(
  state: AppState,
  packet: IncomingMqttPacket
): TelemetryPatchResult | null {
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(packet.payloadText);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    parsed = raw as Record<string, unknown>;
  } catch {
    return null;
  }

  const coreId = packet.coreId || state.activeCoreId || 'core-primary';
  const removedKeys = new Set(state.removedDeviceKeys || []);
  if (removedKeys.has(deviceRemovalKey({ coreId, protocol: 'mqtt', mqttTopic: packet.topic }))) {
    return null;
  }
  const ieee = packet.topic.split('/').find((seg) => /^0x[0-9a-f]+$/i.test(seg));
  if (ieee && removedKeys.has(deviceRemovalKey({ coreId, protocol: 'zigbee2mqtt', ieeeAddress: ieee.toLowerCase() }))) {
    return null;
  }
  const traceparent = extractTraceparentFromPayload(parsed);
  const timestamp = packet.receivedAtIso || nowIso();
  const mapper = MAPPERS.find((m) => m.matches(packet.topic, parsed))!;
  const { nextState: mappedState, deviceId, summary, metrics } = mapper.apply(
    state,
    packet.topic,
    parsed,
    traceparent,
    timestamp,
    coreId
  );

  const visibleDevices = mappedState.devices.filter((d) => !removedKeys.has(deviceRemovalKey(d)));
  if (!visibleDevices.some((d) => d.id === deviceId || d.mqttTopic === packet.topic)) {
    return null;
  }
  const knownDeviceIds = new Set(state.devices.map((d) => d.id));
  const knownMcuIds = new Set(state.microcontrollers.map((m) => m.id));
  const taggedDevices = visibleDevices.map((d) =>
    (d.id === deviceId || d.mqttTopic === packet.topic) && (!d.coreId || d.coreId === coreId)
      ? {
          ...d,
          id: knownDeviceIds.has(d.id) || d.id.startsWith(`${coreId}-`) ? d.id : `${coreId}-${d.id}`,
          coreId, coreManaged: true,
        }
      : d
  );
  const taggedMcus = mappedState.microcontrollers.map((m) =>
    m.mqttTopic === packet.topic && (!m.coreId || m.coreId === coreId)
      ? { ...m, id: knownMcuIds.has(m.id) || m.id.startsWith(`${coreId}-`) ? m.id : `${coreId}-${m.id}`, coreId }
      : m
  );

  const packetLog: MqttPacketLog = {
    id: `pkt-${crypto.randomUUID()}`,
    coreId,
    topic: packet.topic,
    deviceId,
    summary,
    metrics,
    traceparent,
    timestamp,
  };

  const prevTopics = Array.isArray(mappedState.mqttStatus?.topicsSeen)
    ? mappedState.mqttStatus.topicsSeen
    : [];
  const topicsSeen = Array.from(new Set([...prevTopics, packet.topic])).slice(-100);

  return {
    nextState: {
      ...mappedState,
      devices: taggedDevices,
      microcontrollers: taggedMcus,
      mqttStatus: {
        ...mappedState.mqttStatus,
        topicsSeen,
        messageCount: (mappedState.mqttStatus?.messageCount ?? 0) + 1,
        lastMessageIso: timestamp,
      },
      mqttEvents: [packetLog, ...mappedState.mqttEvents].slice(0, 40),
    },
    packetLog,
    traceparent,
  };
}
