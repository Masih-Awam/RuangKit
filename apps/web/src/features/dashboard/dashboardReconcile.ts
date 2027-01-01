import {
  buildEntityLabels,
  buildKnownDynamicIds,
  createDefaultLayouts,
  DASHBOARD_BREAKPOINT_KEYS,
  DASHBOARD_CARDS,
  getCardMeta,
  isBuiltinCardId,
  makeDeviceCardId,
  makeSceneCardId,
  makeWidgetCardId,
  settleLayoutsForVisibility,
  type DashboardCardId,
  type DashboardCardLabels,
  type DashboardCardMeta,
  type DashboardEntities,
  type DashboardLayouts,
  type DashboardPreferences,
} from './dashboardLayoutModel.ts';

export interface ReconciledDashboardState {
  preferences: DashboardPreferences;
  entityLabels: DashboardCardLabels;
  hiddenCards: DashboardCardMeta[];
  allSelectableIds: DashboardCardId[];
}

export function reconcilePreferencesWithEntities(
  preferences: DashboardPreferences,
  entities?: DashboardEntities
): ReconciledDashboardState {
  if (!entities) {
    const visibleSet = new Set(preferences.visibleCards);
    return {
      preferences,
      entityLabels: {},
      hiddenCards: DASHBOARD_CARDS.filter((card) => !visibleSet.has(card.id)),
      allSelectableIds: DASHBOARD_CARDS.map((card) => card.id),
    };
  }

  const entityLabels = buildEntityLabels(entities);
  const knownDynamicIds = buildKnownDynamicIds(entities);
  const isKnown = (id: DashboardCardId) => isBuiltinCardId(id) || knownDynamicIds.has(id);

  // Remove deleted/missing dynamic entities without auto-adding any cards.
  const visibleCards = preferences.visibleCards.filter(isKnown);
  const layouts: DashboardLayouts = {
    lg: preferences.layouts.lg.filter((item) => isKnown(item.i)),
    md: preferences.layouts.md.filter((item) => isKnown(item.i)),
    sm: preferences.layouts.sm.filter((item) => isKnown(item.i)),
  };
  const removedEntity =
    visibleCards.length !== preferences.visibleCards.length ||
    DASHBOARD_BREAKPOINT_KEYS.some(
      (bp) => layouts[bp].length !== preferences.layouts[bp].length
    );
  const missingVisibleLayout = visibleCards.some((cardId) =>
    DASHBOARD_BREAKPOINT_KEYS.some(
      (bp) => !layouts[bp].some((item) => item.i === cardId)
    )
  );

  // Existing saved layouts remain intact; hidden/removed cards stay absent.
  const nextPreferences: DashboardPreferences =
    removedEntity || missingVisibleLayout
      ? {
          ...preferences,
          visibleCards,
          layouts: settleLayoutsForVisibility(layouts, visibleCards),
        }
      : preferences;

  const finalVisibleSet = new Set(nextPreferences.visibleCards);
  const widgetIds = entities.widgets.map((widget) => makeWidgetCardId(widget.id));
  const sceneIds = entities.scenes.map((scene) => makeSceneCardId(scene.id));
  const deviceIds = entities.devices.map((device) => makeDeviceCardId(device.id));
  const allSelectableIds: DashboardCardId[] = [
    ...DASHBOARD_CARDS.map((card) => card.id),
    ...widgetIds,
    ...sceneIds,
    ...deviceIds,
  ];
  const hiddenCards: DashboardCardMeta[] = allSelectableIds
    .filter((id) => !finalVisibleSet.has(id))
    .map((id) => getCardMeta(id, entityLabels));

  return {
    preferences: nextPreferences,
    entityLabels,
    hiddenCards,
    allSelectableIds,
  };
}

export function createResetPreferencesWithEntities(
  heroImage: string,
  _entities?: DashboardEntities
): DashboardPreferences {
  return {
    version: 2,
    visibleCards: [],
    layouts: createDefaultLayouts(),
    heroImage,
  };
}
