import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, Pencil } from 'lucide-react';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { DashboardCatalogModal } from './DashboardCatalogModal.tsx';
import { DashboardCardSettingsModal } from './DashboardCardSettingsModal.tsx';
import { DashboardEditToolbar } from './DashboardEditToolbar.tsx';
import {
  DashboardDeviceCard,
  DashboardSceneCard,
  DashboardWidgetCard,
} from './DashboardDynamicCards.tsx';
import { DashboardGrid } from './DashboardGrid.tsx';
import { renderDashboardCard } from './DashboardCards.tsx';
import { getDeviceIcon, getDeviceSummary } from './helpers.ts';
import { buildDashboardModel } from './model.ts';
import type { DashboardViewProps } from './types.ts';
import { useDashboardLayout } from './useDashboardLayout.ts';
import {
  parseDynamicCardId,
  type DashboardCardId,
} from './dashboardLayoutModel.ts';

function isConfigurableCard(cardId: DashboardCardId): boolean {
  if (cardId === 'hero') return true;
  return parseDynamicCardId(cardId)?.kind === 'widget';
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  accountId,
  selectedRoomId,
  customizeMode,
  onToggleCustomize,
  onOpenAddWidget,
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
  const entities = useMemo(
    () => ({
      widgets: state.widgets,
      scenes: state.scenes,
      devices: state.devices,
    }),
    [state.devices, state.scenes, state.widgets]
  );
  const layout = useDashboardLayout({ accountId, homeId: state.activeHomeId, entities });
  const editing = customizeMode && layout.isEditing;
  const visiblePinnedDeviceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const cardId of layout.visibleCards) {
      const parsed = parseDynamicCardId(cardId);
      if (parsed?.kind === 'device') ids.add(parsed.entityId);
    }
    return ids;
  }, [layout.visibleCards]);
  const gridCards = useMemo(() => {
    if (editing || selectedRoomId === 'all') return layout.visibleCards;
    return layout.visibleCards.filter((cardId) => {
      const parsed = parseDynamicCardId(cardId);
      if (parsed?.kind !== 'widget') return true;
      const widget = state.widgets.find((item) => item.id === parsed.entityId);
      return Boolean(widget && (widget.roomId === 'all' || widget.roomId === selectedRoomId));
    });
  }, [editing, layout.visibleCards, selectedRoomId, state.widgets]);
  const quickDevices = m.visibleDevices
    .filter((device) => !visiblePinnedDeviceIds.has(device.id))
    .slice(0, 4);
  const wasCustomizeModeRef = useRef(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [settingsCardId, setSettingsCardId] = useState<DashboardCardId | null>(null);
  const scopeKey = `${accountId}\u0000${state.activeHomeId}`;
  const previousScopeKeyRef = useRef(scopeKey);

  useEffect(() => {
    if (previousScopeKeyRef.current === scopeKey) return;
    previousScopeKeyRef.current = scopeKey;
    setCatalogOpen(false);
    setSettingsCardId(null);
    if (wasCustomizeModeRef.current) onToggleCustomize();
  }, [scopeKey, onToggleCustomize]);

  useEffect(() => {
    const wasEditing = wasCustomizeModeRef.current;
    wasCustomizeModeRef.current = customizeMode;
    if (customizeMode && !wasEditing) {
      setCatalogOpen(false);
      setSettingsCardId(null);
      layout.beginEdit();
    } else if (!customizeMode && wasEditing) {
      setCatalogOpen(false);
      setSettingsCardId(null);
      layout.cancelEdit();
    }
  }, [customizeMode, layout.beginEdit, layout.cancelEdit]);

  const handleSave = () => {
    const result = layout.saveEdit();
    if (result.ok) {
      setCatalogOpen(false);
      setSettingsCardId(null);
      onToggleCustomize();
    }
  };

  const handleCancel = () => {
    setCatalogOpen(false);
    setSettingsCardId(null);
    layout.cancelEdit();
    onToggleCustomize();
  };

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
          <DashboardSceneCard
            scene={scene}
            interactive={!editing}
            onRunScene={onRunScene}
          />
        );
      }
      const device = state.devices.find((item) => item.id === parsed.entityId);
      if (!device) return null;
      return (
        <DashboardDeviceCard
          device={device}
          interactive={!editing}
          onToggleDevice={onToggleDevice}
        />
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
      <DashboardEditToolbar
        editing={editing}
        visibleCount={layout.visibleCards.length}
        hiddenCount={layout.hiddenCards.length}
        isDirty={layout.isDirty}
        saveError={layout.saveError}
        legacyImportAvailable={layout.legacyImportAvailable}
        onImportLegacy={layout.importLegacyPreferences}
        onDismissLegacy={layout.dismissLegacyImport}
        onStartEdit={onToggleCustomize}
        onOpenAddWidget={onOpenAddWidget}
        onOpenCatalog={() => setCatalogOpen(true)}
        onSave={handleSave}
        onCancel={handleCancel}
        onResetLayout={layout.resetLayout}
      />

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
              {layout.visibleCards.length > 0 ? 'No cards in this room' : 'Your dashboard is empty'}
            </h2>
            <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
              {layout.visibleCards.length > 0
                ? 'No dashboard cards are visible for this room. Switch to All Rooms or edit the dashboard.'
                : 'All cards are hidden. Add a card from the toolbar or reset the layout to restore the defaults.'}
            </p>
          </div>
          {editing ? (
            <p className="text-xs font-medium text-[#142217] dark:text-[#EEF4EF]">
              Use Add Card in the toolbar, or Reset Layout from Layout actions.
            </p>
          ) : (
            <button
              type="button"
              onClick={onToggleCustomize}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-xs font-semibold"
            >
              <Pencil className="w-3.5 h-3.5" />
              Edit Dashboard
            </button>
          )}
        </div>
      )}

      {quickDevices.length > 0 && (
        <section aria-label="Quick devices" className="pt-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {quickDevices.map((device) => {
              const Icon = getDeviceIcon(device);
              const isControllable =
                device.category === 'switches' ||
                device.category === 'lighting' ||
                Boolean(device.commandTopic) ||
                Boolean(device.tuyaDeviceId);
              return (
                <div key={device.id} className="rk-card rk-card-hover p-4 flex flex-col justify-between gap-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center ${
                        device.isOn
                          ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                          : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#6C796F] dark:text-[#98A69B]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    {isControllable ? (
                      <ToggleSwitch
                        checked={device.isOn}
                        disabled={editing}
                        onChange={() => {
                          if (!editing) onToggleDevice(device.id, 'Dashboard');
                        }}
                        ariaLabel={`Toggle ${device.name}`}
                        size="sm"
                      />
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] text-[10px] font-semibold">
                        Live
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                      {device.name}
                    </div>
                    <div className="text-xs text-[#6C796F] dark:text-[#98A69B] tabular-nums truncate mt-0.5">
                      {getDeviceSummary(device)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <DashboardCatalogModal
        open={catalogOpen}
        hiddenCards={layout.hiddenCards}
        onShowCard={layout.showCard}
        onClose={() => setCatalogOpen(false)}
      />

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
