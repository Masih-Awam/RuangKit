import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clampLayoutItem,
  clonePreferences,
  DEFAULT_CLIMATE_CONFIG,
  DEFAULT_HERO_IMAGE,
  isAllowedHeroImageUrl,
  MAX_HERO_IMAGE_BYTES,
  moveCardInLayout,
  normalizeClimateConfig,
  normalizeVisibleCards,
  orderedCardIds,
  resizeCardInLayout,
  settleLayoutsForVisibility,
  type ClimateCardConfig,
  type DashboardBreakpoint,
  type DashboardCardId,
  type DashboardCardLabels,
  type DashboardCardMeta,
  type DashboardEntities,
  type DashboardLayout,
  type DashboardMoveDirection,
  type DashboardPreferences,
  type DashboardSizeDirection,
} from './dashboardLayoutModel.ts';
import {
  createResetPreferencesWithEntities,
  reconcilePreferencesWithEntities,
} from './dashboardReconcile.ts';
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
  type DashboardCardLabels,
  type DashboardCardMeta,
  type DashboardEntities,
  type DashboardLayout,
  type DashboardMoveDirection,
  type DashboardPreferences,
  type DashboardSizeDirection,
} from './dashboardLayoutModel.ts';

export interface UseDashboardLayoutOptions {
  accountId: string;
  homeId: string;
  entities?: DashboardEntities;
  onCommitVisibleCards?: (visibleCards: readonly DashboardCardId[]) => Promise<SaveDashboardResult>;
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

function climateConfigsEqual(a?: ClimateCardConfig, b?: ClimateCardConfig): boolean {
  const left = normalizeClimateConfig(a);
  const right = normalizeClimateConfig(b);
  return (
    left.name === right.name &&
    left.sourceKind === right.sourceKind &&
    left.coreId === right.coreId &&
    left.deviceId === right.deviceId &&
    left.remoteId === right.remoteId &&
    left.remoteName === right.remoteName &&
    left.sensorCoreId === right.sensorCoreId &&
    left.sensorDeviceId === right.sensorDeviceId
  );
}

function preferencesEqual(a: DashboardPreferences, b: DashboardPreferences): boolean {
  if (a.heroImage !== b.heroImage) return false;
  if (!climateConfigsEqual(a.climateConfig, b.climateConfig)) return false;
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

export function useDashboardLayout({ accountId, homeId, entities, onCommitVisibleCards }: UseDashboardLayoutOptions) {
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
  const savingRef = useRef(false);
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;

  useEffect(() => {
    setCommitted(loadDashboardPreferences(scope));
    setLegacyImportAvailable(getLegacyDashboardPreferences(scope) !== null);
    setPendingLegacyImport(false);
    setDraft(null);
    setSaveError(null);
  }, [scope, scopeKey]);

  const rawPreferences = draft ?? committed;
  const reconciled = useMemo(
    () => reconcilePreferencesWithEntities(rawPreferences, entities),
    [rawPreferences, entities]
  );
  const reconciledCommitted = useMemo(
    () => reconcilePreferencesWithEntities(committed, entities).preferences,
    [committed, entities]
  );
  const preferences = reconciled.preferences;
  const isEditing = draft !== null;
  const visibleSet = useMemo(() => new Set(preferences.visibleCards), [preferences.visibleCards]);
  const hiddenCards = reconciled.hiddenCards;
  const cardLabels = reconciled.entityLabels;
  const isDirty = useMemo(
    () => (draft ? !preferencesEqual(preferences, reconciledCommitted) : false),
    [draft, preferences, reconciledCommitted]
  );

  const isVisible = useCallback(
    (cardId: DashboardCardId) => visibleSet.has(cardId),
    [visibleSet]
  );

  const beginEdit = useCallback(() => {
    setSaveError(null);
    setPendingLegacyImport(false);
    setDraft((prev) => prev ?? clonePreferences(reconciledCommitted));
  }, [reconciledCommitted]);

  const cancelEdit = useCallback(() => {
    setDraft(null);
    setSaveError(null);
    setPendingLegacyImport(false);
    setLegacyImportAvailable(getLegacyDashboardPreferences(scope) !== null);
  }, [scope]);

  const saveEdit = useCallback((): SaveDashboardResult => {
    if (!draft) return { ok: true };
    setSaveError(null);
    const toSave = reconcilePreferencesWithEntities(draft, entities).preferences;
    const result = saveDashboardPreferences(scope, toSave, undefined, {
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
  }, [draft, entities, pendingLegacyImport, scope]);

  const saveEditAndSync = useCallback(async (): Promise<SaveDashboardResult> => {
    if (!draft) return { ok: true };
    if (savingRef.current) return { ok: false, error: 'Save already in progress.' };
    savingRef.current = true;
    const activeScopeKey = scopeKey;
    setSaveError(null);
    try {
      const toSave = reconcilePreferencesWithEntities(draft, entities).preferences;
      const prevCards = reconciledCommitted.visibleCards;
      const cardsChanged =
        toSave.visibleCards.length !== prevCards.length ||
        toSave.visibleCards.some((id, idx) => id !== prevCards[idx]);

      const localResult = saveDashboardPreferences(scope, toSave, undefined, {
        consumeLegacy: pendingLegacyImport,
      });
      if (!localResult.ok) {
        setSaveError(localResult.error);
        return { ok: false, error: localResult.error };
      }

      if (onCommitVisibleCards && (cardsChanged || pendingLegacyImport)) {
        const syncResult = await onCommitVisibleCards(toSave.visibleCards);
        if (scopeKeyRef.current !== activeScopeKey) {
          return { ok: false, error: 'Account or home changed during save.' };
        }
        if (!syncResult.ok) {
          saveDashboardPreferences(scope, committed);
          setSaveError(syncResult.error);
          return syncResult;
        }
      }

      setCommitted(localResult.preferences);
      setDraft(null);
      setPendingLegacyImport(false);
      setLegacyImportAvailable(false);
      return { ok: true };
    } finally {
      savingRef.current = false;
    }
  }, [committed, draft, entities, onCommitVisibleCards, pendingLegacyImport, reconciledCommitted.visibleCards, scope, scopeKey]);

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
    updateDraft((prev) => createResetPreferencesWithEntities(prev.heroImage));
    setSaveError(null);
  }, [updateDraft]);

  const updateLayout = useCallback(
    (breakpoint: DashboardBreakpoint, layout: DashboardLayout) => {
      updateDraft((prev) => {
        const current = prev.layouts[breakpoint];
        const provided = new Map(layout.map((item) => [item.i, item]));
        const allIds = orderedCardIds([
          ...current.map((item) => item.i),
          ...layout.map((item) => item.i),
        ]);
        const next = allIds.flatMap((cardId) => {
          const raw = provided.get(cardId);
          if (raw) {
            return [{ i: cardId, ...clampLayoutItem(raw, cardId, breakpoint) }];
          }
          const existing = current.find((item) => item.i === cardId);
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
        const current = prev.layouts[breakpoint];
        const visibleLayout = current.filter((item) => visible.has(item.i));
        const moved = moveCardInLayout(visibleLayout, cardId, direction, breakpoint);
        if (layoutsEqual(moved, visibleLayout)) return prev;
        const movedById = new Map(moved.map((item) => [item.i, item]));
        const allIds = orderedCardIds(current.map((item) => item.i));
        const next = allIds.flatMap((id) => {
          if (visible.has(id)) {
            const item = movedById.get(id);
            return item ? [item] : [];
          }
          const existing = current.find((item) => item.i === id);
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
        const current = prev.layouts[breakpoint];
        const visibleLayout = current.filter((item) => visible.has(item.i));
        const resized = resizeCardInLayout(visibleLayout, cardId, direction, breakpoint);
        if (layoutsEqual(resized, visibleLayout)) return prev;
        const resizedById = new Map(resized.map((item) => [item.i, item]));
        const allIds = orderedCardIds(current.map((item) => item.i));
        const next = allIds.flatMap((id) => {
          if (visible.has(id)) {
            const item = resizedById.get(id);
            return item ? [item] : [];
          }
          const existing = current.find((item) => item.i === id);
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

  const setClimateConfig = useCallback(
    (config: ClimateCardConfig) => {
      updateDraft((prev) => ({
        ...prev,
        climateConfig: normalizeClimateConfig(config),
      }));
    },
    [updateDraft]
  );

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
    cardLabels,
    layouts: preferences.layouts,
    heroImage: preferences.heroImage,
    isCustomHeroImage: preferences.heroImage !== DEFAULT_HERO_IMAGE,
    climateConfig: preferences.climateConfig ?? DEFAULT_CLIMATE_CONFIG,
    isVisible,
    beginEdit,
    cancelEdit,
    saveEdit,
    saveEditAndSync,
    hideCard,
    showCard,
    resetLayout,
    updateLayout,
    moveCard,
    resizeCard,
    setHeroImage,
    resetHeroImage,
    setClimateConfig,
  };
}

export type DashboardLayoutController = ReturnType<typeof useDashboardLayout>;
