import {
  createTraceparent,
  nowIso,
  type ProblemDetail,
} from '../../src/domain/standards.ts';
import type {
  CoreCloudMqttStatus,
  CoreConnectionState,
  CoreLogEntry,
  CoreNode,
  MqttConnectionState,
  TuyaConnectionState,
  TuyaDiscoveredLanDevice,
} from '../../src/types/iot.ts';
import { AppError, badGatewayError, validationError } from '../domain/errors.ts';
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
} from '../domain/ports.ts';
import { createPinnedPublicDispatcher, isValidCoreKey, validateCoreUrl, validateResolvedPublicHost, validateTuyaLocalIp } from './envConfig.ts';

interface RuangKitCoreClientOptions {
  id?: string;
  name?: string;
  url?: string;
  token?: string;
  coreKey?: string;
  transportMode?: 'http' | 'cloud-mqtt' | 'hybrid';
  cloudMqtt?: ICloudMqttBridge;
  allowLoopbackForTest?: boolean;
  resolvePublicHost?: (host: string) => Promise<void>;
}

const DEFAULT_MQTT_STATUS: MqttConnectionState = {
  status: 'needs_credentials',
  brokerUrl: '',
  protocolVersion: 5,
  messageCount: 0,
  topicsSeen: [],
};

const DEFAULT_TUYA_STATUS: TuyaConnectionState = {
  cloudStatus: 'needs_credentials',
  region: 'sg',
  pulsarStatus: 'disconnected',
  clientIdSet: false,
  localDevicesOnline: 0,
  discoveredLan: [],
};

class CoreHttpTransportError extends AppError {
  public readonly isTransportOutage = true;

  constructor(detail: string) {
    super(502, 'Upstream Core Error', detail, 'upstream-core-error');
  }
}

function summarizeUpstreamError(
  res: Response,
  text: string,
  parsed: unknown
): { detail: string; isHtmlProxyError: boolean } {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const trimmed = text.trim();
  const isHtml =
    contentType.includes('text/html') ||
    /^<(?:!doctype|html|head|body)\b/i.test(trimmed) ||
    (trimmed.startsWith('<') && trimmed.includes('</'));

  if (isHtml) {
    const detail = `Upstream proxy returned HTTP ${res.status} HTML error page. Direct Core HTTP origin is unreachable.`;
    return { detail, isHtmlProxyError: true };
  }

  const problem = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<ProblemDetail>;
  const rawDetail = String(problem.detail || problem.title || `Core HTTP ${res.status}`)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);

  return {
    detail: rawDetail || `Core HTTP ${res.status}`,
    isHtmlProxyError: false,
  };
}

export class RuangKitCoreClient implements IRuangKitCoreClient {
  public readonly id: string;
  private name: string;
  private coreKey = '';
  private transportMode: 'http' | 'cloud-mqtt' | 'hybrid' = 'http';
  private httpBaseUrl: string | null = null;
  private token: string | null = null;
  private cloudMqtt?: ICloudMqttBridge;
  private readonly allowLoopbackForTest: boolean;
  private readonly resolvePublicHost: (host: string) => Promise<void>;

  private status: CoreConnectionState = {
    status: 'unconfigured',
    transportMode: 'http',
    urlSet: false,
    tokenSet: false,
    tuyaLocalOnline: 0,
    zigbeeOnline: false,
  };
  private mqttStatus: MqttConnectionState = { ...DEFAULT_MQTT_STATUS };
  private cloudMqttStatus: CoreCloudMqttStatus | undefined;
  private tuyaStatus: TuyaConnectionState = { ...DEFAULT_TUYA_STATUS };
  private zigbeePermitJoinSeconds = 0;
  private cachedLogs: CoreLogEntry[] = [];

  private readonly statusListeners = new Set<(status: CoreConnectionState) => void>();
  private readonly logListeners = new Set<(entry: CoreLogEntry) => void>();
  private readonly mqttPacketListeners = new Set<(packet: IncomingMqttPacket) => void>();
  private readonly mqttStatusListeners = new Set<(status: MqttConnectionState) => void>();
  private readonly tuyaDataListeners = new Set<(event: TuyaLocalDataEvent) => void>();
  private readonly tuyaConnListeners = new Set<(deviceId: string, online: boolean) => void>();
  private readonly zigbeeDataListeners = new Set<(event: CoreZigbeeDeviceEvent) => void>();
  private readonly snapshotListeners = new Set<(snapshot: CoreStateSnapshot) => void>();

  constructor(options: RuangKitCoreClientOptions = {}) {
    this.id = options.id?.trim() || 'core-primary';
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

  private emitStatus(patch: Partial<CoreConnectionState>): void {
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

  private canDispatchViaCloudMqtt(): boolean {
    if (!this.cloudMqtt || !this.coreKey) return false;
    // When Core Domain URL is configured, direct device management & config go to Core HTTP;
    // Cloud MQTTS downlink is used when Core has no direct Domain URL (NAT-only).
    return !this.httpBaseUrl || this.transportMode === 'cloud-mqtt';
  }

  private canFallbackViaCloudMqtt(): boolean {
    return Boolean(
      this.cloudMqtt &&
        this.coreKey &&
        this.cloudMqtt.getStatus().status === 'connected'
    );
  }

  private async dispatchCloudCommand(
    action: string,
    payload: Record<string, unknown>,
    traceparent: string
  ): Promise<void> {
    if (!this.cloudMqtt || !this.coreKey) {
      throw new AppError(
        400,
        'Cloud MQTT Unconfigured',
        `Core "${this.name}" needs a Cloud MQTT Broker & Core Key.`,
        'cloud-mqtt-unconfigured'
      );
    }
    await this.cloudMqtt.publishCoreCommand(this.coreKey, action, payload, traceparent);
  }

  private applySnapshotMetadata(data: CoreStateSnapshot, latencyMs?: number): void {
    if (data.coreKey?.trim() && isValidCoreKey(data.coreKey)) {
      this.coreKey = data.coreKey.trim();
    }
    if (data.cloudMqttStatus) {
      this.cloudMqttStatus = data.cloudMqttStatus;
      if (this.httpBaseUrl && (data.cloudMqttStatus.status === 'connected' || this.coreKey)) {
        this.transportMode = 'hybrid';
      }
    } else if (this.httpBaseUrl && this.coreKey && this.cloudMqtt?.getStatus().status === 'connected') {
      this.transportMode = 'hybrid';
    }
    const logs = Array.isArray(data.logs)
      ? data.logs.filter(Boolean).map((l) => ({ ...l, coreId: this.id })).slice(0, 120)
      : [];
    if (logs.length > 0 || !this.cachedLogs.length) {
      this.cachedLogs = logs;
    }
    if (data.mqttStatus) {
      this.mqttStatus = {
        ...data.mqttStatus,
        topicsSeen: Array.isArray(data.mqttStatus.topicsSeen) ? data.mqttStatus.topicsSeen : [],
      };
    }
    this.zigbeePermitJoinSeconds = data.zigbeePermitJoinSeconds ?? 0;
    this.tuyaStatus = {
      cloudStatus: data.tuyaCloudStatus?.cloudStatus ?? this.tuyaStatus.cloudStatus,
      region: data.tuyaCloudStatus?.region ?? this.tuyaStatus.region,
      pulsarStatus: data.tuyaCloudStatus?.pulsarStatus ?? this.tuyaStatus.pulsarStatus,
      clientIdSet: data.tuyaCloudStatus?.clientIdSet ?? this.tuyaStatus.clientIdSet,
      lastSyncIso: data.tuyaCloudStatus?.lastSyncIso ?? this.tuyaStatus.lastSyncIso,
      error: data.tuyaCloudStatus?.error,
      localDevicesOnline: data.tuyaLocalOnline ?? 0,
      discoveredLan: Array.isArray(data.discoveredLan) ? data.discoveredLan : [],
    };
    this.emitStatus({
      status: 'connected',
      version: data.version,
      uptimeSec: data.uptimeSec,
      tuyaLocalOnline: data.tuyaLocalOnline ?? 0,
      zigbeeOnline: Boolean(data.zigbeeOnline),
      ...(latencyMs !== undefined ? { latencyMs } : {}),
      lastHeartbeatIso: nowIso(),
      error: undefined,
    });
  }

  ingestCloudMqttState(
    envelope: CloudCoreStateEnvelope,
    topicCoreKey = envelope.coreKey
  ): CoreStateSnapshot | undefined {
    if (
      !isValidCoreKey(topicCoreKey) ||
      topicCoreKey !== this.coreKey ||
      envelope.coreKey !== topicCoreKey ||
      (envelope.snapshot?.coreKey && envelope.snapshot.coreKey !== topicCoreKey)
    ) {
      return undefined;
    }
    if (!envelope.online) {
      this.emitStatus({
        status: 'disconnected',
        lastHeartbeatIso: envelope.timestamp || nowIso(),
        error: 'Core offline on Cloud MQTT Broker.',
      });
      return undefined;
    }

    if (envelope.snapshot) {
      this.applySnapshotMetadata(envelope.snapshot);
      return envelope.snapshot;
    }

    this.emitStatus({
      status: 'connected',
      lastHeartbeatIso: envelope.timestamp || nowIso(),
      error: undefined,
    });
    return undefined;
  }

  markCloudMqttPresence(online: boolean): void {
    const nextStatus: CoreConnectionState['status'] = online ? 'connected' : 'disconnected';
    const nextError = online ? undefined : 'Core offline on Cloud MQTT Broker.';
    const now = nowIso();
    if (this.status.status === nextStatus && this.status.error === nextError) {
      this.status = {
        ...this.status,
        lastHeartbeatIso: now,
      };
      return;
    }
    this.emitStatus({
      status: nextStatus,
      lastHeartbeatIso: now,
      error: nextError,
    });
  }

  async configure(
    config: CoreConfigureInput,
    traceparent = createTraceparent()
  ): Promise<CoreStateSnapshot | undefined> {
    const previous = {
      name: this.name,
      coreKey: this.coreKey,
      transportMode: this.transportMode,
      httpBaseUrl: this.httpBaseUrl,
      token: this.token,
      status: this.status,
      mqttStatus: this.mqttStatus,
      cloudMqttStatus: this.cloudMqttStatus,
      tuyaStatus: this.tuyaStatus,
      zigbeePermitJoinSeconds: this.zigbeePermitJoinSeconds,
      cachedLogs: this.cachedLogs,
    };
    try {
      return await this.configureCandidate(config, traceparent);
    } catch (error) {
      this.name = previous.name;
      this.coreKey = previous.coreKey;
      this.transportMode = previous.transportMode;
      this.httpBaseUrl = previous.httpBaseUrl;
      this.token = previous.token;
      const failureStatus = this.status;
      this.status = previous.status.status === 'unconfigured' && failureStatus.status === 'error'
        ? failureStatus
        : previous.status;
      this.mqttStatus = previous.mqttStatus;
      this.cloudMqttStatus = previous.cloudMqttStatus;
      this.tuyaStatus = previous.tuyaStatus;
      this.zigbeePermitJoinSeconds = previous.zigbeePermitJoinSeconds;
      this.cachedLogs = previous.cachedLogs;
      this.emitStatus(this.status);
      throw error;
    }
  }

  private async configureCandidate(
    config: CoreConfigureInput,
    traceparent: string
  ): Promise<CoreStateSnapshot | undefined> {
    if (config.name?.trim()) {
      this.name = config.name.trim();
    }

    const hasUrl = Boolean(config.url?.trim());
    const mode: 'http' | 'cloud-mqtt' | 'hybrid' =
      config.transportMode === 'cloud-mqtt' && !hasUrl
        ? 'cloud-mqtt'
        : hasUrl && (config.coreKey?.trim() || this.coreKey)
          ? 'hybrid'
          : hasUrl
            ? 'http'
            : this.coreKey || config.coreKey?.trim()
              ? 'cloud-mqtt'
              : 'http';
    this.transportMode = mode;

    if (config.coreKey?.trim()) {
      const cleanKey = config.coreKey.trim();
      if (!isValidCoreKey(cleanKey)) {
        const reason = 'Core Key must be 3-48 chars [a-zA-Z0-9_-].';
        throw validationError(reason, { coreKey: reason });
      }
      this.coreKey = cleanKey;
    }

    if (mode === 'cloud-mqtt') {
      if (!this.coreKey) {
        const reason = 'Core Key required for Cloud MQTT mode.';
        throw validationError(reason, { coreKey: reason });
      }
      this.httpBaseUrl = null;
      this.token = null;

      const brokerOnline = this.cloudMqtt?.getStatus().status === 'connected';
      const coreOnline = Boolean(
        this.cloudMqtt?.getStatus().connectedCoreKeys.includes(this.coreKey)
      );

      this.emitStatus({
        status: coreOnline ? 'connected' : brokerOnline ? 'connecting' : 'disconnected',
        transportMode: 'cloud-mqtt',
        coreKey: this.coreKey,
        urlSet: false,
        urlDisplay: `mqtt:${this.coreKey}`,
        tokenSet: false,
        lastHeartbeatIso: coreOnline ? nowIso() : undefined,
        error: brokerOnline ? undefined : 'Connect Cloud MQTT Broker to communicate with this Core.',
      });

      if (brokerOnline) {
        await this.cloudMqtt?.publishCoreCommand(this.coreKey, 'state:sync', {}, traceparent).catch(() => {});
      }
      return undefined;
    }

    const check = validateCoreUrl(config.url || '', {
      allowLoopbackForTest: this.allowLoopbackForTest,
    });
    if (!check.ok) {
      this.emitStatus({
        status: 'error',
        error: check.reason,
      });
      throw validationError(check.reason, { url: check.reason });
    }
    if (!this.allowLoopbackForTest) {
      try {
        await this.resolvePublicHost(new URL(check.httpUrl).hostname);
      } catch {
        const reason = 'Core host must resolve only to public IP addresses.';
        throw validationError(reason, { url: reason });
      }
    }

    const token = config.token?.trim() || this.token || '';
    if (!token) {
      const msg = 'RuangKitCore Bearer token required.';
      this.emitStatus({
        status: 'error',
        urlSet: true,
        urlDisplay: check.originDisplay,
        tokenSet: false,
        error: msg,
      });
      throw validationError(msg, { token: msg });
    }

    this.httpBaseUrl = check.httpUrl;
    this.token = token;

    this.emitStatus({
      status: 'connecting',
      urlSet: true,
      urlDisplay: check.originDisplay,
      tokenSet: true,
      error: undefined,
    });

    try {
      const snap = await this.syncState(traceparent);
      for (const listener of this.snapshotListeners) {
        listener(snap);
      }
      return snap;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach RuangKitCore.';
      this.emitStatus({
        status: 'error',
        error: msg,
      });
      throw err;
    }
  }

  disconnect(): void {
    this.httpBaseUrl = null;
    this.token = null;
    this.emitStatus({
      status: 'unconfigured',
      urlSet: false,
      urlDisplay: undefined,
      tokenSet: false,
      tuyaLocalOnline: 0,
      zigbeeOnline: false,
      error: undefined,
    });
  }

  private async request<T>(
    method: string,
    path: string,
    traceparent: string,
    body?: unknown,
    timeoutMs = 10_000
  ): Promise<{ data: T; latencyMs: number }> {
    if (!this.httpBaseUrl || !this.token) {
      throw new AppError(
        400,
        'Core HTTP Unavailable',
        `Core "${this.name}" is linked via Cloud MQTT (${this.coreKey || 'no URL'}).`,
        'core-unconfigured',
        { coreId: 'Direct HTTP URL required for DB/Console tools.' }
      );
    }

    const started = Date.now();
    let res: Response;
    const dispatcher = this.allowLoopbackForTest
      ? undefined
      : await createPinnedPublicDispatcher(new URL(this.httpBaseUrl).hostname);
    try {
      res = await fetch(`${this.httpBaseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          traceparent,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
        ...(dispatcher ? { dispatcher } : {}),
      });
    } catch (err) {
      await dispatcher?.close().catch(() => {});
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new CoreHttpTransportError(`Core "${this.name}" unreachable on ${path}: ${rawMsg}`);
    }
    const latencyMs = Date.now() - started;

    let text: string;
    try { text = await res.text(); } finally { await dispatcher?.close().catch(() => {}); }
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = {};
      }
    }

    if (!res.ok) {
      const problem = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<ProblemDetail>;
      const { detail, isHtmlProxyError } = summarizeUpstreamError(res, text, parsed);
      if (isHtmlProxyError && res.status >= 502 && res.status <= 504) {
        throw new CoreHttpTransportError(
          `Core "${this.name}" HTTP ${res.status} on ${path}: ${detail}`
        );
      }
      if (res.status >= 500) {
        throw badGatewayError(`Core "${this.name}" HTTP ${res.status} on ${path}: ${detail}`);
      }
      throw new AppError(
        res.status,
        problem.title || 'Core Request Error',
        detail,
        'core-client-error',
        problem.fieldErrors
      );
    }

    return { data: parsed as T, latencyMs };
  }

  private async requestWithCloudFallback<T>(opts: {
    method: string;
    path: string;
    traceparent: string;
    body?: unknown;
    timeoutMs?: number;
    cloudAction: string;
    cloudPayload: Record<string, unknown>;
    fallbackData: T;
  }): Promise<{ data: T; latencyMs: number; viaFallback: boolean }> {
    try {
      const res = await this.request<T>(
        opts.method,
        opts.path,
        opts.traceparent,
        opts.body,
        opts.timeoutMs
      );
      return { ...res, viaFallback: false };
    } catch (err) {
      if (err instanceof CoreHttpTransportError && this.canFallbackViaCloudMqtt()) {
        await this.dispatchCloudCommand(
          opts.cloudAction,
          opts.cloudPayload,
          opts.traceparent
        );
        return { data: opts.fallbackData, latencyMs: 0, viaFallback: true };
      }
      throw err;
    }
  }

  async syncState(traceparent = createTraceparent()): Promise<CoreStateSnapshot> {
    if (!this.httpBaseUrl && this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('state:sync', {}, traceparent);
      return {
        version: this.status.version || '1.2.0',
        coreKey: this.coreKey,
        coreName: this.name,
        uptimeSec: this.status.uptimeSec || 0,
        mqttStatus: this.mqttStatus,
        cloudMqttStatus: this.cloudMqttStatus,
        tuyaCloudStatus: this.tuyaStatus,
        tuyaLocalOnline: this.status.tuyaLocalOnline,
        discoveredLan: this.tuyaStatus.discoveredLan,
        tuyaDevices: [],
        zigbeeOnline: this.status.zigbeeOnline,
        zigbeePermitJoinSeconds: this.zigbeePermitJoinSeconds,
        zigbeeDevices: [],
        logs: this.cachedLogs,
      };
    }

    const { data, latencyMs } = await this.request<CoreStateSnapshot>(
      'GET',
      '/api/v1/state',
      traceparent
    );
    this.applySnapshotMetadata(data, latencyMs);
    return {
      ...data,
      logs: this.cachedLogs,
    };
  }

  async fetchLogs(
    params: { module?: string; level?: string; limit?: number },
    traceparent = createTraceparent()
  ): Promise<CoreLogEntry[]> {
    if (!this.httpBaseUrl) {
      return this.cachedLogs;
    }
    const q = new URLSearchParams();
    if (params.module) q.set('module', params.module);
    if (params.level) q.set('level', params.level);
    if (params.limit) q.set('limit', String(params.limit));
    const { data } = await this.request<{ logs?: CoreLogEntry[] }>(
      'GET',
      `/api/v1/logs?${q.toString()}`,
      traceparent
    );
    const logs = Array.isArray(data.logs)
      ? data.logs.map((l) => ({ ...l, coreId: this.id })).slice(0, 120)
      : [];
    this.cachedLogs = logs;
    return this.cachedLogs;
  }

  async inspectDatabase(
    table: string,
    limit = 25,
    traceparent = createTraceparent()
  ): Promise<CoreDbInspection> {
    const q = new URLSearchParams();
    if (table.trim()) q.set('table', table.trim());
    q.set('limit', String(limit));
    const { data } = await this.request<CoreDbInspection>(
      'GET',
      `/api/v1/admin/db?${q.toString()}`,
      traceparent
    );
    return data;
  }

  async runConsoleCommand(
    command: string,
    traceparent = createTraceparent()
  ): Promise<CoreConsoleResult> {
    const clean = command.trim();
    if (!clean) {
      throw validationError('Command required.', { command: 'Command required.' });
    }
    const { data } = await this.request<CoreConsoleResult>(
      'POST',
      '/api/v1/admin/console',
      traceparent,
      { command: clean }
    );
    return data;
  }

  async configureCloudMqtt(
    config: { brokerUrl: string; username?: string; password?: string; coreKey?: string; coalesceMs?: number },
    traceparent = createTraceparent()
  ): Promise<CoreCloudMqttStatus> {
    const { data } = await this.request<{ cloudMqttStatus?: CoreCloudMqttStatus }>(
      'POST',
      '/api/v1/cloud-mqtt/configure',
      traceparent,
      {
        brokerUrl: config.brokerUrl.trim(),
        username: config.username?.trim() || '',
        password: config.password || '',
        coreKey: config.coreKey?.trim() || this.coreKey || '',
        coalesceMs: config.coalesceMs ?? 120,
      }
    );
    if (data.cloudMqttStatus) {
      this.cloudMqttStatus = data.cloudMqttStatus;
      if (data.cloudMqttStatus.coreKey && isValidCoreKey(data.cloudMqttStatus.coreKey)) {
        this.coreKey = data.cloudMqttStatus.coreKey;
      }
      if (this.httpBaseUrl) {
        this.transportMode = 'hybrid';
      }
      this.emitStatus({});
    }
    return (
      this.cloudMqttStatus ?? {
        status: 'connecting',
        brokerUrl: config.brokerUrl.trim(),
        coreKey: this.coreKey,
        usernameSet: Boolean(config.username),
        coalesceMs: config.coalesceMs ?? 120,
        bridgedCount: 0,
        droppedCount: 0,
        commandsCount: 0,
      }
    );
  }

  async publishMqtt(
    topic: string,
    payload: Record<string, unknown>,
    traceparent = createTraceparent()
  ): Promise<void> {
    if (!topic.trim()) {
      throw validationError('MQTT topic required.', { topic: 'MQTT topic required.' });
    }
    const body = { topic: topic.trim(), payload };
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('mqtt:publish', body, traceparent);
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v1/mqtt/publish',
      traceparent,
      body,
      cloudAction: 'mqtt:publish',
      cloudPayload: body,
      fallbackData: { ok: true },
    });
  }

  async configureTuyaCloud(
    config: TuyaCloudConfig,
    traceparent = createTraceparent()
  ): Promise<TuyaCloudDeviceSnapshot[]> {
    if (!config.clientId?.trim() || !config.clientSecret?.trim()) {
      throw validationError('Tuya Access ID and Secret required.', {
        ...(config.clientId?.trim() ? {} : { clientId: 'Access ID required.' }),
        ...(config.clientSecret?.trim() ? {} : { clientSecret: 'Access Secret required.' }),
      });
    }
    const body = {
      region: config.region,
      clientId: config.clientId.trim(),
      clientSecret: config.clientSecret.trim(),
      uid: config.uid?.trim() || undefined,
    };
    if (!this.httpBaseUrl && this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:cloud:configure', body, traceparent);
      return [];
    }
    const { data } = await this.requestWithCloudFallback<{
      devices?: TuyaCloudDeviceSnapshot[];
      tuyaCloudStatus?: CoreStateSnapshot['tuyaCloudStatus'];
    }>({
      method: 'POST',
      path: '/api/v1/tuya/cloud/configure',
      traceparent,
      body,
      cloudAction: 'tuya:cloud:configure',
      cloudPayload: body,
      fallbackData: { devices: [] },
    });
    if (data.tuyaCloudStatus) {
      this.tuyaStatus = {
        ...this.tuyaStatus,
        ...data.tuyaCloudStatus,
      };
    }
    return Array.isArray(data.devices) ? data.devices : [];
  }

  async syncTuyaCloud(traceparent = createTraceparent()): Promise<TuyaCloudDeviceSnapshot[]> {
    if (!this.httpBaseUrl && this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:cloud:sync', {}, traceparent);
      return [];
    }
    const { data } = await this.requestWithCloudFallback<{
      devices?: TuyaCloudDeviceSnapshot[];
      tuyaCloudStatus?: CoreStateSnapshot['tuyaCloudStatus'];
    }>({
      method: 'POST',
      path: '/api/v1/tuya/cloud/sync',
      traceparent,
      body: {},
      cloudAction: 'tuya:cloud:sync',
      cloudPayload: {},
      fallbackData: { devices: [] },
    });
    if (data.tuyaCloudStatus) {
      this.tuyaStatus = {
        ...this.tuyaStatus,
        ...data.tuyaCloudStatus,
      };
    }
    return Array.isArray(data.devices) ? data.devices : [];
  }

  async sendTuyaCloudCommands(
    deviceId: string,
    commands: Array<{ code: string; value: unknown }>,
    traceparent = createTraceparent()
  ): Promise<void> {
    const body = { deviceId, commands };
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:cloud:command', body, traceparent);
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v1/tuya/cloud/command',
      traceparent,
      body,
      cloudAction: 'tuya:cloud:command',
      cloudPayload: body,
      fallbackData: { ok: true },
    });
  }

  async discoverTuyaLan(traceparent = createTraceparent()): Promise<TuyaDiscoveredLanDevice[]> {
    if (!this.httpBaseUrl && this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:local:discover', {}, traceparent);
      return this.tuyaStatus.discoveredLan;
    }
    const { data } = await this.requestWithCloudFallback<{ devices?: TuyaDiscoveredLanDevice[] }>({
      method: 'POST',
      path: '/api/v1/tuya/discover',
      traceparent,
      body: {},
      timeoutMs: 20_000,
      cloudAction: 'tuya:local:discover',
      cloudPayload: {},
      fallbackData: { devices: this.tuyaStatus.discoveredLan },
    });
    const devices = Array.isArray(data.devices) ? data.devices : [];
    this.tuyaStatus = { ...this.tuyaStatus, discoveredLan: devices };
    return devices;
  }

  async connectTuyaLocal(
    config: TuyaLocalDeviceConfig,
    traceparent = createTraceparent()
  ): Promise<Record<string, unknown>> {
    if (!config.deviceId.trim()) {
      throw validationError('Tuya Device ID required.', { deviceId: 'Device ID required.' });
    }
    if (config.ip?.trim()) {
      const check = validateTuyaLocalIp(config.ip);
      if (!check.ok) {
        throw validationError(check.reason, { ip: check.reason });
      }
    }
    const body = {
      deviceId: config.deviceId.trim(),
      localKey: config.localKey.trim(),
      ip: config.ip?.trim() || undefined,
      version: config.version,
      name: config.name,
      dpIndex: config.dpIndex ?? 1,
      dpCode: config.dpCode ?? 'switch_1',
    };
    if (!this.httpBaseUrl && this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:local:connect', body, traceparent);
      return {};
    }
    const { data } = await this.requestWithCloudFallback<{ dps?: Record<string, unknown> }>({
      method: 'POST',
      path: '/api/v1/tuya/connect',
      traceparent,
      body,
      timeoutMs: 25_000,
      cloudAction: 'tuya:local:connect',
      cloudPayload: body,
      fallbackData: { dps: {} },
    });
    return data.dps && typeof data.dps === 'object' && !Array.isArray(data.dps) ? data.dps : {};
  }

  async disconnectTuyaLocal(
    deviceId: string,
    traceparent = createTraceparent()
  ): Promise<void> {
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:local:disconnect', { deviceId }, traceparent);
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'DELETE',
      path: `/api/v1/tuya/devices/${encodeURIComponent(deviceId)}`,
      traceparent,
      cloudAction: 'tuya:local:disconnect',
      cloudPayload: { deviceId },
      fallbackData: { ok: true },
    });
  }

  async setTuyaLocalDps(
    deviceId: string,
    dpIndex: number,
    value: unknown,
    traceparent = createTraceparent()
  ): Promise<void> {
    const body = { deviceId, dpIndex, value };
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:dps', body, traceparent);
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v1/tuya/dps',
      traceparent,
      body,
      cloudAction: 'tuya:dps',
      cloudPayload: body,
      fallbackData: { ok: true },
    });
  }

  async permitZigbeeJoin(
    seconds: number,
    traceparent = createTraceparent()
  ): Promise<void> {
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('zigbee:permit-join', { seconds }, traceparent);
      this.zigbeePermitJoinSeconds = seconds;
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v1/zigbee/permit-join',
      traceparent,
      body: { seconds },
      cloudAction: 'zigbee:permit-join',
      cloudPayload: { seconds },
      fallbackData: { ok: true },
    });
    this.zigbeePermitJoinSeconds = seconds;
  }

  async sendZigbeeCommand(
    deviceOrTopic: string,
    payload: Record<string, unknown>,
    traceparent = createTraceparent()
  ): Promise<void> {
    const body = { device: deviceOrTopic, payload };
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('zigbee:command', body, traceparent);
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v1/zigbee/command',
      traceparent,
      body,
      cloudAction: 'zigbee:command',
      cloudPayload: body,
      fallbackData: { ok: true },
    });
  }
}
