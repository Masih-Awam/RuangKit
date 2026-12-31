import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, Plus } from 'lucide-react';
import { DashboardCardSettingsModal } from './DashboardCardSettingsModal.tsx';
import {
  DashboardDeviceCard,
  DashboardSceneCard,
  DashboardWidgetCard,
} from './DashboardDynamicCards.tsx';
import { DashboardGrid } from './DashboardGrid.tsx';
import { renderDashboardCard } from './DashboardCards.tsx';
import { buildDashboardModel } from './model.ts';
import type { DashboardViewProps } from './types.ts';
import { parseDynamicCardId, type DashboardCardId } from './dashboardLayoutModel.ts';

function isConfigurableCard(cardId: DashboardCardId): boolean {
  if (cardId === 'hero') return true;
  return parseDynamicCardId(cardId)?.kind === 'widget';
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  selectedRoomId,
  customizeMode,
  layout,
  onOpenAddCard,
  onUpdateWidget,
  onRemoveWidget,
  onToggleDevice,
  onAdjustThermostat,
  onToggleThermostat,
  onUpdateVirtualPin,
  onRunScene,
  onNavigate,
}) => {
  const m = buildDashboardModel(state, selectedRoomId);
  const editing = customizeMode && layout.isEditing;
  const gridCards = useMemo(() => {
    if (editing || selectedRoomId === 'all') return layout.visibleCards;
    return layout.visibleCards.filter((cardId) => {
      const parsed = parseDynamicCardId(cardId);
      if (parsed?.kind !== 'widget') return true;
      const widget = state.widgets.find((item) => item.id === parsed.entityId);
      return Boolean(widget && (widget.roomId === 'all' || widget.roomId === selectedRoomId));
    });
  }, [editing, layout.visibleCards, selectedRoomId, state.widgets]);
  const wasCustomizeModeRef = useRef(false);
  const [settingsCardId, setSettingsCardId] = useState<DashboardCardId | null>(null);
  const scopeKey = `${layout.scope.accountId}\u0000${layout.scope.homeId}`;
  const previousScopeKeyRef = useRef(scopeKey);

  useEffect(() => {
    if (previousScopeKeyRef.current === scopeKey) return;
    previousScopeKeyRef.current = scopeKey;
    setSettingsCardId(null);
    wasCustomizeModeRef.current = customizeMode;
  }, [customizeMode, scopeKey]);

  useEffect(() => {
    const wasEditing = wasCustomizeModeRef.current;
    wasCustomizeModeRef.current = customizeMode;
    if (customizeMode && !wasEditing) {
      setSettingsCardId(null);
      layout.beginEdit();
    } else if (!customizeMode && wasEditing) {
      setSettingsCardId(null);
      layout.cancelEdit();
    }
  }, [customizeMode, layout.beginEdit, layout.cancelEdit]);

  const renderCard = (cardId: DashboardCardId) => {
    const parsed = parseDynamicCardId(cardId);
    if (parsed) {
      if (parsed.kind === 'widget') {
        const widget = state.widgets.find((item) => item.id === parsed.entityId);
        if (!widget) return null;
        return (
          <DashboardWidgetCard
            widget={widget}
            state={state}
            interactive={!editing}
            onUpdateVirtualPin={onUpdateVirtualPin}
            onEditWidget={() => setSettingsCardId(cardId)}
            onRemoveWidget={onRemoveWidget}
          />
        );
      }
      if (parsed.kind === 'scene') {
        const scene = state.scenes.find((item) => item.id === parsed.entityId);
        if (!scene) return null;
        return (
          <DashboardSceneCard scene={scene} interactive={!editing} onRunScene={onRunScene} />
        );
      }
      const device = state.devices.find((item) => item.id === parsed.entityId);
      if (!device) return null;
      return (
        <DashboardDeviceCard device={device} interactive={!editing} onToggleDevice={onToggleDevice} />
      );
    }
    return renderDashboardCard(cardId, {
      state,
      model: m,
      interactive: !editing,
      onToggleThermostat,
      onAdjustThermostat,
      onNavigate,
      heroImage: layout.heroImage,
    });
  };

  return (
    <div className="space-y-3 sm:space-y-4 pb-24 md:pb-6 rk-animate-in">
      {layout.saveError && (
        <p
          role="alert"
          className="rounded-2xl bg-[#FDE8E4] dark:bg-[#3B1B16] px-3.5 py-2.5 text-xs font-medium text-[#C94127] dark:text-[#FCA5A5]"
        >
          {layout.saveError}
        </p>
      )}

      {editing && layout.legacyImportAvailable && (
        <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] font-medium text-[#8E5400] dark:text-[#FCD34D]">
            Legacy card layout found. Import card visibility for this account? Any legacy hero
            photo is left untouched.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={layout.dismissLegacyImport}
              className="px-2.5 py-1 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#A8B8AC] text-[11px] font-semibold rk-pill-shadow"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={layout.importLegacyPreferences}
              className="px-2.5 py-1 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-[11px] font-semibold"
            >
              Import legacy settings
            </button>
          </div>
        </div>
      )}

      {gridCards.length > 0 ? (
        <DashboardGrid
          visibleCards={gridCards}
          layouts={layout.layouts}
          editing={editing}
          cardLabels={layout.cardLabels}
          renderCard={renderCard}
          onLayoutChange={layout.updateLayout}
          onHideCard={layout.hideCard}
          onOpenCardSettings={setSettingsCardId}
          isCardConfigurable={isConfigurableCard}
          onMoveCard={layout.moveCard}
          onResizeCard={layout.resizeCard}
        />
      ) : (
        <div className="rk-card p-6 sm:p-8 text-center space-y-3">
          <div className="w-11 h-11 mx-auto rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#559129] dark:text-[#8CE63C] flex items-center justify-center">
            <LayoutGrid className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
              {layout.visibleCards.length > 0 ? 'No cards in this room' : 'No cards yet'}
            </h2>
            <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
              {layout.visibleCards.length > 0
                ? 'No cards match this room.'
                : 'Add a card to start building your dashboard.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenAddCard}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Card
          </button>
        </div>
      )}

      <DashboardCardSettingsModal
        cardId={settingsCardId}
        state={state}
        heroImage={layout.heroImage}
        isCustomHeroImage={layout.isCustomHeroImage}
        onSetHeroImage={layout.setHeroImage}
        onResetHeroImage={layout.resetHeroImage}
        onUpdateWidget={onUpdateWidget}
        onClose={() => setSettingsCardId(null)}
      />
    </div>
  );
};
