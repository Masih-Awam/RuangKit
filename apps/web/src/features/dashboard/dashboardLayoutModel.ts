import { moveElement, verticalCompactor, type LayoutItem } from 'react-grid-layout';
import defaultHeroImageUrl from '../../assets/images/living_room_cam_1797130440409.jpg';
import {
  buildEntityLabels,
  buildKnownDynamicIds,
  dynamicCardMinSpec,
  isBuiltinCardId,
  isDynamicCardId,
  isValidCardId,
  makeDeviceCardId,
  makeSceneCardId,
  makeWidgetCardId,
  parseDynamicCardId,
  type BuiltinDashboardCardId, type DashboardCardLabels, type DashboardCardId,
  type DashboardEntities, type DynamicCardKind, type DynamicDashboardCardId,
} from './dashboardDynamicIds.ts';

export {
  buildEntityLabels,
  buildKnownDynamicIds,
  isBuiltinCardId,
  isDynamicCardId,
  isValidCardId,
  makeDeviceCardId,
  makeSceneCardId,
  makeWidgetCardId,
  parseDynamicCardId,
  type BuiltinDashboardCardId, type DashboardCardLabels, type DashboardCardId,
  type DashboardEntities, type DynamicCardKind, type DynamicDashboardCardId,
};

export type DashboardBreakpoint = 'lg' | 'md' | 'sm';

export interface DashboardLayoutItem {
  i: DashboardCardId;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type DashboardLayout = DashboardLayoutItem[];
export type DashboardLayouts = Record<DashboardBreakpoint, DashboardLayout>;

export type ClimateSourceKind = 'none' | 'native' | 'ir';

export interface ClimateCardConfig {
  name: string;
  sourceKind: ClimateSourceKind;
  coreId?: string;
  deviceId?: string;
  remoteId?: string;
  remoteName?: string;
  remoteSource?: 'local' | 'cloud';
  remoteCategoryId?: number;
  sensorCoreId?: string;
  sensorDeviceId?: string;
}

export const DEFAULT_CLIMATE_CONFIG: ClimateCardConfig = {
  name: 'Home Climate',
  sourceKind: 'none',
};

export interface DashboardPreferences {
  version: 2;
  visibleCards: DashboardCardId[];
  layouts: DashboardLayouts;
  heroImage: string;
  climateConfig?: ClimateCardConfig;
}

export interface DashboardCardMeta {
  id: DashboardCardId;
  label: string;
  minW: Record<DashboardBreakpoint, number>;
  minH: number;
}

export type DashboardMoveDirection = 'up' | 'down' | 'left' | 'right';
export type DashboardSizeDirection = 'smaller' | 'larger';

export const DEFAULT_HERO_IMAGE = defaultHeroImageUrl;
export const MAX_HERO_IMAGE_BYTES = 2 * 1024 * 1024;
export const ALLOWED_HERO_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const DASHBOARD_BREAKPOINTS: Record<
  DashboardBreakpoint,
  { minWidth: number; cols: number }
> = {
  lg: { minWidth: 1024, cols: 12 },
  md: { minWidth: 600, cols: 6 },
  sm: { minWidth: 0, cols: 1 },
};

export const DASHBOARD_ROW_HEIGHT = 24;
export const DASHBOARD_GRID_MARGIN: readonly [number, number] = [16, 16];
export const DASHBOARD_MAX_ROWS = 160;
export const DASHBOARD_MAX_CARD_HEIGHT = 16;
const MAX_CARD_HEIGHT = DASHBOARD_MAX_CARD_HEIGHT;

export const DASHBOARD_CARDS: readonly DashboardCardMeta[] = [
  { id: 'hero', label: 'Home Climate Hero', minW: { lg: 4, md: 4, sm: 1 }, minH: 8 },
  { id: 'power_load', label: 'Power Load', minW: { lg: 3, md: 3, sm: 1 }, minH: 5 },
  {
    id: 'power_consumption',
    label: 'Power Consumption',
    minW: { lg: 3, md: 3, sm: 1 },
    minH: 5,
  },
  {
    id: 'indoor_climate',
    label: 'Indoor Climate',
    minW: { lg: 2, md: 2, sm: 1 },
    minH: 3,
  },
  { id: 'air_moisture', label: 'Air Moisture', minW: { lg: 2, md: 2, sm: 1 }, minH: 3 },
  { id: 'active_nodes', label: 'Active Nodes', minW: { lg: 2, md: 2, sm: 1 }, minH: 3 },
  { id: 'grid_voltage', label: 'Grid Voltage', minW: { lg: 2, md: 2, sm: 1 }, minH: 3 },
  {
    id: 'telemetry_trend',
    label: 'Telemetry Trend',
    minW: { lg: 4, md: 3, sm: 1 },
    minH: 8,
  },
  { id: 'air_co2', label: 'Air CO₂', minW: { lg: 3, md: 2, sm: 1 }, minH: 5 },
] as const;

export const DASHBOARD_BREAKPOINT_KEYS: readonly DashboardBreakpoint[] = ['lg', 'md', 'sm'];

const CARD_BY_ID = new Map<BuiltinDashboardCardId, DashboardCardMeta>(
  DASHBOARD_CARDS.map((card) => [card.id as BuiltinDashboardCardId, card])
);
export const DEFAULT_VISIBLE_CARDS: DashboardCardId[] = [];

type DefaultGeometry = Omit<DashboardLayoutItem, 'i'>;

function defaultLayoutFor(
  _breakpoint: DashboardBreakpoint,
  geometry: Record<BuiltinDashboardCardId, DefaultGeometry>
): DashboardLayout {
  return DASHBOARD_CARDS.map((card) => ({
    i: card.id,
    ...geometry[card.id as BuiltinDashboardCardId],
  }));
}

const DEFAULT_GEOMETRY: Record<
  DashboardBreakpoint,
  Record<BuiltinDashboardCardId, DefaultGeometry>
> = {
  lg: {
    hero: { x: 0, y: 0, w: 8, h: 10 },
    power_load: { x: 8, y: 0, w: 4, h: 5 },
    power_consumption: { x: 8, y: 5, w: 4, h: 5 },
    indoor_climate: { x: 0, y: 10, w: 2, h: 4 },
    air_moisture: { x: 2, y: 10, w: 2, h: 4 },
    active_nodes: { x: 0, y: 14, w: 2, h: 4 },
    grid_voltage: { x: 2, y: 14, w: 2, h: 4 },
    telemetry_trend: { x: 4, y: 10, w: 5, h: 8 },
    air_co2: { x: 9, y: 10, w: 3, h: 8 },
  },
  md: {
    hero: { x: 0, y: 0, w: 6, h: 10 },
    power_load: { x: 0, y: 10, w: 3, h: 5 },
    power_consumption: { x: 3, y: 10, w: 3, h: 5 },
    indoor_climate: { x: 0, y: 15, w: 3, h: 4 },
    air_moisture: { x: 3, y: 15, w: 3, h: 4 },
    active_nodes: { x: 0, y: 19, w: 3, h: 4 },
    grid_voltage: { x: 3, y: 19, w: 3, h: 4 },
    telemetry_trend: { x: 0, y: 23, w: 6, h: 8 },
    air_co2: { x: 0, y: 31, w: 6, h: 8 },
  },
  sm: {
    hero: { x: 0, y: 0, w: 1, h: 10 },
    power_load: { x: 0, y: 10, w: 1, h: 5 },
    power_consumption: { x: 0, y: 15, w: 1, h: 5 },
    indoor_climate: { x: 0, y: 20, w: 1, h: 4 },
    air_moisture: { x: 0, y: 24, w: 1, h: 4 },
    active_nodes: { x: 0, y: 28, w: 1, h: 4 },
    grid_voltage: { x: 0, y: 32, w: 1, h: 4 },
    telemetry_trend: { x: 0, y: 36, w: 1, h: 8 },
    air_co2: { x: 0, y: 44, w: 1, h: 8 },
  },
};

export function createDefaultLayouts(): DashboardLayouts {
  return {
    lg: defaultLayoutFor('lg', DEFAULT_GEOMETRY.lg),
    md: defaultLayoutFor('md', DEFAULT_GEOMETRY.md),
    sm: defaultLayoutFor('sm', DEFAULT_GEOMETRY.sm),
  };
}

export function createDefaultPreferences(): DashboardPreferences {
  return {
    version: 2,
    visibleCards: [...DEFAULT_VISIBLE_CARDS],
    layouts: createDefaultLayouts(),
    heroImage: DEFAULT_HERO_IMAGE,
    climateConfig: { ...DEFAULT_CLIMATE_CONFIG },
  };
}

export function clonePreferences(preferences: DashboardPreferences): DashboardPreferences {
  return {
    version: 2,
    visibleCards: [...preferences.visibleCards],
    layouts: cloneLayouts(preferences.layouts),
    heroImage: preferences.heroImage,
    climateConfig: normalizeClimateConfig(preferences.climateConfig),
  };
}

export function cloneLayouts(layouts: DashboardLayouts): DashboardLayouts {
  return {
    lg: layouts.lg.map((item) => ({ ...item })),
    md: layouts.md.map((item) => ({ ...item })),
    sm: layouts.sm.map((item) => ({ ...item })),
  };
}

export function breakpointForWidth(width: number): DashboardBreakpoint {
  if (width >= DASHBOARD_BREAKPOINTS.lg.minWidth) return 'lg';
  if (width >= DASHBOARD_BREAKPOINTS.md.minWidth) return 'md';
  return 'sm';
}

export function colsForBreakpoint(breakpoint: DashboardBreakpoint): number {
  return DASHBOARD_BREAKPOINTS[breakpoint].cols;
}

export function getCardMeta(
  cardId: DashboardCardId,
  labels?: DashboardCardLabels
): DashboardCardMeta {
  if (isBuiltinCardId(cardId)) {
    const meta = CARD_BY_ID.get(cardId);
    if (!meta) throw new Error(`Unknown dashboard card: ${cardId}`);
    return meta;
  }
  const parsed = parseDynamicCardId(cardId);
  if (!parsed) throw new Error(`Unknown dashboard card: ${cardId}`);
  const spec = dynamicCardMinSpec(parsed.kind);
  return {
    id: cardId,
    label: labels?.[cardId] || spec.defaultLabel,
    minW: spec.minW,
    minH: spec.minH,
  };
}

export function isCardId(cardId: string): cardId is DashboardCardId {
  return isValidCardId(cardId);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function defaultItem(
  cardId: DashboardCardId,
  breakpoint: DashboardBreakpoint,
  fallbackY = 0
): DashboardLayoutItem {
  const cols = colsForBreakpoint(breakpoint);
  if (isBuiltinCardId(cardId)) {
    const fallback = defaultLayoutFor(breakpoint, DEFAULT_GEOMETRY[breakpoint]).find(
      (item) => item.i === cardId
    );
    if (fallback) return fallback;
  }
  const parsed = parseDynamicCardId(cardId);
  if (parsed) {
    const spec = dynamicCardMinSpec(parsed.kind);
    const w = clamp(spec.defaultW[breakpoint], 1, cols);
    const h = clamp(spec.defaultH, spec.minH, DASHBOARD_MAX_ROWS);
    return {
      i: cardId,
      x: 0,
      y: clamp(fallbackY, 0, DASHBOARD_MAX_ROWS - h),
      w,
      h,
    };
  }
  const meta = getCardMeta(cardId);
  return {
    i: cardId,
    x: 0,
    y: clamp(fallbackY, 0, DASHBOARD_MAX_ROWS - meta.minH),
    w: clamp(meta.minW[breakpoint], 1, cols),
    h: clamp(meta.minH, 1, DASHBOARD_MAX_ROWS),
  };
}

export function clampLayoutItem(
  raw: Pick<DashboardLayoutItem, 'x' | 'y' | 'w' | 'h'>,
  cardId: DashboardCardId,
  breakpoint: DashboardBreakpoint
): Omit<DashboardLayoutItem, 'i'> {
  const meta = getCardMeta(cardId);
  const cols = colsForBreakpoint(breakpoint);
  const minW = clamp(meta.minW[breakpoint], 1, cols);
  const maxH = Math.min(MAX_CARD_HEIGHT, DASHBOARD_MAX_ROWS);
  const w = clamp(Math.round(raw.w), minW, cols);
  const h = clamp(Math.round(raw.h), meta.minH, maxH);
  const x = clamp(Math.round(raw.x), 0, cols - w);
  const y = clamp(Math.round(raw.y), 0, DASHBOARD_MAX_ROWS - h);
  return { x, y, w, h };
}

function normalizeItem(
  raw: unknown,
  cardId: DashboardCardId,
  breakpoint: DashboardBreakpoint
): DashboardLayoutItem {
  if (!raw || typeof raw !== 'object') return defaultItem(cardId, breakpoint);
  const candidate = raw as Partial<Record<'x' | 'y' | 'w' | 'h', unknown>>;
  if (
    !isFiniteNumber(candidate.x) ||
    !isFiniteNumber(candidate.y) ||
    !isFiniteNumber(candidate.w) ||
    !isFiniteNumber(candidate.h)
  ) {
    return defaultItem(cardId, breakpoint);
  }
  return {
    i: cardId,
    ...clampLayoutItem(
      { x: candidate.x, y: candidate.y, w: candidate.w, h: candidate.h },
      cardId,
      breakpoint
    ),
  };
}

function toRglItem(item: DashboardLayoutItem): LayoutItem {
  return { i: item.i, x: item.x, y: item.y, w: item.w, h: item.h };
}

export function orderedCardIds(candidates: Iterable<DashboardCardId>): DashboardCardId[] {
  const seen = new Set<DashboardCardId>();
  const dynamic: DashboardCardId[] = [];
  for (const id of candidates) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (!isBuiltinCardId(id)) dynamic.push(id);
  }
  const builtins = DASHBOARD_CARDS.filter((card) => seen.has(card.id)).map((card) => card.id);
  return [...builtins, ...dynamic];
}

function maxLayoutBottom(layout: DashboardLayout): number {
  let bottom = 0;
  for (const item of layout) {
    const end = item.y + item.h;
    if (end > bottom) bottom = end;
  }
  return bottom;
}

export function createDynamicLayoutItem(
  cardId: DashboardCardId,
  breakpoint: DashboardBreakpoint,
  existingLayout: DashboardLayout
): DashboardLayoutItem {
  return defaultItem(cardId, breakpoint, maxLayoutBottom(existingLayout));
}

function compactLayout(layout: DashboardLayout, breakpoint: DashboardBreakpoint): DashboardLayout {
  const cols = colsForBreakpoint(breakpoint);
  const clamped = layout.map((item) => ({
    i: item.i,
    ...clampLayoutItem(item, item.i, breakpoint),
  }));
  const compacted = verticalCompactor.compact(clamped.map(toRglItem), cols);
  const byId = new Map(compacted.map((item) => [item.i, item]));
  return orderedCardIds(layout.map((item) => item.i)).flatMap((cardId) => {
    const item = byId.get(cardId);
    if (!item) return [];
    return [
      {
        i: cardId,
        ...clampLayoutItem(
          { x: item.x, y: item.y, w: item.w, h: item.h },
          cardId,
          breakpoint
        ),
      },
    ];
  });
}

function normalizeLayoutItems(raw: unknown, breakpoint: DashboardBreakpoint): DashboardLayout {
  const rawItems = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const provided = new Map<DashboardCardId, unknown>();
  const dynamicOrder: DashboardCardId[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const id = (entry as { i?: unknown }).i;
    if (typeof id !== 'string' || !isCardId(id) || seen.has(id)) continue;
    seen.add(id);
    provided.set(id, entry);
    if (!isBuiltinCardId(id)) dynamicOrder.push(id);
  }
  const builtins = DASHBOARD_CARDS.map((card) =>
    normalizeItem(provided.get(card.id), card.id, breakpoint)
  );
  let nextY = maxLayoutBottom(builtins);
  const dynamics = dynamicOrder.map((cardId) => {
    const item = normalizeItem(provided.get(cardId), cardId, breakpoint);
    if (!provided.get(cardId)) return { ...item, y: clamp(nextY, 0, DASHBOARD_MAX_ROWS - item.h) };
    nextY = Math.max(nextY, item.y + item.h);
    return item;
  });
  return [...builtins, ...dynamics];
}

export function settleLayoutsForVisibility(
  layouts: DashboardLayouts,
  visibleCards: readonly DashboardCardId[]
): DashboardLayouts {
  const visible = new Set(visibleCards);
  const settled = {} as DashboardLayouts;
  for (const breakpoint of DASHBOARD_BREAKPOINT_KEYS) {
    const current = layouts[breakpoint];
    const allIds = orderedCardIds([
      ...current.map((item) => item.i),
      ...visibleCards,
    ]);
    const currentById = new Map(current.map((item) => [item.i, item]));
    const withMissing: DashboardLayout = [...current];
    for (const cardId of allIds) {
      if (!currentById.has(cardId) && visible.has(cardId)) {
        const added = createDynamicLayoutItem(cardId, breakpoint, withMissing);
        withMissing.push(added);
        currentById.set(cardId, added);
      }
    }
    const visibleItems = withMissing.filter((item) => visible.has(item.i));
    const compactedVisible = compactLayout(visibleItems, breakpoint);
    const visibleById = new Map(compactedVisible.map((item) => [item.i, item]));
    settled[breakpoint] = allIds.flatMap((cardId) => {
      if (visible.has(cardId)) {
        const item = visibleById.get(cardId);
        return item ? [item] : [];
      }
      const item = currentById.get(cardId);
      if (!item) return [];
      return [{ i: cardId, ...clampLayoutItem(item, cardId, breakpoint) }];
    });
  }
  return settled;
}

export function normalizeLayoutForBreakpoint(
  raw: unknown,
  breakpoint: DashboardBreakpoint,
  visibleCards?: readonly DashboardCardId[]
): DashboardLayout {
  const normalized = normalizeLayoutItems(raw, breakpoint);
  if (!visibleCards) return compactLayout(normalized, breakpoint);
  const visible = new Set(visibleCards);
  const compactedVisible = compactLayout(
    normalized.filter((item) => visible.has(item.i)),
    breakpoint
  );
  const visibleById = new Map(compactedVisible.map((item) => [item.i, item]));
  return normalized.map((item) =>
    visible.has(item.i) ? visibleById.get(item.i) ?? item : item
  );
}

export function normalizeVisibleCards(raw: unknown): DashboardCardId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<DashboardCardId>();
  const dynamicOrder: DashboardCardId[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string' && isCardId(entry) && !seen.has(entry)) {
      seen.add(entry);
      if (!isBuiltinCardId(entry)) dynamicOrder.push(entry);
    }
  }
  const builtins = DASHBOARD_CARDS.filter((card) => seen.has(card.id)).map((card) => card.id);
  return [...builtins, ...dynamicOrder];
}

export function isAllowedHeroImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  if (trimmed.startsWith('data:image/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function cleanOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

export function normalizeClimateConfig(raw: unknown): ClimateCardConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_CLIMATE_CONFIG };
  const c = raw as Partial<ClimateCardConfig>;
  const name = typeof c.name === 'string' && c.name.trim() ? c.name.trim().slice(0, 64) : 'Home Climate';
  const sourceKind: ClimateSourceKind = c.sourceKind === 'native' || c.sourceKind === 'ir' ? c.sourceKind : 'none';
  const coreId = cleanOptionalString(c.coreId);
  const deviceId = cleanOptionalString(c.deviceId);
  const remoteId = sourceKind === 'ir' ? cleanOptionalString(c.remoteId) : undefined;
  const remoteName = sourceKind === 'ir' ? cleanOptionalString(c.remoteName) : undefined;
  const remoteSource = sourceKind === 'ir' && (c.remoteSource === 'cloud' || c.remoteSource === 'local') ? c.remoteSource : undefined;
  const remoteCategoryId = sourceKind === 'ir' && typeof c.remoteCategoryId === 'number' && Number.isFinite(c.remoteCategoryId) ? c.remoteCategoryId : undefined;
  const sensorCoreId = cleanOptionalString(c.sensorCoreId);
  const sensorDeviceId = cleanOptionalString(c.sensorDeviceId);
  return {
    name,
    sourceKind,
    ...(sourceKind !== 'none' && coreId ? { coreId } : {}),
    ...(sourceKind !== 'none' && deviceId ? { deviceId } : {}),
    ...(remoteId ? { remoteId } : {}),
    ...(remoteName ? { remoteName } : {}),
    ...(remoteSource ? { remoteSource } : {}),
    ...(remoteCategoryId !== undefined ? { remoteCategoryId } : {}),
    ...(sensorDeviceId && sensorCoreId ? { sensorCoreId } : {}),
    ...(sensorDeviceId ? { sensorDeviceId } : {}),
  };
}

export function normalizePreferences(raw: unknown): DashboardPreferences {
  const defaults = createDefaultPreferences();
  if (!raw || typeof raw !== 'object') return defaults;
  const candidate = raw as Partial<DashboardPreferences> & Record<string, unknown>;
  if (candidate.version !== 2) return defaults;
  const visibleCards = normalizeVisibleCards(candidate.visibleCards);
  const layoutsRaw = candidate.layouts;
  if (!layoutsRaw || typeof layoutsRaw !== 'object') return defaults;
  const layouts = Object.fromEntries(
    DASHBOARD_BREAKPOINT_KEYS.map((breakpoint) => [
      breakpoint,
      normalizeLayoutForBreakpoint(
        (layoutsRaw as Partial<Record<DashboardBreakpoint, unknown>>)[breakpoint],
        breakpoint,
        visibleCards
      ),
    ])
  ) as DashboardLayouts;
  const heroImage =
    typeof candidate.heroImage === 'string' && isAllowedHeroImageUrl(candidate.heroImage)
      ? candidate.heroImage
      : DEFAULT_HERO_IMAGE;
  const climateConfig = normalizeClimateConfig(candidate.climateConfig);
  return { version: 2, visibleCards, layouts, heroImage, climateConfig };
}

export function reorderItem(
  from: number,
  to: number,
  items: readonly DashboardCardId[]
): DashboardCardId[] {
  if (from < 0 || to < 0 || from >= items.length || to >= items.length || from === to) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function repackSingleColumn(
  layout: DashboardLayout,
  itemsInOrder: readonly DashboardCardId[]
): DashboardLayout {
  const byId = new Map(layout.map((item) => [item.i, item]));
  let y = 0;
  const placed = new Map<DashboardCardId, DashboardLayoutItem>();
  for (const cardId of itemsInOrder) {
    const item = byId.get(cardId);
    if (!item) continue;
    const clamped = clampLayoutItem({ ...item, x: 0, y }, cardId, 'sm');
    const nextItem = { i: cardId, ...clamped };
    placed.set(cardId, nextItem);
    y = nextItem.y + nextItem.h;
  }
  const remaining = layout.filter((item) => !placed.has(item.i));
  for (const item of remaining) {
    const clamped = clampLayoutItem({ ...item, x: 0, y }, item.i, 'sm');
    const nextItem = { i: item.i, ...clamped };
    placed.set(item.i, nextItem);
    y = nextItem.y + nextItem.h;
  }
  return orderedCardIds(layout.map((item) => item.i)).flatMap((cardId) => {
    const item = placed.get(cardId);
    return item ? [item] : [];
  });
}

function layoutsEqualGeometry(a: DashboardLayout, b: DashboardLayout): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (
      left.i !== right.i ||
      left.x !== right.x ||
      left.y !== right.y ||
      left.w !== right.w ||
      left.h !== right.h
    ) {
      return false;
    }
  }
  return true;
}

function applyMoveTarget(
  layout: DashboardLayout,
  cardId: DashboardCardId,
  targetX: number,
  targetY: number,
  breakpoint: DashboardBreakpoint
): DashboardLayout {
  const cols = colsForBreakpoint(breakpoint);
  const base = layout.map((entry) => ({ ...entry }));
  const current = base.find((entry) => entry.i === cardId);
  if (!current) return layout;
  const x = clamp(targetX, 0, Math.max(0, cols - current.w));
  const y = clamp(targetY, 0, DASHBOARD_MAX_ROWS - current.h);
  if (x === current.x && y === current.y) return layout;
  const moved = moveElement(base, current, x, y, true, false, 'vertical', cols);
  return compactLayout(
    moved.flatMap((entry) => {
      if (!isCardId(entry.i)) return [];
      return [{ i: entry.i, x: entry.x, y: entry.y, w: entry.w, h: entry.h }];
    }),
    breakpoint
  );
}

export function moveCardInLayout(
  layout: DashboardLayout,
  cardId: DashboardCardId,
  direction: DashboardMoveDirection,
  breakpoint: DashboardBreakpoint
): DashboardLayout {
  const item = layout.find((entry) => entry.i === cardId);
  if (!item) return layout;
  const cols = colsForBreakpoint(breakpoint);

  if (breakpoint === 'sm') {
    if (direction === 'left' || direction === 'right') return layout;
    const ordered = [...layout].sort((a, b) => a.y - b.y).map((entry) => entry.i);
    const index = ordered.indexOf(cardId);
    const target = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= ordered.length) return layout;
    return repackSingleColumn(layout, reorderItem(index, target, ordered));
  }

  if (direction === 'left' || direction === 'right') {
    const targetX = item.x + (direction === 'right' ? 1 : -1);
    if (targetX < 0 || targetX + item.w > cols) return layout;
    const attempted = applyMoveTarget(layout, cardId, targetX, item.y, breakpoint);
    const movedItem = attempted.find((entry) => entry.i === cardId);
    if (!movedItem || movedItem.x === item.x) return layout;
    return attempted;
  }

  const deltaY = direction === 'up' ? -1 : 1;
  const stepY = item.y + deltaY;
  if (stepY >= 0 && stepY + item.h <= DASHBOARD_MAX_ROWS) {
    const stepped = applyMoveTarget(layout, cardId, item.x, stepY, breakpoint);
    const steppedItem = stepped.find((entry) => entry.i === cardId);
    if (steppedItem && steppedItem.y !== item.y) return stepped;
  }

  const overlapping = layout.filter(
    (other) =>
      other.i !== cardId &&
      other.x < item.x + item.w &&
      other.x + other.w > item.x
  );
  if (direction === 'up') {
    const above = overlapping.filter((other) => other.y < item.y);
    if (above.length === 0) return layout;
    const candidates = [...new Set(above.map((other) => other.y))].sort((a, b) => b - a);
    for (const targetY of candidates) {
      const swapped = applyMoveTarget(layout, cardId, item.x, targetY, breakpoint);
      const swappedItem = swapped.find((entry) => entry.i === cardId);
      if (swappedItem && swappedItem.y !== item.y) return swapped;
    }
    return layout;
  }
  const below = overlapping.filter((other) => other.y > item.y);
  if (below.length === 0) return layout;
  const candidates = [...new Set(below.map((other) => other.y))].sort((a, b) => a - b);
  for (const targetY of candidates) {
    const swapped = applyMoveTarget(layout, cardId, item.x, targetY, breakpoint);
    const swappedItem = swapped.find((entry) => entry.i === cardId);
    if (swappedItem && swappedItem.y !== item.y) return swapped;
  }
  return layout;
}

export function canMoveCardInLayout(
  layout: DashboardLayout,
  cardId: DashboardCardId,
  direction: DashboardMoveDirection,
  breakpoint: DashboardBreakpoint
): boolean {
  return !layoutsEqualGeometry(moveCardInLayout(layout, cardId, direction, breakpoint), layout);
}

export function resizeCardInLayout(
  layout: DashboardLayout,
  cardId: DashboardCardId,
  direction: DashboardSizeDirection,
  breakpoint: DashboardBreakpoint
): DashboardLayout {
  const item = layout.find((entry) => entry.i === cardId);
  if (!item) return layout;
  const cols = colsForBreakpoint(breakpoint);
  const delta = direction === 'larger' ? 1 : -1;
  const meta = getCardMeta(cardId);
  const minW = clamp(meta.minW[breakpoint], 1, cols);
  const proposedW = breakpoint === 'sm' ? 1 : item.w + delta;
  const proposedH = item.h + delta;
  const maxW = Math.max(minW, cols - item.x);
  const maxH = Math.max(meta.minH, Math.min(MAX_CARD_HEIGHT, DASHBOARD_MAX_ROWS - item.y));
  const w = clamp(proposedW, minW, maxW);
  const h = clamp(proposedH, meta.minH, maxH);
  if (w === item.w && h === item.h) return layout;
  return compactLayout(
    layout.map((entry) =>
      entry.i === cardId ? { ...entry, w, h } : { ...entry }
    ),
    breakpoint
  );
}

export function canResizeCardInLayout(
  layout: DashboardLayout,
  cardId: DashboardCardId,
  direction: DashboardSizeDirection,
  breakpoint: DashboardBreakpoint
): boolean {
  return !layoutsEqualGeometry(resizeCardInLayout(layout, cardId, direction, breakpoint), layout);
}

export function layoutHasOverlap(layout: DashboardLayout): boolean {
  for (let a = 0; a < layout.length; a += 1) {
    for (let b = a + 1; b < layout.length; b += 1) {
      const left = layout[a];
      const right = layout[b];
      if (
        left.x < right.x + right.w &&
        left.x + left.w > right.x &&
        left.y < right.y + right.h &&
        left.y + left.h > right.y
      ) {
        return true;
      }
    }
  }
  return false;
}

export function isLayoutWithinBounds(
  layout: DashboardLayout,
  breakpoint: DashboardBreakpoint
): boolean {
  const cols = colsForBreakpoint(breakpoint);
  return layout.every(
    (item) =>
      Number.isInteger(item.x) &&
      Number.isInteger(item.y) &&
      Number.isInteger(item.w) &&
      Number.isInteger(item.h) &&
      item.x >= 0 &&
      item.y >= 0 &&
      item.w >= 1 &&
      item.h >= 1 &&
      item.x + item.w <= cols &&
      item.y + item.h <= DASHBOARD_MAX_ROWS
  );
}
