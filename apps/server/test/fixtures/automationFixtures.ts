import type { AppState, Device, Microcontroller, TuyaMappedCapability } from '@ruangkit/contracts';
import { DEFAULT_CLOUD_MQTT_STATUS, DEFAULT_CORE_STATUS, DEFAULT_MQTT_STATUS, DEFAULT_TUYA_STATUS } from '../../src/domain/workspaceFactory.ts';

export const IR_PROFILE = 'wifi_system_dp201_202_v1';

export function baseAutomationState(devices: Device[] = [], microcontrollers: Microcontroller[] = []): AppState {
  return {
    activeHomeId: 'home-1',
    homes: [{ id: 'home-1', name: 'Home', address: 'Nowhere' }],
    rooms: [
      { id: 'room-living', homeId: 'home-1', name: 'Living Room', floor: 'F1', targetTemp: 24, icon: 'sofa', mapX: 10, mapY: 10 },
      { id: 'room-bed', homeId: 'home-1', name: 'Bedroom', floor: 'F1', targetTemp: 22, icon: 'bed', mapX: 20, mapY: 10 },
      { id: 'room-utility', homeId: 'home-1', name: 'Utility', floor: 'F1', targetTemp: 20, icon: 'cpu', mapX: 30, mapY: 10 },
    ],
    devices,
    deviceGroups: [],
    microcontrollers,
    widgets: [],
    scenes: [],
    automations: [],
    zigbee: { connected: true, brokerUrl: 'mqtts://b', baseTopic: 'zigbee2mqtt', coordinator: 'Core A', channel: 11, permitJoinSeconds: 0 },
    cloudMqtt: { ...DEFAULT_CLOUD_MQTT_STATUS },
    mqttStatus: { ...DEFAULT_MQTT_STATUS },
    mqttEvents: [],
    tuyaStatus: { ...DEFAULT_TUYA_STATUS },
    activeCoreId: 'core-a',
    cores: [],
    coreStatus: { ...DEFAULT_CORE_STATUS },
    coreLogs: [],
    securityMode: 'Disarmed',
    thermostat: { isOn: false, targetTemp: 22, currentTemp: 22, mode: 'Eco', mcuId: '', virtualPin: '' },
    energySeries: [],
    energyBreakdown: [],
    activityLogs: [],
    members: [],
    notifications: [],
    profile: { name: 'Owner', plan: 'Home', email: 'owner@ruangkit.io', mqttBrokerHost: '', twoFactorEnabled: false },
  };
}

const dualGangCaps: TuyaMappedCapability[] = [
  { id: 'power', endpoint: '1', kind: 'property', access: 'read_write', valueType: 'boolean', displayName: 'Gang 1 Power', mapping: { property: 'switch_1' } },
  { id: 'power', endpoint: '2', kind: 'property', access: 'read_write', valueType: 'boolean', displayName: 'Gang 2 Power', mapping: { property: 'switch_2' } },
  { id: 'brightness', endpoint: '1', kind: 'property', access: 'read_write', valueType: 'integer', min: 10, max: 100, step: 10, unit: '%' },
  { id: 'mode', endpoint: '1', kind: 'property', access: 'read_write', valueType: 'enum', enum: ['cool', 'heat', 'fan'] },
  { id: 'temperature', endpoint: '1', kind: 'property', access: 'read_only', valueType: 'number', unit: '°C' },
  { id: 'ir_irc_deadbeef', kind: 'action', access: 'write_only', valueType: 'string', enum: ['press'], mapping: { irCodeId: 'irc_deadbeef' } },
];

export function dualGangTuyaDevice(): Device {
  return {
    id: 'dev-dual', name: 'Dual Relay', roomId: 'room-living', category: 'switches',
    protocol: 'tuya_local', isOn: false, isFavorite: false, online: true, lastSeen: '2026-01-01T00:00:00Z',
    coreId: 'core-a', coreManaged: true, tuyaMode: 'local', tuyaDeviceId: 'local-dual',
    tuyaCanonicalDeviceId: 'd_dual00000000000000000001', tuyaCanonicalCoreId: 'core-a',
    tuyaCapabilities: dualGangCaps, capabilities: dualGangCaps,
    metrics: { temperature: 29.5, switch_1: false, switch_2: true },
  };
}

export function dualGangZigbeeDevice(): Device {
  return {
    id: 'dev-zb-dual', name: 'Zigbee Dual', roomId: 'room-living', category: 'lighting',
    protocol: 'zigbee2mqtt', isOn: false, isFavorite: false, online: true, lastSeen: '2026-01-01T00:00:00Z',
    coreId: 'core-a', coreManaged: true, ieeeAddress: '0x0011223344556677',
    commandTopic: 'zigbee2mqtt/Zigbee Dual/set',
    capabilities: [
      { id: 'power', endpoint: 'l1', access: 'read_write', valueType: 'boolean', mapping: { property: 'state_l1', onValue: 'ON', offValue: 'OFF' } },
      { id: 'power', endpoint: 'l2', access: 'read_write', valueType: 'boolean', mapping: { property: 'state_l2', onValue: 'ON', offValue: 'OFF' } },
      {
        id: 'brightness', endpoint: 'l1', access: 'read_write', valueType: 'number',
        min: 0, max: 100, step: 1, unit: '%',
        mapping: { property: 'brightness_l1', conversion: 'percent', deviceMin: 0, deviceMax: 254 },
      },
      { id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C' },
    ],
    metrics: { temperature: 31 },
  };
}

export function irBlasterDevice(): Device {
  return {
    id: 'dev-ir', name: 'Living IR Blaster', roomId: 'room-living', category: 'switches',
    protocol: 'tuya_local', isOn: false, isFavorite: false, online: true, lastSeen: '2026-01-01T00:00:00Z',
    coreId: 'core-a', coreManaged: true, tuyaMode: 'local', tuyaSource: 'local',
    tuyaDeviceId: 'local-ir', tuyaCanonicalDeviceId: 'd_ir000000000000000000001',
    tuyaCanonicalCoreId: 'core-a', tuyaIrCapable: true, tuyaIrProfile: IR_PROFILE,
  };
}

export function mcuWithPins(): Microcontroller {
  return {
    id: 'mcu-esp', name: 'ESP32 V1', boardModel: 'ESP32-S3', roomId: 'room-utility',
    firmware: '1.0', ipAddress: '10.0.0.5', macAddress: 'aa:bb', authToken: 'tok', online: true,
    rssi: -45, uptime: '1h', freeHeapKb: 100, mqttTopic: 'esp/v1/data', commandTopic: 'esp/v1/set',
    coreId: 'core-a', mapX: 1, mapY: 1,
    pins: [
      { pin: 'V0', label: 'Water level', dataType: 'integer', direction: 'input', value: 42, unit: '%', lastUpdated: '2026-01-01T00:00:00Z' },
      { pin: 'V1', label: 'Temperature', dataType: 'float', direction: 'input', value: 24.5, unit: '°C', lastUpdated: '2026-01-01T00:00:00Z' },
      { pin: 'D1', label: 'Pump', dataType: 'boolean', direction: 'output', value: false, commandKey: 'pump', lastUpdated: '2026-01-01T00:00:00Z' },
    ],
  };
}

export function fullAutomationState(): AppState {
  return baseAutomationState(
    [dualGangTuyaDevice(), dualGangZigbeeDevice(), irBlasterDevice()],
    [mcuWithPins()]
  );
}
