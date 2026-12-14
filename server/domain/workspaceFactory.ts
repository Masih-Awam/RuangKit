import { nowIso } from '../../src/domain/standards.ts';
import type {
  AppState,
  CloudMqttBrokerState,
  CoreConnectionState,
  CoreNode,
  MqttConnectionState,
  TuyaConnectionState,
} from '../../src/types/iot.ts';

export const DEFAULT_CLOUD_MQTT_STATUS: CloudMqttBrokerState = {
  status: 'unconfigured',
  brokerUrl: '',
  usernameSet: false,
  clientGroup: 'ruangkit-cloud',
  useSharedSub: true,
  connectedCoreKeys: [],
  messageCount: 0,
};

export const DEFAULT_MQTT_STATUS: MqttConnectionState = {
  status: 'needs_credentials',
  brokerUrl: '',
  usernameSet: false,
  protocolVersion: 5,
  messageCount: 0,
  topicsSeen: [],
};

export const DEFAULT_TUYA_STATUS: TuyaConnectionState = {
  cloudStatus: 'needs_credentials',
  region: 'sg',
  pulsarStatus: 'disconnected',
  clientIdSet: false,
  localDevicesOnline: 0,
  discoveredLan: [],
};

export const DEFAULT_CORE_STATUS: CoreConnectionState = {
  status: 'unconfigured',
  urlSet: false,
  tokenSet: false,
  tuyaLocalOnline: 0,
  zigbeeOnline: false,
};

export function createInitialAppState(
  owner: { name: string; email: string },
  cores: CoreNode[] = [],
  activeCoreId?: string
): AppState {
  const primaryCore =
    cores.find((c) => c.id === activeCoreId) ??
    cores[0];

  const resolvedActiveCoreId = primaryCore?.id ?? activeCoreId ?? '';
  const resolvedMqtt = primaryCore?.mqttStatus ?? DEFAULT_MQTT_STATUS;
  const resolvedTuya = primaryCore?.tuyaStatus ?? DEFAULT_TUYA_STATUS;
  const resolvedCoreStatus: CoreConnectionState = primaryCore
    ? {
        status: primaryCore.status,
        transportMode: primaryCore.transportMode,
        coreKey: primaryCore.coreKey,
        urlSet: primaryCore.urlSet,
        urlDisplay: primaryCore.urlDisplay,
        tokenSet: primaryCore.tokenSet,
        version: primaryCore.version,
        uptimeSec: primaryCore.uptimeSec,
        tuyaLocalOnline: primaryCore.tuyaStatus.localDevicesOnline,
        zigbeeOnline: primaryCore.zigbeeOnline,
        latencyMs: primaryCore.latencyMs,
        lastHeartbeatIso: primaryCore.lastHeartbeatIso,
        error: primaryCore.error,
      }
    : DEFAULT_CORE_STATUS;

  const homeName = `${owner.name.trim() || 'My'}'s Home`;

  return {
    activeHomeId: 'home-main',
    homes: [
      {
        id: 'home-main',
        name: homeName,
        address: primaryCore?.urlDisplay || primaryCore?.name || '',
      },
    ],
    rooms: [],
    devices: [],
    deviceGroups: [],
    microcontrollers: [],
    widgets: [],
    scenes: [],
    automations: [],
    zigbee: {
      connected: primaryCore?.zigbeeOnline ?? false,
      brokerUrl: resolvedMqtt.brokerUrl,
      baseTopic: '',
      coordinator: primaryCore?.name ?? '',
      channel: 11,
      permitJoinSeconds: primaryCore?.zigbeePermitJoinSeconds ?? 0,
    },
    cloudMqtt: { ...DEFAULT_CLOUD_MQTT_STATUS },
    mqttStatus: resolvedMqtt,
    mqttEvents: [],
    tuyaStatus: resolvedTuya,
    activeCoreId: resolvedActiveCoreId,
    cores,
    coreStatus: resolvedCoreStatus,
    coreLogs: [],
    securityMode: 'Disarmed',
    thermostat: {
      isOn: false,
      targetTemp: 24,
      currentTemp: 0,
      mode: 'Cooling',
      mcuId: '',
      virtualPin: '',
    },
    energySeries: [],
    energyBreakdown: [],
    activityLogs: [],
    members: [
      {
        id: 'mem-owner',
        name: owner.name,
        role: 'Administrator',
        email: owner.email,
        avatarVariant: 'raka',
        locationLabel: primaryCore?.name || homeName,
        atHome: true,
        mapX: 50,
        mapY: 50,
      },
    ],
    notifications: [],
    profile: {
      name: owner.name,
      plan: 'Workspace',
      email: owner.email,
      mqttBrokerHost: resolvedMqtt.brokerUrl,
      twoFactorEnabled: false,
    },
  };
}
