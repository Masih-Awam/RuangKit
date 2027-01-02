/** Shared DTOs for Local Tuya IR library, learn operations and playback. */
export const TUYA_IR_PROFILE_WIFI_SYSTEM = 'wifi_system_dp201_202_v1' as const;
export const TUYA_IR_ENCODING_WIFI_SYSTEM_BASE64 = 'wifi_system_dp_base64_v1' as const;

export const TUYA_IR_OPERATION_STATES = [
  'queued', 'arming', 'waiting', 'captured', 'cleaning', 'completed',
  'failed', 'timed_out', 'cancelled', 'unknown',
] as const;
export type TuyaIrOperationState = (typeof TUYA_IR_OPERATION_STATES)[number];
export type TuyaIrTerminalState = 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'unknown';

export const TUYA_IR_REMOTE_TYPES = ['generic', 'ac'] as const;
export type TuyaIrRemoteType = (typeof TUYA_IR_REMOTE_TYPES)[number];

export type ClimateIrPower = 'on' | 'off';
export const CLIMATE_IR_MODES = ['cool', 'dry', 'fan', 'auto', 'heat'] as const;
export type ClimateIrMode = (typeof CLIMATE_IR_MODES)[number];
export const CLIMATE_IR_FANS = ['auto', 'low', 'medium', 'high'] as const;
export type ClimateIrFan = (typeof CLIMATE_IR_FANS)[number];
export const CLIMATE_IR_SWINGS = ['off', 'on'] as const;
export type ClimateIrSwing = (typeof CLIMATE_IR_SWINGS)[number];

export interface ClimateIrState {
  power: ClimateIrPower;
  mode?: ClimateIrMode;
  tempC?: number;
  fan?: ClimateIrFan;
  swing?: ClimateIrSwing;
}

export interface TuyaIrRemote {
  id: string;
  deviceId: string;
  name: string;
  remoteType?: TuyaIrRemoteType;
  createdAt: string;
  updatedAt: string;
}

export interface TuyaIrCode {
  id: string;
  remoteId: string;
  commandName: string;
  encodingFormat: string;
  profile: string;
  head?: string;
  climateState?: ClimateIrState;
  createdAt: string;
  updatedAt: string;
}

export interface TuyaIrOperation {
  id: string;
  deviceId: string;
  remoteName: string;
  commandName?: string;
  climateState?: ClimateIrState;
  state: TuyaIrOperationState;
  errorCode?: string;
  cleanupRequired: boolean;
  overwrite?: boolean;
  requestId?: string;
  timeoutSeconds?: number;
  createdAt: string;
  updatedAt: string;
  deadlineAt: string;
}

export interface TuyaIrRemoteListResponse {
  remoteCount: number;
  remotes: TuyaIrRemote[];
}

export interface TuyaIrCodeListResponse {
  codes: TuyaIrCode[];
}

export interface TuyaIrOperationListResponse {
  operations: TuyaIrOperation[];
}

export interface TuyaIrLearnRequest {
  deviceId: string;
  remote: string;
  command: string;
  climateState?: ClimateIrState;
  timeoutSeconds?: number;
  overwrite?: boolean;
  requestId?: string;
}

export interface TuyaIrCommandRequest {
  requestId?: string;
  value: 'press';
  expiresAt?: string;
}

export interface TuyaIrCommandResponse {
  id: string;
  deviceId: string;
  requestId: string;
  capability: string;
  endpoint?: string;
  value: 'press';
  status: 'accepted' | 'dispatched' | 'confirmed' | 'failed' | 'timeout' | 'unknown';
  error?: string;
  errorCode?: string;
  errorStage?: string;
  errorKind?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  idempotentReplay?: boolean;
}

/** Core command error metadata exposed to Node/Web clients. */
export interface TuyaCommandViewErrorMetadata {
  errorCode?: string;
  errorStage?: string;
  errorKind?: 'not_sent' | 'rejected' | 'unknown_outcome';
}

export function isTuyaIrTerminalState(state: string): state is TuyaIrTerminalState {
  return state === 'completed' || state === 'failed' || state === 'timed_out' ||
    state === 'cancelled' || state === 'unknown';
}

export function tuyaIrCleanupPending(operation: Pick<TuyaIrOperation, 'cleanupRequired' | 'state'>): boolean {
  return operation.cleanupRequired === true && isTuyaIrTerminalState(operation.state);
}

/** Canonical Core capability metadata shared by Node/Web clients (IR actions included). */
export interface CoreCapabilityContract {
  id: string;
  kind: 'property' | 'action' | 'event';
  access: 'read' | 'write' | 'read_write' | 'write_only';
  valueType: 'boolean' | 'string' | 'number' | 'integer' | 'object';
  displayName?: string;
  deviceClass?: string;
  enum?: unknown[];
}

/** Canonical Core command journal view including unknown outcome and typed error metadata. */
export interface CoreCommandViewContract extends TuyaCommandViewErrorMetadata {
  id: string;
  deviceId: string;
  requestId: string;
  capability: string;
  endpoint?: string;
  value: unknown;
  status: 'accepted' | 'dispatched' | 'confirmed' | 'failed' | 'timeout' | 'unknown';
  error?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  idempotentReplay?: boolean;
  principal?: string;
}

export const IR_LIBRARY_FORMAT = 'ruangkit-ir-library' as const;
export const IR_LIBRARY_SCHEMA_VERSION = 1 as const;

export interface TuyaIrLibraryCommand {
  commandName: string;
  profile: string;
  encodingFormat: string;
  rawCode: string;
  head?: string;
  climateState?: ClimateIrState;
}

export interface TuyaIrLibraryRemote {
  name: string;
  remoteType?: TuyaIrRemoteType;
  commands: TuyaIrLibraryCommand[];
}

export interface TuyaIrLibraryDocument {
  format: typeof IR_LIBRARY_FORMAT;
  schemaVersion: typeof IR_LIBRARY_SCHEMA_VERSION;
  exportedAt: string;
  remotes: TuyaIrLibraryRemote[];
}

export type TuyaIrImportMode = 'reject' | 'skip' | 'overwrite';

export interface TuyaIrImportConflict {
  remote: string;
  command?: string | null;
  kind: string;
}

export interface TuyaIrImportSummary {
  ok: boolean;
  dryRun: boolean;
  mode: TuyaIrImportMode;
  deviceId: string;
  createdRemotes: number;
  reusedRemotes: number;
  createdCommands: number;
  updatedCommands: number;
  skippedCommands: number;
  conflictCount: number;
  conflicts: TuyaIrImportConflict[];
  rawIncluded: boolean;
  transmitted: boolean;
}

export interface CoreCommandSubmission {
  id?: string;
  requestId?: string;
  capability?: string;
  value?: unknown;
  status?: string;
  error?: string | null;
  errorCode?: string | null;
  errorStage?: string | null;
  errorKind?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface TuyaCloudIrRemote {
  deviceId: string;
  remoteId: string;
  remoteName: string;
  categoryId: number;
  brandId: number;
  brandName: string;
  remoteIndex: number;
  isDiy: boolean;
  remoteKind?: 'preset' | 'diy' | 'unknown';
  singleAir?: boolean | null;
  duplicatePower?: boolean | null;
  keysFetchedAt?: string | null;
  stale: boolean;
  fetchedAt: string;
  updatedAt: string;
}

export interface TuyaCloudIrRemoteListResponse {
  remotes: TuyaCloudIrRemote[];
  remoteCount: number;
  cached?: boolean;
  refreshedAt?: string;
}

export interface TuyaCloudIrKey {
  deviceId: string;
  remoteId: string;
  keyId: string;
  vendorKeyId?: number;
  key: string;
  keyName: string;
  standardKey: boolean;
  climateState?: ClimateIrState;
  updatedAt: string;
}

export interface TuyaCloudIrKeyListResponse {
  remote: TuyaCloudIrRemote;
  keys: TuyaCloudIrKey[];
  cached?: boolean;
  refreshedAt?: string;
}

export interface TuyaCloudIrOperation {
  id: string;
  deviceId: string;
  remoteId?: string | null;
  remoteName: string;
  categoryId: number;
  keyName: string;
  climateState?: ClimateIrState;
  learningTime?: number | null;
  hasCapturedSignal: boolean;
  state: 'waiting' | 'captured' | 'saved' | 'cancelled' | string;
  errorCode?: string | null;
  cleanupRequired: boolean;
  requestId: string;
  createdAt: string;
  updatedAt: string;
  deadlineAt: string;
}

export interface TuyaCloudIrOperationListResponse {
  operations: TuyaCloudIrOperation[];
}

export interface TuyaLocalIrCopySummary {
  ok: boolean;
  preview: boolean;
  sourceDeviceId: string;
  targetDeviceId: string;
  mode: TuyaIrImportMode;
  createdRemotes: number;
  reusedRemotes: number;
  createdCommands: number;
  updatedCommands: number;
  skippedCommands: number;
  conflicts: TuyaIrImportConflict[];
}

