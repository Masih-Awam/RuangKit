import type {
  AppState,
  AuthUser,
  CloudMqttBrokerState,
  CoreCloudMqttStatus,
  CoreConnectionState,
  CoreTransportMode,
  CoreLogEntry,
  CoreNode,
  DeviceCategory,
  MqttConnectionState,
  MqttPacketLog,
  TuyaConnectionState,
  TuyaDiscoveryDiagnostics,
  TuyaDiscoveryPortDiagnostic,
  TuyaDiscoveredLanDevice,
  TuyaLocalVersion,
  TuyaMappedCapability,
  TuyaRegion,
} from '@ruangkit/contracts';
import type { ProblemDetail } from '@ruangkit/contracts';

export interface CloudMqttConnectConfig {
  brokerUrl: string;
  ownerId?: string;
  username?: string;
  password?: string;
  clientGroup?: string;
  useSharedSub?: boolean;
}

export const CLOUD_TELEMETRY_KINDS = [
  'mqtt',
  'zigbee',
  'tuya_local',
  'tuya_conn',
  'tuya_local_discovery',
  'tuya_local_discovery_complete',
  'log',
] as const;

export interface CloudTelemetryBatchItem {
  kind: (typeof CLOUD_TELEMETRY_KINDS)[number];
  requestId?: string;
  topic?: string;
  payloadText?: string;
  deviceId?: string;
  dps?: Record<string, unknown>;
  ieeeAddress?: string;
  friendlyName?: string;
  model?: string;
  metrics?: Record<string, number | boolean | string>;
  online?: boolean;
  device?: TuyaDiscoveredLanDevice;
  subnets?: string[];
  partialErrors?: string[];
  portDiagnostics?: TuyaDiscoveryPortDiagnostic[];
  candidateCount?: number;
  log?: CoreLogEntry;
  receivedAtIso: string;
}

export interface CloudTelemetryBatchEnvelope {
  coreKey: string;
  sentAtIso: string;
  packets: CloudTelemetryBatchItem[];
}

export interface CloudCoreStateEnvelope {
  online: boolean;
  coreKey: string;
  timestamp: string;
  snapshot?: CoreStateSnapshot;
}

export interface CloudCommandAckEnvelope {
  requestId: string;
  coreKey: string;
  action: string;
  ok: boolean;
  error?: string;
  traceId: string;
  timestamp: string;
}

export interface IncomingMqttPacket {
  coreId?: string;
  topic: string;
  payloadText: string;
  receivedAtIso: string;
}

export interface TuyaCloudConfig {
  region: TuyaRegion;
  clientId?: string;
  clientSecret?: string;
  uid?: string;
  enabled?: boolean;
  localDailyBudget?: number;
  refreshCooldownSeconds?: number;
}

export interface TuyaCloudStatusItem {
  code: string;
  value: unknown;
}

export interface TuyaCloudDeviceSnapshot {
  id: string;
  canonicalDeviceId?: string;
  capabilities?: TuyaMappedCapability[];
  name: string;
  category: string;
  productName?: string;
  online: boolean;
  ip?: string;
  hasLocalKey?: boolean;
  localKey?: string;
  status: TuyaCloudStatusItem[];
  updatedAtIso?: string;
}

export interface TuyaCloudEvent {
  coreId?: string;
  deviceId: string;
  online?: boolean;
  status: TuyaCloudStatusItem[];
  receivedAtIso: string;
}

export interface TuyaLanDiscoveryOptions {
  subnet?: string;
  interface?: string;
  timeoutMs?: number;
  fast?: boolean;
  forceScan?: boolean;
  scanSubnet?: string;
  maxHosts?: number;
  concurrency?: number;
}

export interface TuyaLanDiscoveryResult {
  devices: TuyaDiscoveredLanDevice[];
  diagnostics: TuyaDiscoveryDiagnostics;
}

export interface TuyaLocalDeviceConfig {
  deviceId: string;
  localKey: string;
  ip?: string;
  version: TuyaLocalVersion;
  name?: string;
  roomId?: string;
  category?: DeviceCategory;
  dpIndex?: number;
  dpCode?: string;
  importCloudKey?: boolean;
  irProfile?: string;
  productKey?: string;
  productId?: string;
  firmware?: string;
  profileId?: string;
}

export interface TuyaLocalDataEvent {
  coreId?: string;
  deviceId: string;
  dps: Record<string, unknown>;
  online: boolean;
  receivedAtIso: string;
}

export interface CoreConfigureInput {
  name?: string;
  url?: string;
  token?: string;
  coreKey?: string;
  transportMode?: CoreTransportMode;
}

export interface CoreZigbeeDeviceEvent {
  coreId?: string;
  ieeeAddress: string;
  friendlyName: string;
  online: boolean;
  metrics: Record<string, number | boolean | string>;
  /** Verified canonical capabilities derived by Core from Zigbee2MQTT exposes, never from metrics/category. */
  capabilities?: TuyaMappedCapability[];
  model?: string;
  receivedAtIso: string;
}

export interface CoreTuyaLocalSnapshot {
  deviceId: string;
  canonicalDeviceId?: string;
  capabilities?: TuyaMappedCapability[];
  irProfile?: string;
  mappingStatus?: string;
  name?: string;
  ip?: string;
  version: TuyaLocalVersion;
  online: boolean;
  dps: Record<string, unknown>;
  lastSuccessAt?: string | null;
}

export interface TuyaLocalConnectResult {
  deviceId: string;
  canonicalDeviceId?: string;
  capabilities?: TuyaMappedCapability[];
  dps: Record<string, unknown>;
  version?: string;
  connectionState?: string;
}

export interface CoreStateSnapshot {
  version: string;
  coreKey?: string;
  coreName?: string;
  uptimeSec: number;
  mqttStatus?: MqttConnectionState;
  cloudMqttStatus?: CoreCloudMqttStatus;
  mqttPackets?: IncomingMqttPacket[];
  tuyaCloudStatus?: Pick<
    TuyaConnectionState,
    'cloudStatus' | 'region' | 'pulsarStatus' | 'clientIdSet' | 'lastSyncIso' | 'error'
  > & Partial<Pick<TuyaConnectionState, 'requestUsage' | 'lastRefreshAt' | 'lastSuccessfulRefreshAt' | 'lastRefreshErrorCode' | 'retryAfterUntil' | 'exhaustedCode'>>;
  tuyaCloudDevices?: TuyaCloudDeviceSnapshot[];
  tuyaLocalOnline: number;
  discoveredLan: TuyaDiscoveredLanDevice[];
  tuyaDevices: CoreTuyaLocalSnapshot[];
  zigbeeOnline: boolean;
  zigbeePermitJoinSeconds: number;
  zigbeeDevices: CoreZigbeeDeviceEvent[];
  logs: CoreLogEntry[];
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

export interface IRuangKitCoreClient {
  readonly id: string;
  getName(): string;
  setName(name: string): void;
  getCoreKey(): string;
  setCoreKey(coreKey: string): void;
  getTransportMode(): 'http' | 'cloud-mqtt' | 'hybrid';
  configure(config: CoreConfigureInput, traceparent?: string): Promise<CoreStateSnapshot | undefined>;
  disconnect(): void;
  ingestCloudMqttState(envelope: CloudCoreStateEnvelope, topicCoreKey?: string): CoreStateSnapshot | undefined;
  markCloudMqttPresence(online: boolean): void;
  syncState(traceparent: string): Promise<CoreStateSnapshot>;
  fetchLogs(
    params: { module?: string; level?: string; limit?: number },
    traceparent: string
  ): Promise<CoreLogEntry[]>;
  inspectDatabase(
    table: string,
    limit: number,
    traceparent: string
  ): Promise<CoreDbInspection>;
  runConsoleCommand(
    command: string,
    traceparent: string
  ): Promise<CoreConsoleResult>;
  configureCloudMqtt(
    config: { brokerUrl: string; username?: string; password?: string; coreKey?: string; coalesceMs?: number },
    traceparent: string
  ): Promise<CoreCloudMqttStatus>;
  publishMqtt(
    topic: string,
    payload: Record<string, unknown>,
    traceparent: string
  ): Promise<void>;
  configureTuyaCloud(
    config: TuyaCloudConfig,
    traceparent: string
  ): Promise<TuyaCloudDeviceSnapshot[]>;
  syncTuyaCloud(traceparent: string): Promise<TuyaCloudDeviceSnapshot[]>;
  sendTuyaCloudCommands(
    deviceId: string,
    commands: Array<{ code: string; value: unknown }>,
    traceparent: string
  ): Promise<void>;
  sendDeviceCommand(
    canonicalDeviceId: string,
    capabilityId: string,
    value: unknown,
    traceparent: string,
    endpoint?: string
  ): Promise<import('@ruangkit/contracts').CoreCommandSubmission>;
  getCommandStatus(
    commandId: string,
    traceparent: string
  ): Promise<import('@ruangkit/contracts').CoreCommandSubmission>;
  refreshTuyaCloudDevice(
    canonicalDeviceId: string,
    options: { force?: boolean },
    traceparent: string
  ): Promise<unknown>;
  verifyTuyaCloud(options: { force?: boolean }, traceparent: string): Promise<unknown>;
  tuyaCloudRequest<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    traceparent: string
  ): Promise<{ status: number; data: T }>;
  discoverTuyaLan(
    traceparent: string,
    options?: TuyaLanDiscoveryOptions
  ): Promise<TuyaLanDiscoveryResult>;
  connectTuyaLocal(
    config: TuyaLocalDeviceConfig,
    traceparent: string
  ): Promise<TuyaLocalConnectResult>;
  disconnectTuyaLocal(deviceId: string, traceparent: string): Promise<void>;
  tuyaIrRequest<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body: unknown,
    traceparent: string
  ): Promise<{ status: number; data: T }>;
  setTuyaLocalDps(
    deviceId: string,
    dpIndex: number,
    value: unknown,
    traceparent: string
  ): Promise<void>;
  permitZigbeeJoin(seconds: number, traceparent: string): Promise<void>;
  sendZigbeeCommand(
    deviceOrTopic: string,
    payload: Record<string, unknown>,
    traceparent: string
  ): Promise<void>;
  getStatus(): CoreConnectionState;
  checkHealth?(opts?: { intervalMs?: number; timeoutMs?: number; mqttTtlMs?: number }): Promise<void>;
  getNodeSummary(deviceCount?: number): CoreNode;
  getCachedLogs(): CoreLogEntry[];
  clearCachedLogs(): void;
  onStatus(listener: (status: CoreConnectionState) => void): () => void;
  onLog(listener: (entry: CoreLogEntry) => void): () => void;
  onMqttPacket(listener: (packet: IncomingMqttPacket) => void): () => void;
  onMqttStatus(listener: (status: MqttConnectionState) => void): () => void;
  onTuyaLocalData(listener: (event: TuyaLocalDataEvent) => void): () => void;
  onTuyaLocalConnection(listener: (deviceId: string, online: boolean) => void): () => void;
  onZigbeeData(listener: (event: CoreZigbeeDeviceEvent) => void): () => void;
  onSnapshot(listener: (snapshot: CoreStateSnapshot) => void): () => void;
}

export interface ICoreRegistry {
  listNodes(deviceCountByCore?: ReadonlyMap<string, number>): CoreNode[];
  listNodesForOwner?(ownerId: string, deviceCountByCore?: ReadonlyMap<string, number>): Promise<CoreNode[]>;
  getClient(coreId: string): IRuangKitCoreClient | undefined;
  getOwnerId?(coreId: string): string | undefined;
  findClientByCoreKey(coreKey: string): IRuangKitCoreClient | undefined;
  getDefaultCoreId(): string;
  addOrConfigureCore(
    input: {
      id?: string;
      name?: string;
      url?: string;
      token?: string;
      coreKey?: string;
      transportMode?: CoreTransportMode;
      ownerId?: string;
    },
    traceparent: string
  ): Promise<{ client: IRuangKitCoreClient; snapshot?: CoreStateSnapshot }>;
  removeCore(coreId: string): Promise<boolean>;
  getAllCachedLogs(): Promise<CoreLogEntry[]>;
  clearAllCachedLogs(coreId?: string): Promise<void>;
  onStatus(listener: (coreId: string, status: CoreConnectionState) => void): () => void;
  onLog(listener: (coreId: string, entry: CoreLogEntry) => void): () => void;
  onMqttPacket(listener: (coreId: string, packet: IncomingMqttPacket) => void): () => void;
  onMqttStatus(listener: (coreId: string, status: MqttConnectionState) => void): () => void;
  onTuyaLocalData(listener: (coreId: string, event: TuyaLocalDataEvent) => void): () => void;
  onTuyaLocalConnection(
    listener: (coreId: string, deviceId: string, online: boolean) => void
  ): () => void;
  onZigbeeData(listener: (coreId: string, event: CoreZigbeeDeviceEvent) => void): () => void;
  onSnapshot(listener: (coreId: string, snapshot: CoreStateSnapshot) => void): () => void;
}

export interface ICloudMqttBridge {
  configure(config: CloudMqttConnectConfig, traceparent?: string): Promise<CloudMqttBrokerState>;
  getStatus(workspaceId?: string): CloudMqttBrokerState;
  getPersistedConfig(workspaceId?: string): StoredCloudMqttConfig | undefined;
  publishCoreCommand(
    coreKey: string,
    action: string,
    payload: Record<string, unknown>,
    traceparent: string,
    workspaceId?: string
  ): Promise<void>;
  onStatus(listener: (status: CloudMqttBrokerState, workspaceId?: string) => void): () => void;
  onTelemetry(listener: (coreKey: string, batch: CloudTelemetryBatchEnvelope, workspaceId?: string) => void): () => void;
  onCoreState(listener: (coreKey: string, state: CloudCoreStateEnvelope, workspaceId?: string) => void): () => void;
  onAck(listener: (coreKey: string, ack: CloudCommandAckEnvelope, workspaceId?: string) => void): () => void;
  close(workspaceId?: string): void;
}

export interface IRealtimeHub {
  broadcastWorkspaceState(userId: string, state: AppState, traceparent?: string): void;
  broadcastAllWorkspaces(
    provider: (userId: string) => AppState | undefined,
    traceparent?: string
  ): void;
  broadcastTelemetryDelta(
    userId: string,
    packet: MqttPacketLog,
    state: AppState
  ): void;
  sendProblem(clientId: string, problem: ProblemDetail, traceparent?: string): void;
}

export interface IUserRepository {
  findByEmail(email: string): Promise<StoredUserRecord | undefined>;
  findById(id: string): Promise<StoredUserRecord | undefined>;
  findByIdentity?(providerIss: string, providerSub: string): Promise<StoredUserRecord | undefined>;
  linkIdentity?(providerIss: string, providerSub: string, userId: string): Promise<void>;
  hasAdministrator(): Promise<boolean>;
  createAdministratorIfNone(user: StoredUserRecord): Promise<boolean>;
  save(user: StoredUserRecord): Promise<void>;
}

export interface StoredUserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: AuthUser['role'];
}

export interface StoredSessionRecord {
  tokenHash: string;
  userId: string;
  familyId?: string;
  createdAt: number;
  expiresAt: number;
}

export interface ISessionRepository {
  save(session: StoredSessionRecord): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<StoredSessionRecord | undefined>;
  deleteByTokenHash(tokenHash: string): Promise<void>;
  deleteExpired(nowMs: number): Promise<void>;
  saveRefreshToken?(tokenHash: string, userId: string, familyId: string, createdAt: number, expiresAt: number): Promise<void>;
  rotateRefreshToken?(tokenHash: string, replacementHash: string, nowMs: number, expiresAt: number): Promise<{ userId: string; familyId: string } | null>;
  revokeRefreshFamily?(familyId: string): Promise<void>;
  revokeRefreshToken?(tokenHash: string): Promise<string | null>;
  isRefreshFamilyRevoked?(familyId: string): Promise<boolean>;
}

export interface StoredCloudMqttConfig {
  ownerId?: string;
  brokerUrl: string;
  username: string;
  password: string;
  clientGroup: string;
  useSharedSub: boolean;
  updatedAt: string;
}

export interface ICloudMqttRepository {
  get(workspaceId?: string): Promise<StoredCloudMqttConfig | undefined>;
  listAll?(): Promise<StoredCloudMqttConfig[]>;
  save(config: StoredCloudMqttConfig): Promise<void>;
  clear(workspaceId?: string): Promise<void>;
}

export interface StoredCoreRecord {
  id: string;
  ownerId?: string;
  name: string;
  url: string;
  token: string;
  coreKey: string;
  transportMode: CoreTransportMode;
  createdAt: string;
  updatedAt: string;
}

export interface ICoreRepository {
  list(): Promise<StoredCoreRecord[]>;
  listByOwner(ownerId: string): Promise<StoredCoreRecord[]>;
  findById(id: string): Promise<StoredCoreRecord | undefined>;
  findByIdForOwner(id: string, ownerId: string): Promise<StoredCoreRecord | undefined>;
  upsert(core: StoredCoreRecord): Promise<void>;
  delete(id: string): Promise<boolean>;
  appendLog(coreId: string, entry: CoreLogEntry): Promise<void>;
  listLogs(coreId?: string, limit?: number): Promise<CoreLogEntry[]>;
  clearLogs(coreId?: string): Promise<void>;
}

export interface StoredWorkspaceInvitation {
  id: string;
  workspaceId: string;
  workspaceName?: string;
  invitedByUserId: string;
  recipientEmail: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string | null;
  acceptedByUserId?: string | null;
  revokedAt?: string | null;
}

export interface IWorkspaceRepository {
  get(userId: string): Promise<AppState | undefined>;
  set(userId: string, state: AppState): Promise<void>;
  entries(): Promise<Array<{ userId: string; state: AppState }>>;
  ensureOwnerMembership?(workspaceId: string, ownerUserId: string, name?: string): Promise<void>;
  listWorkspacesForUser?(userId: string): Promise<import('@ruangkit/contracts').WorkspaceSummary[]>;
  getMemberRole?(workspaceId: string, userId: string): Promise<import('@ruangkit/contracts').WorkspaceAccessRole | null>;
  listMembers?(workspaceId: string): Promise<import('@ruangkit/contracts').WorkspaceMemberInfo[]>;
  addCollaborator?(workspaceId: string, userId: string): Promise<void>;
  removeCollaborator?(workspaceId: string, userId: string): Promise<boolean>;
  createInvitation?(invite: Omit<StoredWorkspaceInvitation, 'createdAt' | 'acceptedAt' | 'acceptedByUserId' | 'revokedAt'>): Promise<StoredWorkspaceInvitation>;
  listInvitationsForWorkspace?(workspaceId: string): Promise<StoredWorkspaceInvitation[]>;
  listPendingInvitationsForEmail?(email: string, nowIso: string): Promise<StoredWorkspaceInvitation[]>;
  acceptInvitationByTokenHash?(tokenHash: string, actorUserId: string, actorEmail: string, nowIso: string): Promise<{ workspaceId: string } | null>;
  revokeInvitation?(workspaceId: string, invitationId: string, nowIso: string): Promise<boolean>;
}

export interface ObservedHistorySample {
  targetType: 'device' | 'virtualPin';
  coreId: string;
  adapterMode: string;
  targetId: string;
  propertyKey: string;
  endpoint?: string;
  value: number;
  kwhCounter?: number;
  observedAtIso: string;
}

export interface ActivityHistoryRecord {
  bucketTimeIso: string;
  ownerId: string;
  eventId: string;
  kind: string;
  title: string;
  detail: string;
  outcome: string;
  badgeTone?: import('@ruangkit/contracts').ActivityBadgeTone;
  roomName?: string;
  traceId?: string;
  sourceId?: string;
}

export interface IHistoryRepository {
  recordObservedSamples?(ownerId: string, samples: readonly ObservedHistorySample[]): Promise<void>;
  flushCompletedHours?(nowIso?: string): Promise<void>;
  recordActivity?(entry: ActivityHistoryRecord): Promise<void>;
  shutdown?(): void;
  getDashboardHistorySources(ownerId: string): Promise<import('@ruangkit/contracts').DashboardHistorySourceDto[]>;
  getDashboardHistorySelection?(ownerId: string): Promise<import('@ruangkit/contracts').HistorySelectionResponse>;
  setDashboardHistorySources(
    ownerId: string,
    sources: import('@ruangkit/contracts').DashboardHistorySourceDto[],
    expectedRevision?: number
  ): Promise<import('@ruangkit/contracts').HistorySelectionResponse | void>;
  queryActivity(
    ownerId: string,
    opts: { from?: string; to?: string; source?: string; search?: string; page?: number; pageSize?: number; cursor?: string }
  ): Promise<import('@ruangkit/contracts').HistoryActivityResponse>;
  queryEnergy(
    ownerId: string,
    opts: { from?: string; to?: string; sourceKey?: string; deviceId?: string; bucket?: 'hour' | 'day'; limit?: number }
  ): Promise<import('@ruangkit/contracts').HistoryEnergyResponse>;
  querySensor?(
    ownerId: string,
    opts: { from?: string; to?: string; sourceKey?: string; limit?: number }
  ): Promise<import('@ruangkit/contracts').HistorySensorResponse>;
}
