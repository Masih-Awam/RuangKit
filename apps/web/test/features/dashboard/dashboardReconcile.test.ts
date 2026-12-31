import { describe, expect, it } from 'vitest';
import {
  createDefaultPreferences,
  makeDeviceCardId,
  makeSceneCardId,
  makeWidgetCardId,
  normalizePreferences,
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

  it('migrates legacy 9-ID preferences by auto-adding existing custom widgets without duplicates', () => {
    const legacy9 = createDefaultPreferences();
    const result = reconcilePreferencesWithEntities(legacy9, entities);

    expect(result.preferences.visibleCards).toHaveLength(11);
    expect(result.preferences.visibleCards).toContain(makeWidgetCardId('w1'));
    expect(result.preferences.visibleCards).toContain(makeWidgetCardId('w2'));
    // Scenes and devices are selectable shortcuts, not auto-added.
    expect(result.preferences.visibleCards).not.toContain(makeSceneCardId('s1'));
    expect(result.preferences.visibleCards).not.toContain(makeDeviceCardId('d1'));
    expect(result.hiddenCards.map((c) => c.id)).toEqual([
      makeSceneCardId('s1'),
      makeDeviceCardId('d1'),
    ]);
    // Reconciling a second time does not duplicate widgets.
    const second = reconcilePreferencesWithEntities(result.preferences, entities);
    expect(second.preferences.visibleCards).toHaveLength(11);
  });

  it('respects explicitly hidden custom widgets and does not re-add them automatically', () => {
    const initial = reconcilePreferencesWithEntities(createDefaultPreferences(), entities).preferences;
    const withHiddenW1 = {
      ...initial,
      visibleCards: initial.visibleCards.filter((id) => id !== makeWidgetCardId('w1')),
    };
    const reconciled = reconcilePreferencesWithEntities(withHiddenW1, entities);

    expect(reconciled.preferences.visibleCards).not.toContain(makeWidgetCardId('w1'));
    expect(reconciled.hiddenCards.some((card) => card.id === makeWidgetCardId('w1'))).toBe(true);
    expect(reconciled.preferences.layouts.lg.some((item) => item.i === makeWidgetCardId('w1'))).toBe(
      true
    );
  });

  it('prunes deleted/missing dynamic entities cleanly while preserving built-in geometry', () => {
    const initial = createDefaultPreferences();
    const heroBefore = initial.layouts.lg.find((item) => item.i === 'hero');
    const withStale = {
      ...initial,
      visibleCards: [
        ...initial.visibleCards,
        makeWidgetCardId('deleted-w'),
        makeSceneCardId('deleted-s'),
        makeDeviceCardId('deleted-d'),
      ],
      layouts: {
        ...initial.layouts,
        lg: [
          ...initial.layouts.lg,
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

    expect(reconciled.preferences.visibleCards).toHaveLength(9);
    expect(reconciled.preferences.layouts.lg.find((item) => item.i === 'hero')).toEqual(heroBefore);
  });

  it('persists and reloads dynamic widget, scene, and device IDs in scoped storage', () => {
    const storage = memoryStorage();
    const scope = { accountId: 'acct-1', homeId: 'home-1' };
    const base = reconcilePreferencesWithEntities(createDefaultPreferences(), entities).preferences;
    const withShortcut = {
      ...base,
      visibleCards: [...base.visibleCards, makeSceneCardId('s1'), makeDeviceCardId('d1')],
      layouts: {
        ...base.layouts,
        lg: [
          ...base.layouts.lg,
          { i: makeSceneCardId('s1'), x: 0, y: 30, w: 3, h: 3 },
          { i: makeDeviceCardId('d1'), x: 3, y: 30, w: 3, h: 4 },
        ],
      },
    };
    const saved = saveDashboardPreferences(scope, withShortcut, storage);
    expect(saved.ok).toBe(true);

    const loaded = loadDashboardPreferences(scope, storage);
    expect(loaded.visibleCards).toContain(makeWidgetCardId('w1'));
    expect(loaded.visibleCards).toContain(makeSceneCardId('s1'));
    expect(loaded.visibleCards).toContain(makeDeviceCardId('d1'));
    expect(normalizePreferences(loaded).visibleCards).toHaveLength(13);
  });

  it('restores built-ins and active custom widgets on reset without duplicating', () => {
    const reset = createResetPreferencesWithEntities('/assets/custom.jpg', entities);
    expect(reset.heroImage).toBe('/assets/custom.jpg');
    expect(reset.visibleCards).toHaveLength(11);
    expect(reset.visibleCards).toContain(makeWidgetCardId('w1'));
    expect(reset.visibleCards).toContain(makeWidgetCardId('w2'));
  });
});
