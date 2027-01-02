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
  desiredValue: boolean | number | string;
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
  /** Verified native mapping from Core (e.g. Zigbee percent conversion deviceMin/deviceMax). */
  mapping?: Record<string, unknown>;
}

/** Explicit command-specific MQTT key mapping for legacy (non-capability) devices. */
export interface DeviceCommandMapping {
  power?: string;
  level?: string;
  /** Native maximum for normalized 0..100 level conversion (e.g. 254 for Zigbee2MQTT brightness). */
  levelScale?: number;
  min?: number;
  max?: number;
  step?: number;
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
  /** Observed power in watts; undefined means no observation yet (distinct from measured zero). */
  wattage?: number;
  /** Configured wattage estimate, kept separate from observed power. */
  configuredWattage?: number;
  level?: number;
  unit?: string;
  mcuId?: string;
  virtualPin?: string;
  /** Observed signal strength (dBm or LQI); undefined means no observation yet. */
  signalStrength?: number;
  lastSeen: string; // ISO 8601
  ieeeAddress?: string;
  mqttTopic?: string;
  commandTopic?: string;
  commandKey?: string;
  commandMapping?: DeviceCommandMapping;
  tuyaDeviceId?: string;
  tuyaMode?: TuyaMode;
  tuyaCategory?: string;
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

/** Ordered, independently typed action shared by rules and scenes. */
export interface SceneAction {
  targetType: 'device' | 'virtualPin' | 'ir';
  targetId: string;
  virtualPin?: string;
  /** Exact verified Core capability ID, or legacy 'power'/'level' contract. */
  capabilityId?: string;
  /** Exact verified endpoint / native binding (distinct gangs may share capabilityId). */
  endpoint?: string;
  remoteId?: string;
  codeId?: string;
  value: boolean | number | string;
}

export interface AutomationAction {
  type: 'device' | 'virtualPin' | 'scene' | 'ir';
  targetId: string;
  targetLabel: string;
  pin?: string;
  capabilityId?: string;
  endpoint?: string;
  remoteId?: string;
  codeId?: string;
  remoteLabel?: string;
  codeLabel?: string;
  value: boolean | number | string;
}

export interface AutomationSchedule {
  /** Local wall-clock HH:mm in timeZone. */
  time: string;
  /** Weekday numbers 0 (Sunday) .. 6 (Saturday). */
  days: number[];
  /** Explicit IANA timezone identifier, never inferred from server host. */
  timeZone: string;
}

export interface Scene {
  id: string;
  name: string;
  accent: WidgetAccent;
  icon: 'sun' | 'film' | 'briefcase' | 'shield' | 'moon';
  actions: SceneAction[];
  lastTriggered?: string;
  disabledReason?: string;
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
    property?: string;
    endpoint?: string;
    pin?: string;
    operator?: '>' | '<' | '==' | 'is' | 'is_not';
    threshold: string | number | boolean;
    schedule?: AutomationSchedule;
  };
  action: AutomationAction;
  /** Backwards-compatible ordered action list; legacy single-action rules normalize to [action]. */
  actions?: AutomationAction[];
  lastRun?: string;
  lastAttempt?: string;
  lastResult?: CommandOutcome;
  /** Persisted first-observation baseline / re-arm state for crossing semantics. */
  conditionMet?: boolean;
  /** At-most-once local schedule slot marker (YYYY-MM-DDTHH:mm in the rule timezone). */
  lastScheduleSlot?: string;
  disabledReason?: string;
}

export type CommandOutcome = 'submitted' | 'skipped' | 'failed' | 'unknown' | 'partial';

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
  port?: number;
  source?: string;
  verified?: boolean;
  identityConfidence?: string;
  conflict?: boolean;
  tcpOpen?: boolean;
}

export interface TuyaDiscoveryPortDiagnostic {
  port: number;
  bound: boolean;
  errorCode?: string | null;
}

export interface TuyaDiscoveryDiagnostics {
  subnets: string[];
  partialErrors: string[];
  portDiagnostics: TuyaDiscoveryPortDiagnostic[];
  scannedAtIso?: string;
  completedRequestIds?: string[];
}

export interface TuyaConnectionState {
  cloudStatus: 'connected' | 'connecting' | 'needs_credentials' | 'disconnected' | 'error';
  region: TuyaRegion;
  pulsarStatus: 'connected' | 'disconnected' | 'error';
  clientIdSet: boolean;
  localDevicesOnline: number;
  discoveredLan: TuyaDiscoveredLanDevice[];
  discoveryDiagnostics?: TuyaDiscoveryDiagnostics;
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

/** Non-secret binding snapshot stored with a tombstone to make explicit reimport lossless. */
export interface RemovedDeviceBinding {
  coreId: string;
  protocol: string;
  mode: string;
  nativeId: string;
  mqttTopic?: string;
  commandTopic?: string;
  commandKey?: string;
  commandMapping?: DeviceCommandMapping;
  capabilities?: TuyaMappedCapability[];
  name?: string;
  roomId?: string;
  category?: DeviceCategory;
}

export interface CommandFeedbackSummary {
  action: 'device:toggle' | 'device:level' | 'group:toggle' | 'scene:run' | 'automation:test' | 'automation:auto';
  submitted: number;
  skipped: number;
  failed: number;
  /** Ambiguous submissions (timeout / transport failure) are reported separately, never retried. */
  unknown?: number;
  traceparent: string;
  details?: string[];
}

export interface AppState {
  activeHomeId: string;
  homes: HomeSpace[];
  rooms: Room[];
  devices: Device[];
  removedDeviceKeys?: string[];
  removedDeviceBindings?: Record<string, RemovedDeviceBinding>;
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
  lastCommandFeedback?: CommandFeedbackSummary;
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

function bindingString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Stable tombstone identity: canonical Core + adapter protocol + Tuya mode +
 * the single canonical native binding shared by discovery and deletion.
 * JSON tuple encoding avoids delimiter collisions in topics/IDs.
 */
export function deviceRemovalKey(input: Partial<DeviceRemovalIdentity> = {}): string {
  const coreId = bindingString(input.coreId);
  const protocol = bindingString(input.protocol);
  const mode = bindingString(input.tuyaMode);
  const nativeId =
    bindingString(input.tuyaDeviceId) ||
    bindingString(input.ieeeAddress) ||
    bindingString(input.mqttTopic) ||
    bindingString(input.commandTopic) ||
    bindingString(input.id);
  return JSON.stringify([coreId, protocol, mode, nativeId]);
}

export function parseDeviceRemovalKey(key: string): {
  coreId: string;
  protocol: string;
  mode: string;
  nativeId: string;
} | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (!Array.isArray(parsed) || parsed.length !== 4 || !parsed.every((v) => typeof v === 'string')) {
      return null;
    }
    return {
      coreId: parsed[0],
      protocol: parsed[1],
      mode: parsed[2],
      nativeId: parsed[3],
    };
  } catch {
    // Earlier tombstone formats: [coreId, protocol, mode, nativeId].join('\u001f')
    // and [coreId, protocol, nativeId] / [coreId, protocol, mode, nativeId].join(':')
    const separated = key.split('\u001f');
    if (separated.length === 4) {
      return { coreId: separated[0], protocol: separated[1], mode: separated[2], nativeId: separated[3] };
    }
    const colon = key.split(':');
    if (colon.length === 3) {
      return { coreId: colon[0], protocol: colon[1], mode: '', nativeId: colon[2] };
    }
    if (colon.length === 4) {
      return { coreId: colon[0], protocol: colon[1], mode: colon[2], nativeId: colon[3] };
    }
    return null;
  }
}

/** Normalizes legacy JSON/unit-separator/colon tombstones to the canonical key without migrating storage. */
export function normalizeRemovedDeviceKey(key: string): string {
  const parsed = parseDeviceRemovalKey(key);
  if (!parsed || !parsed.coreId || !parsed.protocol || !parsed.nativeId) return key;
  const nativeField =
    parsed.protocol === 'tuya_cloud' || parsed.protocol === 'tuya_local'
      ? { tuyaDeviceId: parsed.nativeId }
      : parsed.protocol === 'zigbee2mqtt'
        ? { ieeeAddress: parsed.nativeId }
        : { mqttTopic: parsed.nativeId };
  // Legacy colon keys omitted Tuya mode; infer it from the adapter protocol without merging Local/Cloud.
  const mode =
    parsed.mode ||
    (parsed.protocol === 'tuya_local' ? 'local' : parsed.protocol === 'tuya_cloud' ? 'cloud' : '');
  return deviceRemovalKey({
    coreId: parsed.coreId,
    protocol: parsed.protocol as IntegrationProtocol,
    tuyaMode: mode as 'local' | 'cloud' | undefined,
    ...nativeField,
  });
}

/** Returns the persisted tombstone key matching a candidate, including legacy formats with empty mode. */
export function findMatchingRemovedKey(
  keys: readonly string[] | undefined,
  candidate: string | Partial<DeviceRemovalIdentity>
): string | undefined {
  if (!keys || keys.length === 0) return undefined;
  const targetKey = typeof candidate === 'string' ? candidate : deviceRemovalKey(candidate);
  const target = parseDeviceRemovalKey(targetKey);
  for (const key of keys) {
    if (key === targetKey || normalizeRemovedDeviceKey(key) === targetKey) return key;
    if (!target) continue;
    const parsed = parseDeviceRemovalKey(key);
    // Legacy colon keys had no Tuya mode; match mode-agnostically for the same Core/protocol/native binding.
    if (
      parsed &&
      parsed.coreId === target.coreId &&
      parsed.protocol === target.protocol &&
      parsed.nativeId === target.nativeId &&
      (!parsed.mode || !target.mode || parsed.mode === target.mode)
    ) return key;
  }
  return undefined;
}

export function isDeviceRemoved(
  keys: readonly string[] | undefined,
  candidate: string | Partial<DeviceRemovalIdentity>
): boolean {
  return findMatchingRemovedKey(keys, candidate) !== undefined;
}

export const removedDeviceKey = deviceRemovalKey;
export const deviceTombstoneKey = deviceRemovalKey;

/** Authoritative capability list; an explicit empty array means no advertised capability. */
export function authoritativeCapabilities(device: Device): TuyaMappedCapability[] | undefined {
  if (Array.isArray(device.capabilities)) return device.capabilities;
  if (Array.isArray(device.tuyaCapabilities)) return device.tuyaCapabilities;
  return undefined;
}

function isWritableProperty(cap: TuyaMappedCapability): boolean {
  return (
    (cap.kind === undefined || cap.kind === 'property') &&
    (cap.access === 'read_write' || cap.access === 'write_only')
  );
}

function hasPowerCapability(caps: readonly TuyaMappedCapability[]): boolean {
  return caps.some(
    (cap) =>
      isWritableProperty(cap) &&
      cap.valueType === 'boolean' &&
      (cap.id === 'power' || /^power_\d+$/.test(cap.id) || cap.deviceClass === 'switch')
  );
}

function hasLevelCapability(caps: readonly TuyaMappedCapability[]): boolean {
  return caps.some(
    (cap) =>
      isWritableProperty(cap) &&
      (cap.valueType === 'number' || cap.valueType === 'integer') &&
      (cap.id === 'brightness' || cap.id === 'level')
  );
}

function isLegacyMqtt(device: Device): boolean {
  return device.protocol === 'mqtt' && !device.tuyaDeviceId && !device.tuyaMode;
}

function hasExplicitMqttPowerKey(device: Device): boolean {
  return Boolean(bindingString(device.commandTopic) && (
    bindingString(device.commandMapping?.power) || bindingString(device.commandKey)
  ));
}

function hasExplicitMqttLevelKey(device: Device): boolean {
  return Boolean(
    bindingString(device.commandTopic) && bindingString(device.commandMapping?.level)
  );
}

/**
 * Shared pure power predicate. Core catalog `power` (writable boolean) is authoritative;
 * legacy MQTT requires an explicit configured power key plus command topic.
 */
export function deviceSupportsPower(device: Device): boolean {
  const caps = authoritativeCapabilities(device);
  if (caps) return hasPowerCapability(caps);
  return isLegacyMqtt(device) && hasExplicitMqttPowerKey(device);
}

/**
 * Shared pure level predicate, independent of the power predicate.
 * Core catalog `brightness` (writable number) is authoritative; legacy MQTT requires
 * an explicit level key mapping (a switch topic never implies brightness).
 */
export function deviceSupportsLevel(device: Device): boolean {
  const caps = authoritativeCapabilities(device);
  if (caps) return hasLevelCapability(caps);
  return isLegacyMqtt(device) && hasExplicitMqttLevelKey(device);
}

