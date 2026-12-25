import {
  createTraceparent,
  nowIso,
  type WsClientAction,
} from '../../src/domain/standards.ts';
import { AppError, validationError } from '../domain/errors.ts';
import { ingestMqttPacketIntoState } from '../domain/telemetryMappers.ts';
import {
  applyCoreSnapshotToState,
  applyCoreZigbeeDataToState,
  applyTuyaLocalDataToState,
  upsertTuyaCloudDevices,
} from '../domain/tuyaMapper.ts';
import {
  createInitialAppState,
  DEFAULT_CLOUD_MQTT_STATUS,
  DEFAULT_CORE_STATUS,
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
} from '../domain/workspaceFactory.ts';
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
  IUserRepository,
  IWorkspaceRepository,
  TuyaLocalDataEvent,
} from '../domain/ports.ts';
import { isValidCoreKey } from '../infrastructure/envConfig.ts';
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
} from '../../src/types/iot.ts';

function makeLog(params: {
  deviceOrPlace: string;
  roomName: string;
  source: string;
  sourceDetail: string;
  statusLabel: string;
  badgeTone: ActivityBadgeTone;
  traceparent?: string;
}): ActivityLog {
  return {
    id: `log-${crypto.randomUUID()}`,
    timestamp: nowIso(),
    ...params,
  };
}

function getRoomName(state: AppState, roomId: string): string {
  if (roomId === 'all') return 'All Rooms';
  return state.rooms.find((r) => r.id === roomId)?.name ?? 'Unassigned';
}

const LEGACY_SEED_ROOM_IDS = new Set([
  'room-living',
  'room-utility',
  'room-control',
  'room-outdoor',
]);
const LEGACY_SEED_WIDGET_IDS = new Set(['wgt-shelly-watt', 'wgt-plc-p1']);
const LEGACY_SEED_SCENE_IDS = new Set(['scene-all-off', 'scene-p1-on']);
const LEGACY_SEED_AUTOMATION_IDS = new Set(['auto-co2-alert']);
const MAX_ACTIVITY_LOGS = 60;
const MAX_CLOUD_TELEMETRY_PACKETS = 256;
const MAX_WORKSPACE_COLLECTIONS = {
  homes: 50,
  rooms: 500,
  devices: 5000,
  deviceGroups: 500,
  microcontrollers: 500,
  widgets: 500,
  scenes: 200,
  automations: 500,
  members: 1000,
  notifications: 200,
} as const;

function isSafeMqttPublishTopic(topic: string): boolean {
  return topic.length > 0 &&
    !/[+#\u0000]/.test(topic) &&
    topic !== '$SYS' &&
    !topic.startsWith('$SYS/') &&
    topic !== 'ruangkit/v1/cores' &&
    !topic.startsWith('ruangkit/v1/cores/');
}

function capWorkspaceCollections(state: AppState): AppState {
  let next = state;
  for (const [key, limit] of Object.entries(MAX_WORKSPACE_COLLECTIONS) as Array<
    [keyof typeof MAX_WORKSPACE_COLLECTIONS, number]
  >) {
    const values = next[key];
    if (values.length > limit) {
      next = { ...next, [key]: values.slice(0, limit) };
    }
  }
  if (next.activityLogs.length > MAX_ACTIVITY_LOGS) {
    next = { ...next, activityLogs: next.activityLogs.slice(0, MAX_ACTIVITY_LOGS) };
  }
  return next;
}

function isSafeAutomationRule(value: unknown): value is AutomationRule {
  if (typeof value !== 'object' || value === null) return false;
  const rule = value as Partial<AutomationRule>;
  return (
    typeof rule.id === 'string' &&
    typeof rule.enabled === 'boolean' &&
    typeof rule.trigger === 'object' &&
    rule.trigger !== null &&
    typeof rule.trigger.type === 'string' &&
    typeof rule.action === 'object' &&
    rule.action !== null &&
    typeof rule.action.type === 'string' &&
    typeof rule.action.targetId === 'string'
  );
}

function pruneLegacyFactorySeeds(state: AppState): { nextState: AppState; changed: boolean } {
  let changed = false;

  const widgets = state.widgets.filter((w) => {
    if (LEGACY_SEED_WIDGET_IDS.has(w.id)) {
      changed = true;
      return false;
    }
    return true;
  });

  const scenes = state.scenes.filter((s) => {
    if (LEGACY_SEED_SCENE_IDS.has(s.id)) {
      changed = true;
      return false;
    }
    return true;
  });

  const automations = state.automations.filter((a) => {
    if (LEGACY_SEED_AUTOMATION_IDS.has(a.id)) {
      changed = true;
      return false;
    }
    return true;
  });

  const activityLogs = state.activityLogs.filter((l) => {
    if (
      l.id.startsWith('log-boot-') &&
      l.deviceOrPlace === 'Workspace' &&
      l.sourceDetail === 'Session Ready'
    ) {
      changed = true;
      return false;
    }
    return true;
  });

  const referencedRoomIds = new Set<string>([
    ...state.devices.map((d) => d.roomId),
    ...state.microcontrollers.map((m) => m.roomId),
    ...state.deviceGroups.map((g) => g.roomId),
    ...widgets.map((w) => w.roomId),
  ]);

  const rooms = state.rooms.filter((r) => {
    if (LEGACY_SEED_ROOM_IDS.has(r.id) && !referencedRoomIds.has(r.id)) {
      changed = true;
      return false;
    }
    return true;
  });

  let thermostat = state.thermostat;
  if (
    thermostat.mcuId === 'mcu-zigbee-0xa4c13831da1c823c' &&
    !state.microcontrollers.some((m) => m.id === thermostat.mcuId)
  ) {
    thermostat = { ...thermostat, mcuId: '', virtualPin: '' };
    changed = true;
  }

  if (!changed) {
    return { nextState: state, changed: false };
  }

  return {
    changed: true,
    nextState: {
      ...state,
      rooms,
      widgets,
      scenes,
      automations,
      activityLogs,
      thermostat,
    },
  };
}

function countDevicesByCore(devices: Device[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of devices) {
    const cid = d.coreId || 'core-primary';
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }
  return counts;
}

export class WorkspaceRuntimeUseCases {
  protected hub: IRealtimeHub | null = null;
  protected readonly workspaceRepo: IWorkspaceRepository;
  protected readonly userRepo: IUserRepository;
  protected readonly coreRegistry: ICoreRegistry;
  protected readonly cloudMqttBridge?: ICloudMqttBridge;
  protected readonly userMutationQueues = new Map<string, Promise<void>>();
  protected readonly userMutationQueueDepth = new Map<string, number>();
  protected readonly automationCooldowns = new Map<string, number>();

  constructor(
    workspaceRepo: IWorkspaceRepository,
    userRepo: IUserRepository,
    coreRegistry: ICoreRegistry,
    cloudMqttBridge?: ICloudMqttBridge
  ) {
    this.workspaceRepo = {
      get: (userId) => workspaceRepo.get(userId),
      set: (userId, state) => workspaceRepo.set(userId, capWorkspaceCollections(state)),
      entries: () => workspaceRepo.entries(),
    };
    this.userRepo = userRepo;
    this.coreRegistry = coreRegistry;
    this.cloudMqttBridge = cloudMqttBridge;
  }

  attachRealtimeHub(hub: IRealtimeHub): void {
    this.hub = hub;
  }

  protected async withUserMutation<T>(userId: string, operation: () => Promise<T>): Promise<T> {
    const depth = this.userMutationQueueDepth.get(userId) ?? 0;
    if (depth >= 100) {
      throw new AppError(429, 'Too Many Requests', 'Workspace is busy; retry this update shortly.', 'workspace-busy');
    }
    this.userMutationQueueDepth.set(userId, depth + 1);
    const previous = this.userMutationQueues.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.userMutationQueues.set(userId, current);
    await previous;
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

  protected allowAutomationRun(userId: string, ruleId: string): boolean {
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

  protected updateWorkspaceNowOrQueue(
    userId: string,
    update: (state: AppState) => AppState,
    afterUpdate?: (state: AppState) => void
  ): Promise<void> {
    const apply = () => {
      const state = this.workspaceRepo.get(userId);
      if (!state) return;
      const next = update(state);
      this.workspaceRepo.set(userId, next);
      afterUpdate?.(next);
    };
    if (!this.userMutationQueues.has(userId)) {
      apply();
      return Promise.resolve();
    }
    return this.withUserMutation(userId, async () => apply()).catch(() => {
      console.error('Queued workspace update failed.');
    });
  }

  protected isWorkspaceAdmin(userId: string): boolean {
    return this.userRepo.findById(userId)?.role === 'Administrator';
  }

  protected ownsCore(userId: string, coreId: string): boolean {
    const ownerId = this.coreRegistry.getOwnerId?.(coreId);
    return ownerId !== undefined ? ownerId === userId : !this.coreRegistry.getOwnerId && this.isWorkspaceAdmin(userId);
  }

  protected getOwnedCoreClient(userId: string, coreId: string): IRuangKitCoreClient | undefined {
    if (!this.ownsCore(userId, coreId)) return undefined;
    return this.coreRegistry.getClient(coreId);
  }

  protected syncCoreMirrors(state: AppState, userId: string): AppState {
    const counts = countDevicesByCore(state.devices);
    const persistedUser = this.userRepo.findById(userId);
    const isAdmin = persistedUser?.role === 'Administrator';
    const ownerId = persistedUser?.id;
    const cores = isAdmin
      ? this.coreRegistry.listNodesForOwner?.(ownerId || '', counts) ?? this.coreRegistry.listNodes(counts)
      : [];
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
      ? { ...activeNode.tuyaStatus, discoveredLan: state.tuyaStatus.discoveredLan }
      : { ...DEFAULT_TUYA_STATUS, discoveredLan: state.tuyaStatus.discoveredLan };
    const persistedCloudMqtt = this.cloudMqttBridge?.getPersistedConfig();
    const cloudMqtt = isAdmin && persistedCloudMqtt?.ownerId === ownerId
      ? this.cloudMqttBridge?.getStatus() ?? state.cloudMqtt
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

  protected requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient {
    const client =
      (coreId ? this.getOwnedCoreClient(userId, coreId) : undefined) ??
      this.getOwnedCoreClient(
        userId,
        this.coreRegistry.listNodesForOwner?.(userId)[0]?.id ??
          (this.coreRegistry.listNodesForOwner ? '' : this.coreRegistry.getDefaultCoreId())
      );
    if (!client) {
      throw new AppError(400, 'Core Unavailable', 'Add a RuangKitCore node first.', 'core-missing');
    }
    return client;
  }

  getOrCreateWorkspace(userId: string): AppState {
    let state = this.workspaceRepo.get(userId);
    if (!state) {
      const user = this.userRepo.findById(userId);
      const isAdmin = user?.role === 'Administrator';
      const cores = isAdmin
        ? this.coreRegistry.listNodesForOwner?.(userId) ?? this.coreRegistry.listNodes(new Map())
        : [];
      const defaultCoreId = cores[0]?.id ?? '';
      state = createInitialAppState(
        {
          name: user?.name ?? 'User',
          email: user?.email ?? 'user@ruangkit.io',
        },
        cores,
        defaultCoreId
      );
      state = {
        ...state,
        coreLogs: isAdmin
          ? this.coreRegistry.getAllCachedLogs().filter((entry) => cores.some((core) => core.id === entry.coreId))
          : [],
      };
      state = this.syncCoreMirrors(state, userId);
      this.workspaceRepo.set(userId, state);
      return state;
    }

    const pruned = pruneLegacyFactorySeeds(state);
    if (pruned.changed) {
      const synced = capWorkspaceCollections(this.syncCoreMirrors(pruned.nextState, userId));
      this.workspaceRepo.set(userId, synced);
      return synced;
    }
    const synced = capWorkspaceCollections(this.syncCoreMirrors(state, userId));
    if (JSON.stringify(synced) !== JSON.stringify(state)) this.workspaceRepo.set(userId, synced);
    return synced;
  }

  handleCoreStatusUpdate(coreId: string, _status: CoreConnectionState): void {
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      this.updateWorkspaceNowOrQueue(
        userId,
        (state) => this.syncCoreMirrors(state, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  async handleCoreLog(coreId: string, entry: CoreLogEntry): Promise<void> {
    const tagged = { ...entry, coreId };
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      await this.updateWorkspaceNowOrQueue(
        userId,
        (state) => this.syncCoreMirrors({
          ...state,
          coreLogs: [tagged, ...state.coreLogs].slice(0, 160),
        }, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  handleCoreSnapshot(coreId: string, snapshot: CoreStateSnapshot): void {
    const traceparent = createTraceparent();
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      this.updateWorkspaceNowOrQueue(
        userId,
        (state) => this.syncCoreMirrors(
          applyCoreSnapshotToState(state, snapshot, traceparent, coreId), userId
        ),
        (next) => this.hub?.broadcastWorkspaceState(userId, next, traceparent)
      );
    }
  }

  handleCoreZigbeeData(coreId: string, event: CoreZigbeeDeviceEvent): void {
    const traceparent = createTraceparent();
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      this.updateWorkspaceNowOrQueue(userId, (state) => {
        const { nextState, eventLog } = applyCoreZigbeeDataToState(
          state, { ...event, coreId }, traceparent
        );
        const next = this.syncCoreMirrors(nextState, userId);
        this.hub?.broadcastTelemetryDelta(userId, eventLog, next);
        return next;
      });
    }
  }

  handleTuyaLocalData(coreId: string, event: TuyaLocalDataEvent): void {
    const traceparent = createTraceparent();
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      this.updateWorkspaceNowOrQueue(userId, (state) => {
        const { nextState, eventLog } = applyTuyaLocalDataToState(
          state, { ...event, coreId }, undefined, traceparent
        );
        const next = this.syncCoreMirrors(nextState, userId);
        this.hub?.broadcastTelemetryDelta(userId, eventLog, next);
        return next;
      });
    }
  }

  handleTuyaLocalConnectionChange(coreId: string, deviceId: string, online: boolean): void {
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      this.updateWorkspaceNowOrQueue(
        userId,
        (state) => this.syncCoreMirrors({
          ...state,
          devices: state.devices.map((d) =>
            d.tuyaDeviceId === deviceId && (!d.coreId || d.coreId === coreId)
              ? { ...d, online }
              : d
          ),
        }, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  handleMqttStatusUpdate(coreId: string): void {
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      this.updateWorkspaceNowOrQueue(
        userId,
        (state) => this.syncCoreMirrors(state, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  handleCloudMqttStatus(): void {
    const ownerId = this.cloudMqttBridge?.getPersistedConfig()?.ownerId;
    if (!ownerId) return;
    for (const { userId } of this.workspaceRepo.entries()) {
      if (userId !== ownerId) continue;
      this.updateWorkspaceNowOrQueue(
        userId,
        (state) => this.syncCoreMirrors(state, userId),
        (next) => this.hub?.broadcastWorkspaceState(userId, next)
      );
    }
  }

  handleCloudCoreState(coreKey: string, envelope: CloudCoreStateEnvelope): void {
    const client = this.coreRegistry.findClientByCoreKey(coreKey);
    const traceparent = createTraceparent();
    const snapshot = client?.ingestCloudMqttState(envelope, coreKey);
    if (!client) return;

    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, client.id)) continue;
      this.updateWorkspaceNowOrQueue(
        userId,
        (state) => this.syncCoreMirrors(
          snapshot ? applyCoreSnapshotToState(state, snapshot, traceparent, client.id) : state,
          userId
        ),
        (next) => this.hub?.broadcastWorkspaceState(userId, next, traceparent)
      );
    }
  }

  async handleCloudTelemetryBatch(
    coreKey: string,
    batch: CloudTelemetryBatchEnvelope
  ): Promise<void> {
    const client = this.coreRegistry.findClientByCoreKey(coreKey);
    if (!client || !Array.isArray(batch?.packets) || batch.packets.length === 0) return;

    client.markCloudMqttPresence(true);
    const entries = this.workspaceRepo.entries();
    if (entries.length === 0) return;

    for (const { userId } of entries) {
      if (!this.ownsCore(userId, client.id)) continue;
      await this.withUserMutation(userId, async () => {
      const initialState = this.workspaceRepo.get(userId);
      if (!initialState) return;
      let currentState = initialState;
      let lastDeltaLog: MqttPacketLog | null = null;
      let mutated = false;

      for (const pkt of batch.packets.slice(0, MAX_CLOUD_TELEMETRY_PACKETS)) {
        const receivedAtIso = pkt.receivedAtIso || batch.sentAtIso || nowIso();
        if (pkt.kind === 'mqtt' && pkt.topic && pkt.payloadText !== undefined) {
          const priorMcuTopics = new Map(currentState.microcontrollers.map((mcu) => [mcu.id, mcu.mqttTopic]));
          const result = ingestMqttPacketIntoState(currentState, {
            coreId: client.id,
            topic: pkt.topic,
            payloadText: pkt.payloadText,
            receivedAtIso,
          });
          if (!result) continue;
          currentState = result.nextState;
          lastDeltaLog = result.packetLog;
          mutated = true;

          for (const rule of currentState.automations) {
            if (!isSafeAutomationRule(rule)) continue;
            if (!rule.enabled || rule.trigger.type !== 'virtualPin' || !rule.trigger.pin) continue;
            const mcu = currentState.microcontrollers.find(
              (candidate) => candidate.id === rule.trigger.sourceId || candidate.id === `${client.id}-${rule.trigger.sourceId}`
            );
            const pin = mcu?.pins.find((p) => p.pin === rule.trigger.pin);
            if (!pin || typeof pin.value !== 'number' || typeof rule.trigger.threshold !== 'number') {
              continue;
            }
            const op = rule.trigger.operator ?? '>';
            const triggered =
              (op === '>' && pin.value > rule.trigger.threshold) ||
              (op === '<' && pin.value < rule.trigger.threshold) ||
              (op === '==' && pin.value === rule.trigger.threshold);
            if (
              triggered && mcu?.coreId === client.id && priorMcuTopics.get(mcu.id) === pkt.topic &&
              this.allowAutomationRun(userId, rule.id)
            ) {
              currentState = await this.executeAutomationRule(userId, currentState, rule, result.traceparent);
            }
          }
        } else if (pkt.kind === 'zigbee' && pkt.ieeeAddress) {
          const res = applyCoreZigbeeDataToState(
            currentState,
            {
              coreId: client.id,
              ieeeAddress: pkt.ieeeAddress,
              friendlyName: pkt.friendlyName || pkt.ieeeAddress,
              online: pkt.online ?? true,
              metrics: pkt.metrics || {},
              model: pkt.model,
              receivedAtIso,
            },
            createTraceparent()
          );
          currentState = res.nextState;
          lastDeltaLog = res.eventLog;
          mutated = true;
        } else if (pkt.kind === 'tuya_local' && pkt.deviceId) {
          const res = applyTuyaLocalDataToState(
            currentState,
            {
              coreId: client.id,
              deviceId: pkt.deviceId,
              dps: pkt.dps || {},
              online: pkt.online ?? true,
              receivedAtIso,
            },
            undefined,
            createTraceparent()
          );
          currentState = res.nextState;
          lastDeltaLog = res.eventLog;
          mutated = true;
        } else if (pkt.kind === 'tuya_conn' && pkt.deviceId) {
          const online = Boolean(pkt.online);
          currentState = {
            ...currentState,
            devices: currentState.devices.map((d) =>
              d.tuyaDeviceId === pkt.deviceId && (!d.coreId || d.coreId === client.id)
                ? { ...d, online }
                : d
            ),
          };
          mutated = true;
        } else if (pkt.kind === 'tuya_local_discovery' && pkt.device) {
          const device = pkt.device;
          if (
            typeof device.id !== 'string' ||
            !/^[A-Za-z0-9_-]{4,64}$/.test(device.id) ||
            typeof device.ip !== 'string' ||
            !['3.3', '3.4', '3.5'].includes(device.version)
          ) {
            continue;
          }
          currentState = {
            ...currentState,
            tuyaStatus: {
              ...currentState.tuyaStatus,
              discoveredLan: [
                ...currentState.tuyaStatus.discoveredLan.filter((item) => item.id !== device.id),
                device,
              ].slice(-256),
            },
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
      const finalized = this.syncCoreMirrors(currentState, userId);
      this.workspaceRepo.set(userId, finalized);
      if (lastDeltaLog) {
        this.hub?.broadcastTelemetryDelta(userId, lastDeltaLog, finalized);
      } else {
        this.hub?.broadcastWorkspaceState(userId, finalized);
      }
      });
    }
  }

  async handleIncomingMqttPacket(coreId: string, packet: IncomingMqttPacket): Promise<void> {
    for (const { userId } of this.workspaceRepo.entries()) {
      if (!this.ownsCore(userId, coreId)) continue;
      await this.withUserMutation(userId, async () => {
      const state = this.workspaceRepo.get(userId);
      if (!state) return;
      const priorMcuTopics = new Map(state.microcontrollers.map((mcu) => [mcu.id, mcu.mqttTopic]));
      const result = ingestMqttPacketIntoState(state, { ...packet, coreId });
      if (!result) return;

      let nextState = this.syncCoreMirrors(result.nextState, userId);

      for (const rule of nextState.automations) {
        if (!isSafeAutomationRule(rule)) continue;
        if (!rule.enabled || rule.trigger.type !== 'virtualPin' || !rule.trigger.pin) continue;
        const mcu = nextState.microcontrollers.find(
          (candidate) => candidate.id === rule.trigger.sourceId || candidate.id === `${coreId}-${rule.trigger.sourceId}`
        );
        const pin = mcu?.pins.find((p) => p.pin === rule.trigger.pin);
        if (!pin || typeof pin.value !== 'number' || typeof rule.trigger.threshold !== 'number') {
          continue;
        }
        const op = rule.trigger.operator ?? '>';
        const triggered =
          (op === '>' && pin.value > rule.trigger.threshold) ||
          (op === '<' && pin.value < rule.trigger.threshold) ||
          (op === '==' && pin.value === rule.trigger.threshold);
        if (
          triggered && mcu?.coreId === coreId && priorMcuTopics.get(mcu.id) === packet.topic &&
          this.allowAutomationRun(userId, rule.id)
        ) {
          nextState = await this.executeAutomationRule(userId, nextState, rule, result.traceparent);
        }
      }

      this.workspaceRepo.set(userId, nextState);
      this.hub?.broadcastTelemetryDelta(userId, result.packetLog, nextState);
      });
    }
  }

  protected async dispatchDeviceSwitch(
    core: IRuangKitCoreClient,
    dev: Device,
    nextOn: boolean,
    traceparent: string
  ): Promise<void> {
    if ((dev.protocol === 'tuya_local' || dev.tuyaMode === 'local') && dev.tuyaDeviceId) {
      await core.setTuyaLocalDps(
        dev.tuyaDeviceId,
        dev.tuyaLocalDpIndex ?? 1,
        nextOn,
        traceparent
      );
      return;
    }
    if ((dev.protocol === 'tuya_cloud' || dev.tuyaDeviceId) && dev.tuyaDeviceId) {
      await core.sendTuyaCloudCommands(
        dev.tuyaDeviceId,
        [{ code: dev.tuyaDpCode || 'switch_1', value: nextOn }],
        traceparent
      );
      return;
    }
    if (dev.protocol === 'zigbee2mqtt') {
      await core.sendZigbeeCommand(
        dev.ieeeAddress || dev.name,
        { state: nextOn ? 'ON' : 'OFF' },
        traceparent
      );
      return;
    }
    if (dev.commandTopic) {
      const payload = dev.commandKey ? { [dev.commandKey]: nextOn } : { state: nextOn };
      await core.publishMqtt(dev.commandTopic, payload, traceparent);
    }
  }

  protected applyDevicePower(
    state: AppState,
    dev: Device,
    isOn: boolean,
    source: string,
    traceparent: string
  ): AppState {
    const ts = nowIso();
    return {
      ...state,
      devices: state.devices.map((d) =>
        d.id === dev.id ? { ...d, isOn, lastSeen: ts, traceparent } : d
      ),
      microcontrollers: state.microcontrollers.map((m) =>
        m.id !== dev.mcuId
          ? m
          : {
              ...m,
              pins: m.pins.map((p) =>
                p.pin === dev.virtualPin ? { ...p, value: isOn, lastUpdated: ts } : p
              ),
            }
      ),
      activityLogs: [
        makeLog({
          deviceOrPlace: dev.name,
          roomName: getRoomName(state, dev.roomId),
          source,
          sourceDetail: dev.commandTopic || dev.mqttTopic || dev.protocol.toUpperCase(),
          statusLabel: isOn ? 'On' : 'Off',
          badgeTone: isOn ? 'green' : 'neutral',
          traceparent,
        }),
        ...state.activityLogs,
      ].slice(0, 60),
    };
  }

  protected async executeAutomationRule(
    userId: string,
    state: AppState,
    rule: AutomationRule,
    traceparent: string
  ): Promise<AppState> {
    if (!isSafeAutomationRule(rule)) return state;
    if (rule.action.type === 'device') {
      const dev = state.devices.find((d) => d.id === rule.action.targetId);
      if (dev && typeof rule.action.value === 'boolean' && dev.isOn !== rule.action.value) {
        const core = this.getOwnedCoreClient(userId, dev.coreId || state.activeCoreId);
        if (core) {
          await this.dispatchDeviceSwitch(core, dev, rule.action.value, traceparent).catch(() => {});
        }
        state = this.applyDevicePower(state, dev, rule.action.value, 'Rule', traceparent);
      }
    }
    return {
      ...state,
      automations: state.automations.map((a) =>
        a.id === rule.id ? { ...a, lastRun: nowIso() } : a
      ),
    };
  }
}
