import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { NavTab } from '../shared/navigation.ts';
import { useRuangKitStore } from './useRuangKitStore.ts';
import { selectActiveCore, selectUnreadNotificationCount } from '../shared/session/selectors.ts';
import { SidebarRail } from './SidebarRail.tsx';
import { TopBar } from './TopBar.tsx';
import { ToastContainer } from '../shared/ui/ToastContainer.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import {
  AuthBootSkeleton,
  LazyChunkError,
  ModalSkeleton,
  RouteSkeleton,
  type SkeletonVariant,
} from '../shared/ui/Skeleton.tsx';
import { useDashboardLayout } from '../features/dashboard/useDashboardLayout.ts';
import { deriveHistorySelectionFromVisibleCards } from '../features/dashboard/dashboardHistorySelection.ts';
import { createTraceparent, type HistorySelectionResponse } from '@ruangkit/contracts';
import { makeWidgetCardId, type DashboardCardId } from '../features/dashboard/dashboardLayoutModel.ts';
import type { DashboardWidget } from '@ruangkit/contracts';
const AuthView = lazy(() => import('../features/auth/AuthView.tsx').then((m) => ({ default: m.AuthView })));
const DashboardView = lazy(() => import('../features/dashboard/DashboardView.tsx').then((m) => ({ default: m.DashboardView })));
const DevicesView = lazy(() => import('../features/devices/DevicesView.tsx').then((m) => ({ default: m.DevicesView })));
const AutomationsView = lazy(() => import('../features/automations/AutomationsView.tsx').then((m) => ({ default: m.AutomationsView })));
const HardwareHubView = lazy(() => import('../features/hardware/HardwareHubView.tsx').then((m) => ({ default: m.HardwareHubView })));
const EnergyView = lazy(() => import('../features/energy/EnergyView.tsx').then((m) => ({ default: m.EnergyView })));
const ActivityView = lazy(() => import('../features/activity/ActivityView.tsx').then((m) => ({ default: m.ActivityView })));
const ProfileSettingsView = lazy(() => import('../features/profile/ProfileSettingsView.tsx').then((m) => ({ default: m.ProfileSettingsView })));
const ObservabilityView = lazy(() => import('../features/observability/ObservabilityView.tsx').then((m) => ({ default: m.ObservabilityView })));
const ProvisionModal = lazy(() => import('../features/devices/ProvisionModal.tsx').then((m) => ({ default: m.ProvisionModal })));
const WidgetBuilderModal = lazy(() => import('../features/presentation/WidgetBuilderModal.tsx').then((m) => ({ default: m.WidgetBuilderModal })));
const RoomManagerModal = lazy(() => import('../features/presentation/RoomManagerModal.tsx').then((m) => ({ default: m.RoomManagerModal })));
const MqttConnectModal = lazy(() => import('../features/hardware/MqttConnectModal.tsx').then((m) => ({ default: m.MqttConnectModal })));
const CoreConnectModal = lazy(() => import('../features/hardware/CoreConnectModal.tsx').then((m) => ({ default: m.CoreConnectModal })));
const NotificationsDrawer = lazy(() => import('../features/overlays/QuickOverlays.tsx').then((m) => ({ default: m.NotificationsDrawer })));
const QuickSearchModal = lazy(() => import('../features/overlays/QuickOverlays.tsx').then((m) => ({ default: m.QuickSearchModal })));

interface LazyModalProps {
  loadingLabel: string;
  errorLabel: string;
  onClose: () => void;
  children: ReactNode;
}

function LazyModal({ loadingLabel, errorLabel, onClose, children }: LazyModalProps) {
  return (
    <ErrorBoundary fallback={<LazyChunkError label={errorLabel} onClose={onClose} />}>
      <Suspense fallback={<ModalSkeleton label={loadingLabel} onClose={onClose} />}>
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}

const THEME_STORAGE_KEY = 'ruangkit_theme';

function routeSkeletonVariant(tab: NavTab): SkeletonVariant {
  switch (tab) {
    case 'dashboard':
      return 'dashboard';
    case 'devices':
      return 'cards';
    case 'energy':
      return 'chart';
    case 'profile':
      return 'form';
    default:
      return 'list';
  }
}

export default function App() {
  const {
    token,
    user,
    state,
    workspaces,
    activeWorkspaceId,
    pendingInvitations,
    devicePairing,
    wsStatus,
    sessionLoading = false,
    authLoading,
    authProblem,
    commandResult,
    toasts,
    dismissToast,
    notifyFormError,
    authActions,
    workspaceActions,
    actions,
  } = useRuangKitStore();
  const [dismissedFeedbackTrace, setDismissedFeedbackTrace] = useState<string | null>(null);
  const historyRevisionRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!token) {
      historyRevisionRef.current = undefined;
      return;
    }
    const controller = new AbortController();
    void fetch('/api/v1/history/selection', {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as HistorySelectionResponse;
        historyRevisionRef.current = data.revision;
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [token]);

  const commitHistorySelection = useCallback(
    async (visibleCards: readonly DashboardCardId[]) => {
      if (!token || !state) return { ok: true as const };
      const sources = deriveHistorySelectionFromVisibleCards(visibleCards, state);
      try {
        const res = await fetch('/api/v1/history/selection', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            traceparent: createTraceparent(),
          },
          body: JSON.stringify({
            sources,
            ...(historyRevisionRef.current !== undefined ? { expectedRevision: historyRevisionRef.current } : {}),
          }),
        });
        if (!res.ok) {
          if (res.status === 409) {
            const latestRes = await fetch('/api/v1/history/selection', {
              headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
            }).catch(() => null);
            if (latestRes?.ok) {
              const latestData = (await latestRes.json()) as HistorySelectionResponse;
              historyRevisionRef.current = latestData.revision;
            }
          }
          const problem = (await res.json().catch(() => null)) as { detail?: string; title?: string } | null;
          return {
            ok: false as const,
            error: problem?.detail || problem?.title || `Failed to sync history selection (HTTP ${res.status}). Retry Save.`,
          };
        }
        const data = (await res.json()) as HistorySelectionResponse;
        historyRevisionRef.current = data.revision;
        return { ok: true as const };
      } catch (err) {
        return {
          ok: false as const,
          error: err instanceof Error ? err.message : 'Failed to sync history selection. Retry Save.',
        };
      }
    },
    [token, state]
  );

  const dashboardEntities = useMemo(
    () => ({
      widgets: state?.widgets ?? [],
      scenes: state?.scenes ?? [],
      devices: state?.devices ?? [],
    }),
    [state?.widgets, state?.scenes, state?.devices]
  );
  const dashboardLayout = useDashboardLayout({
    accountId: user?.id ?? '',
    homeId: state?.activeHomeId ?? '',
    entities: dashboardEntities,
    onCommitVisibleCards: token ? commitHistorySelection : undefined,
  });
  const pendingWidgetBaselineRef = useRef<Set<string> | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    let saved: string | null = null;
    try { saved = window.localStorage.getItem(THEME_STORAGE_KEY); } catch { /* storage may be disabled */ }
    return saved === 'dark' ? 'dark' : 'light';
  });

  useEffect(() => {
    const dark = theme === 'dark';
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    const links = document.querySelectorAll<HTMLLinkElement>('link[rel="icon"][data-mawam-favicon]');
    for (const link of links) {
      link.media = link.dataset.mawamFavicon === (dark ? 'dark' : 'light') ? 'all' : 'not all';
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage error
    }
  }, [theme]);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [settingsSection, setSettingsSection] = useState<'account' | 'workspace' | 'connections' | 'observability'>('account');
  const settingsTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [inspectTraceId, setInspectTraceId] = useState<string | null>(null);
  const [selectedRoomId, setSelectedRoomId] = useState<string | 'all'>('all');
  const [customizeMode, setCustomizeMode] = useState(false);

  const [provisionOpen, setProvisionOpen] = useState(false);
  const [widgetBuilderOpen, setWidgetBuilderOpen] = useState(false);
  const [roomManagerOpen, setRoomManagerOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mqttModalOpen, setMqttModalOpen] = useState(false);
  const [coreModalOpen, setCoreModalOpen] = useState(false);
  const [coreModalMode, setCoreModalMode] = useState<'add' | 'edit'>('edit');
  const [editingCoreId, setEditingCoreId] = useState<string | undefined>(undefined);

  const scopeKey = `${user?.id ?? ''}\u0000${state?.activeHomeId ?? ''}`;
  const previousScopeKeyRef = useRef(scopeKey);
  useEffect(() => {
    if (previousScopeKeyRef.current === scopeKey) return;
    previousScopeKeyRef.current = scopeKey;
    setCustomizeMode(false);
    setWidgetBuilderOpen(false);
  }, [scopeKey]);

  useEffect(() => {
    const baseline = pendingWidgetBaselineRef.current;
    if (!baseline || !state) return;
    const created = state.widgets.find((widget) => !baseline.has(widget.id));
    if (!created) return;
    pendingWidgetBaselineRef.current = null;
    dashboardLayout.beginEdit();
    dashboardLayout.showCard(makeWidgetCardId(created.id));
    setCustomizeMode(true);
  }, [state?.widgets, dashboardLayout.beginEdit, dashboardLayout.showCard]);

  useEffect(() => {
    if (
      pendingWidgetBaselineRef.current &&
      commandResult?.action === 'widget:add' &&
      !commandResult.ok
    ) {
      pendingWidgetBaselineRef.current = null;
    }
  }, [commandResult]);

  const closeProvision = useCallback(() => setProvisionOpen(false), []);
  const closeWidgetBuilder = useCallback(() => setWidgetBuilderOpen(false), []);
  const closeRoomManager = useCallback(() => setRoomManagerOpen(false), []);
  const closeNotifications = useCallback(() => setNotificationsOpen(false), []);
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const closeMqttModal = useCallback(() => setMqttModalOpen(false), []);
  const closeCoreModal = useCallback(() => {
    setCoreModalOpen(false);
    setEditingCoreId(undefined);
  }, []);

  const resetSessionUi = useCallback(() => {
    setActiveTab('dashboard');
    setSelectedRoomId('all');
    setCustomizeMode(false);
    setProvisionOpen(false);
    setWidgetBuilderOpen(false);
    setRoomManagerOpen(false);
    setNotificationsOpen(false);
    setSearchOpen(false);
    setMqttModalOpen(false);
    setCoreModalOpen(false);
    setCoreModalMode('edit');
    setEditingCoreId(undefined);
  }, []);

  useEffect(() => {
    if (!user) resetSessionUi();
  }, [resetSessionUi, user]);

  useEffect(() => {
    if (!state || selectedRoomId === 'all') return;
    if (!state.rooms.some((room) => room.id === selectedRoomId)) setSelectedRoomId('all');
  }, [selectedRoomId, state?.rooms]);

  const openAddCoreModal = useCallback(() => {
    setCoreModalMode('add');
    setEditingCoreId(undefined);
    setCoreModalOpen(true);
  }, []);

  const openEditCoreModal = useCallback((coreId?: string) => {
    if (!state) return;
    const targetId = coreId || state.activeCoreId;
    const exists = state.cores.some((c) => c.id === targetId);
    if (!exists) {
      openAddCoreModal();
      return;
    }
    setCoreModalMode('edit');
    setEditingCoreId(targetId);
    setCoreModalOpen(true);
  }, [openAddCoreModal, state]);

  const handleStartDashboardEdit = useCallback(() => {
    dashboardLayout.beginEdit();
    setCustomizeMode(true);
  }, [dashboardLayout.beginEdit]);

  const handleDoneDashboardEdit = useCallback(async () => {
    const result = await dashboardLayout.saveEditAndSync();
    if (result.ok) {
      setCustomizeMode(false);
    } else {
      notifyFormError('Dashboard not saved', result.error);
    }
  }, [dashboardLayout.saveEditAndSync, notifyFormError]);

  const handleCancelDashboardEdit = useCallback(() => {
    dashboardLayout.cancelEdit();
    setCustomizeMode(false);
  }, [dashboardLayout.cancelEdit]);

  const handleResetDashboard = useCallback(() => {
    if (
      !window.confirm(
        'Clear all cards from this dashboard? Devices, scenes, and widgets stay in your account.'
      )
    ) {
      return;
    }
    dashboardLayout.resetLayout();
  }, [dashboardLayout.resetLayout]);

  const handleAddCardFromCatalog = useCallback(
    (cardId: string) => {
      dashboardLayout.beginEdit();
      dashboardLayout.showCard(cardId as DashboardCardId);
      setCustomizeMode(true);
    },
    [dashboardLayout.beginEdit, dashboardLayout.showCard]
  );

  const handleAddWidget = useCallback(
    (widget: Omit<DashboardWidget, 'id'>) => {
      pendingWidgetBaselineRef.current = new Set((state?.widgets ?? []).map((item) => item.id));
      actions.addWidget(widget);
    },
    [actions.addWidget, state?.widgets]
  );

  const handleSelectTab = useCallback((tab: NavTab) => {
    setActiveTab(tab);
  }, []);

  const handleLogout = useCallback(() => {
    resetSessionUi();
    authActions.logout();
  }, [authActions.logout, resetSessionUi]);

  const openProvision = useCallback(() => setProvisionOpen(true), []);
  const openWidgetBuilder = useCallback(() => setWidgetBuilderOpen(true), []);
  const openHardwareHubFromProvision = useCallback(() => {
    setProvisionOpen(false);
    handleSelectTab('hardware');
  }, [handleSelectTab]);
  const openRoomManager = useCallback(() => setRoomManagerOpen(true), []);
  const openNotifications = useCallback(() => setNotificationsOpen(true), []);
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const openMqttModal = useCallback(() => setMqttModalOpen(true), []);
  const openMqttFromCoreModal = useCallback(() => {
    closeCoreModal();
    openMqttModal();
  }, [closeCoreModal, openMqttModal]);
  const toggleSearchDevice = useCallback((id: string) => actions.toggleDevice(id, 'Search'), [actions.toggleDevice]);

  if (!user || !state) {
    if (sessionLoading) {
      return (
        <>
          <ToastContainer
            toasts={toasts}
            onDismiss={dismissToast}
            onInspectTrace={(traceId) => { setInspectTraceId(traceId); setSettingsSection('observability'); setActiveTab('profile'); }}
          />
          <AuthBootSkeleton />
        </>
      );
    }
    return (
      <>
        <ToastContainer
          toasts={toasts}
          onDismiss={dismissToast}
          onInspectTrace={(traceId) => { setInspectTraceId(traceId); setSettingsSection('observability'); setActiveTab('profile'); }}
        />
        <Suspense fallback={<AuthBootSkeleton label="Loading sign in" />}>
          <AuthView
            loading={authLoading}
            problem={authProblem}
            devicePairing={devicePairing}
            onStartNexusSignIn={authActions.startNexusSignIn}
            onCancelNexusSignIn={authActions.cancelNexusSignIn}
            onClearError={authActions.clearAuthError}
          />
        </Suspense>
      </>
    );
  }

  const unreadCount = selectUnreadNotificationCount(state);
  const activeCore = selectActiveCore(state, editingCoreId);

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink overflow-x-clip transition-colors">
      <ToastContainer
        toasts={toasts}
        onDismiss={dismissToast}
        onInspectTrace={(traceId) => {
          setInspectTraceId(traceId);
          setSettingsSection('observability');
          setActiveTab('profile');
        }}
      />

      <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 flex-col px-3 pt-3 pb-4 sm:px-6 sm:pt-5">
        <TopBar
          cores={state.cores}
          activeCoreId={state.activeCoreId}
          onSelectCore={actions.selectCore}
          onOpenAddCore={openAddCoreModal}
          onOpenCoreSettings={openEditCoreModal}
          rooms={state.rooms}
          selectedRoomId={selectedRoomId}
          onSelectRoom={setSelectedRoomId}
          onOpenSearch={openSearch}
          onOpenRoomManager={openRoomManager}
          wsStatus={wsStatus}
          cloudMqttStatus={state.cloudMqtt}
          onOpenMqttConnect={openMqttModal}
          unreadNotifications={unreadCount}
          onOpenNotifications={openNotifications}
          onSelectTab={handleSelectTab}
          activeTab={activeTab}
          dashboardEditing={customizeMode}
          dashboardDirty={dashboardLayout.isDirty}
          onOpenAddCard={openWidgetBuilder}
          onStartDashboardEdit={handleStartDashboardEdit}
          onDoneDashboardEdit={handleDoneDashboardEdit}
          onCancelDashboardEdit={handleCancelDashboardEdit}
          onResetDashboard={handleResetDashboard}
          profileAvatar={state.members[0]?.avatarVariant ?? 'raka'}
          theme={theme}
          onChangeTheme={setTheme}
        />

        <div className="flex min-h-0 flex-1 items-stretch gap-4 md:gap-5">
          <SidebarRail
            activeTab={activeTab}
            onSelectTab={handleSelectTab}
            profileAvatar={state.members[0]?.avatarVariant ?? 'raka'}
          />

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              {state.lastCommandFeedback &&
                (state.lastCommandFeedback.failed > 0 || state.lastCommandFeedback.skipped > 0 ||
                  (state.lastCommandFeedback.unknown ?? 0) > 0) &&
                dismissedFeedbackTrace !== state.lastCommandFeedback.traceparent && (
                  <div
                    role="alert"
                    aria-label="Command outcome"
                    className="m-4 mb-0 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-warning-border bg-warning-bg px-4 py-2.5 text-xs text-warning"
                  >
                    <span>
                      {state.lastCommandFeedback.action}: {state.lastCommandFeedback.submitted} submitted,{' '}
                      {state.lastCommandFeedback.skipped} skipped, {state.lastCommandFeedback.failed} failed
                      {state.lastCommandFeedback.unknown ? `, ${state.lastCommandFeedback.unknown} unknown` : ''}.
                      {' '}{state.lastCommandFeedback.details?.slice(0, 3).join(' · ')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDismissedFeedbackTrace(state.lastCommandFeedback!.traceparent)}
                      className="rounded-full bg-surface px-2.5 py-1 text-[11px] font-semibold"
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              <ErrorBoundary
                key={activeTab}
                fallback={
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-error-border bg-error-bg px-4 py-3 text-xs text-error"
                  >
                    <span>This section failed to load. Reload the page or switch sections.</span>
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="rounded-full bg-primary px-3 py-1.5 text-[11px] font-semibold text-on-primary"
                    >
                      Reload page
                    </button>
                  </div>
                }
              >
              <Suspense fallback={<RouteSkeleton variant={routeSkeletonVariant(activeTab)} />}>
              {activeTab === 'dashboard' && (
                <DashboardView
                  state={state}
                  selectedRoomId={selectedRoomId}
                  customizeMode={customizeMode}
                  layout={dashboardLayout}
                  token={token}
                  onConfigureClimate={handleStartDashboardEdit}
                  onUpdateWidget={actions.updateWidget}
                  onRemoveWidget={actions.removeWidget}
                  onToggleDevice={actions.toggleDevice}
                  onAdjustThermostat={(delta) => actions.adjustThermostat(delta, false)}
                  onToggleThermostat={actions.toggleThermostat}
                  onUpdateVirtualPin={actions.updateVirtualPin}
                  onRunScene={actions.runScene}
                  onNavigate={handleSelectTab}
                />
              )}

              {activeTab === 'devices' && (
                <DevicesView
                  state={state}
                  selectedRoomId={selectedRoomId}
                  onToggleDevice={actions.toggleDevice}
                  onSetDeviceLevel={actions.setDeviceLevel}
                  onToggleFavorite={actions.toggleFavoriteDevice}
                  onDeleteDevice={actions.deleteDevice}
                  onEditDevice={actions.updateDevice}
                  onConnectTuyaLocal={actions.connectTuyaLocal}
                  onToggleGroup={actions.toggleGroup}
                  onRefreshCloudDevice={actions.refreshCloudDevice}
                  onSyncCloud={actions.syncCloud}
                  onOpenProvision={openProvision}
                  wsStatus={wsStatus}
                  commandResult={commandResult}
                  token={token}
                />
              )}

              {activeTab === 'automations' && (
                <AutomationsView
                  state={state}
                  onRunScene={actions.runScene}
                  onAddScene={actions.addScene}
                  onUpdateScene={actions.updateScene}
                  onDeleteScene={actions.deleteScene}
                  onToggleAutomation={actions.toggleAutomation}
                  onTestRunAutomation={actions.testRunAutomation}
                  onAddAutomation={actions.addAutomation}
                  onUpdateAutomation={actions.updateAutomation}
                  onDeleteAutomation={actions.deleteAutomation}
                  onNotifyError={notifyFormError}
                  token={token}
                  commandResult={commandResult}
                />
              )}

              {activeTab === 'hardware' && (
                <HardwareHubView
                  state={state}
                  onUpdateVirtualPin={actions.updateVirtualPin}
                  onPublishMqtt={actions.publishMqtt}
                  onAddCore={openAddCoreModal}
                  onConfigureCore={openEditCoreModal}
                  onSyncCore={actions.syncCore}
                  onClearCoreLogs={actions.clearCoreLogs}
                  onInspectCoreDb={actions.inspectCoreDb}
                  onRunCoreConsole={actions.runCoreConsole}
                  onStartPermitJoin={actions.startZigbeePermitJoin}
                  onNotifyError={notifyFormError}
                  onOpenConnections={() => { setSettingsSection('connections'); setActiveTab('profile'); }}
                  onOpenObservability={() => { setSettingsSection('observability'); setActiveTab('profile'); }}
                />
              )}

              {activeTab === 'energy' && <EnergyView state={state} token={token ?? undefined} workspaceId={activeWorkspaceId} />}

              {activeTab === 'activity' && <ActivityView state={state} token={token ?? undefined} workspaceId={activeWorkspaceId} />}

              {activeTab === 'profile' && (
                <div className="space-y-4">
                  <div
                    role="tablist"
                    aria-label="Settings sections"
                    className="inline-flex flex-wrap rounded-full bg-surface rk-pill-shadow p-1 border border-border gap-0.5 max-w-full"
                    onKeyDown={(e) => {
                      const order = ['account', 'workspace', 'connections', 'observability'] as const;
                      const idx = order.indexOf(settingsSection);
                      let nextIdx = -1;
                      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % order.length;
                      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + order.length) % order.length;
                      else if (e.key === 'Home') nextIdx = 0;
                      else if (e.key === 'End') nextIdx = order.length - 1;
                      if (nextIdx >= 0) {
                        e.preventDefault();
                        setSettingsSection(order[nextIdx]);
                        settingsTabRefs.current[nextIdx]?.focus();
                      }
                    }}
                  >
                    {(
                      [
                        { id: 'account', label: 'Account' },
                        { id: 'workspace', label: 'Workspace' },
                        { id: 'connections', label: 'Connections' },
                        { id: 'observability', label: 'Observability' },
                      ] as const
                    ).map((tab, idx) => {
                      const active = settingsSection === tab.id;
                      return (
                        <button
                          key={tab.id}
                          ref={(el) => {
                            settingsTabRefs.current[idx] = el;
                          }}
                          id={`settings-tab-${tab.id}`}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          aria-controls={`settings-panel-${tab.id}`}
                          tabIndex={active ? 0 : -1}
                          onClick={() => setSettingsSection(tab.id)}
                          className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                            active ? 'bg-selected text-accent ring-1 ring-selected-border' : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  <div
                    role="tabpanel"
                    id={`settings-panel-${settingsSection}`}
                    aria-labelledby={`settings-tab-${settingsSection}`}
                  >
                    {settingsSection === 'observability' ? (
                    <ObservabilityView
                      token={token ?? ''}
                      workspaceId={activeWorkspaceId}
                      cores={state.cores}
                      initialTraceId={inspectTraceId}
                      onNotifyError={notifyFormError}
                    />
                  ) : (
                    <ProfileSettingsView
                      section={settingsSection}
                      state={state}
                      user={user}
                      token={token ?? ''}
                      theme={theme}
                      onChangeTheme={setTheme}
                      workspaces={workspaces}
                      activeWorkspaceId={activeWorkspaceId}
                      pendingInvitations={pendingInvitations}
                      onSwitchWorkspace={workspaceActions.switchWorkspace}
                      onRefreshWorkspaces={workspaceActions.refreshWorkspaces}
                      onOpenMqttConnect={openMqttModal}
                      onOpenAddCore={openAddCoreModal}
                      onOpenCoreConnect={openEditCoreModal}
                      onSyncCore={actions.syncCore}
                      onRemoveCore={actions.removeCore}
                      onResetWorkspace={actions.resetWorkspace}
                      onLogout={handleLogout}
                      onNotifyError={notifyFormError}
                    />
                  )}
                  </div>
                </div>
              )}
              </Suspense>
              </ErrorBoundary>
            </main>
          </div>
        </div>
      </div>

      {provisionOpen && (
        <LazyModal loadingLabel="Loading Add Device" errorLabel="Add Device failed to load" onClose={closeProvision}>
        <ProvisionModal
          open={provisionOpen}
          state={state}
          commandResult={commandResult}
          wsStatus={wsStatus}
          onClose={closeProvision}
          onProvision={actions.provisionDevice}
          onDiscoverTuyaLocal={actions.discoverTuyaLocal}
          onConnectTuyaLocal={actions.connectTuyaLocal}
          onConfigureTuyaCloud={actions.configureTuyaCloud}
          onSyncTuyaCloud={actions.syncCloud}
          onStartZigbeeJoin={actions.startZigbeePermitJoin}
          onOpenAddCore={openAddCoreModal}
          onOpenCoreSettings={openEditCoreModal}
          onOpenMqttConnect={openMqttModal}
          onOpenHardwareHub={openHardwareHubFromProvision}
          onRestoreDevice={actions.reimportDevice}
          onNotifyError={notifyFormError}
        />
        </LazyModal>
      )}

      {widgetBuilderOpen && (
        <LazyModal loadingLabel="Loading card picker" errorLabel="Add Card failed to load" onClose={closeWidgetBuilder}>
        <WidgetBuilderModal
          open={widgetBuilderOpen}
          state={state}
          onClose={closeWidgetBuilder}
          onAddWidget={handleAddWidget}
          onNotifyError={notifyFormError}
          onNavigate={handleSelectTab}
          availableCards={dashboardLayout.hiddenCards}
          onAddCard={handleAddCardFromCatalog}
        />
        </LazyModal>
      )}

      {roomManagerOpen && (
        <LazyModal loadingLabel="Loading room manager" errorLabel="Room manager failed to load" onClose={closeRoomManager}>
        <RoomManagerModal
          open={roomManagerOpen}
          state={state}
          onClose={closeRoomManager}
          onAddRoom={actions.addRoom}
          onDeleteRoom={actions.deleteRoom}
          onAddGroup={actions.addDeviceGroup}
          onDeleteGroup={actions.deleteDeviceGroup}
          onNotifyError={notifyFormError}
        />
        </LazyModal>
      )}

      {mqttModalOpen && (
        <LazyModal loadingLabel="Loading Cloud Broker" errorLabel="Cloud Broker dialog failed to load" onClose={closeMqttModal}>
        <MqttConnectModal
          open={mqttModalOpen}
          cloudMqtt={state.cloudMqtt}
          activityLogs={state.activityLogs}
          commandResult={commandResult}
          wsStatus={wsStatus}
          onClose={closeMqttModal}
          onConfigureCloud={actions.configureCloudMqtt}
          onNotifyError={notifyFormError}
        />
        </LazyModal>
      )}

      {coreModalOpen && (
        <LazyModal loadingLabel="Loading Core settings" errorLabel="Core dialog failed to load" onClose={closeCoreModal}>
        <CoreConnectModal
          open={coreModalOpen}
          mode={coreModalMode}
          coreNode={activeCore}
          cores={state.cores}
          cloudMqtt={state.cloudMqtt}
          onOpenMqttConnect={openMqttFromCoreModal}
          activityLogs={state.activityLogs}
          commandResult={commandResult}
          wsStatus={wsStatus}
          canRemove={state.cores.length > 0}
          onClose={closeCoreModal}
          onAdd={actions.addCore}
          onConfigure={actions.configureCore}
          onSync={actions.syncCore}
          onRemove={actions.removeCore}
          onNotifyError={notifyFormError}
        />
        </LazyModal>
      )}

      {notificationsOpen && (
        <LazyModal loadingLabel="Loading alerts" errorLabel="Alerts failed to load" onClose={closeNotifications}>
        <NotificationsDrawer
          open={notificationsOpen}
          state={state}
          onClose={closeNotifications}
          onMarkAllRead={actions.markAllNotificationsRead}
        />
        </LazyModal>
      )}

      {searchOpen && (
        <LazyModal loadingLabel="Loading search" errorLabel="Search failed to load" onClose={closeSearch}>
        <QuickSearchModal
          open={searchOpen}
          state={state}
          onClose={closeSearch}
          onToggleDevice={toggleSearchDevice}
          onRunScene={actions.runScene}
          onNavigate={handleSelectTab}
        />
        </LazyModal>
      )}
    </div>
  );
}
