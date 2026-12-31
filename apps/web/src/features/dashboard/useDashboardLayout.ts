import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  clampLayoutItem,
  clonePreferences,
  createDefaultLayouts,
  DASHBOARD_CARDS,
  DEFAULT_HERO_IMAGE,
  DEFAULT_VISIBLE_CARDS,
  isAllowedHeroImageUrl,
  MAX_HERO_IMAGE_BYTES,
  moveCardInLayout,
  normalizeVisibleCards,
  resizeCardInLayout,
  settleLayoutsForVisibility,
  type DashboardBreakpoint,
  type DashboardCardId,
  type DashboardCardMeta,
  type DashboardLayout,
  type DashboardMoveDirection,
  type DashboardPreferences,
  type DashboardSizeDirection,
} from './dashboardLayoutModel.ts';
import {
  getLegacyDashboardPreferences,
  importLegacyDashboardPreferences,
  loadDashboardPreferences,
  saveDashboardPreferences,
  type DashboardScope,
} from './dashboardLayoutStorage.ts';

export {
  DASHBOARD_CARDS,
  DEFAULT_HERO_IMAGE,
  DEFAULT_VISIBLE_CARDS,
  MAX_HERO_IMAGE_BYTES,
  isAllowedHeroImageUrl,
  type DashboardBreakpoint,
  type DashboardCardId,
  type DashboardCardMeta,
  type DashboardLayout,
  type DashboardMoveDirection,
  type DashboardPreferences,
  type DashboardSizeDirection,
} from './dashboardLayoutModel.ts';

export interface UseDashboardLayoutOptions {
  accountId: string;
  homeId: string;
}

export type SetHeroImageResult = { ok: true } | { ok: false; error: string };
export type SaveDashboardResult = { ok: true } | { ok: false; error: string };

function layoutsEqual(a: DashboardLayout, b: DashboardLayout): boolean {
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

function preferencesEqual(a: DashboardPreferences, b: DashboardPreferences): boolean {
  if (a.heroImage !== b.heroImage) return false;
  if (a.visibleCards.length !== b.visibleCards.length) return false;
  for (let index = 0; index < a.visibleCards.length; index += 1) {
    if (a.visibleCards[index] !== b.visibleCards[index]) return false;
  }
  return (
    layoutsEqual(a.layouts.lg, b.layouts.lg) &&
    layoutsEqual(a.layouts.md, b.layouts.md) &&
    layoutsEqual(a.layouts.sm, b.layouts.sm)
  );
}

export function useDashboardLayout({ accountId, homeId }: UseDashboardLayoutOptions) {
  const scope = useMemo<DashboardScope>(
    () => ({ accountId, homeId: homeId || 'default' }),
    [accountId, homeId]
  );
  const scopeKey = `${scope.accountId}\u0000${scope.homeId}`;
  const [committed, setCommitted] = useState<DashboardPreferences>(() =>
    loadDashboardPreferences(scope)
  );
  const [draft, setDraft] = useState<DashboardPreferences | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [legacyImportAvailable, setLegacyImportAvailable] = useState(
    () => getLegacyDashboardPreferences(scope) !== null
  );
  const [pendingLegacyImport, setPendingLegacyImport] = useState(false);

  useEffect(() => {
    setCommitted(loadDashboardPreferences(scope));
    setLegacyImportAvailable(getLegacyDashboardPreferences(scope) !== null);
    setPendingLegacyImport(false);
    setDraft(null);
    setSaveError(null);
  }, [scope, scopeKey]);

  const preferences = draft ?? committed;
  const isEditing = draft !== null;
  const visibleSet = useMemo(() => new Set(preferences.visibleCards), [preferences.visibleCards]);
  const hiddenCards = useMemo(
    () => DASHBOARD_CARDS.filter((card) => !visibleSet.has(card.id)),
    [visibleSet]
  );
  const isDirty = useMemo(
    () => (draft ? !preferencesEqual(draft, committed) : false),
    [committed, draft]
  );

  const isVisible = useCallback(
    (cardId: DashboardCardId) => visibleSet.has(cardId),
    [visibleSet]
  );

  const beginEdit = useCallback(() => {
    setSaveError(null);
    setPendingLegacyImport(false);
    setDraft((prev) => prev ?? clonePreferences(committed));
  }, [committed]);

  const cancelEdit = useCallback(() => {
    setDraft(null);
    setSaveError(null);
    setPendingLegacyImport(false);
    setLegacyImportAvailable(getLegacyDashboardPreferences(scope) !== null);
  }, [scope]);

  const saveEdit = useCallback((): SaveDashboardResult => {
    if (!draft) return { ok: true };
    setSaveError(null);
    const result = saveDashboardPreferences(scope, draft, undefined, {
      consumeLegacy: pendingLegacyImport,
    });
    if (!result.ok) {
      setSaveError(result.error);
      return { ok: false, error: result.error };
    }
    setCommitted(result.preferences);
    setDraft(null);
    setPendingLegacyImport(false);
    setLegacyImportAvailable(false);
    return { ok: true };
  }, [draft, pendingLegacyImport, scope]);

  const updateDraft = useCallback(
    (updater: (current: DashboardPreferences) => DashboardPreferences) => {
      setDraft((prev) => (prev ? updater(prev) : prev));
    },
    []
  );

  const importLegacyPreferences = useCallback((): SaveDashboardResult => {
    if (!draft) {
      return { ok: false, error: 'Start editing the dashboard to import legacy settings.' };
    }
    const result = importLegacyDashboardPreferences(scope);
    if (!result.ok) {
      setSaveError(result.error);
      return result;
    }
    updateDraft((prev) => {
      const visibleCards = result.preferences.visibleCards ?? prev.visibleCards;
      return {
        ...prev,
        visibleCards,
        layouts: result.preferences.visibleCards
          ? settleLayoutsForVisibility(prev.layouts, visibleCards)
          : prev.layouts,
      };
    });
    setPendingLegacyImport(true);
    setLegacyImportAvailable(false);
    setSaveError(null);
    return { ok: true };
  }, [draft, scope, updateDraft]);

  const dismissLegacyImport = useCallback(() => setLegacyImportAvailable(false), []);

  const hideCard = useCallback(
    (cardId: DashboardCardId) => {
      updateDraft((prev) => {
        if (!prev.visibleCards.includes(cardId)) return prev;
        const visibleCards = normalizeVisibleCards(
          prev.visibleCards.filter((id) => id !== cardId)
        );
        return {
          ...prev,
          visibleCards,
          layouts: settleLayoutsForVisibility(prev.layouts, visibleCards),
        };
      });
    },
    [updateDraft]
  );

  const showCard = useCallback(
    (cardId: DashboardCardId) => {
      updateDraft((prev) => {
        if (prev.visibleCards.includes(cardId)) return prev;
        const visibleCards = normalizeVisibleCards([...prev.visibleCards, cardId]);
        return {
          ...prev,
          visibleCards,
          layouts: settleLayoutsForVisibility(prev.layouts, visibleCards),
        };
      });
    },
    [updateDraft]
  );

  const resetLayout = useCallback(() => {
    updateDraft((prev) => ({
      ...prev,
      visibleCards: [...DEFAULT_VISIBLE_CARDS],
      layouts: createDefaultLayouts(),
      heroImage: prev.heroImage,
    }));
    setSaveError(null);
  }, [updateDraft]);

  const updateLayout = useCallback(
    (breakpoint: DashboardBreakpoint, layout: DashboardLayout) => {
      updateDraft((prev) => {
        const current = prev.layouts[breakpoint];
        const provided = new Map(layout.map((item) => [item.i, item]));
        const next = DASHBOARD_CARDS.flatMap((card) => {
          const raw = provided.get(card.id);
          if (raw) {
            return [{ i: card.id, ...clampLayoutItem(raw, card.id, breakpoint) }];
          }
          const existing = current.find((item) => item.i === card.id);
          return existing ? [existing] : [];
        });
        if (layoutsEqual(current, next)) return prev;
        return { ...prev, layouts: { ...prev.layouts, [breakpoint]: next } };
      });
    },
    [updateDraft]
  );

  const moveCard = useCallback(
    (cardId: DashboardCardId, direction: DashboardMoveDirection, breakpoint: DashboardBreakpoint) => {
      updateDraft((prev) => {
        const visible = new Set(prev.visibleCards);
        const visibleLayout = prev.layouts[breakpoint].filter((item) => visible.has(item.i));
        const moved = moveCardInLayout(visibleLayout, cardId, direction, breakpoint);
        if (layoutsEqual(moved, visibleLayout)) return prev;
        const movedById = new Map(moved.map((item) => [item.i, item]));
        const next = DASHBOARD_CARDS.flatMap((card) => {
          if (visible.has(card.id)) {
            const item = movedById.get(card.id);
            return item ? [item] : [];
          }
          const existing = prev.layouts[breakpoint].find((item) => item.i === card.id);
          return existing ? [existing] : [];
        });
        return { ...prev, layouts: { ...prev.layouts, [breakpoint]: next } };
      });
    },
    [updateDraft]
  );

  const resizeCard = useCallback(
    (cardId: DashboardCardId, direction: DashboardSizeDirection, breakpoint: DashboardBreakpoint) => {
      updateDraft((prev) => {
        const visible = new Set(prev.visibleCards);
        const visibleLayout = prev.layouts[breakpoint].filter((item) => visible.has(item.i));
        const resized = resizeCardInLayout(visibleLayout, cardId, direction, breakpoint);
        if (layoutsEqual(resized, visibleLayout)) return prev;
        const resizedById = new Map(resized.map((item) => [item.i, item]));
        const next = DASHBOARD_CARDS.flatMap((card) => {
          if (visible.has(card.id)) {
            const item = resizedById.get(card.id);
            return item ? [item] : [];
          }
          const existing = prev.layouts[breakpoint].find((item) => item.i === card.id);
          return existing ? [existing] : [];
        });
        return { ...prev, layouts: { ...prev.layouts, [breakpoint]: next } };
      });
    },
    [updateDraft]
  );

  const setHeroImage = useCallback(
    (rawUrl: string): SetHeroImageResult => {
      const trimmed = rawUrl.trim();
      if (!isAllowedHeroImageUrl(trimmed)) {
        return { ok: false, error: 'Use an https://, http://, local path (/...), or image file.' };
      }
      if (!draft) {
        return { ok: false, error: 'Start editing the dashboard to change the photo.' };
      }
      updateDraft((prev) => ({ ...prev, heroImage: trimmed }));
      return { ok: true };
    },
    [draft, updateDraft]
  );

  const resetHeroImage = useCallback(() => {
    updateDraft((prev) => ({ ...prev, heroImage: DEFAULT_HERO_IMAGE }));
  }, [updateDraft]);

  const clearSaveError = useCallback(() => setSaveError(null), []);

  return {
    scope,
    preferences,
    isEditing,
    isDirty,
    saveError,
    clearSaveError,
    legacyImportAvailable,
    importLegacyPreferences,
    dismissLegacyImport,
    visibleCards: preferences.visibleCards,
    hiddenCards,
    layouts: preferences.layouts,
    heroImage: preferences.heroImage,
    isCustomHeroImage: preferences.heroImage !== DEFAULT_HERO_IMAGE,
    isVisible,
    beginEdit,
    cancelEdit,
    saveEdit,
    hideCard,
    showCard,
    resetLayout,
    updateLayout,
    moveCard,
    resizeCard,
    setHeroImage,
    resetHeroImage,
  };
}
