import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_SAVE_ERROR,
  dashboardPreferencesStorageKey,
  getLegacyDashboardPreferences,
  importLegacyDashboardPreferences,
  LEGACY_CARDS_STORAGE_KEY,
  LEGACY_CLAIM_STORAGE_KEY,
  LEGACY_HERO_IMAGE_STORAGE_KEY,
  LEGACY_IMPORT_ERROR,
  loadDashboardPreferences,
  saveDashboardPreferences,
  type DashboardScope,
  type DashboardStorage,
} from '../../../src/features/dashboard/dashboardLayoutStorage.ts';
import {
  createDefaultPreferences,
  DEFAULT_HERO_IMAGE,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';

class MemoryStorage implements DashboardStorage {
  readonly values = new Map<string, string>();
  failSetKeys = new Set<string>();
  failGet = false;
  failRemoveKeys = new Set<string>();

  getItem(key: string): string | null {
    if (this.failGet) throw new Error('blocked');
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failSetKeys.has(key) || this.failSetKeys.has('*')) {
      throw new Error('QuotaExceededError');
    }
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    if (this.failRemoveKeys.has(key) || this.failRemoveKeys.has('*')) {
      throw new Error('blocked remove');
    }
    this.values.delete(key);
  }
}

const scopeA: DashboardScope = { accountId: 'user-a', homeId: 'home-1' };
const scopeB: DashboardScope = { accountId: 'user-b', homeId: 'home-1' };

describe('dashboardLayoutStorage scoped persistence', () => {
  it('builds encoded per-account and per-home storage keys', () => {
    expect(dashboardPreferencesStorageKey({ accountId: 'a:b', homeId: 'c d' })).toBe(
      'ruangkit.dashboard.layout.v2:a%3Ab:c%20d'
    );
    expect(dashboardPreferencesStorageKey(scopeA)).not.toBe(
      dashboardPreferencesStorageKey({ accountId: 'user-a', homeId: 'home-2' })
    );
  });

  it('loads defaults, saves normalized preferences, and isolates account and home scopes', () => {
    const storage = new MemoryStorage();
    storage.setItem('unrelated.key', 'keep-me');
    expect(loadDashboardPreferences(scopeA, storage)).toEqual(createDefaultPreferences());

    const prefs = createDefaultPreferences();
    prefs.visibleCards = ['hero', 'air_co2'];
    prefs.heroImage = 'https://example.com/room.jpg';
    prefs.layouts.lg = prefs.layouts.lg.map((item) =>
      item.i === 'hero' ? { ...item, x: 0, y: 0, w: 6, h: 10 } : item
    );
    const saved = saveDashboardPreferences(scopeA, prefs, storage);
    expect(saved.ok).toBe(true);

    const loadedA = loadDashboardPreferences(scopeA, storage);
    expect(loadedA.visibleCards).toEqual(['hero', 'air_co2']);
    expect(loadedA.heroImage).toBe('https://example.com/room.jpg');
    expect(loadedA.layouts.lg.find((item) => item.i === 'hero')).toMatchObject({
      x: 0,
      y: 0,
      w: 6,
      h: 10,
    });

    expect(loadDashboardPreferences(scopeB, storage)).toEqual(createDefaultPreferences());
    expect(
      loadDashboardPreferences({ accountId: 'user-a', homeId: 'home-2' }, storage)
    ).toEqual(createDefaultPreferences());
    expect(storage.getItem('unrelated.key')).toBe('keep-me');
  });

  it('falls back safely for malformed, corrupt or incompatible scoped data', () => {
    const storage = new MemoryStorage();
    const key = dashboardPreferencesStorageKey(scopeA);
    storage.values.set(key, '{not json');
    expect(loadDashboardPreferences(scopeA, storage)).toEqual(createDefaultPreferences());

    storage.values.set(key, JSON.stringify({ version: 1, visibleCards: [] }));
    expect(loadDashboardPreferences(scopeA, storage)).toEqual(createDefaultPreferences());

    storage.values.set(
      key,
      JSON.stringify({
        version: 2,
        visibleCards: ['hero'],
        layouts: { lg: [{ i: 'hero', x: 0, y: 0, w: 99, h: 99 }] },
        heroImage: 'javascript:alert(1)',
      })
    );
    const recovered = loadDashboardPreferences(scopeA, storage);
    expect(recovered.heroImage).toBe(DEFAULT_HERO_IMAGE);
    expect(recovered.layouts.lg).toHaveLength(9);
    expect(recovered.layouts.lg.find((item) => item.i === 'hero')).toMatchObject({ w: 12 });
  });

  it('reports actionable errors and preserves existing data on storage failure', () => {
    const storage = new MemoryStorage();
    const saved = saveDashboardPreferences(scopeA, createDefaultPreferences(), storage);
    expect(saved.ok).toBe(true);
    const key = dashboardPreferencesStorageKey(scopeA);
    const previous = storage.getItem(key);

    storage.failSetKeys.add(key);
    const failed = saveDashboardPreferences(
      scopeA,
      { ...createDefaultPreferences(), heroImage: 'https://example.com/new.jpg' },
      storage
    );
    expect(failed).toEqual({ ok: false, error: DASHBOARD_SAVE_ERROR });
    expect(failed.ok || failed.error).toContain('draft is still open');
    expect(storage.getItem(key)).toBe(previous);

    storage.failSetKeys.clear();
    storage.failGet = true;
    expect(loadDashboardPreferences(scopeA, storage)).toEqual(createDefaultPreferences());

    expect(saveDashboardPreferences(scopeA, createDefaultPreferences(), null)).toEqual({
      ok: false,
      error: DASHBOARD_SAVE_ERROR,
    });
  });
});

describe('dashboardLayoutStorage legacy opt-in import', () => {
  it('never imports unscoped legacy preferences automatically for any account', () => {
    const storage = new MemoryStorage();
    storage.values.set(LEGACY_CARDS_STORAGE_KEY, JSON.stringify(['hero', 'power_load', 'bogus']));
    storage.values.set(LEGACY_HERO_IMAGE_STORAGE_KEY, 'data:image/png;base64,PRIVATE');
    storage.setItem('unrelated.keep', '1');

    expect(loadDashboardPreferences(scopeA, storage)).toEqual(createDefaultPreferences());
    expect(loadDashboardPreferences(scopeB, storage)).toEqual(createDefaultPreferences());
    expect(storage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();
    expect(storage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBe('data:image/png;base64,PRIVATE');
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(dashboardPreferencesStorageKey(scopeA))).toBeNull();
    expect(storage.getItem('unrelated.keep')).toBe('1');
  });

  it('offers legacy values to both accounts until one explicitly imports them', () => {
    const storage = new MemoryStorage();
    storage.values.set(LEGACY_CARDS_STORAGE_KEY, JSON.stringify(['hero', 'power_load']));
    storage.values.set(LEGACY_HERO_IMAGE_STORAGE_KEY, 'https://example.com/legacy-room.jpg');

    expect(getLegacyDashboardPreferences(scopeA, storage)).toEqual({
      visibleCards: ['hero', 'power_load'],
      heroImage: 'https://example.com/legacy-room.jpg',
    });
    expect(getLegacyDashboardPreferences(scopeB, storage)).not.toBeNull();

    const importedA = importLegacyDashboardPreferences(scopeA, storage);
    expect(importedA.ok).toBe(true);
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBe('user-a:home-1');
    expect(getLegacyDashboardPreferences(scopeA, storage)).not.toBeNull();
    expect(getLegacyDashboardPreferences(scopeB, storage)).toBeNull();
    expect(importLegacyDashboardPreferences(scopeB, storage)).toEqual({
      ok: false,
      error: LEGACY_IMPORT_ERROR,
    });
    expect(loadDashboardPreferences(scopeB, storage)).toEqual(createDefaultPreferences());

    if (!importedA.ok) throw new Error('expected import to succeed');
    const prefsA = createDefaultPreferences();
    prefsA.visibleCards = importedA.preferences.visibleCards ?? prefsA.visibleCards;
    prefsA.heroImage = importedA.preferences.heroImage ?? prefsA.heroImage;
    const saved = saveDashboardPreferences(scopeA, prefsA, storage);
    expect(saved.ok).toBe(true);
    expect(storage.getItem(LEGACY_CARDS_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBeNull();
    expect(loadDashboardPreferences(scopeA, storage).visibleCards).toEqual(['hero', 'power_load']);
    expect(loadDashboardPreferences(scopeA, storage).heroImage).toBe(
      'https://example.com/legacy-room.jpg'
    );
    expect(loadDashboardPreferences(scopeB, storage)).toEqual(createDefaultPreferences());
  });

  it('keeps imported drafts recoverable on failed save and retries legacy cleanup later', () => {
    const storage = new MemoryStorage();
    storage.values.set(LEGACY_CARDS_STORAGE_KEY, '[]');
    storage.values.set(LEGACY_HERO_IMAGE_STORAGE_KEY, 'https://example.com/legacy.jpg');
    const scopedKey = dashboardPreferencesStorageKey(scopeA);

    const imported = importLegacyDashboardPreferences(scopeA, storage);
    expect(imported).toEqual({
      ok: true,
      preferences: { visibleCards: [], heroImage: 'https://example.com/legacy.jpg' },
    });

    storage.failSetKeys.add(scopedKey);
    const failed = saveDashboardPreferences(scopeA, createDefaultPreferences(), storage);
    expect(failed).toEqual({ ok: false, error: DASHBOARD_SAVE_ERROR });
    expect(storage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBe(
      'https://example.com/legacy.jpg'
    );
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBe('user-a:home-1');
    expect(importLegacyDashboardPreferences(scopeA, storage).ok).toBe(true);

    storage.failSetKeys.clear();
    storage.failRemoveKeys.add('*');
    expect(saveDashboardPreferences(scopeA, createDefaultPreferences(), storage).ok).toBe(true);
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBe('user-a:home-1');
    expect(storage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBe(
      'https://example.com/legacy.jpg'
    );

    // A later load of the now-scoped account retries cleanup without re-importing.
    expect(loadDashboardPreferences(scopeA, storage).visibleCards).toHaveLength(9);
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBe('user-a:home-1');

    storage.failRemoveKeys.clear();
    expect(loadDashboardPreferences(scopeA, storage).visibleCards).toHaveLength(9);
    expect(storage.getItem(LEGACY_CARDS_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBeNull();
  });

  it('ignores malformed legacy values, rolls back the claim, and blocks import when scoped data exists', () => {
    const storage = new MemoryStorage();
    storage.values.set(LEGACY_CARDS_STORAGE_KEY, '{broken');
    storage.values.set(LEGACY_HERO_IMAGE_STORAGE_KEY, 'javascript:alert(1)');
    expect(getLegacyDashboardPreferences(scopeA, storage)).toBeNull();
    expect(importLegacyDashboardPreferences(scopeA, storage)).toEqual({
      ok: false,
      error: LEGACY_IMPORT_ERROR,
    });
    expect(storage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_CARDS_STORAGE_KEY)).toBe('{broken');

    storage.values.set(LEGACY_CARDS_STORAGE_KEY, JSON.stringify(['nope']));
    storage.values.set(LEGACY_HERO_IMAGE_STORAGE_KEY, 'https://example.com/only-photo.jpg');
    expect(getLegacyDashboardPreferences(scopeA, storage)).toEqual({
      visibleCards: ['hero', 'power_load', 'power_consumption', 'indoor_climate', 'air_moisture', 'active_nodes', 'grid_voltage', 'telemetry_trend', 'air_co2'],
      heroImage: 'https://example.com/only-photo.jpg',
    });

    const stored = createDefaultPreferences();
    stored.heroImage = 'https://example.com/scoped.jpg';
    storage.values.set(dashboardPreferencesStorageKey(scopeA), JSON.stringify(stored));
    expect(getLegacyDashboardPreferences(scopeA, storage)).toBeNull();
    expect(importLegacyDashboardPreferences(scopeA, storage)).toEqual({
      ok: false,
      error: LEGACY_IMPORT_ERROR,
    });

    storage.failSetKeys.add(LEGACY_CLAIM_STORAGE_KEY);
    expect(importLegacyDashboardPreferences(scopeB, storage)).toEqual({
      ok: false,
      error: LEGACY_IMPORT_ERROR,
    });
    storage.failSetKeys.clear();
    expect(storage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBe(
      'https://example.com/only-photo.jpg'
    );
  });
});
