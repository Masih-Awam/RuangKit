// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createMockAppState, createMockCoreNode, mockUser } from '../fixtures/mockAppState.ts';
import type { AppState, AuthUser } from '@ruangkit/contracts';
import type { NavTab } from '../../src/shared/navigation.ts';

const mockStoreState = {
  user: null as AuthUser | null,
  state: null as AppState | null,
  activeWorkspaceId: 'u1',
  workspaces: [],
  pendingInvitations: [],
  wsStatus: 'open' as const,
  sessionLoading: false,
  authLoading: false,
  authProblem: null,
  toasts: [] as Array<{ id: string; tone: 'info'; title: string }>,
  dismissToast: vi.fn(),
  notifyFormError: vi.fn(),
  workspaceActions: {
    switchWorkspace: vi.fn(),
    refreshWorkspaces: vi.fn(async () => {}),
    createInvitation: vi.fn(async () => null),
    revokeInvitation: vi.fn(async () => true),
    acceptInvitation: vi.fn(async () => true),
    removeMember: vi.fn(async () => true),
    leaveWorkspace: vi.fn(async () => true),
  },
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

vi.mock('../../src/app/useRuangKitStore.ts', () => ({
  useRuangKitStore: () => mockStoreState,
}));

vi.mock('../../src/features/auth/AuthView.tsx', () => ({
  AuthView: ({ onLogin }: { onLogin: (e: string, p: string) => void }) => (
    <div data-testid="auth-view">
      <button onClick={() => onLogin('a@b.c', 'p')}>DoLogin</button>
    </div>
  ),
}));

vi.mock('../../src/app/TopBar.tsx', () => ({
  TopBar: (props: {
    onOpenAddCore: () => void;
    onOpenSearch: () => void;
    onOpenRoomManager: () => void;
    onOpenMqttConnect: () => void;
    onOpenNotifications: () => void;
    onSelectTab: (tab: NavTab) => void;
    onSelectRoom: (roomId: string | 'all') => void;
    onChangeTheme: (t: 'light' | 'dark') => void;
    dashboardEditing?: boolean;
    onOpenAddCard?: () => void;
    onStartDashboardEdit?: () => void;
    onDoneDashboardEdit?: () => void;
    onCancelDashboardEdit?: () => void;
    onResetDashboard?: () => void;
  }) => (
    <div data-testid="top-bar">
      <button onClick={props.onOpenAddCore}>TopAddCore</button>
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
      <button onClick={props.onOpenAddCard}>TopAddCard</button>
      <button onClick={props.onStartDashboardEdit}>TopStartEdit</button>
      {props.dashboardEditing && (
        <>
          <span data-testid="dashboard-editing" />
          <button onClick={props.onResetDashboard}>TopReset</button>
          <button onClick={props.onCancelDashboardEdit}>TopCancelEdit</button>
          <button onClick={props.onDoneDashboardEdit}>TopDoneEdit</button>
        </>
      )}
    </div>
  ),
}));

vi.mock('../../src/app/SidebarRail.tsx', () => ({
  SidebarRail: ({ onSelectTab }: { onSelectTab: (tab: NavTab) => void }) => (
    <button onClick={() => onSelectTab('profile')}>RailProfile</button>
  ),
}));

vi.mock('../../src/features/dashboard/DashboardView.tsx', () => ({
  DashboardView: (props: {
    customizeMode: boolean;
    layout: { visibleCards: string[] };
    onAdjustThermostat: (d: number) => void;
  }) => (
    <div
      data-testid="dashboard-view"
      data-custom={String(props.customizeMode)}
      data-cards={String(props.layout.visibleCards.length)}
    >
      <button onClick={() => props.onAdjustThermostat(1)}>DashTherm</button>
    </div>
  ),
}));

vi.mock('../../src/features/devices/DevicesView.tsx', () => ({
  DevicesView: (props: { selectedRoomId: string; onOpenProvision: () => void }) => (
    <div data-testid="devices-view" data-selected-room={props.selectedRoomId}>
      <button onClick={props.onOpenProvision}>DevicesAddDevice</button>
    </div>
  ),
}));

vi.mock('../../src/features/automations/AutomationsView.tsx', () => ({
  AutomationsView: () => <div data-testid="automations-view" />,
}));

vi.mock('../../src/features/hardware/HardwareHubView.tsx', () => ({
  HardwareHubView: (props: { onConfigureCore: (cid?: string) => void }) => (
    <div data-testid="hardware-view">
      <button onClick={() => props.onConfigureCore('missing-core')}>HwMissingCore</button>
      <button onClick={() => props.onConfigureCore()}>HwDefaultCore</button>
    </div>
  ),
}));

vi.mock('../../src/features/energy/EnergyView.tsx', () => ({
  EnergyView: () => <div data-testid="energy-view" />,
}));

vi.mock('../../src/features/activity/ActivityView.tsx', () => ({
  ActivityView: () => <div data-testid="activity-view" />,
}));

vi.mock('../../src/features/profile/ProfileSettingsView.tsx', () => ({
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

vi.mock('../../src/features/devices/ProvisionModal.tsx', () => ({
  ProvisionModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseProvision</button> : null,
}));

vi.mock('../../src/features/presentation/WidgetBuilderModal.tsx', () => ({
  WidgetBuilderModal: ({
    open,
    onClose,
    onAddCard,
    onAddWidget,
  }: {
    open: boolean;
    onClose: () => void;
    onAddCard?: (cardId: string) => void;
    onAddWidget?: (widget: Record<string, unknown>) => void;
  }) =>
    open ? (
      <div>
        <button onClick={onClose}>CloseWidget</button>
        <button
          onClick={() => {
            onAddCard?.('hero');
            onClose();
          }}
        >
          AddHeroCard
        </button>
        <button
          onClick={() => {
            onAddWidget?.({
              title: 'New Sensor',
              type: 'value',
              mcuId: 'mcu-1',
              virtualPin: 'V2',
              roomId: 'all',
              accent: 'blue',
            });
            onClose();
          }}
        >
          AddNewWidget
        </button>
      </div>
    ) : null,
}));

vi.mock('../../src/features/presentation/RoomManagerModal.tsx', () => ({
  RoomManagerModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseRoomMgr</button> : null,
}));

vi.mock('../../src/features/hardware/MqttConnectModal.tsx', () => ({
  MqttConnectModal: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>CloseMqtt</button> : null,
}));

vi.mock('../../src/features/hardware/CoreConnectModal.tsx', () => ({
  CoreConnectModal: ({
    open,
    mode,
    onClose,
    coreNode,
    cloudMqtt,
    onOpenMqttConnect,
  }: {
    open: boolean;
    mode: string;
    onClose: () => void;
    coreNode?: { id: string };
    cloudMqtt?: { status: string };
    onOpenMqttConnect?: () => void;
  }) =>
    open ? (
      <div
        data-testid="core-modal"
        data-mode={mode}
        data-core-id={coreNode?.id ?? ''}
        data-broker-status={cloudMqtt?.status ?? ''}
      >
        <button onClick={() => onOpenMqttConnect?.()}>CoreConfigureBroker</button>
        <button onClick={onClose}>CloseCoreModal</button>
      </div>
    ) : null,
}));

vi.mock('../../src/features/overlays/QuickOverlays.tsx', () => ({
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

import App from '../../src/app/App.tsx';

describe('src/App', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the accessible auth boot skeleton while restoring an initial session', async () => {
    mockStoreState.sessionLoading = true;
    mockStoreState.user = null;
    mockStoreState.state = null;
    const { rerender } = render(<App />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-label', 'Checking your session');
    expect(screen.queryByTestId('auth-view')).toBeNull();
    mockStoreState.sessionLoading = false;
    rerender(<App />);
    expect(await screen.findByTestId('auth-view')).toBeInTheDocument();
  });

  it('defaults to light theme when localStorage has no saved theme', async () => {
    mockStoreState.user = null;
    mockStoreState.state = null;
    render(<App />);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(await screen.findByTestId('auth-view')).toBeInTheDocument();
  });

  it('renders AuthView when signed out, loads dark theme from localStorage, and handles full navigation/modals when signed in', async () => {
    window.localStorage.setItem('ruangkit_theme', 'dark');
    mockStoreState.user = null;
    mockStoreState.state = null;

    const { rerender } = render(<App />);
    expect(await screen.findByTestId('auth-view')).toBeInTheDocument();
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    // Signed in with empty cores: no persistent global setup banner; navbar owns Core entry.
    mockStoreState.user = mockUser;
    mockStoreState.state = createMockAppState({ cores: [], members: [] });
    rerender(<App />);
    expect(screen.queryByText(/No RuangKitCore added yet/i)).toBeNull();
    fireEvent.click(await screen.findByText('TopAddCore'));
    expect(await screen.findByTestId('core-modal')).toHaveAttribute('data-mode', 'add');
    fireEvent.click(await screen.findByText('CloseCoreModal'));

    // Signed in with connected and disconnected cores: no persistent global offline banner.
    const connectedState = createMockAppState();
    mockStoreState.state = connectedState;
    rerender(<App />);
    expect(screen.queryByText(/offline\. Connect Core/i)).toBeNull();

    const disconnectedState = createMockAppState();
    disconnectedState.cores[0].name = '';
    disconnectedState.coreStatus.status = 'disconnected';
    mockStoreState.state = disconnectedState;
    rerender(<App />);
    expect(screen.queryByText(/RuangKitCore offline/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect Core' })).toBeNull();

    // Theme canvas shell and flexible main region own the empty-state centering area.
    const appRoot = document.querySelector('.bg-canvas');
    expect(appRoot?.className).toContain('min-h-dvh');
    expect(appRoot?.className).toContain('flex-col');
    expect(document.querySelector('main')?.className).toContain('flex-1');
    expect(document.querySelector('main')?.className).toContain('flex-col');

    // Dashboard navbar actions, add-card modal and draft toggle
    expect(await screen.findByTestId('dashboard-view')).toHaveAttribute('data-cards', '0');
    fireEvent.click(await screen.findByText('TopAddCard'));
    fireEvent.click(await screen.findByText('AddHeroCard'));
    expect(await screen.findByTestId('dashboard-view')).toHaveAttribute('data-cards', '1');
    expect(screen.getByTestId('dashboard-view')).toHaveAttribute('data-custom', 'true');
    expect(screen.getByTestId('dashboard-editing')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('TopCancelEdit'));
    expect(await screen.findByTestId('dashboard-view')).toHaveAttribute('data-cards', '0');
    expect(screen.queryByTestId('dashboard-editing')).toBeNull();
    fireEvent.click(await screen.findByText('DashTherm'));
    expect(mockStoreState.actions.adjustThermostat).toHaveBeenCalledWith(1, false);

    // TopBar modals & localStorage setItem error resilience
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    fireEvent.click(await screen.findByText('ThemeDark'));
    fireEvent.click(await screen.findByText('TopAddCore'));
    fireEvent.click(await screen.findByText('CloseCoreModal'));
    fireEvent.click(await screen.findByText('TopSearch'));
    fireEvent.click(await screen.findByText('SearchToggle'));
    expect(mockStoreState.actions.toggleDevice).toHaveBeenCalledWith('dev-1', 'Search');
    fireEvent.click(await screen.findByText('CloseSearch'));
    fireEvent.click(await screen.findByText('TopRoomMgr'));
    fireEvent.click(await screen.findByText('CloseRoomMgr'));
    fireEvent.click(await screen.findByText('TopMqtt'));
    fireEvent.click(await screen.findByText('CloseMqtt'));
    fireEvent.click(await screen.findByText('TopNotify'));
    fireEvent.click(await screen.findByText('CloseNotify'));

    // Switch through all tabs
    fireEvent.click(await screen.findByText('TabDevices'));
    expect(await screen.findByTestId('devices-view')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('DevicesAddDevice'));
    expect(await screen.findByText('CloseProvision')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('CloseProvision'));
    expect(screen.queryByText('CloseProvision')).toBeNull();

    fireEvent.click(await screen.findByText('TabAuto'));
    expect(await screen.findByTestId('automations-view')).toBeInTheDocument();

    fireEvent.click(await screen.findByText('TabHardware'));
    expect(await screen.findByTestId('hardware-view')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('HwMissingCore'));
    expect(await screen.findByTestId('core-modal')).toHaveAttribute('data-mode', 'add');
    fireEvent.click(await screen.findByText('CloseCoreModal'));
    fireEvent.click(await screen.findByText('HwDefaultCore'));
    fireEvent.click(await screen.findByText('CloseCoreModal'));

    fireEvent.click(await screen.findByText('TabEnergy'));
    expect(await screen.findByTestId('energy-view')).toBeInTheDocument();

    fireEvent.click(await screen.findByText('TabActivity'));
    expect(await screen.findByTestId('activity-view')).toBeInTheDocument();

    fireEvent.click(await screen.findByText('TabDash'));
    expect(await screen.findByTestId('dashboard-view')).toBeInTheDocument();

    fireEvent.click(await screen.findByText('RailProfile'));
    expect(await screen.findByTestId('profile-view')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('ProfMqtt'));
    fireEvent.click(await screen.findByText('CloseMqtt'));
    fireEvent.click(await screen.findByText('ProfCore'));
    fireEvent.click(await screen.findByText('CloseCoreModal'));
    fireEvent.click(await screen.findByText('ProfLogout'));
    expect(mockStoreState.authActions.logout).toHaveBeenCalled();
  });

  it('clears open overlays on logout and falls back to All Rooms after the selected room is deleted', async () => {
    mockStoreState.user = mockUser;
    const state = createMockAppState();
    mockStoreState.state = state;
    const { rerender } = render(<App />);

    fireEvent.click(await screen.findByText('TopNotify'));
    fireEvent.click(await screen.findByText('TopSearch'));
    fireEvent.click(await screen.findByText('TabDevices'));
    fireEvent.click(await screen.findByText('DevicesAddDevice'));
    fireEvent.click(await screen.findByText('TopRoomMgr'));
    fireEvent.click(await screen.findByText('TopMqtt'));
    fireEvent.click(await screen.findByText('TopAddCore'));
    expect(await screen.findByText('CloseNotify')).toBeInTheDocument();
    expect(await screen.findByText('CloseSearch')).toBeInTheDocument();
    expect(await screen.findByText('CloseProvision')).toBeInTheDocument();
    expect(await screen.findByText('CloseRoomMgr')).toBeInTheDocument();
    expect(await screen.findByText('CloseMqtt')).toBeInTheDocument();
    expect(await screen.findByTestId('core-modal')).toBeInTheDocument();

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

    fireEvent.click(await screen.findByText('TabDevices'));
    fireEvent.click(await screen.findByText('SelectRoomOne'));
    expect(await screen.findByTestId('devices-view')).toHaveAttribute('data-selected-room', 'room-1');
    restoredState.rooms = restoredState.rooms.filter((room) => room.id !== 'room-1');
    rerender(<App />);
    expect(await screen.findByTestId('devices-view')).toHaveAttribute('data-selected-room', 'all');
  });

  it('clears the edited Core selection when the Core modal closes', async () => {
    mockStoreState.user = mockUser;
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [createMockCoreNode({ id: 'core-1' }), createMockCoreNode({ id: 'core-2', name: 'Studio Core' })],
    });
    mockStoreState.state = state;
    const { rerender } = render(<App />);
    fireEvent.click(await screen.findByText('RailProfile'));
    fireEvent.click(await screen.findByText('ProfCore'));
    expect(await screen.findByTestId('core-modal')).toHaveAttribute('data-core-id', 'core-1');
    fireEvent.click(await screen.findByText('CloseCoreModal'));

    state.activeCoreId = 'core-2';
    rerender(<App />);
    fireEvent.click(await screen.findByText('ProfCore'));
    expect(await screen.findByTestId('core-modal')).toHaveAttribute('data-core-id', 'core-2');
  });

  it('adds cards through the unified catalog, saves drafts, and confirms reset to zero cards', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mockStoreState.user = mockUser;
    mockStoreState.state = createMockAppState();
    const { unmount } = render(<App />);
    expect(await screen.findByTestId('dashboard-view')).toHaveAttribute('data-cards', '0');

    fireEvent.click(await screen.findByText('TopAddCard'));
    fireEvent.click(await screen.findByText('AddHeroCard'));
    expect(screen.getByTestId('dashboard-view')).toHaveAttribute('data-cards', '1');
    fireEvent.click(await screen.findByText('TopDoneEdit'));
    await waitFor(() => expect(screen.queryByTestId('dashboard-editing')).toBeNull());
    const saved = JSON.parse(
      window.localStorage.getItem('ruangkit.dashboard.layout.v2:user-1:home-1')!
    );
    expect(saved.visibleCards).toEqual(['hero']);
    unmount();

    const second = render(<App />);
    expect(await screen.findByTestId('dashboard-view')).toHaveAttribute('data-cards', '1');
    fireEvent.click(await screen.findByText('TopStartEdit'));
    fireEvent.click(await screen.findByText('TopReset'));
    expect(screen.getByTestId('dashboard-view')).toHaveAttribute('data-cards', '1');
    confirm.mockReturnValue(true);
    fireEvent.click(await screen.findByText('TopReset'));
    expect(screen.getByTestId('dashboard-view')).toHaveAttribute('data-cards', '0');
    fireEvent.click(await screen.findByText('TopDoneEdit'));
    await waitFor(() => expect(screen.queryByTestId('dashboard-editing')).toBeNull());
    const reset = JSON.parse(
      window.localStorage.getItem('ruangkit.dashboard.layout.v2:user-1:home-1')!
    );
    expect(reset.visibleCards).toEqual([]);
    expect(mockStoreState.state.devices.length).toBeGreaterThan(0);
    second.unmount();
  });

  it('does not auto-add existing server widgets but explicitly adds newly created widgets to the draft', async () => {
    mockStoreState.user = mockUser;
    const baseState = createMockAppState();
    mockStoreState.state = baseState;
    const { rerender } = render(<App />);
    expect(await screen.findByTestId('dashboard-view')).toHaveAttribute('data-cards', '0');

    fireEvent.click(await screen.findByText('TopAddCard'));
    fireEvent.click(await screen.findByText('AddNewWidget'));
    expect(mockStoreState.actions.addWidget).toHaveBeenCalled();
    const created = {
      id: 'wgt-new',
      title: 'New Sensor',
      type: 'value' as const,
      mcuId: 'mcu-1',
      virtualPin: 'V2',
      roomId: 'all',
      accent: 'blue' as const,
    };
    mockStoreState.state = { ...baseState, widgets: [...baseState.widgets, created] };
    rerender(<App />);
    await waitFor(() =>
      expect(screen.getByTestId('dashboard-view')).toHaveAttribute('data-cards', '1')
    );
    expect(screen.getByTestId('dashboard-editing')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('TopDoneEdit'));
    const saved = JSON.parse(
      window.localStorage.getItem('ruangkit.dashboard.layout.v2:user-1:home-1')!
    );
    expect(saved.visibleCards).toEqual(['widget:wgt-new']);
  });
  it('wires the Core Cloud Broker prerequisite action to the existing MQTT modal', async () => {
    mockStoreState.user = mockUser;
    mockStoreState.state = createMockAppState();
    render(<App />);
    expect(await screen.findByTestId('dashboard-view')).toBeInTheDocument();

    fireEvent.click(await screen.findByText('TopAddCore'));
    expect(await screen.findByTestId('core-modal')).toHaveAttribute(
      'data-broker-status',
      'connected'
    );
    fireEvent.click(screen.getByText('CoreConfigureBroker'));
    expect(screen.queryByTestId('core-modal')).toBeNull();
    expect(await screen.findByText('CloseMqtt')).toBeInTheDocument();
    fireEvent.click(screen.getByText('CloseMqtt'));
    expect(screen.queryByText('CloseMqtt')).toBeNull();
  });

  it('surfaces all-failed and partial group/scene command feedback in the UI with counts and trace', async () => {
    mockStoreState.user = mockUser;
    mockStoreState.state = {
      ...createMockAppState(),
      lastCommandFeedback: {
        action: 'group:toggle', submitted: 0, skipped: 1, failed: 2,
        traceparent: '00-feedback-test', details: ['OK Lamp: publish failed', 'Bad Lamp: core unavailable'],
      },
    };
    render(<App />);
    const banner = await screen.findByLabelText('Command outcome');
    expect(banner).toHaveTextContent('group:toggle: 0 submitted, 1 skipped, 2 failed.');
    expect(banner).toHaveTextContent('OK Lamp: publish failed');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByLabelText('Command outcome')).toBeNull();
  });

});
