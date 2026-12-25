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

export class WorkspaceUseCases {
  private hub: IRealtimeHub | null = null;
  private readonly workspaceRepo: IWorkspaceRepository;
  private readonly userRepo: IUserRepository;
  private readonly coreRegistry: ICoreRegistry;
  private readonly cloudMqttBridge?: ICloudMqttBridge;
  private readonly userMutationQueues = new Map<string, Promise<void>>();
  private readonly userMutationQueueDepth = new Map<string, number>();
  private readonly automationCooldowns = new Map<string, number>();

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

  private async withUserMutation<T>(userId: string, operation: () => Promise<T>): Promise<T> {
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

  private allowAutomationRun(userId: string, ruleId: string): boolean {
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

  private updateWorkspaceNowOrQueue(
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

  private isWorkspaceAdmin(userId: string): boolean {
    return this.userRepo.findById(userId)?.role === 'Administrator';
  }

  private ownsCore(userId: string, coreId: string): boolean {
    const ownerId = this.coreRegistry.getOwnerId?.(coreId);
    return ownerId !== undefined ? ownerId === userId : !this.coreRegistry.getOwnerId && this.isWorkspaceAdmin(userId);
  }

  private getOwnedCoreClient(userId: string, coreId: string): IRuangKitCoreClient | undefined {
    if (!this.ownsCore(userId, coreId)) return undefined;
    return this.coreRegistry.getClient(coreId);
  }

  private syncCoreMirrors(state: AppState, userId: string): AppState {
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

  private requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient {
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

  async executeCommand(
    userId: string,
    action: WsClientAction,
    data: Record<string, unknown>,
    traceparent = createTraceparent()
  ): Promise<AppState> {
    return this.withUserMutation(userId, () =>
      this.executeCommandSerial(userId, action, data, traceparent)
    );
  }

  private async executeCommandSerial(
    userId: string,
    action: WsClientAction,
    data: Record<string, unknown>,
    traceparent: string
  ): Promise<AppState> {
    let state = this.getOrCreateWorkspace(userId);
    const user = this.userRepo.findById(userId);
    const adminOnlyActions = new Set<string>([
      'core:select', 'core:add', 'core:configure', 'core:remove', 'core:sync', 'core:logs:clear',
      'cloud-mqtt:configure', 'cloud-mqtt:sync', 'mqtt:publish',
      'tuya:cloud:configure', 'tuya:cloud:sync', 'tuya:local:connect', 'tuya:local:discover',
      'tuya:mode:switch', 'zigbee:permit-join',
      'device:toggle', 'device:level', 'scene:run', 'automation:test',
    ]);
    if (adminOnlyActions.has(action) && user?.role !== 'Administrator') {
      throw new AppError(403, 'Forbidden', 'Administrator role required for Core infrastructure operations.', 'forbidden');
    }
    const requestedCoreId =
      typeof data.coreId === 'string' && data.coreId.trim()
        ? data.coreId.trim()
        : state.activeCoreId;

    switch (action) {
      case 'home:select': {
        const homeId = String(data.homeId ?? '');
        if (state.homes.some((h) => h.id === homeId)) {
          state = { ...state, activeHomeId: homeId };
        }
        break;
      }

      case 'core:select': {
        const coreId = String(data.coreId ?? '').trim();
        const client = this.getOwnedCoreClient(userId, coreId);
        if (!client) {
          throw validationError('Core node not found.', { coreId: 'Select a valid Core node.' });
        }
        state = { ...state, activeCoreId: coreId };
        break;
      }

      case 'core:add': {
        const name = typeof data.name === 'string' ? data.name.trim() : '';
        const url = typeof data.url === 'string' ? data.url.trim() : '';
        const token = typeof data.token === 'string' ? data.token.trim() : '';
        const coreKey = typeof data.coreKey === 'string' ? data.coreKey.trim() : '';
        const transportMode: 'http' | 'cloud-mqtt' | 'hybrid' =
          url && coreKey ? 'hybrid' : url ? 'http' : coreKey ? 'cloud-mqtt' : 'http';

        const fieldErrors: Record<string, string> = {};
        if (!name || name.length < 2) fieldErrors.name = 'Core name min 2 characters.';
        if (!url && !coreKey) {
          fieldErrors.url = 'Enter Core Domain URL (or a Cloud MQTTS Core Key).';
        }
        if (url && !token) {
          fieldErrors.token = 'Core Bearer token required.';
        }
        if (coreKey && !isValidCoreKey(coreKey)) {
          fieldErrors.coreKey = 'Core Key must be 3-48 chars [a-zA-Z0-9_-].';
        }
        if (Object.keys(fieldErrors).length > 0) {
          throw validationError(Object.values(fieldErrors)[0], fieldErrors);
        }

        const { client, snapshot } = await this.coreRegistry.addOrConfigureCore(
          {
            name,
            url: url || undefined,
            token: token || undefined,
            coreKey: coreKey || undefined,
            transportMode,
            ownerId: userId,
          },
          traceparent
        );
        if (snapshot) {
          state = applyCoreSnapshotToState(state, snapshot, traceparent, client.id);
        }
        state = {
          ...state,
          activeCoreId: client.id,
          activityLogs: [
            makeLog({
              deviceOrPlace: client.getName(),
              roomName: 'Edge Node',
              source: url ? 'RuangKitCore' : 'Cloud MQTT',
              sourceDetail: client.getStatus().urlDisplay || client.getCoreKey() || coreKey || url,
              statusLabel: client.getStatus().status === 'connected' ? 'Connected' : 'Linked',
              badgeTone: 'green',
              traceparent,
            }),
            ...state.activityLogs,
          ].slice(0, 60),
        };
        break;
      }

      case 'core:configure': {
        const coreId =
          typeof data.coreId === 'string' && data.coreId.trim()
            ? data.coreId.trim()
            : state.activeCoreId;
        const name = typeof data.name === 'string' ? data.name.trim() : undefined;
        const url = typeof data.url === 'string' ? data.url.trim() : '';
        const token = typeof data.token === 'string' ? data.token.trim() : undefined;
        const coreKey = typeof data.coreKey === 'string' ? data.coreKey.trim() : '';
        const transportMode: 'http' | 'cloud-mqtt' | 'hybrid' =
          url && coreKey ? 'hybrid' : url ? 'http' : coreKey ? 'cloud-mqtt' : 'http';

        if (!url && !coreKey) {
          throw validationError('Enter Core Domain URL (or a Cloud MQTTS Core Key).', {
            url: 'Enter Core Domain URL (or a Cloud MQTTS Core Key).',
          });
        }
        if (coreKey && !isValidCoreKey(coreKey)) {
          throw validationError('Core Key must be 3-48 chars [a-zA-Z0-9_-].', {
            coreKey: 'Core Key must be 3-48 chars [a-zA-Z0-9_-].',
          });
        }

        const { client, snapshot } = await this.coreRegistry.addOrConfigureCore(
          {
            id: coreId,
            name,
            url: url || undefined,
            token: url ? token : undefined,
            coreKey: coreKey || undefined,
            transportMode,
            ownerId: userId,
          },
          traceparent
        );
        if (snapshot) {
          state = applyCoreSnapshotToState(state, snapshot, traceparent, client.id);
        }
        state = {
          ...state,
          activeCoreId: client.id,
          activityLogs: [
            makeLog({
              deviceOrPlace: client.getName(),
              roomName: 'Edge Node',
              source: url ? 'RuangKitCore' : 'Cloud MQTT',
              sourceDetail: client.getStatus().urlDisplay || client.getCoreKey() || coreKey || 'Core',
              statusLabel: 'Connected',
              badgeTone: 'green',
              traceparent,
            }),
            ...state.activityLogs,
          ].slice(0, 60),
        };
        break;
      }

      case 'core:remove': {
        const coreId = String(data.coreId ?? '').trim();
        if (!this.ownsCore(userId, coreId)) {
          throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
        }
        const removed = this.coreRegistry.removeCore(coreId);
        if (!removed) {
          throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
        }
        const defaultId = this.coreRegistry.listNodesForOwner?.(userId)[0]?.id ?? '';
        const keptDevices = state.devices.filter((d) => d.coreId !== coreId);
        const keptDeviceIds = new Set(keptDevices.map((d) => d.id));
        state = {
          ...state,
          activeCoreId: state.activeCoreId === coreId ? defaultId : state.activeCoreId,
          devices: keptDevices,
          deviceGroups: state.deviceGroups.map((g) => ({
            ...g,
            deviceIds: g.deviceIds.filter((id) => keptDeviceIds.has(id)),
          })),
          microcontrollers: state.microcontrollers.filter((m) => m.coreId !== coreId),
          coreLogs: state.coreLogs.filter((l) => l.coreId !== coreId),
        };
        break;
      }

      case 'core:sync': {
        const client = this.requireCoreClient(userId, requestedCoreId);
        const snap = await client.syncState(traceparent);
        state = applyCoreSnapshotToState(state, snap, traceparent, client.id);
        break;
      }

      case 'core:logs:clear': {
        const target = typeof data.coreId === 'string' && data.coreId ? data.coreId : undefined;
        if (target && !this.ownsCore(userId, target)) {
          throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
        }
        if (target) this.coreRegistry.clearAllCachedLogs(target);
        else {
          for (const node of this.coreRegistry.listNodesForOwner?.(userId) ?? this.coreRegistry.listNodes()) {
            this.coreRegistry.clearAllCachedLogs(node.id);
          }
        }
        state = {
          ...state,
          coreLogs: target ? state.coreLogs.filter((l) => l.coreId !== target) : [],
        };
        break;
      }

      case 'device:toggle': {
        const deviceId = String(data.deviceId ?? '');
        const source = typeof data.source === 'string' ? data.source : 'WebSocket';
        const dev = state.devices.find((d) => d.id === deviceId);
        if (!dev) throw new AppError(404, 'Not Found', 'Device not found.', 'device-not-found');

        const core = this.requireCoreClient(userId, dev.coreId || state.activeCoreId);
        const nextOn = !dev.isOn;

        await this.dispatchDeviceSwitch(core, dev, nextOn, traceparent);
        state = this.applyDevicePower(state, dev, nextOn, source, traceparent);
        break;
      }

      case 'device:level': {
        const deviceId = String(data.deviceId ?? '');
        const level = Number(data.level);
        if (!Number.isFinite(level) || level < 0 || level > 100) {
          throw validationError('Level must be 0..100.', { level: 'Level must be between 0 and 100.' });
        }
        const dev = state.devices.find((d) => d.id === deviceId);
        if (!dev) throw new AppError(404, 'Not Found', 'Device not found.', 'device-not-found');

        const core = this.requireCoreClient(userId, dev.coreId || state.activeCoreId);

        if ((dev.protocol === 'tuya_local' || dev.tuyaMode === 'local') && dev.tuyaDeviceId) {
          await core.setTuyaLocalDps(dev.tuyaDeviceId, 2, level, traceparent);
        } else if ((dev.protocol === 'tuya_cloud' || dev.tuyaDeviceId) && dev.tuyaDeviceId) {
          await core.sendTuyaCloudCommands(
            dev.tuyaDeviceId,
            [{ code: 'bright_value_v2', value: Math.round((level / 100) * 1000) }],
            traceparent
          );
        } else if (dev.protocol === 'zigbee2mqtt') {
          await core.sendZigbeeCommand(
            dev.ieeeAddress || dev.name,
            { brightness: Math.round((level / 100) * 254) },
            traceparent
          );
        } else if (dev.commandTopic) {
          await core.publishMqtt(
            dev.commandTopic,
            { [dev.commandKey || 'level']: level },
            traceparent
          );
        }

        state = {
          ...state,
          devices: state.devices.map((d) =>
            d.id === deviceId
              ? { ...d, level, isOn: level > 0, lastSeen: nowIso(), traceparent }
              : d
          ),
        };
        break;
      }

      case 'device:favorite': {
        const deviceId = String(data.deviceId ?? '');
        state = {
          ...state,
          devices: state.devices.map((d) =>
            d.id === deviceId ? { ...d, isFavorite: !d.isFavorite } : d
          ),
        };
        break;
      }

      case 'device:delete': {
        const deviceId = String(data.deviceId ?? '');
        const target = state.devices.find((d) => d.id === deviceId);
        if (target?.tuyaDeviceId && target.tuyaMode === 'local') {
          const core = this.getOwnedCoreClient(userId, target.coreId || state.activeCoreId);
          await core?.disconnectTuyaLocal(target.tuyaDeviceId, traceparent).catch(() => {});
        }
        state = {
          ...state,
          devices: state.devices.filter((d) => d.id !== deviceId),
          deviceGroups: state.deviceGroups.map((g) => ({
            ...g,
            deviceIds: g.deviceIds.filter((id) => id !== deviceId),
          })),
        };
        break;
      }

      case 'device:provision': {
        const name = String(data.name ?? '').trim();
        if (!name || name.length < 2) {
          throw validationError('Device name min 2 characters.', {
            name: 'Device name min 2 characters.',
          });
        }
        const core = this.requireCoreClient(userId, requestedCoreId);
        const roomId = String(data.roomId ?? state.rooms[0]?.id ?? '');
        const category = (data.category as Device['category']) || 'switches';
        const protocol = (data.protocol as Device['protocol']) || 'mqtt';
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const topicPrefix = core.getCoreKey() || core.id;
        const mqttTopic =
          typeof data.mqttTopic === 'string' && data.mqttTopic.trim()
            ? data.mqttTopic.trim()
            : `${topicPrefix}/${slug}/data`;
        const commandTopic =
          typeof data.commandTopic === 'string' && data.commandTopic.trim()
            ? data.commandTopic.trim()
            : `${topicPrefix}/${slug}/set`;

        const dev: Device = {
          id: `dev-${requestedCoreId}-${crypto.randomUUID()}`,
          name,
          roomId,
          category,
          protocol,
          isOn: false,
          isFavorite: Boolean(data.addAsFavorite ?? true),
          online: true,
          wattage: Math.max(0, Number(data.wattage) || 10),
          signalStrength: -45,
          lastSeen: nowIso(),
          mqttTopic,
          commandTopic,
          coreId: core.id,
          coreManaged: true,
          traceparent,
        };
        state = {
          ...state,
          devices: [...state.devices, dev],
          activityLogs: [
            makeLog({
              deviceOrPlace: name,
              roomName: getRoomName(state, roomId),
              source: core.getName(),
              sourceDetail: mqttTopic,
              statusLabel: 'Added',
              badgeTone: 'blue',
              traceparent,
            }),
            ...state.activityLogs,
          ],
        };
        break;
      }

      case 'mcu:pin:set': {
        const mcuId = String(data.mcuId ?? '');
        const pinName = String(data.pinName ?? '');
        const value = data.value as number | boolean | string;
        const mcu = state.microcontrollers.find((m) => m.id === mcuId);
        const pin = mcu?.pins.find((p) => p.pin === pinName);
        if (!mcu || !pin) {
          throw new AppError(404, 'Not Found', 'Node or pin not found.', 'pin-not-found');
        }

        const core = this.requireCoreClient(userId, mcu.coreId || state.activeCoreId);
        const targetTopic = pin.commandTopic || mcu.commandTopic;
        if (targetTopic) {
          const key = pin.commandKey || pin.pin;
          await core.publishMqtt(targetTopic, { [key]: value }, traceparent);
        }

        const ts = nowIso();
        state = {
          ...state,
          microcontrollers: state.microcontrollers.map((m) =>
            m.id !== mcuId
              ? m
              : {
                  ...m,
                  pins: m.pins.map((p) =>
                    p.pin === pinName ? { ...p, value, lastUpdated: ts } : p
                  ),
                }
          ),
          devices: state.devices.map((d) =>
            d.mcuId === mcuId && d.virtualPin === pinName
              ? {
                  ...d,
                  isOn: typeof value === 'boolean' ? value : d.isOn,
                  lastSeen: ts,
                  traceparent,
                }
              : d
          ),
          activityLogs: [
            makeLog({
              deviceOrPlace: `${mcu.name} · ${pin.pin}`,
              roomName: getRoomName(state, mcu.roomId),
              source: core.getName(),
              sourceDetail: targetTopic || mcu.mqttTopic || 'Pin',
              statusLabel: String(value),
              badgeTone: 'blue',
              traceparent,
            }),
            ...state.activityLogs,
          ],
        };
        break;
      }

      case 'mqtt:publish': {
        const topic = String(data.topic ?? '').trim();
        const rawPayload = data.payload;
        if (!topic) {
          throw validationError('MQTT topic required.', { topic: 'MQTT topic required.' });
        }
        if (!isSafeMqttPublishTopic(topic)) {
          throw validationError('MQTT topic is reserved or contains forbidden characters.', {
            topic: 'Use a publish topic without wildcards, null bytes, or reserved prefixes.',
          });
        }

        let parsed: Record<string, unknown>;
        if (typeof rawPayload === 'string') {
          try {
            const candidate = JSON.parse(rawPayload);
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
              throw new Error('not-object');
            }
            parsed = candidate as Record<string, unknown>;
          } catch {
            throw validationError('Payload must be valid JSON object.', {
              payload: 'Payload must be valid JSON object.',
            });
          }
        } else if (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)) {
          parsed = rawPayload as Record<string, unknown>;
        } else {
          throw validationError('Payload must be valid JSON object.', {
            payload: 'Payload must be valid JSON object.',
          });
        }

        const core = this.requireCoreClient(userId, requestedCoreId);
        await core.publishMqtt(topic, parsed, traceparent);
        state = {
          ...state,
          activityLogs: [
            makeLog({
              deviceOrPlace: topic,
              roomName: core.getName(),
              source: 'MQTT Publish',
              sourceDetail: JSON.stringify(parsed).slice(0, 60),
              statusLabel: 'Sent',
              badgeTone: 'green',
              traceparent,
            }),
            ...state.activityLogs,
          ],
        };
        break;
      }

      case 'cloud-mqtt:configure': {
        if (!this.cloudMqttBridge) {
          throw new AppError(
            500,
            'Bridge Unavailable',
            'Cloud MQTT bridge is not initialized.',
            'cloud-mqtt-unavailable'
          );
        }
        const brokerUrl = typeof data.brokerUrl === 'string' ? data.brokerUrl.trim() : '';
        const username = typeof data.username === 'string' ? data.username.trim() : '';
        const password = typeof data.password === 'string' ? data.password : '';
        const clientGroup =
          typeof data.clientGroup === 'string' && data.clientGroup.trim()
            ? data.clientGroup.trim()
            : 'ruangkit-cloud';
        const useSharedSub = data.useSharedSub !== false;
        const coalesceMs = Number(data.coalesceMs) || 120;
        const existingBroker = this.cloudMqttBridge.getPersistedConfig();
        if (existingBroker?.brokerUrl && existingBroker.ownerId !== userId) {
          throw new AppError(403, 'Forbidden', 'Cloud MQTT configuration belongs to another account.', 'forbidden');
        }

        const nextBroker = await this.cloudMqttBridge.configure(
          { brokerUrl, username, password, clientGroup, useSharedSub, ownerId: userId },
          traceparent
        );

        // Auto-sync Cloud MQTT config down to any direct HTTP-connected Cores
        for (const node of this.coreRegistry.listNodesForOwner?.(userId) ?? this.coreRegistry.listNodes()) {
          const client = this.getOwnedCoreClient(userId, node.id);
          if (client && node.urlSet && node.status === 'connected') {
            await client
              .configureCloudMqtt(
                {
                  brokerUrl,
                  username,
                  password,
                  coreKey: client.getCoreKey() || undefined,
                  coalesceMs,
                },
                traceparent
              )
              .catch(() => {});
          }
        }

        state = {
          ...state,
          cloudMqtt: nextBroker,
          activityLogs: [
            makeLog({
              deviceOrPlace: 'Cloud MQTT Broker',
              roomName: clientGroup,
              source: useSharedSub ? 'MQTT 5 $share' : 'MQTT',
              sourceDetail: brokerUrl,
              statusLabel: 'Configured',
              badgeTone: 'green',
              traceparent,
            }),
            ...state.activityLogs,
          ].slice(0, 60),
        };
        break;
      }

      case 'cloud-mqtt:sync': {
        if (!this.cloudMqttBridge) break;
        const existingBroker = this.cloudMqttBridge.getPersistedConfig();
        if (existingBroker?.ownerId !== userId) {
          throw new AppError(403, 'Forbidden', 'Cloud MQTT configuration belongs to another account.', 'forbidden');
        }
        const requestedKey = typeof data.coreKey === 'string' ? data.coreKey.trim() : '';
        const ownKeys = (this.coreRegistry.listNodesForOwner?.(userId) ?? this.coreRegistry.listNodes())
          .map((n) => n.coreKey)
          .filter((k): k is string => Boolean(k));
        if (requestedKey && !ownKeys.includes(requestedKey)) {
          throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
        }
        const targets = requestedKey ? [requestedKey] : ownKeys;
        for (const k of targets) {
          await this.cloudMqttBridge.publishCoreCommand(k, 'state:sync', {}, traceparent).catch(() => {});
        }
        break;
      }

      case 'thermostat:set': {
        const deltaOrValue = Number(data.deltaOrValue);
        const isAbsolute = Boolean(data.isAbsolute);
        if (!Number.isFinite(deltaOrValue)) {
          throw validationError('Numeric temperature required.', {
            targetTemp: 'Numeric temperature required.',
          });
        }
        const targetTemp = Math.min(
          30,
          Math.max(16, isAbsolute ? deltaOrValue : state.thermostat.targetTemp + deltaOrValue)
        );
        state = {
          ...state,
          thermostat: { ...state.thermostat, targetTemp },
        };
        break;
      }

      case 'thermostat:toggle': {
        state = {
          ...state,
          thermostat: { ...state.thermostat, isOn: !state.thermostat.isOn },
        };
        break;
      }

      case 'security:set': {
        const mode = data.mode;
        if (mode !== 'Armed Away' && mode !== 'Armed Home' && mode !== 'Disarmed') {
          throw validationError('Invalid security mode.', { mode: 'Invalid security mode.' });
        }
        const activeCore = state.cores.find((c) => c.id === state.activeCoreId);
        state = {
          ...state,
          securityMode: mode,
          activityLogs: [
            makeLog({
              deviceOrPlace: 'Security',
              roomName: activeCore?.name || state.homes[0]?.name || 'Workspace',
              source: 'WebSocket',
              sourceDetail: 'Mode',
              statusLabel: mode,
              badgeTone: mode === 'Disarmed' ? 'neutral' : 'green',
              traceparent,
            }),
            ...state.activityLogs,
          ],
        };
        break;
      }

      case 'scene:run': {
        const sceneId = String(data.sceneId ?? '');
        const scene = state.scenes.find((s) => s.id === sceneId);
        if (!scene) throw new AppError(404, 'Not Found', 'Scene not found.', 'scene-not-found');
        for (const act of scene.actions) {
          if (act.targetType === 'device') {
            const dev = state.devices.find((d) => d.id === act.targetId);
            if (dev && typeof act.value === 'boolean') {
              const core = this.requireCoreClient(userId, dev.coreId || state.activeCoreId);
              await this.dispatchDeviceSwitch(core, dev, act.value, traceparent);
              state = this.applyDevicePower(state, dev, act.value, 'Scene', traceparent);
            }
          }
        }
        state = {
          ...state,
          scenes: state.scenes.map((s) =>
            s.id === sceneId ? { ...s, lastTriggered: nowIso() } : s
          ),
        };
        break;
      }

      case 'scene:add': {
        const name = String(data.name ?? '').trim();
        if (!name) {
          throw validationError('Scene name required.', { name: 'Scene name required.' });
        }
        const validAccents = new Set(['blue', 'amber', 'emerald', 'coral', 'purple']);
        const validIcons = new Set(['sun', 'film', 'briefcase', 'shield', 'moon']);
        const accent =
          typeof data.accent === 'string' && validAccents.has(data.accent)
            ? (data.accent as AppState['scenes'][number]['accent'])
            : 'blue';
        const icon =
          typeof data.icon === 'string' && validIcons.has(data.icon)
            ? (data.icon as AppState['scenes'][number]['icon'])
            : 'sun';
        const rawActions = Array.isArray(data.actions) ? data.actions : [];
        const actions = rawActions
          .filter(
            (a): a is Record<string, unknown> =>
              Boolean(a && typeof a === 'object' && typeof (a as Record<string, unknown>).targetId === 'string')
          )
          .map((a) => ({
            targetType: (a.targetType === 'virtualPin' ? 'virtualPin' : 'device') as 'device' | 'virtualPin',
            targetId: String(a.targetId),
            ...(typeof a.virtualPin === 'string' ? { virtualPin: a.virtualPin } : {}),
            value:
              typeof a.value === 'boolean' || typeof a.value === 'number' || typeof a.value === 'string'
                ? a.value
                : false,
          }));

        state = {
          ...state,
          scenes: [
            ...state.scenes,
            {
              id: `scene-${crypto.randomUUID()}`,
              name,
              accent,
              icon,
              actions,
            },
          ],
        };
        break;
      }

      case 'scene:delete': {
        const sceneId = String(data.sceneId ?? '');
        state = {
          ...state,
          scenes: state.scenes.filter((s) => s.id !== sceneId),
        };
        break;
      }

      case 'widget:add': {
        const title = String(data.title ?? '').trim();
        if (!title) {
          throw validationError('Widget title required.', { title: 'Widget title required.' });
        }
        state = {
          ...state,
          widgets: [
            ...state.widgets,
            {
              id: `wgt-${crypto.randomUUID()}`,
              title,
              type: (data.type as AppState['widgets'][number]['type']) || 'value',
              mcuId: String(data.mcuId ?? ''),
              virtualPin: String(data.virtualPin ?? ''),
              roomId: String(data.roomId ?? 'all'),
              accent: (data.accent as AppState['widgets'][number]['accent']) || 'blue',
              unit: typeof data.unit === 'string' ? data.unit : undefined,
              min: typeof data.min === 'number' ? data.min : undefined,
              max: typeof data.max === 'number' ? data.max : undefined,
            },
          ],
        };
        break;
      }

      case 'widget:delete': {
        const widgetId = String(data.widgetId ?? '');
        state = {
          ...state,
          widgets: state.widgets.filter((w) => w.id !== widgetId),
        };
        break;
      }

      case 'automation:toggle': {
        const ruleId = String(data.ruleId ?? '');
        state = {
          ...state,
          automations: state.automations.map((a) =>
            a.id === ruleId ? { ...a, enabled: !a.enabled } : a
          ),
        };
        break;
      }

      case 'automation:test': {
        const ruleId = String(data.ruleId ?? '');
        const rule = state.automations.find((a) => a.id === ruleId);
        if (rule) {
          state = await this.executeAutomationRule(userId, state, rule, traceparent);
        }
        break;
      }

      case 'automation:add': {
        const name = String(data.name ?? '').trim();
        if (!name) {
          throw validationError('Rule name required.', { name: 'Rule name required.' });
        }
        const trigger = data.trigger;
        const actionData = data.action;
        const triggerTypes = new Set(['virtualPin', 'device', 'schedule']);
        const actionTypes = new Set(['device', 'virtualPin', 'scene']);
        const validScalar = (value: unknown) =>
          typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
        if (
          typeof trigger !== 'object' || trigger === null || Array.isArray(trigger) ||
          !triggerTypes.has(String((trigger as Record<string, unknown>).type)) ||
          typeof actionData !== 'object' || actionData === null || Array.isArray(actionData) ||
          !actionTypes.has(String((actionData as Record<string, unknown>).type)) ||
          typeof (actionData as Record<string, unknown>).targetId !== 'string' ||
          !validScalar((actionData as Record<string, unknown>).value)
        ) {
          throw validationError('Automation trigger and action are required and must be valid.', {
            trigger: 'Choose a valid trigger.',
            action: 'Choose a valid action.',
          });
        }
        const rule = data as unknown as Omit<AutomationRule, 'id'>;
        state = {
          ...state,
          automations: [...state.automations, { ...rule, id: `auto-${crypto.randomUUID()}`, name }],
        };
        break;
      }

      case 'automation:delete': {
        const ruleId = String(data.ruleId ?? '');
        state = {
          ...state,
          automations: state.automations.filter((a) => a.id !== ruleId),
        };
        break;
      }

      case 'room:add': {
        const name = String(data.name ?? '').trim();
        if (!name) {
          throw validationError('Room name required.', { name: 'Room name required.' });
        }
        state = {
          ...state,
          rooms: [
            ...state.rooms,
            {
              id: `room-${crypto.randomUUID()}`,
              homeId: state.activeHomeId,
              name,
              floor: typeof data.floor === 'string' ? data.floor : 'F1',
              targetTemp: 24,
              icon: 'bed',
              mapX: 50,
              mapY: 50,
            },
          ],
        };
        break;
      }

      case 'room:delete': {
        const roomId = String(data.roomId ?? '');
        if (state.rooms.some((r) => r.id === roomId)) {
          const remaining = state.rooms.filter((r) => r.id !== roomId);
          const fallback = remaining[0]?.id ?? '';
          state = {
            ...state,
            rooms: remaining,
            devices: state.devices.map((d) =>
              d.roomId === roomId ? { ...d, roomId: fallback } : d
            ),
            microcontrollers: state.microcontrollers.map((m) =>
              m.roomId === roomId ? { ...m, roomId: fallback } : m
            ),
            deviceGroups: state.deviceGroups.map((g) =>
              g.roomId === roomId ? { ...g, roomId: 'all' } : g
            ),
            widgets: state.widgets.map((w) =>
              w.roomId === roomId ? { ...w, roomId: 'all' } : w
            ),
          };
        }
        break;
      }

      case 'group:add': {
        const name = String(data.name ?? '').trim();
        const deviceIds = Array.isArray(data.deviceIds) ? (data.deviceIds as string[]) : [];
        if (!name) {
          throw validationError('Group name required.', { name: 'Group name required.' });
        }
        state = {
          ...state,
          deviceGroups: [
            ...state.deviceGroups,
            {
              id: `grp-${crypto.randomUUID()}`,
              name,
              roomId: String(data.roomId ?? 'all'),
              deviceIds,
              icon: 'cpu',
            },
          ],
        };
        break;
      }

      case 'group:delete': {
        const groupId = String(data.groupId ?? '');
        state = {
          ...state,
          deviceGroups: state.deviceGroups.filter((g) => g.id !== groupId),
        };
        break;
      }

      case 'group:toggle': {
        const groupId = String(data.groupId ?? '');
        const group = state.deviceGroups.find((g) => g.id === groupId);
        if (!group) break;
        const targetOn = !state.devices
          .filter((d) => group.deviceIds.includes(d.id))
          .some((d) => d.isOn);
        for (const devId of group.deviceIds) {
          const dev = state.devices.find((d) => d.id === devId);
          if (dev) {
            const core = this.requireCoreClient(userId, dev.coreId || state.activeCoreId);
            await this.dispatchDeviceSwitch(core, dev, targetOn, traceparent);
            state = this.applyDevicePower(state, dev, targetOn, 'Group', traceparent);
          }
        }
        break;
      }

      case 'member:add': {
        const name = String(data.name ?? '').trim();
        if (!name) {
          throw validationError('Member name required.', { name: 'Member name required.' });
        }
        const activeCore = state.cores.find((c) => c.id === state.activeCoreId);
        state = {
          ...state,
          members: [
            ...state.members,
            {
              id: `mem-${crypto.randomUUID()}`,
              name,
              email: String(data.email || `${name.toLowerCase().replace(/\s+/g, '.')}@ruangkit.io`),
              role: data.role === 'Administrator' || data.role === 'Guest' ? data.role : 'Member',
              avatarVariant: (data.avatarVariant as AppState['members'][number]['avatarVariant']) || 'nadia',
              locationLabel: activeCore?.name || state.homes[0]?.name || 'Home',
              atHome: true,
              mapX: 46,
              mapY: 74,
            },
          ],
        };
        break;
      }

      case 'member:delete': {
        const memberId = String(data.memberId ?? '');
        state = {
          ...state,
          members: state.members.filter((m) => m.id !== memberId),
        };
        break;
      }

      case 'profile:update': {
        const patch = data as Partial<AppState['profile']>;
        if (typeof patch.name === 'string' && patch.name.trim().length < 2) {
          throw validationError('Name min 2 characters.', { name: 'Name min 2 characters.' });
        }
        if (
          typeof patch.email === 'string' &&
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.email.trim())
        ) {
          throw validationError('Valid email required.', { email: 'Valid email required.' });
        }
        state = {
          ...state,
          profile: {
            ...state.profile,
            ...(typeof patch.name === 'string' && patch.name.trim() ? { name: patch.name.trim() } : {}),
            ...(typeof patch.email === 'string' && patch.email.trim() ? { email: patch.email.trim().toLowerCase() } : {}),
            ...(typeof patch.mqttBrokerHost === 'string' ? { mqttBrokerHost: patch.mqttBrokerHost } : {}),
            ...(typeof patch.twoFactorEnabled === 'boolean' ? { twoFactorEnabled: patch.twoFactorEnabled } : {}),
          },
        };
        if (user) {
          this.userRepo.save({
            ...user,
            name: state.profile.name,
            email: state.profile.email,
          });
        }
        break;
      }

      case 'notifications:read-all': {
        state = {
          ...state,
          notifications: state.notifications.map((n) => ({ ...n, read: true })),
        };
        break;
      }

      case 'zigbee:permit-join': {
        const core = this.requireCoreClient(userId, requestedCoreId);
        await core.permitZigbeeJoin(60, traceparent);
        state = {
          ...state,
          zigbee: { ...state.zigbee, permitJoinSeconds: 60 },
        };
        break;
      }

      case 'tuya:cloud:configure': {
        const region = (typeof data.region === 'string' ? data.region : 'sg') as TuyaRegion;
        const clientId = typeof data.clientId === 'string' ? data.clientId.trim() : '';
        const clientSecret = typeof data.clientSecret === 'string' ? data.clientSecret.trim() : '';
        const uid = typeof data.uid === 'string' ? data.uid.trim() : undefined;

        const fieldErrors: Record<string, string> = {};
        if (!clientId) fieldErrors.clientId = 'Access ID required.';
        if (!clientSecret) fieldErrors.clientSecret = 'Access Secret required.';
        if (Object.keys(fieldErrors).length > 0) {
          throw validationError(Object.values(fieldErrors)[0], fieldErrors);
        }

        const core = this.requireCoreClient(userId, requestedCoreId);
        const snapshots = await core.configureTuyaCloud(
          { region, clientId, clientSecret, uid },
          traceparent
        );
        state = upsertTuyaCloudDevices(
          state,
          snapshots,
          () => false,
          traceparent,
          core.id
        );
        state = {
          ...state,
          activityLogs: [
            makeLog({
              deviceOrPlace: 'Tuya Cloud',
              roomName: core.getName(),
              source: core.getName(),
              sourceDetail: `${snapshots.length} synced`,
              statusLabel: 'Connected',
              badgeTone: 'green',
              traceparent,
            }),
            ...state.activityLogs,
          ].slice(0, 60),
        };
        break;
      }

      case 'tuya:cloud:sync': {
        const core = this.requireCoreClient(userId, requestedCoreId);
        const snapshots = await core.syncTuyaCloud(traceparent);
        state = upsertTuyaCloudDevices(state, snapshots, () => false, traceparent, core.id);
        break;
      }

      case 'tuya:local:discover': {
        const core = this.requireCoreClient(userId, requestedCoreId);
        const discovered = await core.discoverTuyaLan(traceparent);
        state = {
          ...state,
          tuyaStatus: {
            ...state.tuyaStatus,
            discoveredLan: discovered,
          },
        };
        break;
      }

      case 'tuya:local:connect': {
        const core = this.requireCoreClient(userId, requestedCoreId);
        const deviceId = String(data.deviceId ?? '').trim();
        const localKey = typeof data.localKey === 'string' ? data.localKey.trim() : '';
        const ip = typeof data.ip === 'string' ? data.ip.trim() : undefined;
        const version = (typeof data.version === 'string' ? data.version : '3.3') as TuyaLocalVersion;
        const dpIndex = Number(data.dpIndex) || 1;
        const dpCode = typeof data.dpCode === 'string' ? data.dpCode.trim() : 'switch_1';
        const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : undefined;
        const roomId = typeof data.roomId === 'string' ? data.roomId : state.rooms[0]?.id;
        const category = (data.category as DeviceCategory) || 'switches';

        if (!deviceId) {
          throw validationError('Tuya Device ID required.', { deviceId: 'Device ID required.' });
        }

        const dps = await core.connectTuyaLocal(
          {
            deviceId,
            localKey,
            ip,
            version,
            name,
            roomId,
            category,
            dpIndex,
            dpCode,
          },
          traceparent
        );

        const applied = applyTuyaLocalDataToState(
          state,
          { coreId: core.id, deviceId, dps, online: true, receivedAtIso: nowIso() },
          { name, roomId, category, ip, version, dpIndex, dpCode },
          traceparent
        );
        state = {
          ...applied.nextState,
          activityLogs: [
            makeLog({
              deviceOrPlace: name || `Tuya ${deviceId.slice(-4)}`,
              roomName: getRoomName(state, roomId || 'all'),
              source: `${core.getName()} · v${version}`,
              sourceDetail: ip || 'LAN TCP 6668',
              statusLabel: 'Connected',
              badgeTone: 'green',
              traceparent,
            }),
            ...applied.nextState.activityLogs,
          ].slice(0, 60),
        };
        break;
      }

      case 'tuya:mode:switch': {
        const deviceId = String(data.deviceId ?? '');
        const nextMode = data.mode === 'local' ? 'local' : 'cloud';
        const dev = state.devices.find((d) => d.id === deviceId);
        if (!dev || !dev.tuyaDeviceId) {
          throw new AppError(404, 'Not Found', 'Tuya device not found.', 'device-not-found');
        }
        const core = this.requireCoreClient(userId, dev.coreId || state.activeCoreId);

        if (nextMode === 'local') {
          const providedKey = typeof data.localKey === 'string' ? data.localKey.trim() : '';
          await core.connectTuyaLocal(
            {
              deviceId: dev.tuyaDeviceId,
              localKey: providedKey,
              ip: dev.tuyaLocalIp,
              version: dev.tuyaLocalVersion ?? '3.3',
              name: dev.name,
              dpIndex: dev.tuyaLocalDpIndex ?? 1,
              dpCode: dev.tuyaDpCode ?? 'switch_1',
            },
            traceparent
          );
        }

        state = {
          ...state,
          devices: state.devices.map((d) =>
            d.id === deviceId
              ? {
                  ...d,
                  tuyaMode: nextMode,
                  protocol: nextMode === 'local' ? 'tuya_local' : 'tuya_cloud',
                  coreManaged: true,
                }
              : d
          ),
        };
        break;
      }

      case 'workspace:reset': {
        const user = this.userRepo.findById(userId);
        state = createInitialAppState(
          { name: user?.name ?? 'User', email: user?.email ?? 'user@ruangkit.io' },
          this.coreRegistry.listNodesForOwner?.(userId) ?? this.coreRegistry.listNodes(new Map()),
          this.coreRegistry.listNodesForOwner?.(userId)[0]?.id ?? ''
        );
        break;
      }

      default:
        break;
    }

    state = this.syncCoreMirrors(state, userId);
    this.workspaceRepo.set(userId, state);
    this.hub?.broadcastWorkspaceState(userId, state, traceparent);
    return state;
  }

  private async dispatchDeviceSwitch(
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

  private applyDevicePower(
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

  private async executeAutomationRule(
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
