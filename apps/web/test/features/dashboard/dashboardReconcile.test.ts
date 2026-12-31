import { describe, expect, it } from 'vitest';
import {
  createDefaultPreferences,
  makeDeviceCardId,
  makeSceneCardId,
  makeWidgetCardId,
  normalizePreferences,
  type DashboardPreferences,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import {
  createResetPreferencesWithEntities,
  reconcilePreferencesWithEntities,
} from '../../../src/features/dashboard/dashboardReconcile.ts';
import {
  loadDashboardPreferences,
  saveDashboardPreferences,
  type DashboardStorage,
} from '../../../src/features/dashboard/dashboardLayoutStorage.ts';

function memoryStorage(): DashboardStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe('dashboardReconcile and dynamic ID persistence', () => {
  const entities = {
    widgets: [
      { id: 'w1', title: 'Relay Switch' },
      { id: 'w2', title: 'Dimmer Slider' },
    ],
    scenes: [{ id: 's1', name: 'Daylight' }],
    devices: [{ id: 'd1', name: 'Ceiling Lamp' }],
  };

  it('starts fresh layouts empty and keeps existing widgets, scenes, and devices selectable without auto-adding', () => {
    const fresh = createDefaultPreferences();
    const result = reconcilePreferencesWithEntities(fresh, entities);

    expect(result.preferences.visibleCards).toEqual([]);
    expect(result.allSelectableIds).toHaveLength(13);
    expect(result.hiddenCards.map((card) => card.id)).toEqual(result.allSelectableIds);
    expect(result.hiddenCards.some((card) => card.id === makeWidgetCardId('w1'))).toBe(true);
    expect(result.hiddenCards.some((card) => card.id === makeSceneCardId('s1'))).toBe(true);
    expect(result.hiddenCards.some((card) => card.id === makeDeviceCardId('d1'))).toBe(true);

    const second = reconcilePreferencesWithEntities(result.preferences, entities);
    expect(second.preferences.visibleCards).toEqual([]);
  });

  it('preserves an existing explicitly saved layout and keeps hidden widgets absent', () => {
    const saved = createDefaultPreferences();
    saved.visibleCards = ['hero', makeWidgetCardId('w1')];
    const result = reconcilePreferencesWithEntities(saved, entities);

    expect(result.preferences.visibleCards).toEqual(['hero', makeWidgetCardId('w1')]);
    expect(result.preferences.visibleCards).not.toContain(makeWidgetCardId('w2'));
    expect(result.hiddenCards.map((card) => card.id)).toContain(makeWidgetCardId('w2'));
    expect(result.hiddenCards.map((card) => card.id)).not.toContain('hero');

    const hiddenW1 = {
      ...result.preferences,
      visibleCards: result.preferences.visibleCards.filter(
        (id) => id !== makeWidgetCardId('w1')
      ),
    };
    const reconciled = reconcilePreferencesWithEntities(hiddenW1, entities);
    expect(reconciled.preferences.visibleCards).not.toContain(makeWidgetCardId('w1'));
    expect(reconciled.hiddenCards.some((card) => card.id === makeWidgetCardId('w1'))).toBe(true);
  });

  it('prunes deleted/missing dynamic entities cleanly while preserving saved built-in geometry', () => {
    const saved = createDefaultPreferences();
    saved.visibleCards = ['hero', makeWidgetCardId('deleted-w')];
    const heroBefore = saved.layouts.lg.find((item) => item.i === 'hero');
    const withStale = {
      ...saved,
      layouts: {
        ...saved.layouts,
        lg: [
          ...saved.layouts.lg,
          { i: makeWidgetCardId('deleted-w'), x: 0, y: 20, w: 4, h: 5 },
          { i: makeSceneCardId('deleted-s'), x: 4, y: 20, w: 3, h: 3 },
          { i: makeDeviceCardId('deleted-d'), x: 7, y: 20, w: 3, h: 4 },
        ],
      },
    };
    const reconciled = reconcilePreferencesWithEntities(withStale, {
      widgets: [],
      scenes: [],
      devices: [],
    });

    expect(reconciled.preferences.visibleCards).toEqual(['hero']);
    expect(reconciled.preferences.layouts.lg.find((item) => item.i === 'hero')).toEqual(heroBefore);
    expect(reconciled.preferences.layouts.lg.some((item) => item.i === makeWidgetCardId('deleted-w'))).toBe(false);
  });

  it('persists and reloads dynamic widget, scene, and device IDs in scoped storage', () => {
    const storage = memoryStorage();
    const scope = { accountId: 'acct-1', homeId: 'home-1' };
    const base = createDefaultPreferences();
    const withShortcut: DashboardPreferences = {
      ...base,
      visibleCards: ['hero', makeWidgetCardId('w1'), makeSceneCardId('s1'), makeDeviceCardId('d1')],
      layouts: {
        ...base.layouts,
        lg: [
          ...base.layouts.lg,
          { i: makeWidgetCardId('w1'), x: 0, y: 20, w: 4, h: 5 },
          { i: makeSceneCardId('s1'), x: 4, y: 20, w: 3, h: 3 },
          { i: makeDeviceCardId('d1'), x: 7, y: 20, w: 3, h: 4 },
        ],
      },
    };
    const saved = saveDashboardPreferences(scope, withShortcut, storage);
    expect(saved.ok).toBe(true);

    const loaded = loadDashboardPreferences(scope, storage);
    expect(loaded.visibleCards).toEqual([
      'hero',
      makeWidgetCardId('w1'),
      makeSceneCardId('s1'),
      makeDeviceCardId('d1'),
    ]);
    expect(normalizePreferences(loaded).visibleCards).toHaveLength(4);
  });

  it('resets to zero cards while preserving the photo and without touching entities', () => {
    const reset = createResetPreferencesWithEntities('/assets/custom.jpg', entities);
    expect(reset.heroImage).toBe('/assets/custom.jpg');
    expect(reset.visibleCards).toEqual([]);
    const reconciled = reconcilePreferencesWithEntities(reset, entities);
    expect(reconciled.preferences.visibleCards).toEqual([]);
    expect(reconciled.hiddenCards.some((card) => card.id === makeWidgetCardId('w1'))).toBe(true);
  });
});
