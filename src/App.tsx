import { useCallback, useEffect, useState } from 'react';
import { NavTab } from './types/iot';
import { useRuangKitStore } from './store/useRuangKitStore';
import { SidebarRail } from './components/SidebarRail';
import { TopBar } from './components/TopBar';
import { ToastContainer } from './components/ui/ToastContainer';
import { AuthView } from './components/views/AuthView';
import { DashboardView } from './components/views/DashboardView';
import { DevicesView } from './components/views/DevicesView';
import { AutomationsView } from './components/views/AutomationsView';
import { HardwareHubView } from './components/views/HardwareHubView';
import { EnergyView } from './components/views/EnergyView';
import { ActivityView } from './components/views/ActivityView';
import { ProfileSettingsView } from './components/views/ProfileSettingsView';
import { ProvisionModal } from './components/modals/ProvisionModal';
import { WidgetBuilderModal } from './components/modals/WidgetBuilderModal';
import { RoomManagerModal } from './components/modals/RoomManagerModal';
import { MqttConnectModal } from './components/modals/MqttConnectModal';
import { CoreConnectModal } from './components/modals/CoreConnectModal';
import { NotificationsDrawer, QuickSearchModal } from './components/modals/QuickOverlays';

const THEME_STORAGE_KEY = 'ruangkit_theme';

export default function App() {
  const {
    user,
    state,
    wsStatus,
    authLoading,
    authProblem,
    toasts,
    dismissToast,
    notifyFormError,
    authActions,
    actions,
  } = useRuangKitStore();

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

  const handleToggleCustomize = useCallback(() => {
    setCustomizeMode((c) => !c);
  }, []);

  const handleSelectTab = useCallback((tab: NavTab) => {
    setActiveTab(tab);
    if (tab !== 'dashboard') setCustomizeMode(false);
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
        <AuthView
          loading={authLoading}
          problem={authProblem}
          onLogin={authActions.login}
          onRegister={authActions.register}
          onClearError={authActions.clearAuthError}
          onNotifyError={notifyFormError}
        />
      </>
    );
  }

  const unreadCount = state.notifications.filter((n) => !n.read).length;
  const activeCore =
    state.cores.find((c) => c.id === (editingCoreId || state.activeCoreId)) ?? state.cores[0];

  return (
    <div className="min-h-dvh bg-[#EFF4F0] dark:bg-[#0E1310] text-[#142217] dark:text-[#EEF4EF] overflow-x-clip transition-colors">
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 pt-3 sm:pt-5 pb-4">
        <TopBar
          cores={state.cores}
          activeCoreId={state.activeCoreId}
          onSelectCore={actions.selectCore}
          onOpenAddCore={openAddCoreModal}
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
              {activeTab === 'dashboard' && (
                <DashboardView
                  state={state}
                  selectedRoomId={selectedRoomId}
                  onSelectRoom={setSelectedRoomId}
                  onOpenRoomManager={openRoomManager}
                  customizeMode={customizeMode}
                  onToggleCustomize={handleToggleCustomize}
                  onOpenAddWidget={openWidgetBuilder}
                  onRemoveWidget={actions.removeWidget}
                  onToggleDevice={actions.toggleDevice}
                  onAdjustThermostat={(delta) => actions.adjustThermostat(delta, false)}
                  onToggleThermostat={actions.toggleThermostat}
                  onUpdateVirtualPin={actions.updateVirtualPin}
                  onRunScene={actions.runScene}
                  onOpenMqttConnect={openMqttModal}
                  onSyncCore={actions.syncCore}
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
                  onSwitchTuyaMode={actions.switchTuyaMode}
                  onOpenProvision={openProvision}
                  onOpenRoomManager={openRoomManager}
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
            </main>
          </div>
        </div>
      </div>

      <ProvisionModal
        open={provisionOpen}
        state={state}
        onClose={closeProvision}
        onSyncCore={actions.syncCore}
        onProvision={actions.provisionDevice}
        onNotifyError={notifyFormError}
      />

      <WidgetBuilderModal
        open={widgetBuilderOpen}
        state={state}
        onClose={closeWidgetBuilder}
        onAddWidget={actions.addWidget}
        onNotifyError={notifyFormError}
      />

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

      <MqttConnectModal
        open={mqttModalOpen}
        cloudMqtt={state.cloudMqtt}
        onClose={closeMqttModal}
        onConfigureCloud={actions.configureCloudMqtt}
        onNotifyError={notifyFormError}
      />

      <CoreConnectModal
        open={coreModalOpen}
        mode={coreModalMode}
        coreNode={activeCore}
        canRemove={state.cores.length > 0}
        onClose={closeCoreModal}
        onAdd={actions.addCore}
        onConfigure={actions.configureCore}
        onSync={actions.syncCore}
        onRemove={actions.removeCore}
        onNotifyError={notifyFormError}
      />

      <NotificationsDrawer
        open={notificationsOpen}
        state={state}
        onClose={closeNotifications}
        onMarkAllRead={actions.markAllNotificationsRead}
      />

      <QuickSearchModal
        open={searchOpen}
        state={state}
        onClose={closeSearch}
        onToggleDevice={toggleSearchDevice}
        onRunScene={actions.runScene}
        onNavigate={handleSelectTab}
      />
    </div>
  );
}
