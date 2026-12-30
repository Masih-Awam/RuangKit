import type {
  ActivityBadgeTone,
  ActivityLog,
  AppState,
  AutomationRule,
  Device,
} from '../../../src/types/iot.ts';
import { nowIso } from '../../../src/domain/standards.ts';

export function makeLog(params: {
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

export function getRoomName(state: AppState, roomId: string): string {
  if (roomId === 'all') return 'All Rooms';
  return state.rooms.find((r) => r.id === roomId)?.name ?? 'Unassigned';
}

export const LEGACY_SEED_ROOM_IDS = new Set([
  'room-living',
  'room-utility',
  'room-control',
  'room-outdoor',
]);
export const LEGACY_SEED_WIDGET_IDS = new Set(['wgt-shelly-watt', 'wgt-plc-p1']);
export const LEGACY_SEED_SCENE_IDS = new Set(['scene-all-off', 'scene-p1-on']);
export const LEGACY_SEED_AUTOMATION_IDS = new Set(['auto-co2-alert']);
export const MAX_ACTIVITY_LOGS = 60;
export const MAX_CLOUD_TELEMETRY_PACKETS = 256;
export const MAX_WORKSPACE_COLLECTIONS = {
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

export function isSafeMqttPublishTopic(topic: string): boolean {
  return topic.length > 0 &&
    !/[+#\u0000]/.test(topic) &&
    topic !== '$SYS' &&
    !topic.startsWith('$SYS/') &&
    topic !== 'ruangkit/v1/cores' &&
    !topic.startsWith('ruangkit/v1/cores/');
}

export function capWorkspaceCollections(state: AppState): AppState {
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

export function isSafeAutomationRule(value: unknown): value is AutomationRule {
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

export function pruneLegacyFactorySeeds(state: AppState): { nextState: AppState; changed: boolean } {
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

export function countDevicesByCore(devices: Device[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of devices) {
    const cid = d.coreId || 'core-primary';
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }
  return counts;
}
