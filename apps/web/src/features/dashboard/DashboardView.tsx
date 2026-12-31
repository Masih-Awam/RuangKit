import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutGrid,
  Pencil,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { DashboardCardLayoutControls } from './DashboardCardLayoutControls.tsx';
import { DashboardCustomizePanel } from './DashboardCustomizePanel.tsx';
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
  type DashboardBreakpoint,
  type DashboardCardId,
} from './dashboardLayoutModel.ts';

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  accountId,
  selectedRoomId,
  onSelectRoom,
  onOpenRoomManager,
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
  onOpenMqttConnect,
  onSyncCore,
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
  const [selectedCardId, setSelectedCardId] = useState<DashboardCardId | null>(null);
  const [breakpoint, setBreakpoint] = useState<DashboardBreakpoint>('lg');
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const scopeKey = `${accountId}\u0000${state.activeHomeId}`;
  const previousScopeKeyRef = useRef(scopeKey);

  useEffect(() => {
    if (previousScopeKeyRef.current === scopeKey) return;
    previousScopeKeyRef.current = scopeKey;
    if (wasCustomizeModeRef.current) onToggleCustomize();
  }, [scopeKey, onToggleCustomize]);

  useEffect(() => {
    const wasEditing = wasCustomizeModeRef.current;
    wasCustomizeModeRef.current = customizeMode;
    if (customizeMode && !wasEditing) {
      setSelectedCardId(null);
      layout.beginEdit();
    } else if (!customizeMode && wasEditing) {
      layout.cancelEdit();
    }
  }, [customizeMode, layout.beginEdit, layout.cancelEdit]);

  const handleSave = () => {
    const result = layout.saveEdit();
    if (result.ok) onToggleCustomize();
  };

  const handleCancel = () => {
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
            onUpdateWidget={onUpdateWidget}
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

  const showQuickStart =
    !editing && !onboardingDismissed && state.cores.length === 0 && state.devices.length === 0;

  return (
    <div className="space-y-4 sm:space-y-5 pb-24 md:pb-6 rk-animate-in">
      {showQuickStart && (
        <section
          aria-label="Getting started"
          className="rk-card p-4 sm:p-5 border border-[#559129]/20 dark:border-[#8CE63C]/20 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="space-y-1 min-w-0">
            <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
              Welcome to RuangKit
            </h2>
            <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
              1. Connect a Core or Cloud Broker · 2. Add or sync devices · 3. Customize your dashboard.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenMqttConnect}
              className="px-3.5 py-1.5 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold"
            >
              Connect Broker
            </button>
            <button
              type="button"
              onClick={() => onNavigate('hardware')}
              className="px-3.5 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold"
            >
              Hardware Hub
            </button>
            <button
              type="button"
              onClick={() => setOnboardingDismissed(true)}
              className="px-2.5 py-1.5 rounded-full text-[#6C796F] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white text-xs font-medium"
            >
              Dismiss
            </button>
          </div>
        </section>
      )}

      {editing ? (
        <DashboardCustomizePanel
          hiddenCards={layout.hiddenCards}
          onShowCard={layout.showCard}
          onResetLayout={layout.resetLayout}
          onSave={handleSave}
          onCancel={handleCancel}
          isDirty={layout.isDirty}
          saveError={layout.saveError}
          heroImage={layout.heroImage}
          isCustomHeroImage={layout.isCustomHeroImage}
          onSetHeroImage={layout.setHeroImage}
          onResetHeroImage={layout.resetHeroImage}
          legacyImportAvailable={layout.legacyImportAvailable}
          onImportLegacy={layout.importLegacyPreferences}
          onDismissLegacy={layout.dismissLegacyImport}
          layoutControls={
            <DashboardCardLayoutControls
              visibleCards={layout.visibleCards}
              selectedCardId={selectedCardId}
              onSelectCard={setSelectedCardId}
              breakpoint={breakpoint}
              layout={layout.layouts[breakpoint]}
              cardLabels={layout.cardLabels}
              onMoveCard={layout.moveCard}
              onResizeCard={layout.resizeCard}
            />
          }
        />
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onOpenAddWidget}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-xs font-semibold transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Pin Control
          </button>
          {layout.visibleCards.length > 0 && (
            <button
              type="button"
              onClick={onToggleCustomize}
              aria-pressed={false}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white text-xs font-semibold rk-pill-shadow transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
              Edit Dashboard
            </button>
          )}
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
          onBreakpointChange={setBreakpoint}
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
                : 'All cards are hidden. Add a card from the edit panel or reset the layout to restore the defaults.'}
            </p>
          </div>
          {editing ? (
            <p className="text-xs font-medium text-[#142217] dark:text-[#EEF4EF]">
              Choose a card under “Add Card” above, or press Reset Layout.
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

      {/* Room Filter Bar + Quick Devices & Scenes */}
      <section aria-label="Room controls" className="space-y-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 max-w-full">
            <button
              type="button"
              onClick={() => onSelectRoom('all')}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                selectedRoomId === 'all'
                  ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                  : 'bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] rk-pill-shadow'
              }`}
            >
              All Rooms
            </button>
            {state.rooms.map((room) => (
              <button
                key={room.id}
                type="button"
                onClick={() => onSelectRoom(room.id)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  selectedRoomId === room.id
                    ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                    : 'bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] rk-pill-shadow'
                }`}
              >
                {room.name}
              </button>
            ))}
            <button
              type="button"
              onClick={onOpenRoomManager}
              aria-label="Manage rooms"
              title="Rooms & Groups"
              className="w-8 h-8 rounded-full bg-white dark:bg-[#161E1A] rk-pill-shadow flex items-center justify-center text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (!editing) onNavigate('devices');
              }}
              disabled={editing}
              className="text-xs font-semibold text-[#559129] dark:text-[#8CE63C] hover:underline px-2 disabled:opacity-40 disabled:cursor-default disabled:no-underline"
            >
              All Devices ({state.devices.length})
            </button>
          </div>
        </div>

        {/* Live Devices Strip */}
        {quickDevices.length === 0 ? (
          m.visibleDevices.length === 0 && (
          <div className="rk-card p-5 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#6C796F] dark:text-[#98A69B]">
              {state.cloudMqtt?.status === 'connected' || state.coreStatus.status === 'connected'
                ? 'Waiting for RuangKitCore device telemetry...'
                : 'Connect Cloud Broker or Core node to stream live smart home devices.'}
            </span>
            {state.cloudMqtt?.status === 'connected' || state.coreStatus.status === 'connected' ? (
              state.activeCoreId && (
                <button
                  type="button"
                  onClick={() => {
                    if (!editing) onSyncCore(state.activeCoreId);
                  }}
                  disabled={editing}
                  className="px-4 py-2 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold disabled:opacity-50 disabled:cursor-default"
                >
                  Sync Core
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (!editing) onOpenMqttConnect();
                }}
                disabled={editing}
                className="px-4 py-2 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold disabled:opacity-50 disabled:cursor-default"
              >
                Cloud Broker
              </button>
            )}
          </div>
          )
        ) : (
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
        )}
      </section>
    </div>
  );
};
