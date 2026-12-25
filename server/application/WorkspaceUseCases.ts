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

import { WorkspaceRuntimeUseCases } from './WorkspaceRuntimeUseCases.ts';
import { markWorkspaceNotificationsRead, updateWorkspaceProfile } from './WorkspaceProfileCommands.ts';
import { addWorkspaceRoom, deleteWorkspaceRoom, selectWorkspaceHome } from './WorkspaceLocationCommands.ts';
import { addWorkspaceAutomation, deleteWorkspaceAutomation, toggleWorkspaceAutomation } from './WorkspaceAutomationCommands.ts';
import { addWorkspaceDeviceGroup, deleteWorkspaceDeviceGroup, removeWorkspaceDevice, toggleWorkspaceDeviceFavorite } from './WorkspaceDeviceCommands.ts';
import { addWorkspaceScene, addWorkspaceWidget, deleteWorkspaceScene, deleteWorkspaceWidget, runWorkspaceScene } from './WorkspacePresentationCommands.ts';
import { addWorkspaceMember, deleteWorkspaceMember, setWorkspaceSecurityMode, setWorkspaceThermostat, toggleWorkspaceThermostat } from './WorkspaceSettingsCommands.ts';
import { provisionWorkspaceDevice, publishWorkspaceMqtt, setWorkspaceDeviceLevel, setWorkspaceMcuPin, toggleWorkspaceDevice, toggleWorkspaceDeviceGroup } from './WorkspaceDeviceIoCommands.ts';
import { addWorkspaceCore, clearWorkspaceCoreLogs, configureWorkspaceCore, removeWorkspaceCore, resetWorkspaceState, selectWorkspaceCore, syncWorkspaceCore } from './WorkspaceCoreCommands.ts';
import { configureWorkspaceCloudMqtt, syncWorkspaceCloudMqtt } from './WorkspaceCloudMqttCommands.ts';
import { configureWorkspaceTuyaCloud, connectWorkspaceTuyaLocal, discoverWorkspaceTuyaLocal, switchWorkspaceTuyaMode, syncWorkspaceTuyaCloud } from './WorkspaceTuyaCommands.ts';

export class WorkspaceUseCases extends WorkspaceRuntimeUseCases {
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
        state = selectWorkspaceHome(state, String(data.homeId ?? ''));
        break;
      }

      case 'core:select': {
        const coreId = String(data.coreId ?? '').trim();
        state = selectWorkspaceCore(state, userId, coreId, (owner, id) => this.getOwnedCoreClient(owner, id));
        break;
      }

      case 'core:add': {
        state = await addWorkspaceCore(state, userId, data, traceparent, this.coreRegistry);
        break;
      }

      case 'core:configure': {
        state = await configureWorkspaceCore(state, userId, data, traceparent, this.coreRegistry);
        break;
      }

      case 'core:remove': {
        const coreId = String(data.coreId ?? '').trim();
        state = removeWorkspaceCore(state, userId, coreId, this.coreRegistry, (owner, id) => this.ownsCore(owner, id));
        break;
      }

      case 'core:sync': {
        state = await syncWorkspaceCore(state, userId, requestedCoreId, traceparent, (owner, id) => this.requireCoreClient(owner, id));
        break;
      }

      case 'core:logs:clear': {
        state = clearWorkspaceCoreLogs(state, userId, data.coreId, this.coreRegistry, (owner, id) => this.ownsCore(owner, id));
        break;
      }

      case 'device:toggle': {
        const deviceId = String(data.deviceId ?? '');
        const source = typeof data.source === 'string' ? data.source : 'WebSocket';
        state = await toggleWorkspaceDevice(state, userId, deviceId, source, traceparent, {
          requireCoreClient: (owner, coreId) => this.requireCoreClient(owner, coreId),
          dispatchDeviceSwitch: (core, device, nextOn, trace) => this.dispatchDeviceSwitch(core, device, nextOn, trace),
          applyDevicePower: (current, device, isOn, eventSource, trace) => this.applyDevicePower(current, device, isOn, eventSource, trace),
        });
        break;
      }

      case 'device:level': {
        const deviceId = String(data.deviceId ?? '');
        state = await setWorkspaceDeviceLevel(state, userId, deviceId, data.level, traceparent, {
          requireCoreClient: (owner, coreId) => this.requireCoreClient(owner, coreId),
          dispatchDeviceSwitch: (core, device, nextOn, trace) => this.dispatchDeviceSwitch(core, device, nextOn, trace),
          applyDevicePower: (current, device, isOn, eventSource, trace) => this.applyDevicePower(current, device, isOn, eventSource, trace),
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
        if (target?.tuyaDeviceId && target.tuyaMode === 'local') {
          const core = this.getOwnedCoreClient(userId, target.coreId || state.activeCoreId);
          await core?.disconnectTuyaLocal(target.tuyaDeviceId, traceparent).catch(() => {});
        }
        state = removeWorkspaceDevice(state, deviceId);
        break;
      }

      case 'device:provision': {
        state = await provisionWorkspaceDevice(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.requireCoreClient(owner, id), getRoomName, makeLog);
        break;
      }

      case 'mcu:pin:set': {
        state = await setWorkspaceMcuPin(state, userId, String(data.mcuId ?? ''), String(data.pinName ?? ''), data.value as number | boolean | string, traceparent, (owner, id) => this.requireCoreClient(owner, id), getRoomName, makeLog);
        break;
      }

      case 'mqtt:publish': {
        state = await publishWorkspaceMqtt(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.requireCoreClient(owner, id), makeLog);
        break;
      }

      case 'cloud-mqtt:configure': {
        state = await configureWorkspaceCloudMqtt(
          state, userId, data, traceparent, this.cloudMqttBridge, this.coreRegistry,
          (owner, id) => this.getOwnedCoreClient(owner, id), makeLog,
        );
        break;
      }

      case 'cloud-mqtt:sync': {
        const requestedKey = typeof data.coreKey === 'string' ? data.coreKey.trim() : '';
        await syncWorkspaceCloudMqtt(userId, requestedKey, this.cloudMqttBridge, this.coreRegistry, traceparent);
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
          (owner, id) => this.requireCoreClient(owner, id),
          (core, device, nextOn, trace) => this.dispatchDeviceSwitch(core, device, nextOn, trace),
          (current, device, isOn, eventSource, trace) => this.applyDevicePower(current, device, isOn, eventSource, trace));
        break;
      }

      case 'scene:add': {
        state = addWorkspaceScene(state, data);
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
        if (rule) {
          state = await this.executeAutomationRule(userId, state, rule, traceparent);
        }
        break;
      }

      case 'automation:add': {
        state = addWorkspaceAutomation(state, data);
        break;
      }

      case 'automation:delete': {
        state = deleteWorkspaceAutomation(state, String(data.ruleId ?? ''));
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
          requireCoreClient: (owner, coreId) => this.requireCoreClient(owner, coreId),
          dispatchDeviceSwitch: (core, device, nextOn, trace) => this.dispatchDeviceSwitch(core, device, nextOn, trace),
          applyDevicePower: (current, device, isOn, eventSource, trace) => this.applyDevicePower(current, device, isOn, eventSource, trace),
        });
        break;
      }

      case 'member:add': {
        state = addWorkspaceMember(state, data);
        break;
      }

      case 'member:delete': {
        state = deleteWorkspaceMember(state, String(data.memberId ?? ''));
        break;
      }

      case 'profile:update': {
        state = updateWorkspaceProfile(state, data as Partial<AppState['profile']>, (profile) => {
          if (!user) return;
          this.userRepo.save({ ...user, name: profile.name, email: profile.email });
        });
        break;
      }

      case 'notifications:read-all': {
        state = markWorkspaceNotificationsRead(state);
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
        state = await configureWorkspaceTuyaCloud(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.requireCoreClient(owner, id), makeLog);
        break;
      }

      case 'tuya:cloud:sync': {
        state = await syncWorkspaceTuyaCloud(state, userId, requestedCoreId, traceparent, (owner, id) => this.requireCoreClient(owner, id));
        break;
      }

      case 'tuya:local:discover': {
        state = await discoverWorkspaceTuyaLocal(state, userId, requestedCoreId, traceparent, (owner, id) => this.requireCoreClient(owner, id));
        break;
      }

      case 'tuya:local:connect': {
        state = await connectWorkspaceTuyaLocal(state, userId, requestedCoreId, data, traceparent, (owner, id) => this.requireCoreClient(owner, id), getRoomName, makeLog);
        break;
      }

      case 'tuya:mode:switch': {
        state = await switchWorkspaceTuyaMode(state, userId, data, traceparent, (owner, id) => this.requireCoreClient(owner, id));
        break;
      }

      case 'workspace:reset': {
        const user = this.userRepo.findById(userId);
        state = resetWorkspaceState(user, userId, this.coreRegistry);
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


}
