import {
  createTraceparent,
  nowIso,
  type WsClientAction,
} from '@ruangkit/contracts';
import { AppError, validationError } from '../../domain/errors.ts';
import { ingestMqttPacketIntoState } from '../telemetry/telemetryMappers.ts';
import {
  applyCoreSnapshotToState,
  applyCoreZigbeeDataToState,
  applyTuyaLocalDataToState,
  upsertTuyaCloudDevices,
} from '../telemetry/tuyaMapper.ts';
import {
  createInitialAppState,
  DEFAULT_CLOUD_MQTT_STATUS,
  DEFAULT_CORE_STATUS,
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
} from '../../domain/workspaceFactory.ts';
import type {
  CloudCoreStateEnvelope,
  CloudTelemetryBatchEnvelope,
  CoreStateSnapshot,
  CoreZigbeeDeviceEvent,
  ICloudMqttBridge,
  ICoreRegistry,
  IncomingMqttPacket,
  IRealtimeHub,
  IRuangKitCoreClient,
  IHistoryRepository,
  IUserRepository,
  IWorkspaceRepository,
  TuyaLocalDataEvent,
} from '../../domain/ports.ts';
import { isValidCoreKey } from '../../infrastructure/envConfig.ts';
import {
  publishPowerCommand,
  requireCommandCore,
  resolvePowerCommand,
} from '../../domain/deviceCommandValidation.ts';
import type { ActionOutcome, AutomationExecutionContext } from '../../domain/automationExecutor.ts';
import { AutomationRuntimeBridge } from './workspaceRuntime/AutomationRuntimeBridge.ts';
import type { ObservedSourceScope } from '../automations/AutomationEvaluator.ts';
import type {
  ActivityBadgeTone,
  ActivityLog,
  AppState,
  AutomationRule,
  CoreConnectionState,
  CoreLogEntry,
  CoreNode,
  Device,
  DeviceCategory,
  MqttPacketLog,
  TuyaLocalVersion,
  TuyaRegion,
} from '@ruangkit/contracts';

import {
  applyTuyaCommandSubmission,
  isTuyaControlDevice,
  sendTuyaSwitchControl,
  type TuyaControlOutcome,
} from '../../domain/tuyaCanonicalControl.ts';
import {
  applyTuyaJournalUpdates,
  listPendingTuyaCommands,
  readTuyaJournalUpdates,
} from '../devices/TuyaCommandReconciler.ts';
import { applyCommandFeedback } from '../../domain/commandFeedback.ts';
import { extractObservedHistorySamples, recordTopActivityIfNew } from '../../domain/historyObservationExtractor.ts';
import {
  MAX_CLOUD_TELEMETRY_PACKETS,
  capWorkspaceCollections,
  isSafeAutomationRule,
  pruneLegacyFactorySeeds,
  countDevicesByCore,
} from './workspaceRuntime/helpers.ts';
export class WorkspaceRuntimeUseCases {
  hub: IRealtimeHub | null = null;
  readonly workspaceRepo: IWorkspaceRepository;
  readonly userRepo: IUserRepository;
  readonly coreRegistry: ICoreRegistry;
  readonly cloudMqttBridge?: ICloudMqttBridge;
  readonly userMutationQueues = new Map<string, Promise<void>>();
  readonly userMutationQueueDepth = new Map<string, number>();
  readonly automationCooldowns = new Map<string, number>();
  readonly automation: AutomationRuntimeBridge;
  private readonly tuyaReconcileKeys = new Set<string>();
  private stopped = false;

  constructor(
    workspaceRepo: IWorkspaceRepository, userRepo: IUserRepository,
    coreRegistry: ICoreRegistry, cloudMqttBridge?: ICloudMqttBridge, readonly historyRepo?: IHistoryRepository
  ) {
    this.workspaceRepo = {
      ...workspaceRepo,
      get: (userId) => workspaceRepo.get(userId),
      set: async (userId, state) => {
        const capped = capWorkspaceCollections(state);
        await workspaceRepo.set(userId, capped);
      },
      entries: () => workspaceRepo.entries(),
      ensureOwnerMembership: workspaceRepo.ensureOwnerMembership
        ? (workspaceId, ownerUserId, name) => workspaceRepo.ensureOwnerMembership!(workspaceId, ownerUserId, name)
        : undefined,
      getMemberRole: workspaceRepo.getMemberRole
        ? (workspaceId, userId) => workspaceRepo.getMemberRole!(workspaceId, userId)
        : undefined,
    };
    this.userRepo = userRepo;
    this.coreRegistry = coreRegistry;
    this.cloudMqttBridge = cloudMqttBridge;
    this.automation = new AutomationRuntimeBridge(this);
  }

  get scheduler() { return this.automation.scheduler; }
  get automationContext(): AutomationExecutionContext { return this.automation.context; }

  attachRealtimeHub(hub: IRealtimeHub): void {
    this.hub = hub;
  }

  async withUserMutation<T>(userId: string, operation: () => Promise<T>): Promise<T> {
    const depth = this.userMutationQueueDepth.get(userId) ?? 0;
    if (depth >= 100) {
      throw new AppError(429, 'Too Many Requests', 'Workspace is busy; retry this update shortly.', 'workspace-busy');
    }
    this.userMutationQueueDepth.set(userId, depth + 1);
    const previous = this.userMutationQueues.get(userId);
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.userMutationQueues.set(userId, current);
    if (previous) await previous;
    try {
      return await operation();
    } finally {
      release();
      const remaining = (this.userMutationQueueDepth.get(userId) ?? 1) - 1;
      if (remaining <= 0) {
        this.userMutationQueueDepth.delete(userId);
        this.userMutationQueues.delete(userId);
      } else {
        this.userMutationQueueDepth.set(userId, remaining);
        if (this.userMutationQueues.get(userId) === current) this.userMutationQueues.delete(userId);
      }
    }
  }

  clearAutomationRuntime(userId: string, ruleId?: string): void {
    if (!ruleId) {
      for (const key of this.automationCooldowns.keys()) {
        if (key.startsWith(`${userId}:`)) this.automationCooldowns.delete(key);
      }
      return;
    }
    this.automationCooldowns.delete(`${userId}:${ruleId}`);
  }

  private readonly pendingTuyaTimers = new Set<ReturnType<typeof setTimeout>>();

  shutdownAutomationRuntime(): void {
    this.stopped = true;
    this.scheduler.stop();
    this.automationCooldowns.clear();
    for (const timer of this.pendingTuyaTimers) {
      clearTimeout(timer);
    }
    this.pendingTuyaTimers.clear();
    this.tuyaReconcileKeys.clear();
  }

  allowAutomationRun(userId: string, ruleId: string): boolean {
    const key = `${userId}:${ruleId}`;
    const now = Date.now();
    const lastRun = this.automationCooldowns.get(key) ?? 0;
    if (now - lastRun < 30_000) return false;
    if (this.automationCooldowns.size >= 4096) {
      for (const [entry, timestamp] of this.automationCooldowns) {
        if (now - timestamp >= 30_000) this.automationCooldowns.delete(entry);
      }
      while (this.automationCooldowns.size >= 4096) {
        const oldest = this.automationCooldowns.keys().next().value;
        if (oldest === undefined) break;
        this.automationCooldowns.delete(oldest);
      }
    }
    this.automationCooldowns.set(key, now);
    return true;
  }

  updateWorkspaceNowOrQueue(
    userId: string,
    update: (state: AppState) => AppState | Promise<AppState>,
    afterUpdate?: (state: AppState) => void
  ): Promise<void> {
    return this.withUserMutation(userId, async () => {
      const state = await this.workspaceRepo.get(userId);
      if (!state) return;
      const next = await update(state);
      await this.workspaceRepo.set(userId, next);
      afterUpdate?.(next);
    }).catch((err) => {
      console.error('Queued workspace update failed:', err instanceof Error ? err.message : String(err));
    });
  }

  verifyIrSavedCode(
    core: IRuangKitCoreClient,
    device: Device,
    remoteId: string,
    codeId: string,
    traceparent: string
  ) {
    return this.automation.verifyIrSavedCode(core, device, remoteId, codeId, traceparent);
  }

  async evaluateObservations(
    userId: string, before: AppState, after: AppState, traceparent: string,
    observedAtIso?: string, coreId?: string, scope?: ObservedSourceScope
  ): Promise<AppState> {
    if (this.historyRepo?.recordObservedSamples) {
      const samples = extractObservedHistorySamples(after, observedAtIso ?? '', coreId, scope);
      if (samples.length > 0) {
        await this.historyRepo.recordObservedSamples(userId, samples).catch((err) => {
          console.error('History observation recording failed:', err instanceof Error ? err.message : String(err));
        });
      }
    }
    const next = await this.automation.evaluateObservations(userId, before, after, traceparent, observedAtIso, coreId, scope);
    recordTopActivityIfNew(this.historyRepo, userId, after.activityLogs[0]?.id, next.activityLogs);
    return next;
  }

  async runAutomationActions(
    state: AppState,
    userId: string,
    actions: Parameters<typeof this.automation.runActions>[2],
    traceparent: string,
    context: AutomationExecutionContext = this.automationContext
  ): Promise<ActionOutcome> {
    return this.automation.runActions(state, userId, actions, traceparent, context);
  }

  async isWorkspaceAdmin(userId: string): Promise<boolean> {
    return Boolean(await this.userRepo.findById(userId));
  }

  ownsCore(userId: string, coreId: string): boolean {
    const ownerId = this.coreRegistry.getOwnerId?.(coreId);
    return ownerId !== undefined && ownerId === userId;
  }

  private async targetUserIdsForCore(coreId: string): Promise<string[]> {
    const ownerId = this.coreRegistry.getOwnerId?.(coreId);
    if (ownerId) return [ownerId];
    if (this.coreRegistry.getOwnerId) return [];
    const entries = await this.workspaceRepo.entries();
    return entries.map((entry) => entry.userId).filter((uid) => this.ownsCore(uid, coreId));
  }

  getOwnedCoreClient(userId: string, coreId: string): IRuangKitCoreClient | undefined {
    if (!this.ownsCore(userId, coreId)) return undefined;
    return this.coreRegistry.getClient(coreId);
  }

  async syncCoreMirrors(state: AppState, userId: string): Promise<AppState> {
    const counts = countDevicesByCore(state.devices);
    const ownerId = userId;
    const cores =
      (await this.coreRegistry.listNodesForOwner?.(ownerId, counts)) ?? this.coreRegistry.listNodes(counts);
    const ownedCoreIds = new Set(cores.map((core) => core.id));
    const scopedDevices = state.devices.filter((device) => !device.coreId || ownedCoreIds.has(device.coreId));
    const scopedState: AppState = {
      ...state,
      devices: scopedDevices,
      microcontrollers: state.microcontrollers.filter((mcu) => !mcu.coreId || ownedCoreIds.has(mcu.coreId)),
      coreLogs: state.coreLogs.filter((entry) => entry.coreId && ownedCoreIds.has(entry.coreId)),
    };
    const activeCoreId = cores.some((c) => c.id === state.activeCoreId)
      ? state.activeCoreId
      : cores[0]?.id ?? '';
    const activeNode: CoreNode | undefined =
      cores.find((c) => c.id === activeCoreId) ?? cores[0];

    const coreStatus: CoreConnectionState = activeNode
      ? {
          status: activeNode.status,
          transportMode: activeNode.transportMode,
          coreKey: activeNode.coreKey,
          urlSet: activeNode.urlSet,
          urlDisplay: activeNode.urlDisplay,
          tokenSet: activeNode.tokenSet,
          version: activeNode.version,
          uptimeSec: activeNode.uptimeSec,
          tuyaLocalOnline: activeNode.tuyaStatus.localDevicesOnline,
          zigbeeOnline: activeNode.zigbeeOnline,
          latencyMs: activeNode.latencyMs,
          lastHeartbeatIso: activeNode.lastHeartbeatIso,
          error: activeNode.error,
        }
      : { ...DEFAULT_CORE_STATUS };

    const mqttStatus = activeNode?.mqttStatus ?? { ...DEFAULT_MQTT_STATUS };
    const tuyaStatus = activeNode
      ? { ...activeNode.tuyaStatus }
      : { ...DEFAULT_TUYA_STATUS, discoveredLan: state.tuyaStatus.discoveredLan };
    const persistedCloudMqtt = this.cloudMqttBridge?.getPersistedConfig(ownerId);
    const cloudMqtt = persistedCloudMqtt?.ownerId === ownerId
      ? this.cloudMqttBridge?.getStatus(ownerId) ?? state.cloudMqtt
      : { ...DEFAULT_CLOUD_MQTT_STATUS };

    return {
      ...scopedState,
      activeCoreId,
      cores,
      coreStatus,
      cloudMqtt,
      mqttStatus,
      tuyaStatus,
      zigbee: {
        ...state.zigbee,
        connected: Boolean(activeNode?.zigbeeOnline),
        brokerUrl: mqttStatus.brokerUrl,
        coordinator: activeNode?.name || 'No Core',
        permitJoinSeconds: activeNode?.zigbeePermitJoinSeconds ?? 0,
      },
      profile: {
        ...state.profile,
        mqttBrokerHost: cloudMqtt.brokerUrl || mqttStatus.brokerUrl || '',
      },
    };
  }

  requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient {
    const client =
      (coreId ? this.getOwnedCoreClient(userId, coreId) : undefined) ??
      this.getOwnedCoreClient(
        userId,
        (this.coreRegistry.listNodes(new Map()).find((n) => this.ownsCore(userId, n.id))?.id ??
          (this.coreRegistry.listNodesForOwner ? '' : this.coreRegistry.getDefaultCoreId()))
      );
    if (!client) {
      throw new AppError(400, 'Core Unavailable', 'Add a RuangKitCore node first.', 'core-missing');
    }
    return client;
  }

  async getOrCreateWorkspace(userId: string): Promise<AppState> {
    let state = await this.workspaceRepo.get(userId);
    if (!state) {
      const user = await this.userRepo.findById(userId);
      const cores = (await this.coreRegistry.listNodesForOwner?.(userId)) ?? this.coreRegistry.listNodes(new Map());
      const defaultCoreId = cores[0]?.id ?? '';
      state = createInitialAppState(
        {
          name: user?.name ?? 'User',
          email: user?.email ?? 'user@ruangkit.io',
        },
        cores,
        defaultCoreId
      );
      const allLogs = await this.coreRegistry.getAllCachedLogs();
      state = {
        ...state,
        coreLogs: allLogs.filter((entry) => cores.some((core) => core.id === entry.coreId)),
      };
      state = await this.syncCoreMirrors(state, userId);
      await this.workspaceRepo.set(userId, state);
      await this.workspaceRepo.ensureOwnerMembership?.(userId, userId, `${user?.name ?? 'Personal'}'s Workspace`);
      return state;
    }

    const pruned = pruneLegacyFactorySeeds(state);
    if (pruned.changed) {
      const synced = capWorkspaceCollections(await this.syncCoreMirrors(pruned.nextState, userId));
      await this.workspaceRepo.set(userId, synced);
      return synced;
    }
    const synced = capWorkspaceCollections(await this.syncCoreMirrors(state, userId));
    if (JSON.stringify(synced) !== JSON.stringify(state)) await this.workspaceRepo.set(userId, synced);
    return synced;
  }

  async handleCoreStatusUpdate(coreId: string, status: CoreConnectionState): Promise<void> {
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.updateWorkspaceNowOrQueue(
        userId,
        async (state) => {
          const priorCore = state.cores.find((c) => c.id === coreId);
          const next = await this.syncCoreMirrors(state, userId);
          if (!priorCore || priorCore.status === status.status) {
            return next;
          }
          const coreName = priorCore.name || 'Core';
          let notice: AppState['notifications'][number] | null = null;
          if (priorCore.status === 'connected' && (status.status === 'disconnected' || status.status === 'error')) {
            notice = {
              id: `notif-core-${coreId}-${Date.now()}`,
              title: 'Core offline',
              message: `${coreName} is ${status.status === 'error' ? 'unreachable (auth/identity error)' : 'offline'}${status.error ? `: ${status.error}` : '.'}`,
              timestamp: nowIso(),
              read: false,
              tone: 'warning',
            };
          } else if ((priorCore.status === 'disconnected' || priorCore.status === 'error') && status.status === 'connected') {
            notice = {
              id: `notif-core-${coreId}-${Date.now()}`,
              title: 'Core reconnected',
              message: `${coreName} is back online.`,
              timestamp: nowIso(),
              read: false,
              tone: 'success',
            };
          }
          return notice
            ? capWorkspaceCollections({ ...next, notifications: [notice, ...next.notifications] })
            : next;
        },
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  async handleCoreLog(coreId: string, entry: CoreLogEntry): Promise<void> {
    const tagged = { ...entry, coreId };
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.updateWorkspaceNowOrQueue(
        userId,
        async (state) => await this.syncCoreMirrors({
          ...state,
          coreLogs: [tagged, ...state.coreLogs].slice(0, 160),
        }, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  async handleCoreSnapshot(coreId: string, snapshot: CoreStateSnapshot): Promise<void> {
    const traceparent = createTraceparent();
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.withUserMutation(userId, async () => {
        const before = await this.workspaceRepo.get(userId);
        if (!before) return;
        const mappedAfter = await this.syncCoreMirrors(
          applyCoreSnapshotToState(before, snapshot, traceparent, coreId), userId
        );
        await this.workspaceRepo.set(userId, mappedAfter);
        const scope = this.automation.snapshotObservationScope(mappedAfter, snapshot, coreId);
        const nextState = scope.targetIds.size > 0
          ? await this.evaluateObservations(userId, before, mappedAfter, traceparent, '', coreId, scope)
          : mappedAfter;
        await this.workspaceRepo.set(userId, nextState);
        this.hub?.broadcastWorkspaceState(userId, nextState, traceparent);
      }).catch(() => undefined);
    }
  }

  async handleCoreZigbeeData(coreId: string, event: CoreZigbeeDeviceEvent): Promise<void> {
    const traceparent = createTraceparent();
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.withUserMutation(userId, async () => {
        const before = await this.workspaceRepo.get(userId);
        if (!before) return;
        const { nextState, eventLog } = applyCoreZigbeeDataToState(before, { ...event, coreId }, traceparent);
        const mappedAfter = await this.syncCoreMirrors(nextState, userId);
        await this.workspaceRepo.set(userId, mappedAfter);
        const finalized = await this.evaluateObservations(userId, before, mappedAfter, traceparent, event.receivedAtIso, coreId, {
          coreId, targetIds: new Set([eventLog.deviceId]), observedKeys: new Set(Object.keys(eventLog.metrics)),
        });
        await this.workspaceRepo.set(userId, finalized);
        this.hub?.broadcastTelemetryDelta(userId, eventLog, finalized);
      }).catch(() => undefined);
    }
  }

  async handleTuyaLocalData(coreId: string, event: TuyaLocalDataEvent): Promise<void> {
    const traceparent = createTraceparent();
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.withUserMutation(userId, async () => {
        const before = await this.workspaceRepo.get(userId);
        if (!before) return;
        const { nextState, eventLog } = applyTuyaLocalDataToState(
          before, { ...event, coreId }, undefined, traceparent
        );
        const mappedAfter = await this.syncCoreMirrors(nextState, userId);
        await this.workspaceRepo.set(userId, mappedAfter);
        const matched = mappedAfter.devices.find((d) =>
          d.coreId === coreId && d.tuyaDeviceId === event.deviceId && (d.tuyaSource ?? d.tuyaMode) === 'local'
        );
        const finalized = await this.evaluateObservations(userId, before, mappedAfter, traceparent, event.receivedAtIso, coreId, {
          coreId, targetIds: new Set(matched ? [matched.id] : []), observedKeys: new Set(Object.keys(eventLog.metrics)),
        });
        await this.workspaceRepo.set(userId, finalized);
        this.hub?.broadcastTelemetryDelta(userId, eventLog, finalized);
      }).catch(() => undefined);
    }
  }

  async handleTuyaLocalConnectionChange(coreId: string, deviceId: string, online: boolean): Promise<void> {
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.updateWorkspaceNowOrQueue(
        userId,
        async (state) => await this.syncCoreMirrors({
          ...state,
          devices: state.devices.map((d) =>
            d.tuyaDeviceId === deviceId &&
            d.coreId === coreId &&
            (d.tuyaSource ?? d.tuyaMode) === 'local' &&
            d.protocol === 'tuya_local'
              ? { ...d, online }
              : d
          ),
        }, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  async handleMqttStatusUpdate(coreId: string): Promise<void> {
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.updateWorkspaceNowOrQueue(
        userId,
        async (state) => await this.syncCoreMirrors(state, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  async handleCloudMqttStatus(workspaceId?: string): Promise<void> {
    if (!workspaceId) return;
    await this.updateWorkspaceNowOrQueue(
      workspaceId,
      async (state) => await this.syncCoreMirrors(state, workspaceId),
      (next) => this.hub?.broadcastWorkspaceState(workspaceId, next)
    );
  }

  async handleCloudCoreState(coreKey: string, envelope: CloudCoreStateEnvelope, workspaceId?: string): Promise<void> {
    const client = this.coreRegistry.findClientByCoreKey(coreKey);
    const traceparent = createTraceparent();
    const snapshot = client?.ingestCloudMqttState(envelope, coreKey);
    if (!client) return;

    const targets = (await this.targetUserIdsForCore(client.id)).filter((userId) => !workspaceId || userId === workspaceId);
    for (const userId of targets) {
      await this.withUserMutation(userId, async () => {
        const before = await this.workspaceRepo.get(userId);
        if (!before) return;
        const mappedAfter = await this.syncCoreMirrors(
          snapshot ? applyCoreSnapshotToState(before, snapshot, traceparent, client.id) : before,
          userId
        );
        await this.workspaceRepo.set(userId, mappedAfter);
        const scope = this.automation.snapshotObservationScope(mappedAfter, snapshot ?? undefined, client.id);
        const nextState = scope.targetIds.size > 0
          ? await this.evaluateObservations(userId, before, mappedAfter, traceparent, '', client.id, scope)
          : mappedAfter;
        await this.workspaceRepo.set(userId, nextState);
        this.hub?.broadcastWorkspaceState(userId, nextState, traceparent);
      }).catch(() => undefined);
    }
  }

  async handleCloudTelemetryBatch(coreKey: string, batch: CloudTelemetryBatchEnvelope, workspaceId?: string): Promise<void> {
    const client = this.coreRegistry.findClientByCoreKey(coreKey);
    if (!client || !Array.isArray(batch?.packets) || batch.packets.length === 0) return;

    client.markCloudMqttPresence(true);
    const targets = (await this.targetUserIdsForCore(client.id)).filter((userId) => !workspaceId || userId === workspaceId);
    if (targets.length === 0) return;

    for (const userId of targets) {
      await this.withUserMutation(userId, async () => {
      const initialState = await this.workspaceRepo.get(userId);
      if (!initialState) return;
      let currentState = initialState;
      let lastDeltaLog: MqttPacketLog | null = null;
      let mutated = false;

      for (const pkt of batch.packets.slice(0, MAX_CLOUD_TELEMETRY_PACKETS)) {
        const receivedAtIso = pkt.receivedAtIso || batch.sentAtIso || nowIso();
        if (pkt.kind === 'mqtt' && pkt.topic && pkt.payloadText !== undefined) {
          const prior = currentState;
          const result = ingestMqttPacketIntoState(prior, {
            coreId: client.id,
            topic: pkt.topic,
            payloadText: pkt.payloadText,
            receivedAtIso,
          });
          if (!result) continue;
          const mapped = await this.syncCoreMirrors(result.nextState, userId);
          const mcuIds = mapped.microcontrollers
            .filter((m) => m.coreId === client.id && m.mqttTopic === pkt.topic)
            .map((m) => m.id);
          const payloadKeys = Object.keys(JSON.parse(pkt.payloadText) as Record<string, unknown>);
          currentState = await this.evaluateObservations(userId, prior, mapped, result.traceparent, receivedAtIso, client.id, {
            coreId: client.id,
            targetIds: new Set([result.packetLog.deviceId, `${client.id}-${result.packetLog.deviceId}`, ...mcuIds]),
            observedKeys: new Set(payloadKeys),
          });
          lastDeltaLog = result.packetLog;
          mutated = true;
        } else if (pkt.kind === 'zigbee' && pkt.ieeeAddress) {
          const prior = currentState;
          const trace = createTraceparent();
          const res = applyCoreZigbeeDataToState(
            prior,
            {
              coreId: client.id,
              ieeeAddress: pkt.ieeeAddress,
              friendlyName: pkt.friendlyName || pkt.ieeeAddress,
              online: pkt.online ?? true,
              metrics: pkt.metrics || {},
              model: pkt.model,
              receivedAtIso,
            },
            trace
          );
          const mapped = await this.syncCoreMirrors(res.nextState, userId);
          currentState = await this.evaluateObservations(userId, prior, mapped, trace, receivedAtIso, client.id, {
            coreId: client.id, targetIds: new Set([res.eventLog.deviceId]), observedKeys: new Set(Object.keys(res.eventLog.metrics)),
          });
          lastDeltaLog = res.eventLog;
          mutated = true;
        } else if (pkt.kind === 'tuya_local' && pkt.deviceId) {
          const prior = currentState;
          const trace = createTraceparent();
          const res = applyTuyaLocalDataToState(
            prior,
            {
              coreId: client.id,
              deviceId: pkt.deviceId,
              dps: pkt.dps || {},
              online: pkt.online ?? true,
              receivedAtIso,
            },
            undefined,
            trace
          );
          const mapped = await this.syncCoreMirrors(res.nextState, userId);
          const matched = mapped.devices.find((d) =>
            d.coreId === client.id && d.tuyaDeviceId === pkt.deviceId && (d.tuyaSource ?? d.tuyaMode) === 'local'
          );
          const scope: ObservedSourceScope = {
            coreId: client.id,
            targetIds: new Set(matched ? [matched.id] : []),
            observedKeys: new Set(Object.keys(res.eventLog.metrics)),
          };
          currentState = await this.evaluateObservations(userId, prior, mapped, trace, receivedAtIso, client.id, scope);
          lastDeltaLog = res.eventLog;
          mutated = true;
        } else if (pkt.kind === 'tuya_conn' && pkt.deviceId) {
          const online = Boolean(pkt.online);
          currentState = {
            ...currentState,
            devices: currentState.devices.map((d) =>
              d.tuyaDeviceId === pkt.deviceId &&
              d.coreId === client.id &&
              (d.tuyaSource ?? d.tuyaMode) === 'cloud' &&
              d.protocol === 'tuya_cloud'
                ? { ...d, online }
                : d
            ),
          };
          mutated = true;
        } else if (pkt.kind === 'log' && pkt.log) {
          const tagged = { ...pkt.log, coreId: client.id };
          currentState = {
            ...currentState,
            coreLogs: [tagged, ...currentState.coreLogs].slice(0, 160),
          };
          mutated = true;
        }
      }

      if (!mutated) return;
      const finalized = currentState;
      await this.workspaceRepo.set(userId, finalized);
      if (lastDeltaLog) {
        this.hub?.broadcastTelemetryDelta(userId, lastDeltaLog, finalized);
      } else {
        this.hub?.broadcastWorkspaceState(userId, finalized);
      }
      this.schedulePendingTuyaReconciliation(userId);
      });
    }
  }

  async handleIncomingMqttPacket(coreId: string, packet: IncomingMqttPacket): Promise<void> {
    for (const userId of await this.targetUserIdsForCore(coreId)) {
      await this.withUserMutation(userId, async () => {
      const state = await this.workspaceRepo.get(userId);
      if (!state) return;
      const result = ingestMqttPacketIntoState(state, { ...packet, coreId });
      if (!result) return;
      const observed = await this.syncCoreMirrors(result.nextState, userId);
      const mcuIds = observed.microcontrollers
        .filter((m) => m.coreId === coreId && m.mqttTopic === packet.topic)
        .map((m) => m.id);
      const payloadKeys = Object.keys(JSON.parse(packet.payloadText) as Record<string, unknown>);
      const scope: ObservedSourceScope = {
        coreId, observedKeys: new Set(payloadKeys),
        targetIds: new Set([result.packetLog.deviceId, `${coreId}-${result.packetLog.deviceId}`, ...mcuIds]),
      };
      const nextState = await this.evaluateObservations(userId, state, observed, result.traceparent, packet.receivedAtIso || nowIso(), coreId, scope);

      await this.workspaceRepo.set(userId, nextState);
      this.hub?.broadcastTelemetryDelta(userId, result.packetLog, nextState);
      });
    }
  }

  async dispatchDeviceSwitch(core: IRuangKitCoreClient, dev: Device, nextOn: boolean, traceparent: string): Promise<TuyaControlOutcome | null> {
    const command = resolvePowerCommand(dev);
    requireCommandCore(dev, core);
    if (command.kind === 'tuya') return sendTuyaSwitchControl(core, dev, nextOn, traceparent);
    await publishPowerCommand(core, command, nextOn, traceparent);
    return null;
  }

  /** Broker PubAck is transport acceptance, not device execution; reported state stays authoritative. */
  applyDevicePower(state: AppState, _dev: Device, _isOn: boolean, _source: string, _traceparent: string): AppState {
    return state;
  }

  async schedulePendingTuyaReconciliation(userId: string): Promise<void> {
    if (this.stopped) return;
    const state = await this.workspaceRepo.get(userId);
    if (!state || this.stopped) return;
    const delays = [750, 2_500, 6_000, 15_000, 30_000];
    for (const pending of listPendingTuyaCommands(state)) {
      const key = `${userId}:${pending.coreId}:${pending.commandId}`;
      if (this.tuyaReconcileKeys.has(key)) continue;
      this.tuyaReconcileKeys.add(key);
      const schedule = (index: number) => {
        if (this.stopped) { this.tuyaReconcileKeys.delete(key); return; }
        const timer = setTimeout(async () => {
          this.pendingTuyaTimers.delete(timer);
          if (this.stopped) { this.tuyaReconcileKeys.delete(key); return; }
          try {
            const current = await this.workspaceRepo.get(userId);
            if (this.stopped) { this.tuyaReconcileKeys.delete(key); return; }
            const stillPending = Boolean(current && listPendingTuyaCommands(current, pending.coreId)
              .some((entry) => entry.commandId === pending.commandId));
            if (!stillPending) { this.tuyaReconcileKeys.delete(key); return; }
            await this.reconcilePendingTuyaCommands(userId, pending.coreId);
          } catch {
            // Bounded best-effort reconciliation; never emit unhandled rejection.
          }
          if (!this.stopped && index + 1 < delays.length) schedule(index + 1);
          else this.tuyaReconcileKeys.delete(key);
        }, delays[index]);
        this.pendingTuyaTimers.add(timer);
        timer.unref?.();
      };
      schedule(0);
    }
  }

  async reconcilePendingTuyaCommands(
    userId: string,
    coreId?: string,
    traceparent = createTraceparent()
  ): Promise<AppState | null> {
    const initial = await this.workspaceRepo.get(userId);
    if (!initial) return null;
    const pending = listPendingTuyaCommands(initial, coreId);
    if (pending.length === 0) return initial;
    const updates = await readTuyaJournalUpdates(
      pending,
      (ownedCoreId) => this.getOwnedCoreClient(userId, ownedCoreId),
      traceparent
    );
    if (updates.length === 0) return await this.workspaceRepo.get(userId) ?? initial;
    let changed = false;
    await this.updateWorkspaceNowOrQueue(
      userId,
      (state) => {
        const next = applyTuyaJournalUpdates(state, updates);
        changed = next !== state;
        return next;
      },
      (next) => {
        if (changed) this.hub?.broadcastWorkspaceState(userId, next, traceparent);
      }
    );
    return await this.workspaceRepo.get(userId) ?? initial;
  }

  executeAutomationRule(
    userId: string, state: AppState, rule: AutomationRule, traceparent: string,
    manual = true, context: AutomationExecutionContext = this.automationContext
  ): Promise<{ state: AppState; outcome: ActionOutcome }> {
    return this.automation.executeRule(userId, state, rule, traceparent, manual, context);
  }
}
