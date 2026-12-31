import {
  buildEntityLabels,
  buildKnownDynamicIds,
  cloneLayouts,
  createDefaultLayouts,
  createDynamicLayoutItem,
  DASHBOARD_BREAKPOINT_KEYS,
  DASHBOARD_CARDS,
  DEFAULT_VISIBLE_CARDS,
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

  // Filter out deleted/missing dynamic entities without crashing or altering built-in geometry.
  let visibleCards = preferences.visibleCards.filter(isKnown);
  const layouts: DashboardLayouts = {
    lg: preferences.layouts.lg.filter((item) => isKnown(item.i)),
    md: preferences.layouts.md.filter((item) => isKnown(item.i)),
    sm: preferences.layouts.sm.filter((item) => isKnown(item.i)),
  };

  // Track which dynamic IDs were already known to the saved layout (e.g. explicitly hidden widgets).
  const trackedIds = new Set<DashboardCardId>();
  for (const breakpoint of DASHBOARD_BREAKPOINT_KEYS) {
    for (const item of layouts[breakpoint]) trackedIds.add(item.i);
  }
  for (const id of visibleCards) trackedIds.add(id);

  const visibleSet = new Set<DashboardCardId>(visibleCards);
  let mutated =
    visibleCards.length !== preferences.visibleCards.length ||
    DASHBOARD_BREAKPOINT_KEYS.some(
      (bp) => layouts[bp].length !== preferences.layouts[bp].length
    );

  // Auto-add existing custom widgets not yet tracked in the layout (e.g. legacy 9-ID migration or new widget).
  for (const widget of entities.widgets) {
    const cardId = makeWidgetCardId(widget.id);
    if (!trackedIds.has(cardId)) {
      trackedIds.add(cardId);
      visibleSet.add(cardId);
      visibleCards = [...visibleCards, cardId];
      for (const breakpoint of DASHBOARD_BREAKPOINT_KEYS) {
        const added = createDynamicLayoutItem(cardId, breakpoint, layouts[breakpoint]);
        layouts[breakpoint] = [...layouts[breakpoint], added];
      }
      mutated = true;
    }
  }

  const nextPreferences: DashboardPreferences = mutated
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
  entities?: DashboardEntities
): DashboardPreferences {
  const layouts = cloneLayouts(createDefaultLayouts());
  let visibleCards: DashboardCardId[] = [...DEFAULT_VISIBLE_CARDS];
  if (entities && entities.widgets.length > 0) {
    for (const widget of entities.widgets) {
      const cardId = makeWidgetCardId(widget.id);
      visibleCards = [...visibleCards, cardId];
      for (const breakpoint of DASHBOARD_BREAKPOINT_KEYS) {
        layouts[breakpoint] = [
          ...layouts[breakpoint],
          createDynamicLayoutItem(cardId, breakpoint, layouts[breakpoint]),
        ];
      }
    }
  }
  return {
    version: 2,
    visibleCards,
    layouts: settleLayoutsForVisibility(layouts, visibleCards),
    heroImage,
  };
}
