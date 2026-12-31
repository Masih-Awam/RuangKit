import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DASHBOARD_CARDS,
  DEFAULT_HERO_IMAGE,
  isAllowedHeroImageUrl,
  useDashboardLayout,
} from '../../../src/features/dashboard/useDashboardLayout.ts';
import {
  DASHBOARD_SAVE_ERROR,
  dashboardPreferencesStorageKey,
  LEGACY_CARDS_STORAGE_KEY,
  LEGACY_CLAIM_STORAGE_KEY,
  LEGACY_HERO_IMAGE_STORAGE_KEY,
  LEGACY_IMPORT_ERROR,
} from '../../../src/features/dashboard/dashboardLayoutStorage.ts';
import { createDefaultLayouts } from '../../../src/features/dashboard/dashboardLayoutModel.ts';

const scopeA = { accountId: 'user-a', homeId: 'home-1' };
const scopeB = { accountId: 'user-b', homeId: 'home-1' };

describe('useDashboardLayout view and draft lifecycle', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('validates allowed hero image URLs and rejects unsafe schemes', () => {
    expect(isAllowedHeroImageUrl('https://example.com/room.jpg')).toBe(true);
    expect(isAllowedHeroImageUrl('http://192.168.1.5/room.png')).toBe(true);
    expect(isAllowedHeroImageUrl('/assets/room.jpg')).toBe(true);
    expect(isAllowedHeroImageUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedHeroImageUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedHeroImageUrl('//evil.example.com/x.png')).toBe(false);
    expect(isAllowedHeroImageUrl('')).toBe(false);
  });

  it('starts in view mode with default cards and ignores mutations outside edit mode', () => {
    const { result } = renderHook(() => useDashboardLayout(scopeA));
    expect(result.current.isEditing).toBe(false);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.visibleCards).toEqual(DASHBOARD_CARDS.map((card) => card.id));
    expect(result.current.hiddenCards).toEqual([]);
    expect(result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
    expect(result.current.isCustomHeroImage).toBe(false);

    act(() => {
      result.current.hideCard('air_co2');
      result.current.setHeroImage('https://example.com/blocked.jpg');
      result.current.resetLayout();
      result.current.updateLayout('lg', []);
    });
    expect(result.current.visibleCards).toHaveLength(9);
    expect(result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.saveEdit()).toEqual({ ok: true });
    expect(window.localStorage.getItem(dashboardPreferencesStorageKey(scopeA))).toBeNull();
  });

  it('edits a draft without autosaving, persists on Save, and restores on remount', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const { result, unmount } = renderHook(() => useDashboardLayout(scopeA));

    act(() => result.current.beginEdit());
    expect(result.current.isEditing).toBe(true);
    expect(result.current.isDirty).toBe(false);

    setItemSpy.mockClear();
    act(() => {
      result.current.hideCard('air_co2');
      result.current.hideCard('power_load');
    });
    expect(result.current.hiddenCards.map((card) => card.id)).toEqual([
      'power_load',
      'air_co2',
    ]);
    expect(result.current.isDirty).toBe(true);

    act(() => {
      const bad = result.current.setHeroImage('javascript:alert(1)');
      expect(bad.ok).toBe(false);
      const ok = result.current.setHeroImage('https://example.com/my-room.jpg');
      expect(ok.ok).toBe(true);
    });
    expect(result.current.heroImage).toBe('https://example.com/my-room.jpg');
    expect(result.current.isCustomHeroImage).toBe(true);

    act(() => {
      result.current.moveCard('hero', 'right', 'lg');
      result.current.resizeCard('hero', 'larger', 'lg');
    });
    expect(setItemSpy).not.toHaveBeenCalled();

    let saveResult: ReturnType<typeof result.current.saveEdit> = { ok: false, error: '' };
    act(() => {
      saveResult = result.current.saveEdit();
    });
    expect(saveResult.ok).toBe(true);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(result.current.isEditing).toBe(false);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.isVisible('air_co2')).toBe(false);
    expect(result.current.heroImage).toBe('https://example.com/my-room.jpg');
    const savedHero = result.current.layouts.lg.find((item) => item.i === 'hero')!;
    expect(savedHero.x).toBeGreaterThan(0);
    expect(savedHero.h).toBeGreaterThan(10);

    unmount();
    const remount = renderHook(() => useDashboardLayout(scopeA));
    expect(remount.result.current.isVisible('air_co2')).toBe(false);
    expect(remount.result.current.isVisible('power_load')).toBe(false);
    expect(remount.result.current.heroImage).toBe('https://example.com/my-room.jpg');
    expect(remount.result.current.layouts.lg.find((item) => item.i === 'hero')).toMatchObject(
      savedHero
    );
  });

  it('discards draft layout and photo changes on Cancel', () => {
    const { result } = renderHook(() => useDashboardLayout(scopeA));
    act(() => result.current.beginEdit());
    act(() => {
      result.current.setHeroImage('https://example.com/committed.jpg');
      result.current.hideCard('hero');
    });
    act(() => result.current.saveEdit());
    expect(result.current.heroImage).toBe('https://example.com/committed.jpg');
    expect(result.current.isVisible('hero')).toBe(false);

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    act(() => result.current.beginEdit());
    act(() => {
      result.current.setHeroImage('https://example.com/discarded.jpg');
      result.current.showCard('hero');
      result.current.resetLayout();
      result.current.moveCard('air_co2', 'up', 'lg');
    });
    expect(result.current.heroImage).toBe('https://example.com/discarded.jpg');
    expect(result.current.isVisible('hero')).toBe(true);
    act(() => result.current.cancelEdit());
    expect(result.current.isEditing).toBe(false);
    expect(result.current.heroImage).toBe('https://example.com/committed.jpg');
    expect(result.current.isVisible('hero')).toBe(false);
    expect(result.current.isDirty).toBe(false);
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('resets layout and visibility in the draft while preserving the photo until Save', () => {
    const { result } = renderHook(() => useDashboardLayout(scopeA));
    act(() => result.current.beginEdit());
    act(() => {
      result.current.setHeroImage('https://example.com/keep-me.jpg');
      result.current.hideCard('telemetry_trend');
      result.current.resizeCard('hero', 'larger', 'lg');
    });
    act(() => result.current.resetLayout());
    expect(result.current.visibleCards).toEqual(DASHBOARD_CARDS.map((card) => card.id));
    expect(result.current.layouts).toEqual(createDefaultLayouts());
    expect(result.current.heroImage).toBe('https://example.com/keep-me.jpg');
    expect(window.localStorage.getItem(dashboardPreferencesStorageKey(scopeA))).toBeNull();

    // Reset restores committed layout on Cancel, because nothing was saved.
    act(() => result.current.cancelEdit());
    expect(result.current.isVisible('telemetry_trend')).toBe(true);
    expect(result.current.layouts).toEqual(createDefaultLayouts());
    expect(result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);

    act(() => result.current.beginEdit());
    act(() => result.current.resetHeroImage());
    expect(result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
    act(() => result.current.cancelEdit());
  });

  it('keeps the draft recoverable and reports an actionable error when Save fails', () => {
    const { result } = renderHook(() => useDashboardLayout(scopeA));
    act(() => result.current.beginEdit());
    act(() => {
      result.current.setHeroImage('https://example.com/draft.jpg');
      result.current.hideCard('grid_voltage');
    });

    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
    let failure: ReturnType<typeof result.current.saveEdit> = { ok: false, error: '' };
    act(() => {
      failure = result.current.saveEdit();
    });
    expect(failure).toEqual({ ok: false, error: DASHBOARD_SAVE_ERROR });
    expect(result.current.saveError).toBe(DASHBOARD_SAVE_ERROR);
    expect(result.current.isEditing).toBe(true);
    expect(result.current.heroImage).toBe('https://example.com/draft.jpg');
    expect(result.current.isVisible('grid_voltage')).toBe(false);

    setItemSpy.mockRestore();
    let success: ReturnType<typeof result.current.saveEdit> = { ok: false, error: '' };
    act(() => {
      success = result.current.saveEdit();
    });
    expect(success.ok).toBe(true);
    expect(result.current.saveError).toBeNull();
    expect(result.current.isEditing).toBe(false);
    expect(result.current.heroImage).toBe('https://example.com/draft.jpg');
    expect(result.current.isVisible('grid_voltage')).toBe(false);
  });

  it('preserves hidden-card geometry during layout updates and restores it on Show', () => {
    const { result } = renderHook(() => useDashboardLayout(scopeA));
    act(() => result.current.beginEdit());
    const initialAir = result.current.layouts.lg.find((item) => item.i === 'air_co2')!;
    act(() => result.current.hideCard('air_co2'));
    const visibleLayout = result.current.layouts.lg.filter((item) =>
      result.current.visibleCards.includes(item.i)
    );
    act(() => result.current.updateLayout('lg', visibleLayout));
    expect(result.current.layouts.lg.find((item) => item.i === 'air_co2')).toEqual(initialAir);

    act(() => result.current.showCard('air_co2'));
    expect(result.current.isVisible('air_co2')).toBe(true);
    expect(result.current.layouts.lg.some((item) => item.i === 'air_co2')).toBe(true);
    expect(result.current.layouts.lg).toHaveLength(9);
  });

  it('keeps edited layouts for different breakpoints independent', () => {
    const { result } = renderHook(() => useDashboardLayout(scopeA));
    act(() => result.current.beginEdit());
    act(() => {
      result.current.moveCard('hero', 'right', 'lg');
      result.current.resizeCard('indoor_climate', 'larger', 'md');
      result.current.moveCard('active_nodes', 'down', 'sm');
    });
    let saved: ReturnType<typeof result.current.saveEdit> = { ok: false, error: '' };
    act(() => {
      saved = result.current.saveEdit();
    });
    expect(saved.ok).toBe(true);
    const raw = JSON.parse(window.localStorage.getItem(dashboardPreferencesStorageKey(scopeA))!) as {
      layouts: Record<'lg' | 'md' | 'sm', Array<{ i: string; x: number; y: number; w: number; h: number }>>;
    };
    const defaults = createDefaultLayouts();
    const item = (bp: 'lg' | 'md' | 'sm', id: string) =>
      raw.layouts[bp].find((entry) => entry.i === id);
    expect(item('lg', 'hero')!.x).toBeGreaterThan(defaults.lg.find((e) => e.i === 'hero')!.x);
    expect(item('md', 'hero')).toEqual(defaults.md.find((e) => e.i === 'hero'));
    expect(item('sm', 'hero')).toEqual(defaults.sm.find((e) => e.i === 'hero'));
    expect(item('md', 'indoor_climate')!.w).toBeGreaterThan(
      defaults.md.find((e) => e.i === 'indoor_climate')!.w
    );
    expect(item('lg', 'indoor_climate')).toEqual(
      defaults.lg.find((e) => e.i === 'indoor_climate')
    );
    expect(item('sm', 'active_nodes')!.y).toBeGreaterThan(
      defaults.sm.find((e) => e.i === 'active_nodes')!.y
    );
    expect(item('lg', 'active_nodes')).toEqual(
      defaults.lg.find((e) => e.i === 'active_nodes')
    );
  });

  it('reloads when the account or home scope changes and clears the draft', () => {
    const { result, rerender } = renderHook(
      ({ accountId, homeId }) => useDashboardLayout({ accountId, homeId }),
      { initialProps: scopeA }
    );
    act(() => result.current.beginEdit());
    act(() => result.current.setHeroImage('https://example.com/account-a.jpg'));
    act(() => result.current.saveEdit());
    expect(result.current.heroImage).toBe('https://example.com/account-a.jpg');

    act(() => result.current.beginEdit());
    act(() => result.current.hideCard('hero'));
    rerender(scopeB);
    expect(result.current.isEditing).toBe(false);
    expect(result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
    expect(result.current.isVisible('hero')).toBe(true);

    rerender(scopeA);
    expect(result.current.heroImage).toBe('https://example.com/account-a.jpg');
  });
});

describe('useDashboardLayout legacy opt-in import through the hook', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('does not auto-import legacy keys and only offers them in the edit draft', () => {
    window.localStorage.setItem(
      LEGACY_CARDS_STORAGE_KEY,
      JSON.stringify(['hero', 'power_consumption'])
    );
    window.localStorage.setItem(
      LEGACY_HERO_IMAGE_STORAGE_KEY,
      'https://example.com/legacy.jpg'
    );
    const first = renderHook(() => useDashboardLayout(scopeA));
    expect(first.result.current.visibleCards).toHaveLength(9);
    expect(first.result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
    expect(first.result.current.legacyImportAvailable).toBe(true);
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(dashboardPreferencesStorageKey(scopeA))).toBeNull();

    act(() => first.result.current.beginEdit());
    let imported: ReturnType<typeof first.result.current.importLegacyPreferences> = {
      ok: false,
      error: '',
    };
    act(() => {
      imported = first.result.current.importLegacyPreferences();
    });
    expect(imported.ok).toBe(true);
    expect(first.result.current.visibleCards).toEqual(['hero', 'power_consumption']);
    expect(first.result.current.heroImage).toBe('https://example.com/legacy.jpg');
    expect(first.result.current.isDirty).toBe(true);
    expect(first.result.current.legacyImportAvailable).toBe(false);
    expect(window.localStorage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBe('user-a:home-1');
    expect(window.localStorage.getItem(dashboardPreferencesStorageKey(scopeA))).toBeNull();

    // Cancel discards the imported draft; the owning scope is offered it again.
    act(() => first.result.current.cancelEdit());
    expect(first.result.current.visibleCards).toHaveLength(9);
    expect(first.result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
    expect(first.result.current.legacyImportAvailable).toBe(true);
    act(() => first.result.current.beginEdit());
    expect(first.result.current.legacyImportAvailable).toBe(true);
    first.unmount();

    const other = renderHook(() => useDashboardLayout(scopeB));
    expect(other.result.current.legacyImportAvailable).toBe(false);
    expect(other.result.current.visibleCards).toHaveLength(9);
    act(() => other.result.current.beginEdit());
    let blocked: ReturnType<typeof other.result.current.importLegacyPreferences> = {
      ok: true,
    };
    act(() => {
      blocked = other.result.current.importLegacyPreferences();
    });
    expect(blocked).toEqual({ ok: false, error: LEGACY_IMPORT_ERROR });
    expect(other.result.current.visibleCards).toHaveLength(9);
    other.unmount();

    const retry = renderHook(() => useDashboardLayout(scopeA));
    expect(retry.result.current.legacyImportAvailable).toBe(true);
    act(() => retry.result.current.beginEdit());
    act(() => {
      retry.result.current.importLegacyPreferences();
    });
    let saveResult: ReturnType<typeof retry.result.current.saveEdit> = { ok: false, error: '' };
    act(() => {
      saveResult = retry.result.current.saveEdit();
    });
    expect(saveResult.ok).toBe(true);
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(LEGACY_CLAIM_STORAGE_KEY)).toBeNull();
    expect(retry.result.current.visibleCards).toEqual(['hero', 'power_consumption']);
    expect(retry.result.current.heroImage).toBe('https://example.com/legacy.jpg');
    expect(retry.result.current.legacyImportAvailable).toBe(false);
  });

  it('keeps legacy keys and the draft recoverable when import persistence fails', () => {
    window.localStorage.setItem(
      LEGACY_CARDS_STORAGE_KEY,
      JSON.stringify(['hero'])
    );
    window.localStorage.setItem(
      LEGACY_HERO_IMAGE_STORAGE_KEY,
      'https://example.com/legacy.jpg'
    );
    const hook = renderHook(() => useDashboardLayout(scopeA));
    expect(hook.result.current.legacyImportAvailable).toBe(true);
    act(() => hook.result.current.beginEdit());

    const originalSetItem = Storage.prototype.setItem;
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      if (key === LEGACY_CLAIM_STORAGE_KEY) throw new Error('blocked');
      originalSetItem.call(this, key, value);
    });
    let failedImport: ReturnType<typeof hook.result.current.importLegacyPreferences> = {
      ok: true,
    };
    act(() => {
      failedImport = hook.result.current.importLegacyPreferences();
    });
    expect(failedImport).toEqual({ ok: false, error: LEGACY_IMPORT_ERROR });
    expect(hook.result.current.saveError).toBe(LEGACY_IMPORT_ERROR);
    expect(hook.result.current.legacyImportAvailable).toBe(true);
    expect(hook.result.current.visibleCards).toHaveLength(9);
    expect(window.localStorage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBe(
      'https://example.com/legacy.jpg'
    );
    setItemSpy.mockRestore();

    act(() => {
      expect(hook.result.current.importLegacyPreferences().ok).toBe(true);
    });
    expect(hook.result.current.legacyImportAvailable).toBe(false);
    expect(hook.result.current.heroImage).toBe('https://example.com/legacy.jpg');

    const scopedKey = dashboardPreferencesStorageKey(scopeA);
    const saveSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      if (key === scopedKey) throw new Error('QuotaExceededError');
      originalSetItem.call(this, key, value);
    });
    let failedSave: ReturnType<typeof hook.result.current.saveEdit> = { ok: false, error: '' };
    act(() => {
      failedSave = hook.result.current.saveEdit();
    });
    expect(failedSave).toEqual({ ok: false, error: DASHBOARD_SAVE_ERROR });
    expect(hook.result.current.isEditing).toBe(true);
    expect(hook.result.current.heroImage).toBe('https://example.com/legacy.jpg');
    expect(window.localStorage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBe(
      'https://example.com/legacy.jpg'
    );
    saveSpy.mockRestore();

    let saved: ReturnType<typeof hook.result.current.saveEdit> = { ok: false, error: '' };
    act(() => {
      saved = hook.result.current.saveEdit();
    });
    expect(saved.ok).toBe(true);
    expect(window.localStorage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBeNull();
    expect(hook.result.current.heroImage).toBe('https://example.com/legacy.jpg');
  });

  it('reports an error when importing outside edit mode', () => {
    window.localStorage.setItem(
      LEGACY_HERO_IMAGE_STORAGE_KEY,
      'https://example.com/legacy.jpg'
    );
    const hook = renderHook(() => useDashboardLayout(scopeA));
    let result: ReturnType<typeof hook.result.current.importLegacyPreferences> = { ok: true };
    act(() => {
      result = hook.result.current.importLegacyPreferences();
    });
    expect(result.ok).toBe(false);
    expect(hook.result.current.legacyImportAvailable).toBe(true);
    expect(hook.result.current.heroImage).toBe(DEFAULT_HERO_IMAGE);
  });
});
