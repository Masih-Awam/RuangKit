import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid } from 'lucide-react';
import { LazyChunkError, ModalSkeleton } from '../../shared/ui/Skeleton.tsx';
import { ErrorBoundary } from '../../app/ErrorBoundary.tsx';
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

const DashboardCardSettingsModal = lazy(() =>
  import('./DashboardCardSettingsModal.tsx').then((module) => ({
    default: module.DashboardCardSettingsModal,
  }))
);

function isConfigurableCard(cardId: DashboardCardId): boolean {
  if (cardId === 'hero') return true;
  return parseDynamicCardId(cardId)?.kind === 'widget';
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  selectedRoomId,
  customizeMode,
  layout,
  token = null,
  onConfigureClimate,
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
  const pendingHeroSettingsRef = useRef(false);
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
      setSettingsCardId(pendingHeroSettingsRef.current ? 'hero' : null);
      pendingHeroSettingsRef.current = false;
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
      token,
      model: m,
      interactive: !editing,
      onToggleThermostat,
      onAdjustThermostat,
      onNavigate,
      heroImage: layout.heroImage,
      climateConfig: layout.climateConfig,
      onConfigureClimate: () => {
        if (!editing && onConfigureClimate) {
          pendingHeroSettingsRef.current = true;
          onConfigureClimate();
        } else {
          setSettingsCardId('hero');
        }
      },
    });
  };

  const activeCore = state.cores.find((c) => c.id === state.activeCoreId) ?? state.cores[0];
  const activeCoreUnavailable =
    Boolean(activeCore) && (activeCore.status === 'disconnected' || activeCore.status === 'error');

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 pb-24 sm:gap-4 md:pb-6 rk-animate-in">
      {activeCoreUnavailable && activeCore && (
        <div
          role="status"
          data-testid="dashboard-core-offline-banner"
          className="rounded-2xl border border-error-border bg-error-bg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-error"
        >
          <span>
            <strong>{activeCore.name}</strong> is {activeCore.status === 'error' ? 'unavailable' : 'offline'} — showing cached device state.
          </span>
          <button
            type="button"
            onClick={() => onNavigate('hardware')}
            className="px-3 py-1 rounded-full bg-surface text-ink font-semibold text-[11px] hover:bg-surface-subtle shrink-0"
          >
            Core settings
          </button>
        </div>
      )}
      {layout.saveError && (
        <p
          role="alert"
          className="rounded-2xl bg-error-bg px-3.5 py-2.5 text-xs font-medium text-error"
        >
          {layout.saveError}
        </p>
      )}

      {editing && layout.legacyImportAvailable && (
        <div className="rounded-2xl bg-warning-bg border border-warning-border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] font-medium text-warning">
            Legacy card layout found. Import card visibility for this account? Any legacy hero
            photo is left untouched.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={layout.dismissLegacyImport}
              className="px-2.5 py-1 rounded-full bg-surface text-ink-muted text-[11px] font-semibold rk-pill-shadow"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={layout.importLegacyPreferences}
              className="px-2.5 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold"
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
        <div
          data-testid="dashboard-empty-state"
          className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 py-10 text-center"
        >
          <div
            aria-hidden="true"
            className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-subtle text-ink-muted"
          >
            <LayoutGrid className="h-5 w-5" />
          </div>
          <h2 className="text-sm font-semibold text-ink">
            {layout.visibleCards.length > 0 ? 'No cards in this room' : 'No cards yet'}
          </h2>
          <p className="max-w-xs text-xs text-ink-muted">
            {layout.visibleCards.length > 0
              ? 'No cards match this room.'
              : 'Use Add Card to build your dashboard.'}
          </p>
        </div>
      )}

      {settingsCardId && (
        <ErrorBoundary
          fallback={
            <LazyChunkError
              label="Card settings failed to load"
              onClose={() => setSettingsCardId(null)}
            />
          }
        >
          <Suspense
            fallback={
              <ModalSkeleton
                label="Loading card settings"
                onClose={() => setSettingsCardId(null)}
              />
            }
          >
            <DashboardCardSettingsModal
              cardId={settingsCardId}
              state={state}
              token={token}
              heroImage={layout.heroImage}
              isCustomHeroImage={layout.isCustomHeroImage}
              climateConfig={layout.climateConfig}
              onSetHeroImage={layout.setHeroImage}
              onResetHeroImage={layout.resetHeroImage}
              onSetClimateConfig={layout.setClimateConfig}
              onUpdateWidget={onUpdateWidget}
              onOpenDevices={() => {
                setSettingsCardId(null);
                onNavigate('devices');
              }}
              onClose={() => setSettingsCardId(null)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
};
