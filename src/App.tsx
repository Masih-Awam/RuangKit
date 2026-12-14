import { useEffect, useState } from 'react';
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
    if (typeof window === 'undefined') return 'light';
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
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

  const openAddCoreModal = () => {
    setCoreModalMode('add');
    setEditingCoreId(undefined);
    setCoreModalOpen(true);
  };

  const openEditCoreModal = (coreId?: string) => {
    const targetId = coreId || state?.activeCoreId;
    const exists = state?.cores.some((c) => c.id === targetId);
    if (!exists) {
      openAddCoreModal();
      return;
    }
    setCoreModalMode('edit');
    setEditingCoreId(targetId);
    setCoreModalOpen(true);
  };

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

  const handleToggleCustomize = () => {
    if (activeTab !== 'dashboard') {
      setActiveTab('dashboard');
      setCustomizeMode(true);
    } else {
      setCustomizeMode((c) => !c);
    }
  };

  const handleSelectTab = (tab: NavTab) => {
    setActiveTab(tab);
    if (tab !== 'dashboard') setCustomizeMode(false);
  };

  const handleLogout = () => {
    setActiveTab('dashboard');
    setSelectedRoomId('all');
    setCustomizeMode(false);
    authActions.logout();
  };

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
          onOpenProvision={() => setProvisionOpen(true)}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenRoomManager={() => setRoomManagerOpen(true)}
          wsStatus={wsStatus}
          cloudMqttStatus={state.cloudMqtt}
          onOpenMqttConnect={() => setMqttModalOpen(true)}
          unreadNotifications={unreadCount}
          onOpenNotifications={() => setNotificationsOpen(true)}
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
            onOpenSettings={() => handleSelectTab('profile')}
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
                  onOpenRoomManager={() => setRoomManagerOpen(true)}
                  customizeMode={customizeMode}
                  onToggleCustomize={handleToggleCustomize}
                  onOpenAddWidget={() => setWidgetBuilderOpen(true)}
                  onRemoveWidget={actions.removeWidget}
                  onToggleDevice={actions.toggleDevice}
                  onAdjustThermostat={(delta) => actions.adjustThermostat(delta, false)}
                  onToggleThermostat={actions.toggleThermostat}
                  onUpdateVirtualPin={actions.updateVirtualPin}
                  onRunScene={actions.runScene}
                  onOpenMqttConnect={() => setMqttModalOpen(true)}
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
                  onOpenProvision={() => setProvisionOpen(true)}
                  onOpenRoomManager={() => setRoomManagerOpen(true)}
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
                  onConfigureMqtt={() => setMqttModalOpen(true)}
                  onSelectCore={actions.selectCore}
                  onAddCore={openAddCoreModal}
                  onConfigureCore={(cid) => openEditCoreModal(cid || state.activeCoreId)}
                  onSyncCore={actions.syncCore}
                  onClearCoreLogs={actions.clearCoreLogs}
                  onInspectCoreDb={actions.inspectCoreDb}
                  onRunCoreConsole={actions.runCoreConsole}
                  onStartPermitJoin={actions.startZigbeePermitJoin}
                  onOpenProvision={() => setProvisionOpen(true)}
                  onOpenAddWidget={() => setWidgetBuilderOpen(true)}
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
                  onOpenMqttConnect={() => setMqttModalOpen(true)}
                  onOpenCoreConnect={(cid) => openEditCoreModal(cid || state.activeCoreId)}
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
        onClose={() => setProvisionOpen(false)}
        onSyncCore={actions.syncCore}
        onProvision={actions.provisionDevice}
        onNotifyError={notifyFormError}
      />

      <WidgetBuilderModal
        open={widgetBuilderOpen}
        state={state}
        onClose={() => setWidgetBuilderOpen(false)}
        onAddWidget={actions.addWidget}
        onNotifyError={notifyFormError}
      />

      <RoomManagerModal
        open={roomManagerOpen}
        state={state}
        onClose={() => setRoomManagerOpen(false)}
        onAddRoom={actions.addRoom}
        onDeleteRoom={actions.deleteRoom}
        onAddGroup={actions.addDeviceGroup}
        onDeleteGroup={actions.deleteDeviceGroup}
        onNotifyError={notifyFormError}
      />

      <MqttConnectModal
        open={mqttModalOpen}
        cloudMqtt={state.cloudMqtt}
        onClose={() => setMqttModalOpen(false)}
        onConfigureCloud={actions.configureCloudMqtt}
        onNotifyError={notifyFormError}
      />

      <CoreConnectModal
        open={coreModalOpen}
        mode={coreModalMode}
        coreNode={activeCore}
        canRemove={state.cores.length > 0}
        onClose={() => setCoreModalOpen(false)}
        onAdd={actions.addCore}
        onConfigure={actions.configureCore}
        onSync={actions.syncCore}
        onRemove={actions.removeCore}
        onNotifyError={notifyFormError}
      />

      <NotificationsDrawer
        open={notificationsOpen}
        state={state}
        onClose={() => setNotificationsOpen(false)}
        onMarkAllRead={actions.markAllNotificationsRead}
      />

      <QuickSearchModal
        open={searchOpen}
        state={state}
        onClose={() => setSearchOpen(false)}
        onToggleDevice={(id) => actions.toggleDevice(id, 'Search')}
        onRunScene={actions.runScene}
        onNavigate={handleSelectTab}
      />
    </div>
  );
}
