import {
  createTraceparent,
  nowIso,
  type ProblemDetail,
} from '@ruangkit/contracts';
import type {
  CoreCloudMqttStatus, CoreCommandSubmission, CoreConnectionState, CoreLogEntry,
  CoreNode, MqttConnectionState, TuyaConnectionState, TuyaDiscoveredLanDevice,
} from '@ruangkit/contracts';
import { AppError, validationError } from '../domain/errors.ts';
import type {
  CloudCoreStateEnvelope, CoreConfigureInput, CoreConsoleResult, CoreDbInspection,
  CoreStateSnapshot, CoreZigbeeDeviceEvent, ICloudMqttBridge, IncomingMqttPacket,
  IRuangKitCoreClient, TuyaCloudConfig, TuyaCloudDeviceSnapshot, TuyaLanDiscoveryOptions,
  TuyaLanDiscoveryResult, TuyaLocalConnectResult, TuyaLocalDataEvent, TuyaLocalDeviceConfig,
} from '../domain/ports.ts';
import {
  buildTuyaDiscoveryBody,
  discoverTuyaLanViaCloudMqtt,
  parseHttpDiscoveryResponse,
  type HttpDiscoveryPayload,
} from './coreClient/tuyaDiscovery.ts';
import {
  getCoreCommandJournal,
  refreshTuyaCloudDeviceRequest,
  sendCanonicalDeviceCommand,
  tuyaCloudHttpRequest,
  tuyaIrHttpRequest,
  verifyTuyaCloudRequest,
} from './coreClient/tuyaRequests.ts';
import { createPinnedPublicDispatcher, isValidCoreKey, validateCoreUrl, validateResolvedPublicHost, validateTuyaLocalIp } from './envConfig.ts';
import { CoreClientBase } from './coreClient/base.ts';
import {
  CORE_HEALTH_INTERVAL_MS,
  CORE_HEALTH_TIMEOUT_MS,
  CORE_MQTT_HEARTBEAT_TTL_MS,
  runCoreHealthProbe,
  validateIncomingCoreIdentity,
} from './coreClient/health.ts';
import {
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
  CoreHttpTransportError,
  performCoreHttpRequest,
} from './coreClient/http.ts';
export class RuangKitCoreClient extends CoreClientBase implements IRuangKitCoreClient {
  private applySnapshotMetadata(data: CoreStateSnapshot, latencyMs?: number, heartbeatIso?: string): void {
    const incomingKey = data.coreKey?.trim();
    const validIncoming = incomingKey && isValidCoreKey(incomingKey) ? incomingKey : undefined;
    if (this.coreKey || validIncoming) {
      try {
        const adopted = validateIncomingCoreIdentity(this.coreKey, validIncoming, Boolean(this.coreKey));
        if (adopted) this.coreKey = adopted;
      } catch (err) {
        this.identityMismatch = true;
        this.probeGen += 1;
        this.emitStatus({
          status: 'error',
          error: err instanceof Error ? err.message : 'Core identity mismatch.',
        });
        throw err;
      }
    }
    this.identityMismatch = false;
    if (data.cloudMqttStatus) {
      this.cloudMqttStatus = data.cloudMqttStatus;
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
    this.lastVerifiedAtMs = Date.now();
    this.emitStatus({
      status: 'connected',
      version: data.version,
      uptimeSec: data.uptimeSec,
      tuyaLocalOnline: data.tuyaLocalOnline ?? 0,
      zigbeeOnline: Boolean(data.zigbeeOnline),
      ...(latencyMs !== undefined ? { latencyMs } : {}),
      lastHeartbeatIso: heartbeatIso || nowIso(),
      error: undefined,
    });
  }
  ingestCloudMqttState(
    envelope: CloudCoreStateEnvelope,
    topicCoreKey = envelope.coreKey
  ): CoreStateSnapshot | undefined {
    if (this.transportMode === 'http') return undefined;
    if (
      !isValidCoreKey(topicCoreKey) ||
      topicCoreKey !== this.coreKey ||
      envelope.coreKey !== topicCoreKey ||
      (envelope.snapshot?.coreKey && envelope.snapshot.coreKey !== topicCoreKey)
    ) {
      return undefined;
    }
    if (!envelope.online) {
      this.lastMqttHeartbeatIso = undefined;
      this.probeGen += 1;
      this.emitStatus({
        status: 'disconnected',
        lastHeartbeatIso: envelope.timestamp || nowIso(),
        error: 'Core offline on Cloud MQTT Broker.',
      });
      return undefined;
    }
    const heartbeatAt = envelope.timestamp || nowIso();
    this.lastMqttHeartbeatIso = heartbeatAt;
    if (envelope.snapshot) {
      this.probeGen += 1;
      this.applySnapshotMetadata(envelope.snapshot, undefined, heartbeatAt);
      return envelope.snapshot;
    }
    this.probeGen += 1;
    this.emitStatus({
      status: 'connected',
      lastHeartbeatIso: heartbeatAt,
      error: undefined,
    });
    return undefined;
  }
  markCloudMqttPresence(online: boolean): void {
    if (this.transportMode === 'http') return;
    const nextStatus: CoreConnectionState['status'] = online ? 'connected' : 'disconnected';
    const nextError = online ? undefined : 'Core offline on Cloud MQTT Broker.';
    const now = nowIso();
    this.lastMqttHeartbeatIso = online ? now : undefined;
    if (this.status.status === nextStatus && this.status.error === nextError) {
      this.status = {
        ...this.status,
        lastHeartbeatIso: now,
      };
      return;
    }
    this.probeGen += 1;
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
      identityMismatch: this.identityMismatch,
      mqttStatus: this.mqttStatus,
      cloudMqttStatus: this.cloudMqttStatus,
      tuyaStatus: this.tuyaStatus,
      zigbeePermitJoinSeconds: this.zigbeePermitJoinSeconds,
      cachedLogs: this.cachedLogs,
    };
    try {
      return await this.configureCandidate(config, traceparent);
    } catch (error) {
      this.probeGen += 1;
      this.name = previous.name;
      this.coreKey = previous.coreKey;
      this.transportMode = previous.transportMode;
      this.identityMismatch = previous.identityMismatch;
      const startupRecovery = previous.status.status === 'unconfigured';
      if (startupRecovery) {
        this.httpBaseUrl = this.httpBaseUrl ?? previous.httpBaseUrl;
        this.token = this.token ?? previous.token;
      } else {
        this.httpBaseUrl = previous.httpBaseUrl;
        this.token = previous.token;
      }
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
      config.transportMode === 'http' || config.transportMode === 'cloud-mqtt' || config.transportMode === 'hybrid'
        ? config.transportMode
        : config.transportMode === 'cloud-mqtt' && !hasUrl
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
      const brokerStatus = this.ownerId ? this.cloudMqtt?.getStatus(this.ownerId) : undefined;
      const brokerOnline = brokerStatus?.status === 'connected';
      const coreOnline = Boolean(brokerStatus?.connectedCoreKeys.includes(this.coreKey));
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
        await this.cloudMqtt?.publishCoreCommand(this.coreKey, 'state:sync', {}, traceparent, this.ownerId).catch(() => {});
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
    this.probeGen += 1;
    this.lastVerifiedAtMs = 0;
    this.identityMismatch = false;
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

  async checkHealth(opts?: { intervalMs?: number; timeoutMs?: number; mqttTtlMs?: number }): Promise<void> {
    if (this.activeHealthCheck) return this.activeHealthCheck;
    const gen = this.probeGen;
    const probeSeq = ++this.statusSeq;
    const run = runCoreHealthProbe({
      httpBaseUrl: this.httpBaseUrl,
      token: this.token,
      name: this.name,
      allowLoopbackForTest: this.allowLoopbackForTest,
      transportMode: this.transportMode,
      status: this.status,
      lastVerifiedAtMs: this.lastVerifiedAtMs,
      intervalMs: opts?.intervalMs ?? CORE_HEALTH_INTERVAL_MS,
      timeoutMs: opts?.timeoutMs ?? CORE_HEALTH_TIMEOUT_MS,
      mqttTtlMs: opts?.mqttTtlMs ?? CORE_MQTT_HEARTBEAT_TTL_MS,
      isCurrentGen: () => this.probeGen === gen && probeSeq >= this.latestStatusSeq,
      isHybridMqttHealthy: () => this.isHybridMqttHealthy(opts?.mqttTtlMs ?? CORE_MQTT_HEARTBEAT_TTL_MS),
      onSuccess: (data, latencyMs) => this.applySnapshotMetadata(data, latencyMs),
      onStatusChange: (patch) => this.emitStatus(patch, probeSeq),
    }).finally(() => {
      if (this.activeHealthCheck === run) this.activeHealthCheck = null;
    });
    this.activeHealthCheck = run;
    return run;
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

    const gen = this.probeGen;
    const syncSeq = ++this.statusSeq;
    const { data, latencyMs } = await performCoreHttpRequest<CoreStateSnapshot>({
      baseUrl: this.httpBaseUrl!,
      token: this.token!,
      name: this.name,
      allowLoopbackForTest: this.allowLoopbackForTest,
      method: 'GET',
      path: '/api/v1/state',
      traceparent,
      timeoutMs: 10_000,
    });
    if (this.probeGen !== gen || syncSeq < this.latestStatusSeq) {
      throw new AppError(
        409,
        'Stale Core Response',
        'Core state changed while sync was in progress; discarding stale snapshot.',
        'stale-core-response'
      );
    }
    this.latestStatusSeq = syncSeq;
    this.applySnapshotMetadata(data, latencyMs);
    if (this.identityMismatch) {
      throw new AppError(
        409,
        'Core Identity Mismatch',
        'Responding Core identity does not match registered Core Key.',
        'core-identity-mismatch'
      );
    }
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
      allowCloudFallback: false,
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
      ...(config.enabled !== undefined ? { enabled: config.enabled } : {}),
      ...(config.localDailyBudget !== undefined ? { localDailyBudget: config.localDailyBudget } : {}),
      ...(config.refreshCooldownSeconds !== undefined ? { refreshCooldownSeconds: config.refreshCooldownSeconds } : {}),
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

  async sendTuyaCloudCommands(deviceId: string, commands: Array<{ code: string; value: unknown }>, traceparent = createTraceparent()): Promise<void> {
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

  private latestDiscoverySeq = 0;

  async discoverTuyaLan(traceparent = createTraceparent(), options?: TuyaLanDiscoveryOptions): Promise<TuyaLanDiscoveryResult> {
    const body = buildTuyaDiscoveryBody(options);
    const requestedTimeoutMs = typeof body.timeoutMs === 'number' ? body.timeoutMs : 10_000;
    const deadlineMs = Date.now() + Math.min(requestedTimeoutMs + 7_000, 32_000);
    const seq = ++this.latestDiscoverySeq;
    const updateStatus = (result: TuyaLanDiscoveryResult) => {
      if (seq === this.latestDiscoverySeq) this.tuyaStatus = { ...this.tuyaStatus, discoveredLan: result.devices, discoveryDiagnostics: result.diagnostics };
    };
    const runMqtt = () => discoverTuyaLanViaCloudMqtt({ cloudMqtt: this.cloudMqtt, coreKey: this.coreKey, coreName: this.name, ownerId: this.ownerId, traceparent, body, deadlineMs, onResult: updateStatus, dispatchCloudCommand: (_a, p, tp) => this.dispatchCloudCommand('tuya:local:discover', p, tp) });
    if (!this.httpBaseUrl && this.canDispatchViaCloudMqtt()) return runMqtt();
    try {
      const remainingMs = Math.max(100, deadlineMs - Date.now());
      const { data } = await this.request<HttpDiscoveryPayload>('POST', '/api/v1/tuya/discover', traceparent, body, remainingMs);
      const result = parseHttpDiscoveryResponse(data);
      updateStatus(result);
      return result;
    } catch (err) {
      if (err instanceof CoreHttpTransportError && this.canFallbackViaCloudMqtt()) return runMqtt();
      throw err;
    }
  }

  async connectTuyaLocal(
    config: TuyaLocalDeviceConfig,
    traceparent = createTraceparent()
  ): Promise<TuyaLocalConnectResult> {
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
      localKey: config.localKey?.trim() ?? '',
      ip: config.ip?.trim() || undefined,
      version: config.version,
      name: config.name,
      dpIndex: config.dpIndex,
      dpCode: config.dpCode,
      ...(config.importCloudKey ? { importCloudKey: true } : {}),
      ...(config.irProfile ? { irProfile: config.irProfile } : {}),
      ...(config.productKey ? { productKey: config.productKey } : {}),
      ...(config.productId ? { productId: config.productId } : {}),
      ...(config.firmware ? { firmware: config.firmware } : {}),
      ...(config.profileId ? { profileId: config.profileId } : {}),
    };
    if (!this.httpBaseUrl && this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:local:connect', body, traceparent);
      return { deviceId: config.deviceId.trim(), dps: {} };
    }
    const { data } = await this.requestWithCloudFallback<{
      dps?: Record<string, unknown>;
      deviceId?: string;
      canonicalDeviceId?: string;
      capabilities?: TuyaLocalConnectResult['capabilities'];
      version?: string;
      connectionState?: string;
    }>({
      method: 'POST',
      path: '/api/v1/tuya/connect',
      traceparent,
      body,
      timeoutMs: 25_000,
      allowCloudFallback: false,
      cloudAction: 'tuya:local:connect',
      cloudPayload: body,
      fallbackData: { dps: {} },
    });
    return {
      deviceId: typeof data.deviceId === 'string' && data.deviceId ? data.deviceId : config.deviceId.trim(),
      ...(typeof data.canonicalDeviceId === 'string' && data.canonicalDeviceId
        ? { canonicalDeviceId: data.canonicalDeviceId }
        : {}),
      ...(Array.isArray(data.capabilities) ? { capabilities: data.capabilities } : {}),
      dps: data.dps && typeof data.dps === 'object' && !Array.isArray(data.dps) ? data.dps : {},
      ...(typeof data.version === 'string' ? { version: data.version } : {}),
      ...(typeof data.connectionState === 'string' ? { connectionState: data.connectionState } : {}),
    };
  }

  async disconnectTuyaLocal(deviceId: string, traceparent = createTraceparent()): Promise<void> {
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:local:disconnect', { deviceId }, traceparent);
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'DELETE',
      path: `/api/v1/tuya/devices/${encodeURIComponent(deviceId)}`,
      allowCloudFallback: false,
      traceparent,
      cloudAction: 'tuya:local:disconnect',
      cloudPayload: { deviceId },
      fallbackData: { ok: true },
    });
  }

  async setTuyaLocalDps(deviceId: string, dpIndex: number, value: unknown, traceparent = createTraceparent()): Promise<void> {
    const body = { deviceId, dpIndex, value };
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('tuya:dps', body, traceparent);
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v1/tuya/dps',
      allowCloudFallback: false,
      traceparent,
      body,
      cloudAction: 'tuya:dps',
      cloudPayload: body,
      fallbackData: { ok: true },
    });
  }

  async sendDeviceCommand(canonicalDeviceId: string, capabilityId: string, value: unknown, traceparent = createTraceparent(), endpoint?: string): Promise<CoreCommandSubmission> {
    return sendCanonicalDeviceCommand((m, p, t, b, ms) => this.request(m, p, t, b, ms), Boolean(this.httpBaseUrl), canonicalDeviceId, capabilityId, value, traceparent, endpoint);
  }

  async getCommandStatus(commandId: string, traceparent = createTraceparent()): Promise<CoreCommandSubmission> {
    return getCoreCommandJournal((m, p, t, b, ms) => this.request(m, p, t, b, ms), Boolean(this.httpBaseUrl), commandId, traceparent);
  }

  async tuyaIrRequest<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body: unknown, traceparent = createTraceparent()): Promise<{ status: number; data: T; latencyMs: number }> {
    return tuyaIrHttpRequest<T>((m, p, t, b, ms) => this.request(m, p, t, b, ms), Boolean(this.httpBaseUrl), method, path, body, traceparent);
  }

  async tuyaCloudRequest<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body: unknown, traceparent = createTraceparent()): Promise<{ status: number; data: T }> {
    return tuyaCloudHttpRequest<T>((m, p, t, b, ms) => this.request(m, p, t, b, ms), Boolean(this.httpBaseUrl), method, path, body, traceparent);
  }

  async refreshTuyaCloudDevice(canonicalDeviceId: string, options: { force?: boolean }, traceparent = createTraceparent()): Promise<unknown> {
    return refreshTuyaCloudDeviceRequest((m, p, t, b, ms) => this.request(m, p, t, b, ms), Boolean(this.httpBaseUrl), canonicalDeviceId, options, traceparent);
  }

  async verifyTuyaCloud(options: { force?: boolean }, traceparent = createTraceparent()): Promise<unknown> {
    return verifyTuyaCloudRequest((m, p, t, b, ms) => this.request(m, p, t, b, ms), Boolean(this.httpBaseUrl), options, traceparent);
  }

  async permitZigbeeJoin(seconds: number, traceparent = createTraceparent()): Promise<void> {
    if (this.canDispatchViaCloudMqtt()) {
      await this.dispatchCloudCommand('zigbee:permit-join', { seconds }, traceparent);
      this.zigbeePermitJoinSeconds = seconds;
      return;
    }
    await this.requestWithCloudFallback<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v1/zigbee/permit-join',
      allowCloudFallback: false,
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
      allowCloudFallback: false,
      traceparent,
      body,
      cloudAction: 'zigbee:command',
      cloudPayload: body,
      fallbackData: { ok: true },
    });
  }
}

export type { RuangKitCoreClientOptions } from './coreClient/base.ts';
