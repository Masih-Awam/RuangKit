import { createTraceparent, nowIso } from '@ruangkit/contracts';
import { AppError, validationError } from '../domain/errors.ts';
import type {
  CoreConnectionState,
  CoreLogEntry,
  CoreNode,
  MqttConnectionState,
} from '@ruangkit/contracts';
import type {
  CoreStateSnapshot,
  CoreZigbeeDeviceEvent,
  ICloudMqttBridge,
  ICoreRegistry,
  ICoreRepository,
  IncomingMqttPacket,
  IRuangKitCoreClient,
  TuyaLocalDataEvent,
} from '../domain/ports.ts';
import { RuangKitCoreClient } from './RuangKitCoreClient.ts';
import {
  CORE_HEALTH_INTERVAL_MS,
  CORE_HEALTH_TICK_MS,
  CORE_HEALTH_TIMEOUT_MS,
  CORE_MQTT_HEARTBEAT_TTL_MS,
} from './coreClient/health.ts';

interface RegistryOptions {
  coreRepo: ICoreRepository;
  cloudMqttBridge?: ICloudMqttBridge;
  allowLoopbackForTest?: boolean;
}

export class RuangKitCoreRegistry implements ICoreRegistry {
  private readonly coreRepo: ICoreRepository;
  private readonly cloudMqttBridge?: ICloudMqttBridge;
  private readonly clients = new Map<string, IRuangKitCoreClient>();
  private readonly owners = new Map<string, string>();
  private readonly unsubs = new Map<string, Array<() => void>>();
  private readonly allowLoopbackForTest: boolean;
  private healthTimer: ReturnType<typeof setInterval> | null = null;

  private readonly statusListeners = new Set<
    (coreId: string, status: CoreConnectionState) => void
  >();
  private readonly logListeners = new Set<(coreId: string, entry: CoreLogEntry) => void>();
  private readonly mqttPacketListeners = new Set<
    (coreId: string, packet: IncomingMqttPacket) => void
  >();
  private readonly mqttStatusListeners = new Set<
    (coreId: string, status: MqttConnectionState) => void
  >();
  private readonly tuyaDataListeners = new Set<
    (coreId: string, event: TuyaLocalDataEvent) => void
  >();
  private readonly tuyaConnListeners = new Set<
    (coreId: string, deviceId: string, online: boolean) => void
  >();
  private readonly zigbeeDataListeners = new Set<
    (coreId: string, event: CoreZigbeeDeviceEvent) => void
  >();
  private readonly snapshotListeners = new Set<
    (coreId: string, snapshot: CoreStateSnapshot) => void
  >();

  constructor(options: RegistryOptions) {
    this.coreRepo = options.coreRepo;
    this.cloudMqttBridge = options.cloudMqttBridge;
    this.allowLoopbackForTest = Boolean(options.allowLoopbackForTest);
  }

  async init(): Promise<void> {
    const savedCores = await this.coreRepo.list();
    for (const saved of savedCores) {
      if (saved.ownerId) {
        this.owners.set(saved.id, saved.ownerId);
      }
      this.registerClient(
        new RuangKitCoreClient({
          id: saved.id,
          ownerId: saved.ownerId,
          name: saved.name,
          url: saved.url,
          token: saved.token,
          coreKey: saved.coreKey,
          transportMode: saved.transportMode,
          cloudMqtt: this.cloudMqttBridge,
          allowLoopbackForTest: this.allowLoopbackForTest,
        })
      );
    }
    this.startHealthMonitor();
  }

  startHealthMonitor(
    tickMs = CORE_HEALTH_TICK_MS,
    intervalMs = CORE_HEALTH_INTERVAL_MS,
    timeoutMs = CORE_HEALTH_TIMEOUT_MS,
    mqttTtlMs = CORE_MQTT_HEARTBEAT_TTL_MS
  ): void {
    this.stopHealthMonitor();
    this.healthTimer = setInterval(() => {
      void this.runHealthChecksOnce({ intervalMs, timeoutMs, mqttTtlMs });
    }, tickMs);
    this.healthTimer.unref();
  }

  stopHealthMonitor(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  async runHealthChecksOnce(opts?: {
    intervalMs?: number;
    timeoutMs?: number;
    mqttTtlMs?: number;
  }): Promise<void> {
    const clients = Array.from(this.clients.values());
    await Promise.allSettled(
      clients.map((client) => client.checkHealth?.(opts) ?? Promise.resolve())
    );
  }

  private registerClient(client: IRuangKitCoreClient): void {
    const coreId = client.id;
    this.clients.set(coreId, client);
    const hooks = [
      client.onStatus((status) => {
        void (async () => {
          const existing = await this.coreRepo.findById(coreId);
          if (existing) {
            const latestKey = client.getCoreKey();
            const latestMode = client.getTransportMode();
            if (latestKey !== existing.coreKey || latestMode !== existing.transportMode) {
              await this.coreRepo.upsert({
                ...existing,
                coreKey: latestKey,
                transportMode: latestMode,
                updatedAt: nowIso(),
              });
            }
          }
        })().catch(() => {});
        for (const l of this.statusListeners) l(coreId, status);
      }),
      client.onLog((entry) => {
        void (async () => {
          if (await this.coreRepo.findById(coreId)) {
            await this.coreRepo.appendLog(coreId, entry);
          }
        })().catch(() => {});
        for (const l of this.logListeners) l(coreId, entry);
      }),
      client.onMqttPacket((pkt) => {
        for (const l of this.mqttPacketListeners) l(coreId, pkt);
      }),
      client.onMqttStatus((st) => {
        for (const l of this.mqttStatusListeners) l(coreId, st);
      }),
      client.onTuyaLocalData((evt) => {
        for (const l of this.tuyaDataListeners) l(coreId, evt);
      }),
      client.onTuyaLocalConnection((deviceId, online) => {
        for (const l of this.tuyaConnListeners) l(coreId, deviceId, online);
      }),
      client.onZigbeeData((evt) => {
        for (const l of this.zigbeeDataListeners) l(coreId, evt);
      }),
      client.onSnapshot((snap) => {
        void (async () => {
          const existing = await this.coreRepo.findById(coreId);
          if (existing) {
            for (const entry of Array.isArray(snap.logs) ? snap.logs : []) {
              await this.coreRepo.appendLog(coreId, entry);
            }
            const latestKey = client.getCoreKey();
            const latestMode = client.getTransportMode();
            if (latestKey !== existing.coreKey || latestMode !== existing.transportMode) {
              await this.coreRepo.upsert({
                ...existing,
                coreKey: latestKey,
                transportMode: latestMode,
                updatedAt: nowIso(),
              });
            }
          }
        })().catch(() => {});
        for (const l of this.snapshotListeners) l(coreId, snap);
      }),
    ];
    this.unsubs.set(coreId, hooks);
  }

  private unregisterClient(coreId: string): void {
    const hooks = this.unsubs.get(coreId) ?? [];
    for (const unsub of hooks) unsub();
    this.unsubs.delete(coreId);
    const client = this.clients.get(coreId);
    if (client) {
      client.disconnect();
      this.clients.delete(coreId);
    }
  }

  closeAll(): void {
    this.stopHealthMonitor();
    for (const coreId of [...this.clients.keys()]) {
      this.unregisterClient(coreId);
    }
    this.unsubs.clear();
  }

  listNodes(deviceCountByCore: ReadonlyMap<string, number> = new Map()): CoreNode[] {
    return Array.from(this.clients.values()).map((c) =>
      c.getNodeSummary(deviceCountByCore.get(c.id) ?? 0)
    );
  }

  async listNodesForOwner(ownerId: string, deviceCountByCore: ReadonlyMap<string, number> = new Map()): Promise<CoreNode[]> {
    const records = await this.coreRepo.listByOwner(ownerId);
    return records.flatMap((record) => {
      const client = this.clients.get(record.id);
      return client ? [client.getNodeSummary(deviceCountByCore.get(record.id) ?? 0)] : [];
    });
  }

  getClient(coreId: string): IRuangKitCoreClient | undefined {
    return this.clients.get(coreId);
  }

  getOwnerId(coreId: string): string | undefined {
    return this.owners.get(coreId);
  }

  findClientByCoreKey(coreKey: string): IRuangKitCoreClient | undefined {
    const clean = coreKey.trim();
    if (!clean) return undefined;
    let match: IRuangKitCoreClient | undefined;
    for (const client of this.clients.values()) {
      if (client.getCoreKey() !== clean) continue;
      if (match) return undefined;
      match = client;
    }
    return match;
  }

  getDefaultCoreId(): string {
    return this.clients.keys().next().value || '';
  }

  async addOrConfigureCore(
    input: {
      id?: string;
      name?: string;
      url?: string;
      token?: string;
      coreKey?: string;
      transportMode?: 'http' | 'cloud-mqtt' | 'hybrid';
      ownerId?: string;
    },
    traceparent = createTraceparent()
  ): Promise<{ client: IRuangKitCoreClient; snapshot?: CoreStateSnapshot }> {
    const requestedId = input.id?.trim();
    const isNew = !requestedId || !this.clients.has(requestedId);
    const targetId =
      requestedId ||
      `core-${crypto.randomUUID()}`;

    const existingRecord = await this.coreRepo.findById(targetId);
    if (input.ownerId && existingRecord && existingRecord.ownerId !== input.ownerId) {
      throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
    }
    const resolvedName =
      input.name?.trim() || existingRecord?.name || `Core ${this.clients.size + 1}`;
    const resolvedUrl = input.url?.trim() || '';
    const existingUrl = existingRecord?.url?.trim() || '';
    let originChanged = false;
    if (existingUrl && resolvedUrl) {
      try {
        originChanged = new URL(existingUrl).origin !== new URL(resolvedUrl).origin;
      } catch {
        originChanged = true;
      }
    }
    if (originChanged && !input.token?.trim()) {
      throw validationError('A new Core token is required when the Core URL changes.', {
        token: 'Re-enter the Core token for the new URL.',
      });
    }
    const resolvedToken = input.token?.trim() || (originChanged ? '' : existingRecord?.token || '');
    const resolvedCoreKey = input.coreKey?.trim() || existingRecord?.coreKey || '';
    if (resolvedCoreKey) {
      const duplicate = [...this.clients.values()].find(
        (candidate) => candidate.id !== targetId && candidate.getCoreKey() === resolvedCoreKey
      );
      if (duplicate) {
        throw new AppError(409, 'Conflict', 'Core Key is already assigned to another Core.', 'core-key-conflict');
      }
    }
    const resolvedMode: 'http' | 'cloud-mqtt' | 'hybrid' =
      resolvedUrl && resolvedCoreKey
        ? (input.transportMode === 'http' || input.transportMode === 'cloud-mqtt' || input.transportMode === 'hybrid'
            ? input.transportMode
            : 'hybrid')
        : resolvedUrl
          ? 'http'
          : input.transportMode === 'cloud-mqtt' || resolvedCoreKey
            ? 'cloud-mqtt'
            : 'http';

    let client = this.clients.get(targetId);
    if (!client) {
      client = new RuangKitCoreClient({
        id: targetId,
        ownerId: input.ownerId,
        name: resolvedName,
        coreKey: resolvedCoreKey,
        transportMode: resolvedMode,
        cloudMqtt: this.cloudMqttBridge,
        allowLoopbackForTest: this.allowLoopbackForTest,
      });
      this.registerClient(client);
    }

    try {
      const configuredSnapshot = await client.configure(
        {
          name: resolvedName,
          url: resolvedUrl,
          token: resolvedToken,
          coreKey: resolvedCoreKey,
          transportMode: resolvedMode,
        },
        traceparent
      );

      if (resolvedMode === 'cloud-mqtt') {
        const ts = nowIso();
        const ownerId = existingRecord?.ownerId || input.ownerId || '';
        await this.coreRepo.upsert({
          id: targetId,
          ownerId,
          name: client.getName(),
          url: '',
          token: '',
          coreKey: client.getCoreKey() || resolvedCoreKey,
          transportMode: 'cloud-mqtt',
          createdAt: existingRecord?.createdAt ?? ts,
          updatedAt: ts,
        });
        if (ownerId) this.owners.set(targetId, ownerId);
        return { client };
      }

      const snapshot = configuredSnapshot;
      if (!snapshot) throw new Error('Core configure completed without a state snapshot.');

      const ts = nowIso();
      const ownerId = existingRecord?.ownerId || input.ownerId || '';
      await this.coreRepo.upsert({
        id: targetId,
        ownerId,
        name: client.getName(),
        url: resolvedUrl,
        token: resolvedToken,
        coreKey: client.getCoreKey() || resolvedCoreKey,
        transportMode: client.getTransportMode(),
        createdAt: existingRecord?.createdAt ?? ts,
        updatedAt: ts,
      });
      if (ownerId) this.owners.set(targetId, ownerId);
      for (const entry of Array.isArray(snapshot.logs) ? snapshot.logs : []) {
        this.coreRepo.appendLog(targetId, entry);
      }

      return { client, snapshot };
    } catch (err) {
      if (isNew) {
        this.unregisterClient(targetId);
      }
      throw err;
    }
  }

  async removeCore(coreId: string): Promise<boolean> {
    const existed = this.clients.has(coreId) || Boolean(await this.coreRepo.findById(coreId));
    if (!existed) return false;
    await this.coreRepo.delete(coreId);
    this.unregisterClient(coreId);
    this.owners.delete(coreId);
    return true;
  }

  async getAllCachedLogs(): Promise<CoreLogEntry[]> {
    return this.coreRepo.listLogs(undefined, 160);
  }

  async clearAllCachedLogs(coreId?: string): Promise<void> {
    if (coreId) {
      this.clients.get(coreId)?.clearCachedLogs();
    } else {
      for (const client of this.clients.values()) {
        client.clearCachedLogs();
      }
    }
    await this.coreRepo.clearLogs(coreId);
  }

  onStatus(listener: (coreId: string, status: CoreConnectionState) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onLog(listener: (coreId: string, entry: CoreLogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  onMqttPacket(listener: (coreId: string, packet: IncomingMqttPacket) => void): () => void {
    this.mqttPacketListeners.add(listener);
    return () => this.mqttPacketListeners.delete(listener);
  }

  onMqttStatus(listener: (coreId: string, status: MqttConnectionState) => void): () => void {
    this.mqttStatusListeners.add(listener);
    return () => this.mqttStatusListeners.delete(listener);
  }

  onTuyaLocalData(listener: (coreId: string, event: TuyaLocalDataEvent) => void): () => void {
    this.tuyaDataListeners.add(listener);
    return () => this.tuyaDataListeners.delete(listener);
  }

  onTuyaLocalConnection(
    listener: (coreId: string, deviceId: string, online: boolean) => void
  ): () => void {
    this.tuyaConnListeners.add(listener);
    return () => this.tuyaConnListeners.delete(listener);
  }

  onZigbeeData(listener: (coreId: string, event: CoreZigbeeDeviceEvent) => void): () => void {
    this.zigbeeDataListeners.add(listener);
    return () => this.zigbeeDataListeners.delete(listener);
  }

  onSnapshot(listener: (coreId: string, snapshot: CoreStateSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }
}
