import { describe, expect, it } from 'vitest';
import {
  breakpointForWidth,
  canMoveCardInLayout,
  canResizeCardInLayout,
  clampLayoutItem,
  colsForBreakpoint,
  createDefaultLayouts,
  createDefaultPreferences,
  DASHBOARD_CARDS,
  DASHBOARD_MAX_CARD_HEIGHT,
  DASHBOARD_MAX_ROWS,
  DEFAULT_HERO_IMAGE,
  DEFAULT_VISIBLE_CARDS,
  isLayoutWithinBounds,
  layoutHasOverlap,
  moveCardInLayout,
  normalizeLayoutForBreakpoint,
  normalizePreferences,
  normalizeVisibleCards,
  resizeCardInLayout,
  settleLayoutsForVisibility,
  type DashboardCardId,
  type DashboardLayout,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';

function rectsOverlap(a: DashboardLayout[number], b: DashboardLayout[number]): boolean {
  return (
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  );
}

describe('dashboardLayoutModel defaults', () => {
  it('defines all nine independent built-in cards and desktop, tablet and mobile defaults', () => {
    expect(DASHBOARD_CARDS.map((card) => card.id)).toEqual([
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
    expect(DEFAULT_VISIBLE_CARDS).toEqual([]);
    expect(createDefaultPreferences().visibleCards).toEqual([]);
    const layouts = createDefaultLayouts();
    for (const breakpoint of ['lg', 'md', 'sm'] as const) {
      const ids = layouts[breakpoint].map((item) => item.i);
      expect(new Set(ids).size).toBe(9);
      expect(ids).toEqual(DASHBOARD_CARDS.map((card) => card.id));
      expect(layoutHasOverlap(layouts[breakpoint])).toBe(false);
      expect(isLayoutWithinBounds(layouts[breakpoint], breakpoint)).toBe(true);
    }

    const lg = Object.fromEntries(layouts.lg.map((item) => [item.i, item]));
    expect(lg.hero).toMatchObject({ x: 0, y: 0, w: 8, h: 10 });
    expect(lg.power_load).toMatchObject({ x: 8, y: 0, w: 4, h: 5 });
    expect(lg.power_consumption).toMatchObject({ x: 8, y: 5, w: 4, h: 5 });
    expect(lg.indoor_climate).toMatchObject({ x: 0, y: 10, w: 2, h: 4 });
    expect(lg.air_moisture).toMatchObject({ x: 2, y: 10, w: 2, h: 4 });
    expect(lg.active_nodes).toMatchObject({ x: 0, y: 14, w: 2, h: 4 });
    expect(lg.grid_voltage).toMatchObject({ x: 2, y: 14, w: 2, h: 4 });
    expect(lg.telemetry_trend).toMatchObject({ x: 4, y: 10, w: 5, h: 8 });
    expect(lg.air_co2).toMatchObject({ x: 9, y: 10, w: 3, h: 8 });

    for (const item of layouts.sm) {
      expect(item.x).toBe(0);
      expect(item.w).toBe(1);
    }
    for (const item of layouts.md) {
      expect(item.x + item.w).toBeLessThanOrEqual(6);
    }
  });

  it('derives breakpoints from actual container width', () => {
    expect(breakpointForWidth(1440)).toBe('lg');
    expect(breakpointForWidth(1024)).toBe('lg');
    expect(breakpointForWidth(1023)).toBe('md');
    expect(breakpointForWidth(768)).toBe('md');
    expect(breakpointForWidth(600)).toBe('md');
    expect(breakpointForWidth(599)).toBe('sm');
    expect(breakpointForWidth(390)).toBe('sm');
    expect(colsForBreakpoint('lg')).toBe(12);
    expect(colsForBreakpoint('md')).toBe(6);
    expect(colsForBreakpoint('sm')).toBe(1);
  });
});

describe('dashboardLayoutModel normalization', () => {
  it('falls back to full defaults for malformed, wrong-version or non-object data', () => {
    const defaults = createDefaultPreferences();
    expect(normalizePreferences(null)).toEqual(defaults);
    expect(normalizePreferences('bad')).toEqual(defaults);
    expect(normalizePreferences({ version: 1, layouts: {} })).toEqual(defaults);
    expect(normalizePreferences({ version: 3 })).toEqual(defaults);
    expect(normalizePreferences({ version: 2 })).toEqual(defaults);
    expect(normalizePreferences({ version: 2, layouts: 'oops' })).toEqual(defaults);
  });

  it('filters unknown/duplicate cards, fills missing cards and handles empty visibility', () => {
    const layoutInput = [
      { i: 'hero', x: 0, y: 0, w: 4, h: 8 },
      { i: 'hero', x: 1, y: 1, w: 2, h: 2 },
      { i: 'unknown-card', x: 0, y: 0, w: 2, h: 2 },
      { i: 'air_co2', x: 20, y: 500, w: 99, h: 99 },
      { i: 'power_load', x: 'bad', y: 0, w: 4, h: 5 },
      { i: 'indoor_climate', x: 6, y: 0, w: 1, h: 1 },
    ];
    const normalized = normalizePreferences({
      version: 2,
      visibleCards: ['air_co2', 'hero', 'hero', 'unknown-card'],
      layouts: {
        lg: layoutInput,
        md: [{ i: 'hero', x: 0, y: 0, w: 6, h: 10 }],
        sm: 'broken',
      },
      heroImage: 'https://example.com/custom.jpg',
    });

    expect(normalized.visibleCards).toEqual(['hero', 'air_co2']);
    expect(normalized.heroImage).toBe('https://example.com/custom.jpg');
    for (const breakpoint of ['lg', 'md', 'sm'] as const) {
      expect(normalized.layouts[breakpoint]).toHaveLength(9);
      expect(isLayoutWithinBounds(normalized.layouts[breakpoint], breakpoint)).toBe(true);
      const visibleLayout = normalized.layouts[breakpoint].filter((item) =>
        normalized.visibleCards.includes(item.i)
      );
      expect(layoutHasOverlap(visibleLayout)).toBe(false);
    }

    const allVisible = normalizePreferences({
      version: 2,
      visibleCards: DASHBOARD_CARDS.map((card) => card.id),
      layouts: { lg: layoutInput, md: layoutInput, sm: layoutInput },
    });
    for (const breakpoint of ['lg', 'md', 'sm'] as const) {
      expect(layoutHasOverlap(allVisible.layouts[breakpoint])).toBe(false);
      expect(isLayoutWithinBounds(allVisible.layouts[breakpoint], breakpoint)).toBe(true);
    }
    const lg = Object.fromEntries(normalized.layouts.lg.map((item) => [item.i, item]));
    expect(lg.hero).toMatchObject({ x: 0, y: 0, w: 4, h: 8 });
    // air_co2 was clamped to bounds, then compacted without changing validity.
    expect(lg.air_co2.x + lg.air_co2.w).toBeLessThanOrEqual(12);
    expect(lg.air_co2.y + lg.air_co2.h).toBeLessThanOrEqual(DASHBOARD_MAX_ROWS);
    // power_load had invalid geometry and falls back to its default.
    expect(lg.power_load).toMatchObject({ x: 8, y: 0, w: 4, h: 5 });
    // indoor_climate was below min size; w/h clamp to card minimums.
    const climateMeta = DASHBOARD_CARDS.find((card) => card.id === 'indoor_climate')!;
    expect(lg.indoor_climate.w).toBeGreaterThanOrEqual(climateMeta.minW.lg);
    expect(lg.indoor_climate.h).toBeGreaterThanOrEqual(climateMeta.minH);

    expect(normalizePreferences({ version: 2, visibleCards: [], layouts: {} }).visibleCards).toEqual(
      []
    );
    expect(
      normalizePreferences({ version: 2, visibleCards: ['nope'], layouts: {} }).visibleCards
    ).toEqual(DEFAULT_VISIBLE_CARDS);
    expect(normalizeVisibleCards(['air_co2', 'hero'])).toEqual(['hero', 'air_co2']);
    expect(normalizeVisibleCards([])).toEqual([]);
  });

  it('normalizes hero image schemes safely', () => {
    expect(
      normalizePreferences({ version: 2, layouts: {}, heroImage: 'javascript:alert(1)' })
        .heroImage
    ).toBe(DEFAULT_HERO_IMAGE);
    expect(
      normalizePreferences({
        version: 2,
        layouts: {},
        heroImage: 'data:image/png;base64,AAAA',
      }).heroImage
    ).toBe('data:image/png;base64,AAAA');
  });

  it('compacts only visible cards and keeps hidden geometry bounded but out of the way', () => {
    const layouts = createDefaultLayouts();
    layouts.lg = layouts.lg.map((item) =>
      item.i === 'hero' ? { ...item, x: 0, y: 0, w: 8, h: 10 } : item
    );
    // Move power_load onto the hero's space while it is hidden.
    layouts.lg = layouts.lg.map((item) =>
      item.i === 'power_load' ? { ...item, x: 0, y: 0, w: 4, h: 5 } : item
    );
    const settled = settleLayoutsForVisibility(layouts, ['hero']);
    const lg = Object.fromEntries(settled.lg.map((item) => [item.i, item]));
    expect(lg.hero).toMatchObject({ x: 0, y: 0, w: 8, h: 10 });
    expect(lg.power_load).toMatchObject({ x: 0, y: 0, w: 4, h: 5 });
    expect(settled.lg).toHaveLength(9);

    const normalized = normalizeLayoutForBreakpoint(layouts.lg, 'lg', ['hero']);
    const visibleHero = normalized.find((item) => item.i === 'hero')!;
    expect(visibleHero.y).toBe(0);
  });

  it('clamps geometry to grid bounds and card minimums', () => {
    const clamped = clampLayoutItem(
      { x: -10, y: -10, w: 99, h: 99 },
      'hero',
      'md'
    );
    expect(clamped).toEqual({
      x: 0,
      y: 0,
      w: 6,
      h: Math.min(DASHBOARD_MAX_CARD_HEIGHT, DASHBOARD_MAX_ROWS),
    });
    const clampedMin = clampLayoutItem({ x: 0, y: 0, w: 0.2, h: 0.2 }, 'telemetry_trend', 'lg');
    expect(clampedMin.w).toBe(4);
    expect(clampedMin.h).toBe(8);
  });
});

describe('dashboardLayoutModel move and size helpers', () => {
  const get = (layout: DashboardLayout, id: DashboardCardId) =>
    layout.find((item) => item.i === id)!;

  it('moves and resizes desktop cards without overlap and within bounds', () => {
    const base = createDefaultLayouts().lg;
    const movedRight = moveCardInLayout(base, 'air_moisture', 'right', 'lg');
    expect(get(movedRight, 'air_moisture').x).toBeGreaterThan(get(base, 'air_moisture').x);
    expect(layoutHasOverlap(movedRight)).toBe(false);
    expect(isLayoutWithinBounds(movedRight, 'lg')).toBe(true);

    const heroDown = moveCardInLayout(base, 'hero', 'down', 'lg');
    expect(get(heroDown, 'hero').y).toBeGreaterThan(get(base, 'hero').y);
    expect(layoutHasOverlap(heroDown)).toBe(false);
    expect(isLayoutWithinBounds(heroDown, 'lg')).toBe(true);

    const boundary = moveCardInLayout(base, 'hero', 'up', 'lg');
    expect(boundary).toBe(base);
    expect(moveCardInLayout(base, 'hero', 'left', 'lg')).toBe(base);

    const grown = resizeCardInLayout(base, 'hero', 'larger', 'lg');
    const grownHero = get(grown, 'hero');
    expect(grownHero.w).toBeGreaterThan(8);
    expect(grownHero.h).toBeGreaterThan(10);
    expect(layoutHasOverlap(grown)).toBe(false);
    expect(isLayoutWithinBounds(grown, 'lg')).toBe(true);

    const shrunk = resizeCardInLayout(grown, 'hero', 'smaller', 'lg');
    expect(get(shrunk, 'hero').w).toBe(8);
    expect(get(shrunk, 'hero').h).toBe(10);
    expect(layoutHasOverlap(shrunk)).toBe(false);

    const minHero = base.map((item) =>
      item.i === 'hero' ? { ...item, w: 4, h: 8 } : item
    );
    const tooSmall = resizeCardInLayout(minHero, 'hero', 'smaller', 'lg');
    expect(tooSmall).toBe(minHero);
    const atMax = resizeCardInLayout(
      base.map((item) => (item.i === 'hero' ? { ...item, w: 12, h: 16, x: 0, y: 0 } : item)),
      'hero',
      'larger',
      'lg'
    );
    expect(get(atMax, 'hero').w).toBe(12);
    expect(get(atMax, 'hero').h).toBe(16);
  });

  it('reorders and resizes in the mobile single-column layout deterministically', () => {
    const base = createDefaultLayouts().sm;
    const heroDown = moveCardInLayout(base, 'hero', 'down', 'sm');
    const order = [...heroDown].sort((a, b) => a.y - b.y).map((item) => item.i);
    expect(order[0]).toBe('power_load');
    expect(order[1]).toBe('hero');
    expect(layoutHasOverlap(heroDown)).toBe(false);
    expect(isLayoutWithinBounds(heroDown, 'sm')).toBe(true);
    expect(moveCardInLayout(base, 'hero', 'up', 'sm')).toBe(base);
    expect(moveCardInLayout(base, 'hero', 'left', 'sm')).toBe(base);
    expect(moveCardInLayout(base, 'hero', 'right', 'sm')).toBe(base);

    const grown = resizeCardInLayout(base, 'hero', 'larger', 'sm');
    expect(get(grown, 'hero').w).toBe(1);
    expect(get(grown, 'hero').h).toBe(11);
    expect(layoutHasOverlap(grown)).toBe(false);
    expect(isLayoutWithinBounds(grown, 'sm')).toBe(true);

    const shrunk = resizeCardInLayout(base, 'hero', 'smaller', 'sm');
    expect(get(shrunk, 'hero').h).toBe(9);
    expect(layoutHasOverlap(shrunk)).toBe(false);
  });

  it('only reports move and resize controls as enabled when geometry actually changes', () => {
    expect(DEFAULT_VISIBLE_CARDS).toEqual([]);
    expect(createDefaultPreferences().visibleCards).toEqual([]);
    const layouts = createDefaultLayouts();
    for (const breakpoint of ['lg', 'md', 'sm'] as const) {
      const base = layouts[breakpoint];
      for (const card of DASHBOARD_CARDS) {
        for (const direction of ['up', 'down', 'left', 'right'] as const) {
          const moved = moveCardInLayout(base, card.id, direction, breakpoint);
          const canMove = canMoveCardInLayout(base, card.id, direction, breakpoint);
          expect(canMove).toBe(JSON.stringify(moved) !== JSON.stringify(base));
          if (!canMove) expect(moved).toBe(base);
          expect(layoutHasOverlap(moved)).toBe(false);
          expect(isLayoutWithinBounds(moved, breakpoint)).toBe(true);
        }
        for (const direction of ['smaller', 'larger'] as const) {
          const resized = resizeCardInLayout(base, card.id, direction, breakpoint);
          const canResize = canResizeCardInLayout(base, card.id, direction, breakpoint);
          expect(canResize).toBe(JSON.stringify(resized) !== JSON.stringify(base));
          if (!canResize) expect(resized).toBe(base);
          expect(layoutHasOverlap(resized)).toBe(false);
          expect(isLayoutWithinBounds(resized, breakpoint)).toBe(true);
        }
      }
    }

    const lg = layouts.lg;
    // Horizontal move is an incremental one-cell move instead of a full jump.
    const heroRight = moveCardInLayout(lg, 'hero', 'right', 'lg');
    expect(get(heroRight, 'hero').x).toBe(1);
    // Cards that cannot move down in the compacted default layout report disabled.
    expect(canMoveCardInLayout(lg, 'power_consumption', 'down', 'lg')).toBe(false);
    expect(canMoveCardInLayout(lg, 'active_nodes', 'down', 'lg')).toBe(false);
    expect(canMoveCardInLayout(lg, 'telemetry_trend', 'up', 'lg')).toBe(true);
    expect(get(moveCardInLayout(lg, 'telemetry_trend', 'up', 'lg'), 'telemetry_trend').y).toBe(0);
    expect(canMoveCardInLayout(lg, 'air_co2', 'down', 'lg')).toBe(false);
    expect(canMoveCardInLayout(lg, 'hero', 'up', 'lg')).toBe(false);
  });

  it('resolves collisions when growing a card and ignores unknown ids', () => {
    const base = createDefaultLayouts().lg;
    const grown = resizeCardInLayout(base, 'indoor_climate', 'larger', 'lg');
    expect(get(grown, 'indoor_climate').w).toBe(3);
    expect(layoutHasOverlap(grown)).toBe(false);
    expect(isLayoutWithinBounds(grown, 'lg')).toBe(true);

    expect(moveCardInLayout(base, 'unknown' as DashboardCardId, 'up', 'lg')).toBe(base);
    expect(resizeCardInLayout(base, 'unknown' as DashboardCardId, 'larger', 'lg')).toBe(base);
  });
});
