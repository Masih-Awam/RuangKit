import type { AppState, Device, Microcontroller } from '@ruangkit/contracts';
import { createMockAppState } from './mockAppState.ts';

export const IR_PROFILE = 'wifi_system_dp201_202_v1';

const temperatureSensor: Device = {
  id: 'dev-temp', name: 'Living Room Temperature', roomId: 'room-1',
  category: 'sensors', protocol: 'zigbee2mqtt', isOn: true, isFavorite: false, online: true,
  wattage: 1, signalStrength: -60, lastSeen: '2026-01-10T10:00:00Z',
  ieeeAddress: '0x00158d0001a2b3c4', coreId: 'core-1',
  capabilities: [
    { id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C', min: -10, max: 60 },
  ],
  metrics: { temperature: 29.5 },
};

const livingFan: Device = {
  id: 'dev-fan', name: 'Living Room Fan', roomId: 'room-1',
  category: 'switches', protocol: 'tuya_local', isOn: false, isFavorite: false, online: true,
  wattage: 0, signalStrength: -55, lastSeen: '2026-01-10T10:00:00Z',
  coreId: 'core-1', tuyaMode: 'local', tuyaSource: 'local', tuyaDeviceId: 'local-fan',
  tuyaCanonicalDeviceId: 'd_fan00000000000000000001', tuyaCanonicalCoreId: 'core-1',
  capabilities: [
    { id: 'power', access: 'read_write', valueType: 'boolean', deviceClass: 'switch' },
    { id: 'mode', access: 'read_write', valueType: 'enum', enum: ['cool', 'heat', 'fan'] },
  ],
};

const dualRelay: Device = {
  id: 'dev-dual', name: 'Dual Relay', roomId: 'room-2',
  category: 'switches', protocol: 'tuya_local', isOn: false, isFavorite: false, online: true,
  wattage: 0, signalStrength: -55, lastSeen: '2026-01-10T10:00:00Z',
  coreId: 'core-1', tuyaMode: 'local', tuyaSource: 'local', tuyaDeviceId: 'local-dual',
  tuyaCanonicalDeviceId: 'd_dual00000000000000000001', tuyaCanonicalCoreId: 'core-1',
  capabilities: [
    { id: 'power', endpoint: '1', access: 'read_write', valueType: 'boolean', displayName: 'Gang 1 Power', mapping: { property: 'switch_1' } },
    { id: 'power', endpoint: '2', access: 'read_write', valueType: 'boolean', displayName: 'Gang 2 Power', mapping: { property: 'switch_2' } },
    { id: 'brightness', endpoint: '0', access: 'read_write', valueType: 'integer', min: 10, max: 100, step: 10, unit: '%' },
    { id: 'temperature', endpoint: '0', access: 'read_only', valueType: 'number', unit: '°C' },
  ],
  metrics: { temperature: 27, switch_1: false, switch_2: true },
};

const irBlaster: Device = {
  id: 'dev-ir', name: 'Living IR Blaster', roomId: 'room-1',
  category: 'switches', protocol: 'tuya_local', isOn: false, isFavorite: false, online: true,
  wattage: 0, signalStrength: -50, lastSeen: '2026-01-10T10:00:00Z',
  coreId: 'core-1', tuyaMode: 'local', tuyaSource: 'local', tuyaDeviceId: 'local-ir',
  tuyaCanonicalDeviceId: 'd_ir000000000000000000001', tuyaCanonicalCoreId: 'core-1',
  tuyaIrCapable: true, tuyaIrProfile: IR_PROFILE,
};

const mcu: Microcontroller = {
  id: 'mcu-esp', name: 'ESP32 V1', boardModel: 'ESP32-S3', roomId: 'room-3',
  firmware: '1.0', ipAddress: '10.0.0.5', macAddress: 'aa:bb', authToken: 'tok', online: true,
  rssi: -45, uptime: '1h', freeHeapKb: 100, mqttTopic: 'esp/v1/data', commandTopic: 'esp/v1/set',
  coreId: 'core-1', mapX: 10, mapY: 10,
  pins: [
    { pin: 'V0', label: 'Water level', dataType: 'integer', direction: 'input', value: 42, unit: '%', lastUpdated: '2026-01-10T10:00:00Z' },
    { pin: 'V1', label: 'Temperature', dataType: 'float', direction: 'input', value: 24.5, unit: '°C', lastUpdated: '2026-01-10T10:00:00Z' },
    { pin: 'D1', label: 'Pump', dataType: 'boolean', direction: 'output', value: false, commandKey: 'pump', lastUpdated: '2026-01-10T10:00:00Z' },
  ],
};

export function createAutomationState(overrides: Partial<AppState> = {}): AppState {
  const base = createMockAppState();
  return {
    ...base,
    rooms: [
      { id: 'room-1', homeId: 'home-1', name: 'Living Room', floor: '1F', targetTemp: 23, icon: 'sofa', mapX: 20, mapY: 30 },
      { id: 'room-2', homeId: 'home-1', name: 'Bedroom', floor: '1F', targetTemp: 22, icon: 'bed', mapX: 60, mapY: 30 },
      { id: 'room-3', homeId: 'home-1', name: 'Utility', floor: '1F', targetTemp: 20, icon: 'cpu', mapX: 40, mapY: 70 },
    ],
    devices: [temperatureSensor, livingFan, dualRelay, irBlaster],
    microcontrollers: [mcu],
    scenes: [
      { id: 'scn-evening', name: 'Evening Lights', accent: 'amber', icon: 'moon',
        actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: true }] },
    ],
    automations: [
      {
        id: 'aut-cool', name: 'Cool the living room', enabled: true, icon: 'thermometer',
        trigger: { type: 'device', sourceId: 'dev-temp', sourceLabel: 'Living Room Temperature', property: 'temperature', operator: '>', threshold: 30 },
        action: { type: 'device', targetId: 'dev-fan', targetLabel: 'Living Room Fan', capabilityId: 'power', value: true },
        actions: [{ type: 'device', targetId: 'dev-fan', targetLabel: 'Living Room Fan', capabilityId: 'power', value: true }],
        lastRun: '2026-01-10T09:00:00Z',
      },
    ],
    ...overrides,
  };
}
