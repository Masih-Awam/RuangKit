export type BuiltinDashboardCardId =
  | 'hero'
  | 'power_load'
  | 'power_consumption'
  | 'indoor_climate'
  | 'air_moisture'
  | 'active_nodes'
  | 'grid_voltage'
  | 'telemetry_trend'
  | 'air_co2';

export type DynamicCardKind = 'widget' | 'scene' | 'device';
export type DynamicDashboardCardId = `${DynamicCardKind}:${string}`;
export type DashboardCardId = BuiltinDashboardCardId | DynamicDashboardCardId;

export interface ParsedDynamicCardId {
  kind: DynamicCardKind;
  entityId: string;
}

export interface DashboardEntities {
  widgets: readonly { id: string; title: string }[];
  scenes: readonly { id: string; name: string }[];
  devices: readonly { id: string; name: string }[];
}

export type DashboardCardLabels = Readonly<Record<string, string>>;

const BUILTIN_CARD_ID_SET = new Set<string>([
  'hero',
  'power_load',
  'power_consumption',
  'indoor_climate',
  'air_moisture',
  'active_nodes',
  'grid_voltage',
  'telemetry_trend',
  'air_co2',
]);

export function makeWidgetCardId(entityId: string): DynamicDashboardCardId {
  return `widget:${entityId}`;
}

export function makeSceneCardId(entityId: string): DynamicDashboardCardId {
  return `scene:${entityId}`;
}

export function makeDeviceCardId(entityId: string): DynamicDashboardCardId {
  return `device:${entityId}`;
}

export function isBuiltinCardId(cardId: string): cardId is BuiltinDashboardCardId {
  return BUILTIN_CARD_ID_SET.has(cardId);
}

export function parseDynamicCardId(cardId: string): ParsedDynamicCardId | null {
  const separator = cardId.indexOf(':');
  if (separator <= 0) return null;
  const kind = cardId.slice(0, separator);
  const entityId = cardId.slice(separator + 1);
  if (!entityId) return null;
  if (kind !== 'widget' && kind !== 'scene' && kind !== 'device') return null;
  return { kind, entityId };
}

export function isDynamicCardId(cardId: string): cardId is DynamicDashboardCardId {
  return parseDynamicCardId(cardId) !== null;
}

export function isValidCardId(cardId: string): cardId is DashboardCardId {
  return isBuiltinCardId(cardId) || isDynamicCardId(cardId);
}

export function buildEntityLabels(entities?: DashboardEntities): Record<string, string> {
  if (!entities) return {};
  const labels: Record<string, string> = {};
  for (const widget of entities.widgets) {
    labels[makeWidgetCardId(widget.id)] = widget.title;
  }
  for (const scene of entities.scenes) {
    labels[makeSceneCardId(scene.id)] = scene.name;
  }
  for (const device of entities.devices) {
    labels[makeDeviceCardId(device.id)] = device.name;
  }
  return labels;
}

export function buildKnownDynamicIds(entities: DashboardEntities): Set<string> {
  const known = new Set<string>();
  for (const widget of entities.widgets) known.add(makeWidgetCardId(widget.id));
  for (const scene of entities.scenes) known.add(makeSceneCardId(scene.id));
  for (const device of entities.devices) known.add(makeDeviceCardId(device.id));
  return known;
}

export function dynamicCardMinSpec(kind: DynamicCardKind): {
  defaultLabel: string;
  minW: { lg: number; md: number; sm: number };
  minH: number;
  defaultW: { lg: number; md: number; sm: number };
  defaultH: number;
} {
  if (kind === 'widget') {
    return {
      defaultLabel: 'Pinned Widget',
      minW: { lg: 3, md: 3, sm: 1 },
      minH: 4,
      defaultW: { lg: 4, md: 3, sm: 1 },
      defaultH: 5,
    };
  }
  if (kind === 'scene') {
    return {
      defaultLabel: 'Scene',
      minW: { lg: 2, md: 2, sm: 1 },
      minH: 3,
      defaultW: { lg: 3, md: 3, sm: 1 },
      defaultH: 3,
    };
  }
  return {
    defaultLabel: 'Device',
    minW: { lg: 2, md: 2, sm: 1 },
    minH: 3,
    defaultW: { lg: 3, md: 3, sm: 1 },
    defaultH: 4,
  };
}
