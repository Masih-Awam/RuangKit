// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { createMockAppState, createMockCoreNode, mockUser } from '../../fixtures/mockAppState';
import type { AppState, AuthUser, NavTab } from '../../../src/types/iot';

const mockStoreState = {
  user: null as AuthUser | null,
  state: null as AppState | null,
  wsStatus: 'open' as const,
  authLoading: false,
  authProblem: null,
  toasts: [] as Array<{ id: string; tone: 'info'; title: string }>,
  dismissToast: vi.fn(),
  notifyFormError: vi.fn(),
  authActions: {
    login: vi.fn(async () => true),
    register: vi.fn(async () => true),
    logout: vi.fn(async () => {}),
    clearAuthError: vi.fn(),
  },
  actions: {
    setActiveHome: vi.fn(),
    selectCore: vi.fn(),
    addCore: vi.fn(),
    configureCore: vi.fn(),
    removeCore: vi.fn(),
    syncCore: vi.fn(),
    clearCoreLogs: vi.fn(),
    inspectCoreDb: vi.fn(async () => null),
    runCoreConsole: vi.fn(async () => null),
    toggleDevice: vi.fn(),
    setDeviceLevel: vi.fn(),
    toggleFavoriteDevice: vi.fn(),
    deleteDevice: vi.fn(),
    provisionDevice: vi.fn(),
    toggleGroup: vi.fn(),
    addDeviceGroup: vi.fn(),
    deleteDeviceGroup: vi.fn(),
    adjustThermostat: vi.fn(),
    toggleThermostat: vi.fn(),
    setSecurityMode: vi.fn(),
    updateVirtualPin: vi.fn(),
    publishMqtt: vi.fn(),
    configureCloudMqtt: vi.fn(),
    syncCloudMqtt: vi.fn(),
    addWidget: vi.fn(),
    removeWidget: vi.fn(),
    runScene: vi.fn(),
    addScene: vi.fn(),
    deleteScene: vi.fn(),
    toggleAutomation: vi.fn(),
    testRunAutomation: vi.fn(),
    addAutomation: vi.fn(),
    deleteAutomation: vi.fn(),
    startZigbeePermitJoin: vi.fn(),
    switchTuyaMode: vi.fn(),
    addRoom: vi.fn(),
    deleteRoom: vi.fn(),
    addMember: vi.fn(),
    removeMember: vi.fn(),
    updateProfile: vi.fn(),
    markAllNotificationsRead: vi.fn(),
    resetWorkspace: vi.fn(),
  },
};

vi.mock('../../../src/store/useRuangKitStore', () => ({
  useRuangKitStore: () => mockStoreState,
}));

vi.mock('../../../src/components/views/AuthView', () => ({
  AuthView: ({ onLogin }: { onLogin: (e: string, p: string) => void }) => (
    <div data-testid="auth-view">
      <button onClick={() => onLogin('a@b.c', 'p')}>DoLogin</button>
    </div>
  ),
}));

vi.mock('../../../src/components/TopBar', () => ({
  TopBar: (props: {
    onOpenAddCore: () => void;
    onOpenProvision: () => void;
    onOpenSearch: () => void;
    onOpenRoomManager: () => void;
    onOpenMqttConnect: () => void;
    onOpenNotifications: () => void;
    onSelectTab: (tab: NavTab) => void;
    onSelectRoom: (roomId: string | 'all') => void;
    onChangeTheme: (t: 'light' | 'dark') => void;
  }) => (
    <div data-testid="top-bar">
      <button onClick={props.onOpenAddCore}>TopAddCore</button>
      <button onClick={props.onOpenProvision}>TopProvision</button>
      <button onClick={props.onOpenSearch}>TopSearch</button>
      <button onClick={props.onOpenRoomManager}>TopRoomMgr</button>
      <button onClick={props.onOpenMqttConnect}>TopMqtt</button>
      <button onClick={props.onOpenNotifications}>TopNotify</button>
      <button onClick={() => props.onSelectTab('devices')}>TabDevices</button>
      <button onClick={() => props.onSelectTab('automations')}>TabAuto</button>
      <button onClick={() => props.onSelectTab('hardware')}>TabHardware</button>
      <button onClick={() => props.onSelectTab('energy')}>TabEnergy</button>
      <button onClick={() => props.onSelectTab('activity')}>TabActivity</button>
      <button onClick={() => props.onSelectTab('profile')}>TabProfile</button>
      <button onClick={() => props.onSelectTab('dashboard')}>TabDash</button>
      <button onClick={() => props.onSelectRoom('room-1')}>SelectRoomOne</button>
      <button onClick={() => props.onChangeTheme('dark')}>ThemeDark</button>
    </div>
  ),
}));

vi.mock('../../../src/components/SidebarRail', () => ({
  SidebarRail: ({ onOpenSettings }: { onOpenSettings: () => void }) => (
    <button onClick={onOpenSettings}>RailSettings</button>
  ),
}));

vi.mock('../../../src/components/views/DashboardView', () => ({
  DashboardView: (props: {
    customizeMode: boolean;
    onToggleCustomize: () => void;
    onOpenRoomManager: () => void;
    onOpenAddWidget: () => void;
    onAdjustThermostat: (d: number) => void;
    onOpenMqttConnect: () => void;
  }) => (
    <div data-testid="dashboard-view" data-custom={String(props.customizeMode)}>
      <button onClick={props.onToggleCustomize}>DashCustomize</button>
      <button onClick={props.onOpenRoomManager}>DashRoomMgr</button>
      <button onClick={props.onOpenAddWidget}>DashWidget</button>
      <button onClick={() => props.onAdjustThermostat(1)}>DashTherm</button>
      <button onClick={props.onOpenMqttConnect}>DashMqtt</button>
    </div>
  ),
}));

vi.mock('../../../src/components/views/DevicesView', () => ({
  DevicesView: (props: { onOpenProvision: () => void; onOpenRoomManager: () => void; selectedRoomId: string }) => (
    <div data-testid="devices-view" data-selected-room={props.selectedRoomId}>
      <button onClick={props.onOpenProvision}>DevProv</button>
      <button onClick={props.onOpenRoomManager}>DevRoomMgr</button>
    </div>
  ),
}));

vi.mock('../../../src/components/views/AutomationsView', () => ({
  AutomationsView: () => <div data-testid="automations-view" />,
}));

vi.mock('../../../src/components/views/HardwareHubView', () => ({
  HardwareHubView: (props: {
    onConfigureMqtt: () => void;
    onConfigureCore: (cid?: string) => void;
    onOpenProvision: () => void;
    onOpenAddWidget: () => void;
  }) => (
    <div data-testid="hardware-view">
      <button onClick={props.onConfigureMqtt}>HwMqtt</button>
      <button onClick={() => props.onConfigureCore('missing-core')}>HwMissingCore</button>
      <button onClick={() => props.onConfigureCore()}>HwDefaultCore</button>
      <button onClick={props.onOpenProvision}>HwProv</button>
      <button onClick={props.onOpenAddWidget}>HwWidget</button>
    </div>
  ),
}));

vi.mock('../../../src/components/views/EnergyView', () => ({
  EnergyView: () => <div data-testid="energy-view" />,
}));

vi.mock('../../../src/components/views/ActivityView', () => ({
  ActivityView: () => <div data-testid="activity-view" />,
}));

vi.mock('../../../src/components/views/ProfileSettingsView', () => ({
  ProfileSettingsView: (props: {
    onOpenMqttConnect: () => void;
    onOpenCoreConnect: (cid?: string) => void;
    onLogout: () => void;
  }) => (
    <div data-testid="profile-view">
      <button onClick={props.onOpenMqttConnect}>ProfMqtt</button>
      <button onClick={() => props.onOpenCoreConnect()}>ProfCore</button>
      <button onClick={props.onLogout}>ProfLogout</button>
    </div>
  ),
}));

vi.mock('../../../src/components/modals/ProvisionModal', () => ({
  ProvisionModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseProvision</button> : null,
}));

vi.mock('../../../src/components/modals/WidgetBuilderModal', () => ({
  WidgetBuilderModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseWidget</button> : null,
}));

vi.mock('../../../src/components/modals/RoomManagerModal', () => ({
  RoomManagerModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseRoomMgr</button> : null,
}));

vi.mock('../../../src/components/modals/MqttConnectModal', () => ({
  MqttConnectModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseMqtt</button> : null,
}));

vi.mock('../../../src/components/modals/CoreConnectModal', () => ({
  CoreConnectModal: ({ open, mode, onClose, coreNode }: { open: boolean; mode: string; onClose: () => void; coreNode?: { id: string } }) =>
    open ? (
      <div data-testid="core-modal" data-mode={mode} data-core-id={coreNode?.id ?? ''}>
        <button onClick={onClose}>CloseCoreModal</button>
      </div>
    ) : null,
}));

vi.mock('../../../src/components/modals/QuickOverlays', () => ({
  NotificationsDrawer: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseNotify</button> : null,
  QuickSearchModal: ({ open, onClose, onToggleDevice }: { open: boolean; onClose: () => void; onToggleDevice: (id: string) => void }) =>
    open ? (
      <div>
        <button onClick={() => onToggleDevice('dev-1')}>SearchToggle</button>
        <button onClick={onClose}>CloseSearch</button>
      </div>
    ) : null,
}));

import App from '../../../src/App';

describe('src/App', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults to light theme when localStorage has no saved theme', () => {
    mockStoreState.user = null;
    mockStoreState.state = null;
    render(<App />);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(screen.getByTestId('auth-view')).toBeInTheDocument();
  });

  it('renders AuthView when signed out, loads dark theme from localStorage, and handles full navigation/modals when signed in', () => {
    window.localStorage.setItem('ruangkit_theme', 'dark');
    mockStoreState.user = null;
    mockStoreState.state = null;

    const { rerender } = render(<App />);
    expect(screen.getByTestId('auth-view')).toBeInTheDocument();
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    // Signed in with empty cores
    mockStoreState.user = mockUser;
    mockStoreState.state = createMockAppState({ cores: [], members: [] });
    rerender(<App />);
    expect(screen.getByText(/No RuangKitCore added yet/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Core' }));
    expect(screen.getByTestId('core-modal')).toHaveAttribute('data-mode', 'add');
    fireEvent.click(screen.getByText('CloseCoreModal'));

    // Signed in with connected core & default light theme check
    const connectedState = createMockAppState();
    mockStoreState.state = connectedState;
    rerender(<App />);
    expect(screen.queryByText(/offline\. Connect Core/i)).toBeNull();

    // Signed in with disconnected core
    const disconnectedState = createMockAppState();
    disconnectedState.cores[0].name = '';
    disconnectedState.coreStatus.status = 'disconnected';
    mockStoreState.state = disconnectedState;
    rerender(<App />);
    expect(screen.getByText(/RuangKitCore offline/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Connect Core' }));
    expect(screen.getByTestId('core-modal')).toHaveAttribute('data-mode', 'edit');
    fireEvent.click(screen.getByText('CloseCoreModal'));

    // Dashboard controls + modals + customize toggle
    fireEvent.click(screen.getByText('DashCustomize'));
    expect(screen.getByTestId('dashboard-view')).toHaveAttribute('data-custom', 'true');
    fireEvent.click(screen.getByText('DashRoomMgr'));
    fireEvent.click(screen.getByText('CloseRoomMgr'));
    fireEvent.click(screen.getByText('DashWidget'));
    fireEvent.click(screen.getByText('CloseWidget'));
    fireEvent.click(screen.getByText('DashTherm'));
    expect(mockStoreState.actions.adjustThermostat).toHaveBeenCalledWith(1, false);
    fireEvent.click(screen.getByText('DashMqtt'));
    fireEvent.click(screen.getByText('CloseMqtt'));

    // TopBar modals & localStorage setItem error resilience
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    fireEvent.click(screen.getByText('ThemeDark'));
    fireEvent.click(screen.getByText('TopAddCore'));
    fireEvent.click(screen.getByText('CloseCoreModal'));
    fireEvent.click(screen.getByText('TopProvision'));
    fireEvent.click(screen.getByText('CloseProvision'));
    fireEvent.click(screen.getByText('TopSearch'));
    fireEvent.click(screen.getByText('SearchToggle'));
    expect(mockStoreState.actions.toggleDevice).toHaveBeenCalledWith('dev-1', 'Search');
    fireEvent.click(screen.getByText('CloseSearch'));
    fireEvent.click(screen.getByText('TopRoomMgr'));
    fireEvent.click(screen.getByText('CloseRoomMgr'));
    fireEvent.click(screen.getByText('TopMqtt'));
    fireEvent.click(screen.getByText('CloseMqtt'));
    fireEvent.click(screen.getByText('TopNotify'));
    fireEvent.click(screen.getByText('CloseNotify'));

    // Switch through all tabs
    fireEvent.click(screen.getByText('TabDevices'));
    expect(screen.getByTestId('devices-view')).toBeInTheDocument();
    fireEvent.click(screen.getByText('DevProv'));
    fireEvent.click(screen.getByText('CloseProvision'));
    fireEvent.click(screen.getByText('DevRoomMgr'));
    fireEvent.click(screen.getByText('CloseRoomMgr'));

    fireEvent.click(screen.getByText('TabAuto'));
    expect(screen.getByTestId('automations-view')).toBeInTheDocument();

    fireEvent.click(screen.getByText('TabHardware'));
    expect(screen.getByTestId('hardware-view')).toBeInTheDocument();
    fireEvent.click(screen.getByText('HwMqtt'));
    fireEvent.click(screen.getByText('CloseMqtt'));
    fireEvent.click(screen.getByText('HwMissingCore'));
    expect(screen.getByTestId('core-modal')).toHaveAttribute('data-mode', 'add');
    fireEvent.click(screen.getByText('CloseCoreModal'));
    fireEvent.click(screen.getByText('HwDefaultCore'));
    fireEvent.click(screen.getByText('CloseCoreModal'));
    fireEvent.click(screen.getByText('HwProv'));
    fireEvent.click(screen.getByText('CloseProvision'));
    fireEvent.click(screen.getByText('HwWidget'));
    fireEvent.click(screen.getByText('CloseWidget'));

    fireEvent.click(screen.getByText('TabEnergy'));
    expect(screen.getByTestId('energy-view')).toBeInTheDocument();

    fireEvent.click(screen.getByText('TabActivity'));
    expect(screen.getByTestId('activity-view')).toBeInTheDocument();

    fireEvent.click(screen.getByText('TabDash'));
    expect(screen.getByTestId('dashboard-view')).toBeInTheDocument();

    fireEvent.click(screen.getByText('RailSettings'));
    expect(screen.getByTestId('profile-view')).toBeInTheDocument();
    fireEvent.click(screen.getByText('ProfMqtt'));
    fireEvent.click(screen.getByText('CloseMqtt'));
    fireEvent.click(screen.getByText('ProfCore'));
    fireEvent.click(screen.getByText('CloseCoreModal'));
    fireEvent.click(screen.getByText('ProfLogout'));
    expect(mockStoreState.authActions.logout).toHaveBeenCalled();
  });

  it('clears open overlays on logout and falls back to All Rooms after the selected room is deleted', () => {
    mockStoreState.user = mockUser;
    const state = createMockAppState();
    mockStoreState.state = state;
    const { rerender } = render(<App />);

    fireEvent.click(screen.getByText('TopNotify'));
    fireEvent.click(screen.getByText('TopSearch'));
    fireEvent.click(screen.getByText('TopProvision'));
    fireEvent.click(screen.getByText('TopRoomMgr'));
    fireEvent.click(screen.getByText('TopMqtt'));
    fireEvent.click(screen.getByText('TopAddCore'));
    expect(screen.getByText('CloseNotify')).toBeInTheDocument();
    expect(screen.getByText('CloseSearch')).toBeInTheDocument();
    expect(screen.getByText('CloseProvision')).toBeInTheDocument();
    expect(screen.getByText('CloseRoomMgr')).toBeInTheDocument();
    expect(screen.getByText('CloseMqtt')).toBeInTheDocument();
    expect(screen.getByTestId('core-modal')).toBeInTheDocument();

    mockStoreState.user = null;
    mockStoreState.state = null;
    rerender(<App />);
    expect(screen.queryByText('CloseNotify')).toBeNull();
    expect(screen.queryByText('CloseSearch')).toBeNull();
    expect(screen.queryByText('CloseProvision')).toBeNull();
    expect(screen.queryByText('CloseRoomMgr')).toBeNull();
    expect(screen.queryByText('CloseMqtt')).toBeNull();
    expect(screen.queryByTestId('core-modal')).toBeNull();

    mockStoreState.user = mockUser;
    const restoredState = createMockAppState();
    mockStoreState.state = restoredState;
    rerender(<App />);
    expect(screen.queryByText('CloseNotify')).toBeNull();
    expect(screen.queryByTestId('core-modal')).toBeNull();

    fireEvent.click(screen.getByText('TabDevices'));
    fireEvent.click(screen.getByText('SelectRoomOne'));
    expect(screen.getByTestId('devices-view')).toHaveAttribute('data-selected-room', 'room-1');
    restoredState.rooms = restoredState.rooms.filter((room) => room.id !== 'room-1');
    rerender(<App />);
    expect(screen.getByTestId('devices-view')).toHaveAttribute('data-selected-room', 'all');
  });

  it('clears the edited Core selection when the Core modal closes', () => {
    mockStoreState.user = mockUser;
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [createMockCoreNode({ id: 'core-1' }), createMockCoreNode({ id: 'core-2', name: 'Studio Core' })],
    });
    mockStoreState.state = state;
    const { rerender } = render(<App />);
    fireEvent.click(screen.getByText('RailSettings'));
    fireEvent.click(screen.getByText('ProfCore'));
    expect(screen.getByTestId('core-modal')).toHaveAttribute('data-core-id', 'core-1');
    fireEvent.click(screen.getByText('CloseCoreModal'));

    state.activeCoreId = 'core-2';
    rerender(<App />);
    fireEvent.click(screen.getByText('ProfCore'));
    expect(screen.getByTestId('core-modal')).toHaveAttribute('data-core-id', 'core-2');
  });
});
