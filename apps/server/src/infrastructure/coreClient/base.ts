import {
  createTraceparent,
  nowIso,
  type ProblemDetail,
} from '@ruangkit/contracts';
import type {
  CoreCloudMqttStatus,
  CoreConnectionState,
  CoreLogEntry,
  CoreNode,
  MqttConnectionState,
  TuyaConnectionState,
  TuyaDiscoveredLanDevice,
} from '@ruangkit/contracts';
import { AppError, validationError } from '../../domain/errors.ts';
import type {
  CloudCoreStateEnvelope,
  CoreConfigureInput,
  CoreConsoleResult,
  CoreDbInspection,
  CoreStateSnapshot,
  CoreZigbeeDeviceEvent,
  ICloudMqttBridge,
  IncomingMqttPacket,
  IRuangKitCoreClient,
  TuyaCloudConfig,
  TuyaCloudDeviceSnapshot,
  TuyaLocalDataEvent,
  TuyaLocalDeviceConfig,
} from '../../domain/ports.ts';
import { createPinnedPublicDispatcher, isValidCoreKey, validateCoreUrl, validateResolvedPublicHost, validateTuyaLocalIp } from '../envConfig.ts';
import {
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
  CoreHttpTransportError,
  performCoreHttpRequest,
} from './http.ts';

export interface RuangKitCoreClientOptions {
  id?: string;
  ownerId?: string;
  name?: string;
  url?: string;
  token?: string;
  coreKey?: string;
  transportMode?: 'http' | 'cloud-mqtt' | 'hybrid';
  cloudMqtt?: ICloudMqttBridge;
  allowLoopbackForTest?: boolean;
  resolvePublicHost?: (host: string) => Promise<void>;
}

export abstract class CoreClientBase {
  abstract configure(
    config: CoreConfigureInput,
    traceparent?: string
  ): Promise<CoreStateSnapshot | undefined>;
  public readonly id: string;
  protected readonly ownerId?: string;
  protected name: string;
  protected coreKey = '';
  protected transportMode: 'http' | 'cloud-mqtt' | 'hybrid' = 'http';
  protected httpBaseUrl: string | null = null;
  protected token: string | null = null;
  protected cloudMqtt?: ICloudMqttBridge;
  protected readonly allowLoopbackForTest: boolean;
  protected readonly resolvePublicHost: (host: string) => Promise<void>;

  protected status: CoreConnectionState = {
    status: 'unconfigured',
    transportMode: 'http',
    urlSet: false,
    tokenSet: false,
    tuyaLocalOnline: 0,
    zigbeeOnline: false,
  };
  protected mqttStatus: MqttConnectionState = { ...DEFAULT_MQTT_STATUS };
  protected cloudMqttStatus: CoreCloudMqttStatus | undefined;
  protected tuyaStatus: TuyaConnectionState = { ...DEFAULT_TUYA_STATUS };
  protected zigbeePermitJoinSeconds = 0;
  protected cachedLogs: CoreLogEntry[] = [];

  protected readonly statusListeners = new Set<(status: CoreConnectionState) => void>();
  protected readonly logListeners = new Set<(entry: CoreLogEntry) => void>();
  protected readonly mqttPacketListeners = new Set<(packet: IncomingMqttPacket) => void>();
  protected readonly mqttStatusListeners = new Set<(status: MqttConnectionState) => void>();
  protected readonly tuyaDataListeners = new Set<(event: TuyaLocalDataEvent) => void>();
  protected readonly tuyaConnListeners = new Set<(deviceId: string, online: boolean) => void>();
  protected readonly zigbeeDataListeners = new Set<(event: CoreZigbeeDeviceEvent) => void>();
  protected readonly snapshotListeners = new Set<(snapshot: CoreStateSnapshot) => void>();

  constructor(options: RuangKitCoreClientOptions = {}) {
    this.id = options.id?.trim() || 'core-primary';
    this.ownerId = options.ownerId?.trim() || undefined;
    this.name = options.name?.trim() || 'Home Core';
    this.coreKey = options.coreKey?.trim() || '';
    this.transportMode = options.transportMode || (this.coreKey && !options.url ? 'cloud-mqtt' : 'http');
    this.cloudMqtt = options.cloudMqtt;
    this.allowLoopbackForTest = Boolean(options.allowLoopbackForTest);
    this.resolvePublicHost = options.resolvePublicHost ?? validateResolvedPublicHost;

    if (options.url || (this.transportMode === 'cloud-mqtt' && this.coreKey)) {
      void this.configure({
        name: this.name,
        url: options.url,
        token: options.token,
        coreKey: this.coreKey,
        transportMode: this.transportMode,
      }).catch(() => {
        // Initial connection failure reflected in CoreConnectionState
      });
    }
  }

  getName(): string {
    return this.name;
  }

  setName(name: string): void {
    const clean = name.trim();
    if (clean) this.name = clean;
  }

  getCoreKey(): string {
    return this.coreKey;
  }

  setCoreKey(coreKey: string): void {
    const clean = coreKey.trim();
    if (clean && clean !== this.coreKey) {
      this.coreKey = clean;
      this.emitStatus({ coreKey: this.coreKey });
    }
  }

  getTransportMode(): 'http' | 'cloud-mqtt' | 'hybrid' {
    return this.transportMode;
  }

  onStatus(listener: (status: CoreConnectionState) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onLog(listener: (entry: CoreLogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  onMqttPacket(listener: (packet: IncomingMqttPacket) => void): () => void {
    this.mqttPacketListeners.add(listener);
    return () => this.mqttPacketListeners.delete(listener);
  }

  onMqttStatus(listener: (status: MqttConnectionState) => void): () => void {
    this.mqttStatusListeners.add(listener);
    return () => this.mqttStatusListeners.delete(listener);
  }

  onTuyaLocalData(listener: (event: TuyaLocalDataEvent) => void): () => void {
    this.tuyaDataListeners.add(listener);
    return () => this.tuyaDataListeners.delete(listener);
  }

  onTuyaLocalConnection(listener: (deviceId: string, online: boolean) => void): () => void {
    this.tuyaConnListeners.add(listener);
    return () => this.tuyaConnListeners.delete(listener);
  }

  onZigbeeData(listener: (event: CoreZigbeeDeviceEvent) => void): () => void {
    this.zigbeeDataListeners.add(listener);
    return () => this.zigbeeDataListeners.delete(listener);
  }

  onSnapshot(listener: (snapshot: CoreStateSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  getStatus(): CoreConnectionState {
    return this.status;
  }

  getNodeSummary(deviceCount = 0): CoreNode {
    return {
      id: this.id,
      name: this.name,
      coreKey: this.coreKey || undefined,
      transportMode: this.transportMode,
      status: this.status.status,
      urlSet: this.status.urlSet,
      urlDisplay: this.status.urlDisplay,
      tokenSet: this.status.tokenSet,
      version: this.status.version,
      uptimeSec: this.status.uptimeSec,
      latencyMs: this.status.latencyMs,
      lastHeartbeatIso: this.status.lastHeartbeatIso,
      mqttStatus: this.mqttStatus,
      cloudMqttStatus: this.cloudMqttStatus,
      tuyaStatus: {
        ...this.tuyaStatus,
        localDevicesOnline: this.status.tuyaLocalOnline,
      },
      zigbeeOnline: this.status.zigbeeOnline,
      zigbeePermitJoinSeconds: this.zigbeePermitJoinSeconds,
      deviceCount,
      error: this.status.error,
    };
  }

  getCachedLogs(): CoreLogEntry[] {
    return this.cachedLogs;
  }

  clearCachedLogs(): void {
    this.cachedLogs = [];
  }

  protected emitStatus(patch: Partial<CoreConnectionState>): void {
    this.status = {
      ...this.status,
      transportMode: this.transportMode,
      coreKey: this.coreKey || undefined,
      ...patch,
    };
    for (const listener of this.statusListeners) {
      listener(this.status);
    }
  }

  protected canDispatchViaCloudMqtt(): boolean {
    if (!this.cloudMqtt || !this.coreKey) return false;
    // When Core Domain URL is configured, direct device management & config go to Core HTTP;
    // Cloud MQTTS downlink is used when Core has no direct Domain URL (NAT-only).
    return !this.httpBaseUrl || this.transportMode === 'cloud-mqtt';
  }

  protected canFallbackViaCloudMqtt(): boolean {
    if (this.transportMode === 'http' || !this.ownerId) return false;
    return Boolean(
      this.cloudMqtt &&
        this.coreKey &&
        this.cloudMqtt.getStatus(this.ownerId).status === 'connected'
    );
  }

  protected async dispatchCloudCommand(
    action: string,
    payload: Record<string, unknown>,
    traceparent: string
  ): Promise<void> {
    if (!this.cloudMqtt || !this.coreKey || !this.ownerId) {
      throw new AppError(
        400,
        'Cloud MQTT Unconfigured',
        `Core "${this.name}" needs a Cloud MQTT Broker & Core Key.`,
        'cloud-mqtt-unconfigured'
      );
    }
    await this.cloudMqtt.publishCoreCommand(this.coreKey, action, payload, traceparent, this.ownerId);
  }
}
