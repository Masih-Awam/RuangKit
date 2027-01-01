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

import { WorkspaceRuntimeUseCases } from './WorkspaceRuntimeUseCases.ts';
import { extractObservedHistorySamples, recordTopActivityIfNew } from '../../domain/historyObservationExtractor.ts';
import { getRoomName, makeLog } from './workspaceRuntime/helpers.ts';
import { markWorkspaceNotificationsRead, updateWorkspaceProfile } from '../settings/WorkspaceProfileCommands.ts';
import { addWorkspaceRoom, deleteWorkspaceRoom, selectWorkspaceHome } from './WorkspaceLocationCommands.ts';
import { addWorkspaceAutomation, deleteWorkspaceAutomation, toggleWorkspaceAutomation, updateWorkspaceAutomation } from '../automations/WorkspaceAutomationCommands.ts';
import { addWorkspaceDeviceGroup, deleteWorkspaceDeviceGroup, removeWorkspaceDevice, toggleWorkspaceDeviceFavorite, updateWorkspaceDevice } from '../devices/WorkspaceDeviceCommands.ts';
import { addWorkspaceScene, addWorkspaceWidget, deleteWorkspaceScene, deleteWorkspaceWidget, runWorkspaceScene, updateWorkspaceScene, updateWorkspaceWidget } from '../presentation/WorkspacePresentationCommands.ts';
import { addWorkspaceMember, deleteWorkspaceMember, setWorkspaceSecurityMode, setWorkspaceThermostat, toggleWorkspaceThermostat } from '../settings/WorkspaceSettingsCommands.ts';
import { provisionWorkspaceDevice, publishWorkspaceMqtt, setWorkspaceDeviceLevel, setWorkspaceMcuPin, toggleWorkspaceDevice, toggleWorkspaceDeviceGroup } from '../devices/WorkspaceDeviceIoCommands.ts';
import { restoreWorkspaceDevice } from '../devices/WorkspaceDeviceReimport.ts';
import { addWorkspaceCore, clearWorkspaceCoreLogs, configureWorkspaceCore, removeWorkspaceCore, resetWorkspaceState, selectWorkspaceCore, syncWorkspaceCore } from '../core/WorkspaceCoreCommands.ts';
import { configureWorkspaceCloudMqtt, syncWorkspaceCloudMqtt } from '../integrations/WorkspaceCloudMqttCommands.ts';
import { configureWorkspaceTuyaCloud, connectWorkspaceTuyaLocal, discoverWorkspaceTuyaLocal, refreshWorkspaceTuyaCloudDevice, switchWorkspaceTuyaMode, syncWorkspaceTuyaCloud } from '../integrations/WorkspaceTuyaCommands.ts';

export class WorkspaceUseCases {
  private readonly runtime: WorkspaceRuntimeUseCases;

  constructor(
    workspaceRepo: IWorkspaceRepository,
    userRepo: IUserRepository,
    coreRegistry: ICoreRegistry,
    cloudMqttBridge?: ICloudMqttBridge,
    historyRepo?: IHistoryRepository
  ) {
    this.runtime = new WorkspaceRuntimeUseCases(
      workspaceRepo,
      userRepo,
      coreRegistry,
      cloudMqttBridge,
      historyRepo
    );
  }

  attachRealtimeHub(hub: IRealtimeHub): void {
    this.runtime.attachRealtimeHub(hub);
  }

  startScheduler(): void {
    this.runtime.scheduler.start();
  }

  stopScheduler(): void {
    this.runtime.shutdownAutomationRuntime();
  }

  getOrCreateWorkspace(userId: string): Promise<AppState> {
    return this.runtime.getOrCreateWorkspace(userId);
  }

  handleCoreStatusUpdate(...args: Parameters<WorkspaceRuntimeUseCases['handleCoreStatusUpdate']>): ReturnType<WorkspaceRuntimeUseCases['handleCoreStatusUpdate']> {
    return this.runtime.handleCoreStatusUpdate(...args);
  }

  handleCoreLog(...args: Parameters<WorkspaceRuntimeUseCases['handleCoreLog']>): ReturnType<WorkspaceRuntimeUseCases['handleCoreLog']> {
    return this.runtime.handleCoreLog(...args);
  }

  handleCoreSnapshot(...args: Parameters<WorkspaceRuntimeUseCases['handleCoreSnapshot']>): ReturnType<WorkspaceRuntimeUseCases['handleCoreSnapshot']> {
    return this.runtime.handleCoreSnapshot(...args);
  }

  handleCoreZigbeeData(...args: Parameters<WorkspaceRuntimeUseCases['handleCoreZigbeeData']>): ReturnType<WorkspaceRuntimeUseCases['handleCoreZigbeeData']> {
    return this.runtime.handleCoreZigbeeData(...args);
  }

  handleTuyaLocalData(...args: Parameters<WorkspaceRuntimeUseCases['handleTuyaLocalData']>): ReturnType<WorkspaceRuntimeUseCases['handleTuyaLocalData']> {
    return this.runtime.handleTuyaLocalData(...args);
  }

  handleTuyaLocalConnectionChange(...args: Parameters<WorkspaceRuntimeUseCases['handleTuyaLocalConnectionChange']>): ReturnType<WorkspaceRuntimeUseCases['handleTuyaLocalConnectionChange']> {
    return this.runtime.handleTuyaLocalConnectionChange(...args);
  }

  handleMqttStatusUpdate(...args: Parameters<WorkspaceRuntimeUseCases['handleMqttStatusUpdate']>): ReturnType<WorkspaceRuntimeUseCases['handleMqttStatusUpdate']> {
    return this.runtime.handleMqttStatusUpdate(...args);
  }

  handleCloudMqttStatus(...args: Parameters<WorkspaceRuntimeUseCases['handleCloudMqttStatus']>): ReturnType<WorkspaceRuntimeUseCases['handleCloudMqttStatus']> {
    return this.runtime.handleCloudMqttStatus(...args);
  }

  handleCloudCoreState(...args: Parameters<WorkspaceRuntimeUseCases['handleCloudCoreState']>): ReturnType<WorkspaceRuntimeUseCases['handleCloudCoreState']> {
    return this.runtime.handleCloudCoreState(...args);
  }

  handleCloudTelemetryBatch(...args: Parameters<WorkspaceRuntimeUseCases['handleCloudTelemetryBatch']>): ReturnType<WorkspaceRuntimeUseCases['handleCloudTelemetryBatch']> {
    return this.runtime.handleCloudTelemetryBatch(...args);
  }

  handleIncomingMqttPacket(...args: Parameters<WorkspaceRuntimeUseCases['handleIncomingMqttPacket']>): ReturnType<WorkspaceRuntimeUseCases['handleIncomingMqttPacket']> {
    return this.runtime.handleIncomingMqttPacket(...args);
  }

  async executeCommand(
    userId: string,
    action: WsClientAction,
    data: Record<string, unknown>,
    traceparent = createTraceparent(),
    actorUserId = userId
  ): Promise<AppState> {
    const prevTopLogId = (await this.runtime.workspaceRepo.get(userId))?.activityLogs[0]?.id;
    const state = await this.runtime.withUserMutation(userId, () =>
      this.executeCommandSerial(userId, action, data, traceparent, actorUserId)
    );
    recordTopActivityIfNew(this.runtime.historyRepo, userId, prevTopLogId, state.activityLogs);
    void this.runtime.schedulePendingTuyaReconciliation(userId).catch((err) => {
      console.error('Pending Tuya reconciliation failed:', err instanceof Error ? err.message : String(err));
    });
    return state;
  }

  reconcilePendingTuyaCommands(
    userId: string,
    coreId?: string,
    traceparent = createTraceparent()
  ): Promise<AppState | null> {
    return this.runtime.reconcilePendingTuyaCommands(userId, coreId, traceparent);
  }

  /** Verifies Core/workspace ownership of every scoped definition target and saved IR code. */
  private async verifyAutomationScope(
    state: AppState,
    userId: string,
    sources: ReadonlyArray<{ sourceId?: string; sourceType?: string; coreId?: string }>,
    actions: ReadonlyArray<{ type?: string; targetType?: string; targetId: string; remoteId?: string; codeId?: string }>,
    traceparent: string
  ): Promise<void> {
    const requireOwnedCore = (coreId: string | undefined) => {
      if (coreId && !this.runtime.ownsCore(userId, coreId)) {
        throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
      }
    };
    for (const source of sources) {
      const device = state.devices.find((d) => d.id === source.sourceId);
      const mcu = state.microcontrollers.find((m) => m.id === source.sourceId);
      requireOwnedCore(device?.coreId ?? mcu?.coreId);
    }
    for (const action of actions) {
      const device = state.devices.find((d) => d.id === action.targetId);
      const mcu = state.microcontrollers.find((m) => m.id === action.targetId);
      requireOwnedCore(device?.coreId ?? mcu?.coreId);
      if ((action.type ?? action.targetType) !== 'ir') continue;
      if (!device) throw new AppError(422, 'Unprocessable Content', 'Saved IR blaster not found.', 'ir-blaster-not-found');
      const core = this.runtime.getOwnedCoreClient(userId, device.coreId || state.activeCoreId);
      if (!core) throw new AppError(409, 'Conflict', 'Core unavailable for IR blaster.', 'core-missing');
      await this.runtime.verifyIrSavedCode(core, device, action.remoteId!, action.codeId!, traceparent);
    }
  }

  private async executeCommandSerial(
    userId: string,
    action: WsClientAction,
    data: Record<string, unknown>,
    traceparent: string,
    actorUserId = userId
  ): Promise<AppState> {
    if (actorUserId !== userId) {
      const memberRole = await this.runtime.workspaceRepo.getMemberRole?.(userId, actorUserId);
      if (!memberRole) {
        throw new AppError(403, 'Forbidden', 'Workspace membership revoked.', 'forbidden');
      }
      if (action === 'workspace:reset' && memberRole !== 'owner') {
        throw new AppError(403, 'Forbidden', 'Only the workspace owner can reset the workspace.', 'forbidden');
      }
    }
    let state = await this.runtime.getOrCreateWorkspace(userId);
    const requestedCoreId =
      typeof data.coreId === 'string' && data.coreId.trim()
        ? data.coreId.trim()
        : state.activeCoreId;

    switch (action) {
      case 'home:select': {
        state = selectWorkspaceHome(state, String(data.homeId ?? ''));
        break;
      }

      case 'core:select': {
        const coreId = String(data.coreId ?? '').trim();
        state = selectWorkspaceCore(state, userId, coreId, (owner, id) => this.runtime.getOwnedCoreClient(owner, id));
        break;
      }

      case 'core:add': {
        state = await addWorkspaceCore(state, userId, data, traceparent, this.runtime.coreRegistry);
        break;
      }

      case 'core:configure': {
        state = await configureWorkspaceCore(state, userId, data, traceparent, this.runtime.coreRegistry);
        break;
      }

      case 'core:remove': {
        const coreId = String(data.coreId ?? '').trim();
        state = await removeWorkspaceCore(state, userId, coreId, this.runtime.coreRegistry, (owner, id) => this.runtime.ownsCore(owner, id));
        break;
      }

      case 'core:sync': {
        state = await syncWorkspaceCore(state, userId, requestedCoreId, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id));
        break;
      }

      case 'core:logs:clear': {
        state = await clearWorkspaceCoreLogs(state, userId, data.coreId, this.runtime.coreRegistry, (owner, id) => this.runtime.ownsCore(owner, id));
        break;
      }

      case 'device:toggle': {
        const deviceId = String(data.deviceId ?? '');
        const source = typeof data.source === 'string' ? data.source : 'WebSocket';
        state = await toggleWorkspaceDevice(state, userId, deviceId, source, traceparent, {
          requireCoreClient: (owner, coreId) => this.runtime.requireCoreClient(owner, coreId),
          dispatchDeviceSwitch: (core, device, nextOn, trace) => this.runtime.dispatchDeviceSwitch(core, device, nextOn, trace),
          applyDevicePower: (current, device, isOn, eventSource, trace) => this.runtime.applyDevicePower(current, device, isOn, eventSource, trace),
        });
        break;
      }

      case 'device:level': {
        const deviceId = String(data.deviceId ?? '');
        state = await setWorkspaceDeviceLevel(state, userId, deviceId, data.level, traceparent, {
          requireCoreClient: (owner, coreId) => this.runtime.requireCoreClient(owner, coreId),
          dispatchDeviceSwitch: (core, device, nextOn, trace) => this.runtime.dispatchDeviceSwitch(core, device, nextOn, trace),
          applyDevicePower: (current, device, isOn, eventSource, trace) => this.runtime.applyDevicePower(current, device, isOn, eventSource, trace),
        });
        break;
      }

      case 'device:favorite': {
        state = toggleWorkspaceDeviceFavorite(state, String(data.deviceId ?? ''));
        break;
      }

      case 'device:delete': {
        const deviceId = String(data.deviceId ?? '');
        const target = state.devices.find((d) => d.id === deviceId);
        if (
          target?.tuyaDeviceId &&
          target.coreId &&
          (target.tuyaSource ?? target.tuyaMode) === 'local' &&
          target.protocol === 'tuya_local'
        ) {
          const core = this.runtime.getOwnedCoreClient(userId, target.coreId);
          await core?.disconnectTuyaLocal(target.tuyaDeviceId, traceparent).catch(() => {});
        }
        state = removeWorkspaceDevice(state, deviceId);
        break;
      }

      case 'device:update': {
        state = updateWorkspaceDevice(state, data);
        break;
      }

      case 'device:provision': {
        state = await provisionWorkspaceDevice(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id), getRoomName, makeLog);
        break;
      }

      case 'device:reimport': {
        state = await restoreWorkspaceDevice(state, userId, data, traceparent,
          (owner, id) => this.runtime.requireCoreClient(owner, id),
          (owner, id) => this.runtime.ownsCore(owner, id),
          getRoomName, makeLog, applyCoreSnapshotToState);
        break;
      }

      case 'mcu:pin:set': {
        state = await setWorkspaceMcuPin(state, userId, String(data.mcuId ?? ''), String(data.pinName ?? ''), data.value as number | boolean | string, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id), getRoomName, makeLog);
        break;
      }

      case 'mqtt:publish': {
        state = await publishWorkspaceMqtt(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id), makeLog);
        break;
      }

      case 'cloud-mqtt:configure': {
        state = await configureWorkspaceCloudMqtt(
          state, userId, data, traceparent, this.runtime.cloudMqttBridge, this.runtime.coreRegistry,
          (owner, id) => this.runtime.getOwnedCoreClient(owner, id), makeLog,
        );
        break;
      }

      case 'cloud-mqtt:sync': {
        const requestedKey = typeof data.coreKey === 'string' ? data.coreKey.trim() : '';
        await syncWorkspaceCloudMqtt(userId, requestedKey, this.runtime.cloudMqttBridge, this.runtime.coreRegistry, traceparent);
        break;
      }

      case 'thermostat:set': {
        state = setWorkspaceThermostat(state, data);
        break;
      }

      case 'thermostat:toggle': {
        state = toggleWorkspaceThermostat(state);
        break;
      }

      case 'security:set': {
        const mode = data.mode;
        if (mode !== 'Armed Away' && mode !== 'Armed Home' && mode !== 'Disarmed') {
          throw validationError('Invalid security mode.', { mode: 'Invalid security mode.' });
        }
        const activeCore = state.cores.find((c) => c.id === state.activeCoreId);
        state = setWorkspaceSecurityMode(state, mode, makeLog({
              deviceOrPlace: 'Security',
              roomName: activeCore?.name || state.homes[0]?.name || 'Workspace',
              source: 'WebSocket',
              sourceDetail: 'Mode',
              statusLabel: mode,
              badgeTone: mode === 'Disarmed' ? 'neutral' : 'green',
              traceparent,
            }));
        break;
      }

      case 'scene:run': {
        state = await runWorkspaceScene(state, userId, String(data.sceneId ?? ''), traceparent,
          this.runtime.automationContext);
        break;
      }

      case 'scene:add': {
        const candidate = addWorkspaceScene(state, data);
        await this.verifyAutomationScope(candidate, userId, [], candidate.scenes[candidate.scenes.length - 1]!.actions, traceparent);
        state = candidate;
        break;
      }

      case 'scene:update': {
        const candidate = updateWorkspaceScene(state, data);
        const sceneId = typeof data.sceneId === 'string' ? data.sceneId.trim() : String(data.id ?? '').trim();
        await this.verifyAutomationScope(candidate, userId, [], candidate.scenes.find((s) => s.id === sceneId)?.actions ?? [], traceparent);
        state = candidate;
        break;
      }

      case 'scene:delete': {
        state = deleteWorkspaceScene(state, String(data.sceneId ?? ''));
        break;
      }

      case 'widget:add': {
        state = addWorkspaceWidget(state, data);
        break;
      }

      case 'widget:update': {
        state = updateWorkspaceWidget(state, data);
        break;
      }

      case 'widget:delete': {
        state = deleteWorkspaceWidget(state, String(data.widgetId ?? ''));
        break;
      }

      case 'automation:toggle': {
        state = toggleWorkspaceAutomation(state, String(data.ruleId ?? ''));
        break;
      }

      case 'automation:test': {
        const ruleId = String(data.ruleId ?? '');
        const rule = state.automations.find((a) => a.id === ruleId);
        if (!rule) throw new AppError(404, 'Not Found', 'Automation rule not found.', 'automation-not-found');
        state = (await this.runtime.executeAutomationRule(userId, state, rule, traceparent, true)).state;
        break;
      }

      case 'automation:add': {
        const candidate = addWorkspaceAutomation(state, data);
        const rule = candidate.automations[candidate.automations.length - 1]!;
        await this.verifyAutomationScope(candidate, userId, [rule.trigger], rule.actions ?? [rule.action], traceparent);
        state = candidate;
        break;
      }

      case 'automation:update': {
        const candidate = updateWorkspaceAutomation(state, data);
        const ruleId = typeof data.ruleId === 'string' ? data.ruleId.trim() : String(data.id ?? '').trim();
        const rule = candidate.automations.find((a) => a.id === ruleId)!;
        await this.verifyAutomationScope(candidate, userId, [rule.trigger], rule.actions ?? [rule.action], traceparent);
        state = candidate;
        break;
      }

      case 'automation:delete': {
        const ruleId = String(data.ruleId ?? '');
        state = deleteWorkspaceAutomation(state, ruleId);
        this.runtime.clearAutomationRuntime(userId, ruleId);
        break;
      }

      case 'room:add': {
        state = addWorkspaceRoom(state, data);
        break;
      }

      case 'room:delete': {
        state = deleteWorkspaceRoom(state, String(data.roomId ?? ''));
        break;
      }

      case 'group:add': {
        state = addWorkspaceDeviceGroup(state, data);
        break;
      }

      case 'group:delete': {
        state = deleteWorkspaceDeviceGroup(state, String(data.groupId ?? ''));
        break;
      }

      case 'group:toggle': {
        state = await toggleWorkspaceDeviceGroup(state, userId, String(data.groupId ?? ''), traceparent, {
          requireCoreClient: (owner, coreId) => this.runtime.requireCoreClient(owner, coreId),
          dispatchDeviceSwitch: (core, device, nextOn, trace) => this.runtime.dispatchDeviceSwitch(core, device, nextOn, trace),
          applyDevicePower: (current, device, isOn, eventSource, trace) => this.runtime.applyDevicePower(current, device, isOn, eventSource, trace),
        });
        break;
      }

      case 'member:add':
      case 'member:delete': {
        throw new AppError(
          410,
          'Gone',
          'Legacy household member mutations are retired. Use workspace invitations.',
          'retired-flow'
        );
      }

      case 'profile:update': {
        throw new AppError(
          410,
          'Gone',
          'Local profile editing is retired. Manage your identity in Masih Awam Nexus.',
          'retired-flow'
        );
      }

      case 'notifications:read-all': {
        state = markWorkspaceNotificationsRead(state);
        break;
      }

      case 'zigbee:permit-join': {
        const core = this.runtime.requireCoreClient(userId, requestedCoreId);
        await core.permitZigbeeJoin(60, traceparent);
        state = {
          ...state,
          zigbee: { ...state.zigbee, permitJoinSeconds: 60 },
        };
        break;
      }

      case 'tuya:cloud:configure': {
        state = await configureWorkspaceTuyaCloud(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id), makeLog);
        break;
      }

      case 'tuya:cloud:sync': {
        const beforeById = new Map(state.devices.map((d) => [d.id, d]));
        state = await syncWorkspaceTuyaCloud(state, userId, requestedCoreId, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id));
        if (this.runtime.historyRepo?.recordObservedSamples) {
          const changedTimestamps = new Map<string, string>();
          const observedKeysByTarget = new Map<string, Set<string>>();
          for (const d of state.devices) {
            if (!d.lastSeen) continue;
            const prev = beforeById.get(d.id);
            if (d.lastSeen === prev?.lastSeen) continue;
            const keys = new Set<string>();
            if (typeof d.wattage === 'number' && d.wattage !== prev?.wattage) keys.add('wattage');
            for (const [k, v] of Object.entries(d.metrics ?? {})) {
              if (typeof v === 'number' && v !== prev?.metrics?.[k]) keys.add(k);
            }
            if (keys.size > 0) {
              changedTimestamps.set(d.id, d.lastSeen);
              observedKeysByTarget.set(d.id, keys);
            }
          }
          if (changedTimestamps.size > 0) {
            const samples = extractObservedHistorySamples(state, '', requestedCoreId, {
              targetIds: new Set(changedTimestamps.keys()),
              timestampsByTarget: changedTimestamps,
              observedKeysByTarget,
            });
            if (samples.length > 0) await this.runtime.historyRepo.recordObservedSamples(userId, samples).catch(() => undefined);
          }
        }
        break;
      }

      case 'tuya:cloud:refresh': {
        const prevDev = typeof data.deviceId === 'string' ? state.devices.find((d) => d.id === data.deviceId) : undefined;
        state = await refreshWorkspaceTuyaCloudDevice(state, userId, data, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id));
        if (this.runtime.historyRepo?.recordObservedSamples && typeof data.deviceId === 'string') {
          const nextDev = state.devices.find((d) => d.id === data.deviceId);
          if (nextDev?.lastSeen && nextDev.lastSeen !== prevDev?.lastSeen) {
            const keys = new Set<string>();
            if (typeof nextDev.wattage === 'number' && nextDev.wattage !== prevDev?.wattage) keys.add('wattage');
            for (const [k, v] of Object.entries(nextDev.metrics ?? {})) {
              if (typeof v === 'number' && v !== prevDev?.metrics?.[k]) keys.add(k);
            }
            if (keys.size > 0) {
              const samples = extractObservedHistorySamples(state, nextDev.lastSeen, requestedCoreId, {
                targetIds: new Set([nextDev.id]),
                observedKeys: keys,
              });
              if (samples.length > 0) await this.runtime.historyRepo.recordObservedSamples(userId, samples).catch(() => undefined);
            }
          }
        }
        break;
      }

      case 'tuya:local:discover': {
        const discoveryOptions = {
          subnet: typeof data.subnet === 'string' && data.subnet.trim() ? data.subnet.trim() : undefined,
          interface: typeof data.interface === 'string' && data.interface.trim() ? data.interface.trim() : undefined,
          timeoutMs: typeof data.timeoutMs === 'number' && Number.isFinite(data.timeoutMs) ? data.timeoutMs : undefined,
          fast: typeof data.fast === 'boolean' ? data.fast : undefined,
          forceScan: typeof data.forceScan === 'boolean' ? data.forceScan : undefined,
          scanSubnet: typeof data.scanSubnet === 'string' && data.scanSubnet.trim() ? data.scanSubnet.trim() : undefined,
          maxHosts: typeof data.maxHosts === 'number' && Number.isFinite(data.maxHosts) ? data.maxHosts : undefined,
          concurrency: typeof data.concurrency === 'number' && Number.isFinite(data.concurrency) ? data.concurrency : undefined,
        };
        state = await discoverWorkspaceTuyaLocal(
          state,
          userId,
          requestedCoreId,
          traceparent,
          (owner, id) => this.runtime.requireCoreClient(owner, id),
          discoveryOptions,
          () => this.runtime.workspaceRepo.get(userId),
        );
        break;
      }

      case 'tuya:local:connect': {
        state = await connectWorkspaceTuyaLocal(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id), getRoomName, makeLog);
        break;
      }

      case 'tuya:mode:switch': {
        state = await switchWorkspaceTuyaMode(state, userId, data, traceparent, (owner, id) => this.runtime.requireCoreClient(owner, id));
        break;
      }

      case 'workspace:reset': {
        const user = await this.runtime.userRepo.findById(userId);
        state = await resetWorkspaceState(user, userId, this.runtime.coreRegistry);
        break;
      }

      default:
        break;
    }

    state = await this.runtime.syncCoreMirrors(state, userId);
    await this.runtime.workspaceRepo.set(userId, state);
    this.runtime.hub?.broadcastWorkspaceState(userId, state, traceparent);
    return state;
  }


}
