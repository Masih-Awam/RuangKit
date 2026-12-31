import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NavTab } from '../shared/navigation.ts';
import { useRuangKitStore } from './useRuangKitStore.ts';
import { selectActiveCore, selectUnreadNotificationCount } from '../shared/session/selectors.ts';
import { SidebarRail } from './SidebarRail.tsx';
import { TopBar } from './TopBar.tsx';
import { ToastContainer } from '../shared/ui/ToastContainer.tsx';
import { useDashboardLayout } from '../features/dashboard/useDashboardLayout.ts';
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
const ProvisionModal = lazy(() => import('../features/devices/ProvisionModal.tsx').then((m) => ({ default: m.ProvisionModal })));
const WidgetBuilderModal = lazy(() => import('../features/presentation/WidgetBuilderModal.tsx').then((m) => ({ default: m.WidgetBuilderModal })));
const RoomManagerModal = lazy(() => import('../features/presentation/RoomManagerModal.tsx').then((m) => ({ default: m.RoomManagerModal })));
const MqttConnectModal = lazy(() => import('../features/hardware/MqttConnectModal.tsx').then((m) => ({ default: m.MqttConnectModal })));
const CoreConnectModal = lazy(() => import('../features/hardware/CoreConnectModal.tsx').then((m) => ({ default: m.CoreConnectModal })));
const NotificationsDrawer = lazy(() => import('../features/overlays/QuickOverlays.tsx').then((m) => ({ default: m.NotificationsDrawer })));
const QuickSearchModal = lazy(() => import('../features/overlays/QuickOverlays.tsx').then((m) => ({ default: m.QuickSearchModal })));

function ViewFallback() {
  return (
    <div role="status" className="rounded-2xl bg-white dark:bg-[#161E1A] px-4 py-6 text-sm text-[#556358] dark:text-[#A8B8AC]">
      Loading…
    </div>
  );
}

const THEME_STORAGE_KEY = 'ruangkit_theme';

export default function App() {
  const {
    token,
    user,
    state,
    wsStatus,
    authLoading,
    authProblem,
    commandResult,
    toasts,
    dismissToast,
    notifyFormError,
    authActions,
    actions,
  } = useRuangKitStore();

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
  });
  const pendingWidgetBaselineRef = useRef<Set<string> | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    let saved: string | null = null;
    try { saved = window.localStorage.getItem(THEME_STORAGE_KEY); } catch { /* storage may be disabled */ }
    return saved === 'dark' ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage error
    }
  }, [theme]);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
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

  const handleDoneDashboardEdit = useCallback(() => {
    const result = dashboardLayout.saveEdit();
    if (result.ok) {
      setCustomizeMode(false);
    } else {
      notifyFormError('Dashboard not saved', result.error);
    }
  }, [dashboardLayout.saveEdit, notifyFormError]);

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
  const openRoomManager = useCallback(() => setRoomManagerOpen(true), []);
  const openNotifications = useCallback(() => setNotificationsOpen(true), []);
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const openMqttModal = useCallback(() => setMqttModalOpen(true), []);
  const openSettings = useCallback(() => handleSelectTab('profile'), [handleSelectTab]);
  const toggleSearchDevice = useCallback((id: string) => actions.toggleDevice(id, 'Search'), [actions.toggleDevice]);

  if (!user || !state) {
    return (
      <>
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        <Suspense fallback={<ViewFallback />}>
          <AuthView
            loading={authLoading}
            problem={authProblem}
            onLogin={authActions.login}
            onRegister={authActions.register}
            onClearError={authActions.clearAuthError}
            onNotifyError={notifyFormError}
          />
        </Suspense>
      </>
    );
  }

  const unreadCount = selectUnreadNotificationCount(state);
  const activeCore = selectActiveCore(state, editingCoreId);

  return (
    <div className="min-h-dvh bg-[#EFF4F0] dark:bg-[#0E1310] text-[#142217] dark:text-[#EEF4EF] overflow-x-clip transition-colors">
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 pt-3 sm:pt-5 pb-4">
        <TopBar
          cores={state.cores}
          activeCoreId={state.activeCoreId}
          onSelectCore={actions.selectCore}
          onOpenAddCore={openAddCoreModal}
          onOpenCoreSettings={openEditCoreModal}
          rooms={state.rooms}
          selectedRoomId={selectedRoomId}
          onSelectRoom={setSelectedRoomId}
          onOpenProvision={openProvision}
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

        <div className="flex gap-4 md:gap-5 items-start">
          <SidebarRail
            activeTab={activeTab}
            onSelectTab={handleSelectTab}
            onOpenSettings={openSettings}
            profileAvatar={state.members[0]?.avatarVariant ?? 'raka'}
          />

          <div className="flex-1 min-w-0 flex flex-col">
            {state.cores.length === 0 ? (
              <div className="mb-4 rounded-2xl bg-white dark:bg-[#161E1A] rk-pill-shadow text-[#142217] dark:text-[#EEF4EF] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
                <span>No RuangKitCore added yet. Add a Core to manage devices.</span>
                <button
                  type="button"
                  onClick={openAddCoreModal}
                  className="px-3.5 py-1.5 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] font-semibold"
                >
                  Add Core
                </button>
              </div>
            ) : (
              state.coreStatus.status !== 'connected' && (
                <div className="mb-4 rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] text-[#8E5400] dark:text-[#FCD34D] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
                  <span>
                    {activeCore?.name || 'RuangKitCore'} offline. Connect Core to manage devices.
                  </span>
                  <button
                    type="button"
                    onClick={() => openEditCoreModal(state.activeCoreId)}
                    className="px-3.5 py-1 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] font-semibold"
                  >
                    Connect Core
                  </button>
                </div>
              )
            )}

            <main className="flex-1 min-w-0">
              <Suspense fallback={<ViewFallback />}>
              {activeTab === 'dashboard' && (
                <DashboardView
                  state={state}
                  selectedRoomId={selectedRoomId}
                  customizeMode={customizeMode}
                  layout={dashboardLayout}
                  onOpenAddCard={openWidgetBuilder}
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
                  onSelectRoom={setSelectedRoomId}
                  onToggleDevice={actions.toggleDevice}
                  onSetDeviceLevel={actions.setDeviceLevel}
                  onToggleFavorite={actions.toggleFavoriteDevice}
                  onDeleteDevice={actions.deleteDevice}
                  onToggleGroup={actions.toggleGroup}
                  onRefreshCloudDevice={actions.refreshCloudDevice}
                  onSyncCloud={actions.syncCloud}
                  onOpenProvision={openProvision}
                  onOpenRoomManager={openRoomManager}
                  token={token}
                />
              )}

              {activeTab === 'automations' && (
                <AutomationsView
                  state={state}
                  onRunScene={actions.runScene}
                  onAddScene={actions.addScene}
                  onDeleteScene={actions.deleteScene}
                  onToggleAutomation={actions.toggleAutomation}
                  onTestRunAutomation={actions.testRunAutomation}
                  onAddAutomation={actions.addAutomation}
                  onDeleteAutomation={actions.deleteAutomation}
                  onNotifyError={notifyFormError}
                />
              )}

              {activeTab === 'hardware' && (
                <HardwareHubView
                  state={state}
                  onUpdateVirtualPin={actions.updateVirtualPin}
                  onPublishMqtt={actions.publishMqtt}
                  onConfigureMqtt={openMqttModal}
                  onSelectCore={actions.selectCore}
                  onAddCore={openAddCoreModal}
                  onConfigureCore={openEditCoreModal}
                  onSyncCore={actions.syncCore}
                  onClearCoreLogs={actions.clearCoreLogs}
                  onInspectCoreDb={actions.inspectCoreDb}
                  onRunCoreConsole={actions.runCoreConsole}
                  onStartPermitJoin={actions.startZigbeePermitJoin}
                  onOpenProvision={openProvision}
                  onOpenAddWidget={openWidgetBuilder}
                  onNotifyError={notifyFormError}
                />
              )}

              {activeTab === 'energy' && <EnergyView state={state} />}

              {activeTab === 'activity' && <ActivityView state={state} />}

              {activeTab === 'profile' && (
                <ProfileSettingsView
                  state={state}
                  user={user}
                  onUpdateProfile={actions.updateProfile}
                  onAddMember={actions.addMember}
                  onRemoveMember={actions.removeMember}
                  onOpenMqttConnect={openMqttModal}
                  onOpenCoreConnect={openEditCoreModal}
                  onSyncCore={actions.syncCore}
                  onAddCore={openAddCoreModal}
                  onRemoveCore={actions.removeCore}
                  onResetWorkspace={actions.resetWorkspace}
                  onLogout={handleLogout}
                  onNotifyError={notifyFormError}
                />
              )}
              </Suspense>
            </main>
          </div>
        </div>
      </div>

      {provisionOpen && (
        <Suspense fallback={null}>
        <ProvisionModal
          open={provisionOpen}
          state={state}
          onClose={closeProvision}
          onSyncCore={actions.syncCore}
          onProvision={actions.provisionDevice}
          onNotifyError={notifyFormError}
        />
        </Suspense>
      )}

      {widgetBuilderOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {roomManagerOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {mqttModalOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {coreModalOpen && (
        <Suspense fallback={null}>
        <CoreConnectModal
          open={coreModalOpen}
          mode={coreModalMode}
          coreNode={activeCore}
          cores={state.cores}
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
        </Suspense>
      )}

      {notificationsOpen && (
        <Suspense fallback={null}>
        <NotificationsDrawer
          open={notificationsOpen}
          state={state}
          onClose={closeNotifications}
          onMarkAllRead={actions.markAllNotificationsRead}
        />
        </Suspense>
      )}

      {searchOpen && (
        <Suspense fallback={null}>
        <QuickSearchModal
          open={searchOpen}
          state={state}
          onClose={closeSearch}
          onToggleDevice={toggleSearchDevice}
          onRunScene={actions.runScene}
          onNavigate={handleSelectTab}
        />
        </Suspense>
      )}
    </div>
  );
}
