export const DEVICE_CATEGORIES = ['lighting', 'blinds', 'climate', 'sensors', 'meters', 'switches'] as const;
export type DeviceCategory = (typeof DEVICE_CATEGORIES)[number];

export const INTEGRATION_PROTOCOLS = ['mqtt', 'zigbee2mqtt', 'tuya_cloud', 'tuya_local', 'esp32', 'esp8266', 'wifi'] as const;
export type IntegrationProtocol = (typeof INTEGRATION_PROTOCOLS)[number];
export const CORE_TRANSPORT_MODES = ['http', 'cloud-mqtt', 'hybrid'] as const;
export type CoreTransportMode = (typeof CORE_TRANSPORT_MODES)[number];
export const TUYA_MODES = ['local', 'cloud'] as const;
export type TuyaMode = (typeof TUYA_MODES)[number];

export const TUYA_REGIONS = ['sg', 'us', 'us-e', 'eu', 'eu-w', 'in', 'cn'] as const;
export type TuyaRegion = (typeof TUYA_REGIONS)[number];
export const TUYA_LOCAL_VERSIONS = ['3.1', '3.3', '3.4', '3.5'] as const;
export type TuyaLocalVersion = (typeof TUYA_LOCAL_VERSIONS)[number];

export const SECURITY_MODES = ['Armed Away', 'Armed Home', 'Disarmed'] as const;
export type SecurityMode = (typeof SECURITY_MODES)[number];

export interface HomeSpace {
  id: string;
  name: string;
  address: string;
}

export interface Room {
  id: string;
  homeId: string;
  name: string;
  floor: string;
  targetTemp: number;
  icon: 'sofa' | 'utensils' | 'laptop' | 'trees' | 'bed' | 'cpu';
  mapX: number;
  mapY: number;
}

export interface TuyaCommandStatus {
  id?: string;
  requestId?: string;
  capability: string;
  kind: 'switch' | 'level';
  desiredValue: boolean | number;
  status: string;
  pending: boolean;
  submittedAt: string;
  errorCode?: string;
  errorStage?: string;
  errorKind?: string;
  error?: string;
}

export interface TuyaCloudCategoryUsage {
  attempts: number;
  failures: number;
  blocked: number;
  coalesced: number;
  lastAttemptAt?: string | null;
}

export interface TuyaCloudUsageWindow {
  attempts: number;
  failures: number;
  blocked: number;
  coalesced: number;
  lastAttemptAt?: string | null;
  byCategory: Record<string, TuyaCloudCategoryUsage>;
}

export interface TuyaCloudRequestUsage {
  configured?: boolean;
  configRevision?: number;
  manualOnly: boolean;
  localEstimate: boolean;
  note: string;
  today?: TuyaCloudUsageWindow | null;
  month?: TuyaCloudUsageWindow | null;
  budget?: {
    dailyLimit: number;
    used: number;
    remaining: number;
    exhausted: boolean;
  } | null;
  refreshCooldownSeconds?: number;
  retryAfterUntil?: string | null;
  exhaustedCode?: string | null;
  blockedReason?: string | null;
  lastRefreshAt?: string | null;
  lastSuccessfulRefreshAt?: string | null;
  lastRefreshErrorCode?: string | null;
  lastRefreshErrorAt?: string | null;
}

export interface TuyaMappedCapability {
  id: string;
  endpoint?: string;
  kind?: string;
  access: string;
  valueType: string;
  deviceClass?: string;
  displayName?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  enum?: Array<string | number | boolean>;
  fields?: string[];
}

export interface Device {
  id: string;
  name: string;
  roomId: string;
  category: DeviceCategory;
  protocol: IntegrationProtocol;
  isOn: boolean;
  isFavorite: boolean;
  online: boolean;
  wattage: number;
  level?: number;
  unit?: string;
  mcuId?: string;
  virtualPin?: string;
  signalStrength: number;
  lastSeen: string; // ISO 8601
  ieeeAddress?: string;
  mqttTopic?: string;
  commandTopic?: string;
  commandKey?: string;
  tuyaDeviceId?: string;
  tuyaMode?: TuyaMode;
  tuyaLocalIp?: string;
  tuyaLocalVersion?: TuyaLocalVersion;
  tuyaDpCode?: string;
  tuyaLocalDpIndex?: number;
  tuyaLocalKeySet?: boolean;
  tuyaSource?: TuyaMode;
  tuyaCanonicalDeviceId?: string;
  tuyaCanonicalCoreId?: string;
  tuyaIrProfile?: string;
  tuyaIrCapable?: boolean;
  tuyaCapabilities?: TuyaMappedCapability[];
  capabilities?: TuyaMappedCapability[];
  tuyaCommand?: TuyaCommandStatus;
  coreId?: string;
  coreManaged?: boolean;
  traceparent?: string;
  metrics?: Record<string, number | boolean | string>;
}

export interface DeviceGroup {
  id: string;
  name: string;
  roomId: string | 'all';
  deviceIds: string[];
  icon: 'lightbulb' | 'thermometer' | 'shield' | 'cpu' | 'blinds';
}

export type PinDataType = 'boolean' | 'integer' | 'float' | 'string';
export type PinDirection = 'input' | 'output' | 'bidirectional';

export interface VirtualPin {
  pin: string;
  label: string;
  dataType: PinDataType;
  direction: PinDirection;
  value: number | boolean | string;
  min?: number;
  max?: number;
  unit?: string;
  lastUpdated: string; // ISO 8601
  commandTopic?: string;
  commandKey?: string;
}

export interface Microcontroller {
  id: string;
  name: string;
  boardModel: 'Gateway MQTT' | 'Zigbee2MQTT' | 'ESP32-S3' | 'ESP8266' | 'PLC Node';
  roomId: string;
  firmware: string;
  ipAddress: string;
  macAddress: string;
  authToken: string;
  online: boolean;
  rssi: number;
  uptime: string;
  freeHeapKb: number;
  mqttTopic?: string;
  commandTopic?: string;
  coreId?: string;
  pins: VirtualPin[];
  mapX: number;
  mapY: number;
}

export const WIDGET_TYPES = ['toggle', 'slider', 'gauge', 'value', 'button'] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];
export const WIDGET_ACCENTS = ['blue', 'amber', 'emerald', 'coral', 'purple'] as const;
export type WidgetAccent = (typeof WIDGET_ACCENTS)[number];
export const SCENE_ICONS = ['sun', 'film', 'briefcase', 'shield', 'moon'] as const;
export const WORKSPACE_MEMBER_ROLES = ['Administrator', 'Member', 'Guest'] as const;
export const ACCOUNT_ROLES = ['Administrator', 'Member'] as const;

export interface DashboardWidget {
  id: string;
  title: string;
  type: WidgetType;
  mcuId: string;
  virtualPin: string;
  roomId: string | 'all';
  accent: WidgetAccent;
  unit?: string;
  min?: number;
  max?: number;
}

export interface SceneAction {
  targetType: 'device' | 'virtualPin';
  targetId: string;
  virtualPin?: string;
  value: boolean | number | string;
}

export interface Scene {
  id: string;
  name: string;
  accent: WidgetAccent;
  icon: 'sun' | 'film' | 'briefcase' | 'shield' | 'moon';
  actions: SceneAction[];
  lastTriggered?: string;
}

export interface AutomationRule {
  id: string;
  name: string;
  enabled: boolean;
  icon: 'sun' | 'shield' | 'thermometer' | 'cpu' | 'zap' | 'droplet';
  trigger: {
    type: 'virtualPin' | 'device' | 'schedule';
    sourceId: string;
    sourceLabel: string;
    pin?: string;
    operator?: '>' | '<' | '==' | 'is';
    threshold: string | number | boolean;
  };
  action: {
    type: 'device' | 'virtualPin' | 'scene';
    targetId: string;
    targetLabel: string;
    pin?: string;
    value: boolean | number | string;
  };
  lastRun?: string;
}

export interface MqttConnectionState {
  status: 'connected' | 'connecting' | 'needs_credentials' | 'disconnected' | 'error';
  brokerUrl: string;
  protocolVersion: 5 | 4;
  messageCount: number;
  topicsSeen: string[];
  lastMessageIso?: string;
  error?: string;
}

export interface MqttPacketLog {
  id: string;
  coreId?: string;
  topic: string;
  deviceId: string;
  summary: string;
  metrics: Record<string, number | boolean | string>;
  traceparent: string;
  timestamp: string; // ISO 8601
}

export interface TuyaDiscoveredLanDevice {
  id: string;
  ip: string;
  version: TuyaLocalVersion;
  productKey?: string;
}

export interface TuyaConnectionState {
  cloudStatus: 'connected' | 'connecting' | 'needs_credentials' | 'disconnected' | 'error';
  region: TuyaRegion;
  pulsarStatus: 'connected' | 'disconnected' | 'error';
  clientIdSet: boolean;
  localDevicesOnline: number;
  discoveredLan: TuyaDiscoveredLanDevice[];
  lastSyncIso?: string;
  error?: string;
  requestUsage?: TuyaCloudRequestUsage;
  lastRefreshAt?: string | null;
  lastSuccessfulRefreshAt?: string | null;
  lastRefreshErrorCode?: string | null;
  retryAfterUntil?: string | null;
  exhaustedCode?: string | null;
}

export interface ZigbeeBridgeConfig {
  connected: boolean;
  brokerUrl: string;
  baseTopic: string;
  coordinator: string;
  channel: number;
  permitJoinSeconds: number;
}

export type CoreLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type CoreLogModule = 'tuya-local' | 'tuya-cloud' | 'zigbee' | 'mqtt' | 'cloud-mqtt' | 'http' | 'ws' | 'system';

export interface CloudMqttBrokerState {
  status: 'connected' | 'connecting' | 'unconfigured' | 'disconnected' | 'error';
  brokerUrl: string;
  usernameSet: boolean;
  clientGroup: string;
  useSharedSub: boolean;
  connectedCoreKeys: string[];
  messageCount: number;
  lastMessageIso?: string;
  error?: string;
}

export interface CoreCloudMqttStatus {
  status: 'connected' | 'connecting' | 'unconfigured' | 'disconnected' | 'error';
  brokerUrl: string;
  coreKey: string;
  usernameSet: boolean;
  coalesceMs: number;
  bridgedCount: number;
  droppedCount: number;
  commandsCount: number;
  lastPublishIso?: string;
  error?: string;
}

export interface CoreLogEntry {
  id: string;
  coreId?: string;
  timestamp: string; // ISO 8601
  level: CoreLogLevel;
  module: CoreLogModule;
  message: string;
  deviceId?: string;
  traceparent?: string;
}

export interface CoreConnectionState {
  status: 'connected' | 'connecting' | 'unconfigured' | 'disconnected' | 'error';
  transportMode?: CoreTransportMode;
  coreKey?: string;
  urlSet: boolean;
  urlDisplay?: string;
  tokenSet: boolean;
  version?: string;
  uptimeSec?: number;
  tuyaLocalOnline: number;
  zigbeeOnline: boolean;
  latencyMs?: number;
  lastHeartbeatIso?: string;
  error?: string;
}

export interface CoreNode {
  id: string;
  name: string;
  coreKey?: string;
  transportMode: CoreTransportMode;
  status: CoreConnectionState['status'];
  urlSet: boolean;
  urlDisplay?: string;
  tokenSet: boolean;
  version?: string;
  uptimeSec?: number;
  latencyMs?: number;
  lastHeartbeatIso?: string;
  mqttStatus: MqttConnectionState;
  cloudMqttStatus?: CoreCloudMqttStatus;
  tuyaStatus: TuyaConnectionState;
  zigbeeOnline: boolean;
  zigbeePermitJoinSeconds: number;
  deviceCount: number;
  error?: string;
}

export interface CoreDbTableSummary {
  name: string;
  rowCount: number;
}

export interface CoreDbInspection {
  dbPath: string;
  sizeBytes: number;
  tables: CoreDbTableSummary[];
  activeTable: string;
  rows: Array<Record<string, unknown>>;
}

export interface CoreConsoleResult {
  command: string;
  output: string;
  exitCode: number;
  timestamp: string;
  traceId: string;
}

export interface EnergyPoint {
  label: string; // ISO time or date slice
  kwh: number;
  watt: number;
  maxKwh: number;
}

export interface EnergyBreakdownItem {
  id: string;
  name: string;
  color: string;
  kwhTotal: number;
  wattNow: number;
}

export type ActivityBadgeTone = 'yellow' | 'green' | 'neutral' | 'red' | 'blue';

export interface ActivityLog {
  id: string;
  timestamp: string; // ISO 8601
  deviceOrPlace: string;
  roomName: string;
  source: string;
  sourceDetail: string;
  statusLabel: string;
  badgeTone: ActivityBadgeTone;
  traceparent?: string;
}

export interface HouseholdMember {
  id: string;
  name: string;
  role: (typeof WORKSPACE_MEMBER_ROLES)[number];
  email: string;
  avatarVariant: 'raka' | 'nadia' | 'bima' | 'clara' | 'dion';
  locationLabel: string;
  atHome: boolean;
  mapX: number;
  mapY: number;
}

export interface NotificationItem {
  id: string;
  title: string;
  message: string;
  timestamp: string; // ISO 8601
  read: boolean;
  tone: 'info' | 'warning' | 'success';
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: (typeof ACCOUNT_ROLES)[number];
}

export interface AppState {
  activeHomeId: string;
  homes: HomeSpace[];
  rooms: Room[];
  devices: Device[];
  removedDeviceKeys?: string[];
  deviceGroups: DeviceGroup[];
  microcontrollers: Microcontroller[];
  widgets: DashboardWidget[];
  scenes: Scene[];
  automations: AutomationRule[];
  zigbee: ZigbeeBridgeConfig;
  cloudMqtt: CloudMqttBrokerState;
  mqttStatus: MqttConnectionState;
  mqttEvents: MqttPacketLog[];
  tuyaStatus: TuyaConnectionState;
  activeCoreId: string;
  cores: CoreNode[];
  coreStatus: CoreConnectionState;
  coreLogs: CoreLogEntry[];
  securityMode: SecurityMode;
  thermostat: {
    isOn: boolean;
    targetTemp: number;
    currentTemp: number;
    mode: 'Heating' | 'Cooling' | 'Eco';
    mcuId: string;
    virtualPin: string;
  };
  energySeries: EnergyPoint[];
  energyBreakdown: EnergyBreakdownItem[];
  activityLogs: ActivityLog[];
  members: HouseholdMember[];
  notifications: NotificationItem[];
  profile: {
    name: string;
    plan: string;
    email: string;
    mqttBrokerHost: string;
    twoFactorEnabled: boolean;
  };
}


export type DeviceRemovalIdentity = Pick<Device, 'id' | 'coreId' | 'protocol' | 'tuyaMode' | 'tuyaDeviceId' | 'mqttTopic' | 'commandTopic' | 'ieeeAddress'>;

export function deviceRemovalKey(input: any = {}): string {
  const coreId = typeof input.coreId === 'string' ? input.coreId : '';
  const protocol = typeof input.protocol === 'string' ? input.protocol : '';
  const mode = typeof input.tuyaMode === 'string' ? input.tuyaMode : '';
  const nativeId =
    typeof input.tuyaDeviceId === 'string' ? input.tuyaDeviceId :
    typeof input.ieeeAddress === 'string' ? input.ieeeAddress :
    typeof input.mqttTopic === 'string' ? input.mqttTopic :
    typeof input.commandTopic === 'string' ? input.commandTopic :
    typeof input.id === 'string' ? input.id : '';
  return [coreId, protocol, mode, nativeId].join('\u001f');
}

export const removedDeviceKey = deviceRemovalKey;
export const deviceTombstoneKey = deviceRemovalKey;

function hasWritableCapability(device: Device, ids: readonly string[]): boolean {
  const candidates = [device.capabilities, device.tuyaCapabilities];
  const arrays = candidates.filter((value): value is TuyaMappedCapability[] => Array.isArray(value));
  if (arrays.length > 0) {
    return arrays.some((caps) =>
      caps.some((cap) => ids.includes(cap.id) && (cap.access === 'read_write' || cap.access === 'write_only'))
    );
  }
  return false;
}

function legacyPowerSupported(device: Device): boolean {
  if (device.tuyaDeviceId || device.tuyaMode || device.protocol === 'tuya_local' || device.protocol === 'tuya_cloud') {
    // Legacy/unknown Tuya requires canonical resolver at runtime; UI must not claim from category alone.
    return false;
  }
  return Boolean(device.commandTopic) || device.protocol === 'zigbee2mqtt' || device.category === 'switches' || device.category === 'lighting';
}

function legacyLevelSupported(device: Device): boolean {
  if (device.tuyaDeviceId || device.tuyaMode || device.protocol === 'tuya_local' || device.protocol === 'tuya_cloud') {
    return false;
  }
  return Boolean(device.commandTopic) || device.protocol === 'zigbee2mqtt' || device.category === 'lighting' || device.category === 'blinds';
}

export function deviceSupportsPower(device: Device): boolean {
  if (hasWritableCapability(device, ['power', 'switch'])) return true;
  const capsProvided = Array.isArray(device.capabilities) || Array.isArray(device.tuyaCapabilities);
  if (capsProvided) return false;
  return legacyPowerSupported(device);
}

export function deviceSupportsLevel(device: Device): boolean {
  if (hasWritableCapability(device, ['brightness', 'level'])) return true;
  const capsProvided = Array.isArray(device.capabilities) || Array.isArray(device.tuyaCapabilities);
  if (capsProvided) return false;
  return legacyLevelSupported(device);
}

export const supportsDevicePower = deviceSupportsPower;
export const supportsPowerControl = deviceSupportsPower;
export const isPowerControllable = deviceSupportsPower;
export const deviceSupportsLevelControl = deviceSupportsLevel;
export const supportsDeviceLevel = deviceSupportsLevel;
export const supportsLevelControl = deviceSupportsLevel;
export const isLevelControllable = deviceSupportsLevel;
