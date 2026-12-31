// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState, AuthUser } from '@ruangkit/contracts';
import type { NavTab } from '../../src/shared/navigation.ts';
import { createMockAppState, mockUser } from '../fixtures/mockAppState.ts';

function createStore() {
  const state: AppState = createMockAppState();
  const user: AuthUser | null = mockUser;
  const actionNames = [
    'addAutomation', 'addCore', 'addDeviceGroup', 'addMember', 'addRoom', 'addScene',
    'addWidget', 'adjustThermostat', 'clearCoreLogs', 'configureCloudMqtt', 'configureCore',
    'configureTuyaCloud', 'connectTuyaLocal', 'deleteAutomation', 'deleteDevice',
    'deleteDeviceGroup', 'deleteRoom', 'deleteScene', 'discoverTuyaLocal', 'inspectCoreDb',
    'markAllNotificationsRead', 'provisionDevice', 'publishMqtt', 'refreshCloudDevice',
    'removeCore', 'removeMember', 'removeWidget', 'resetWorkspace', 'runCoreConsole',
    'runScene', 'selectCore', 'setDeviceLevel', 'startZigbeePermitJoin', 'syncCloud',
    'syncCore', 'testRunAutomation', 'toggleAutomation', 'toggleDevice',
    'toggleFavoriteDevice', 'toggleGroup', 'toggleThermostat', 'updateProfile',
    'updateVirtualPin', 'updateWidget',
  ] as const;
  return {
    token: 'test-token',
    user,
    state,
    wsStatus: 'open' as const,
    sessionLoading: false,
    authLoading: false,
    authProblem: null,
    commandResult: null,
    toasts: [],
    dismissToast: vi.fn(),
    notifyFormError: vi.fn(),
    authActions: {
      login: vi.fn(async () => true),
      register: vi.fn(async () => true),
      logout: vi.fn(async () => {}),
      clearAuthError: vi.fn(),
    },
    actions: Object.fromEntries(actionNames.map((name) => [name, vi.fn()])),
  };
}

async function renderFreshApp(store: ReturnType<typeof createStore>) {
  vi.doMock('../../src/app/useRuangKitStore.ts', () => ({
    useRuangKitStore: () => store,
  }));
  vi.doMock('../../src/app/TopBar.tsx', () => ({
    TopBar: ({
      onOpenMqttConnect,
      onSelectTab,
    }: {
      onOpenMqttConnect: () => void;
      onSelectTab: (tab: NavTab) => void;
    }) => (
      <div>
        <button type="button" onClick={onOpenMqttConnect}>Open MQTT</button>
        <button type="button" onClick={() => onSelectTab('energy')}>Open Energy</button>
        <button type="button" onClick={() => onSelectTab('dashboard')}>Open Dashboard</button>
      </div>
    ),
  }));
  vi.doMock('../../src/app/SidebarRail.tsx', () => ({
    SidebarRail: ({ onSelectTab }: { onSelectTab: (tab: NavTab) => void }) => (
      <button type="button" onClick={() => onSelectTab('activity')}>Rail Activity</button>
    ),
  }));
  vi.doMock('../../src/shared/ui/ToastContainer.tsx', () => ({
    ToastContainer: () => <div data-testid="toast-container" />,
  }));
  vi.doMock('../../src/features/auth/AuthView.tsx', () => ({
    AuthView: () => <div data-testid="auth-view" />,
  }));
  vi.doMock('../../src/features/dashboard/DashboardView.tsx', () => ({
    DashboardView: () => <div data-testid="dashboard-view" />,
  }));
  vi.doMock('../../src/features/devices/DevicesView.tsx', () => ({
    DevicesView: () => <div data-testid="devices-view" />,
  }));
  vi.doMock('../../src/features/automations/AutomationsView.tsx', () => ({
    AutomationsView: () => <div data-testid="automations-view" />,
  }));
  vi.doMock('../../src/features/hardware/HardwareHubView.tsx', () => ({
    HardwareHubView: () => <div data-testid="hardware-view" />,
  }));
  vi.doMock('../../src/features/activity/ActivityView.tsx', () => ({
    ActivityView: () => <div data-testid="activity-view" />,
  }));
  vi.doMock('../../src/features/profile/ProfileSettingsView.tsx', () => ({
    ProfileSettingsView: () => <div data-testid="profile-view" />,
  }));
  vi.doMock('../../src/features/devices/ProvisionModal.tsx', () => ({
    ProvisionModal: () => <div data-testid="provision-modal" />,
  }));
  vi.doMock('../../src/features/presentation/WidgetBuilderModal.tsx', () => ({
    WidgetBuilderModal: () => null,
  }));
  vi.doMock('../../src/features/presentation/RoomManagerModal.tsx', () => ({
    RoomManagerModal: () => null,
  }));
  vi.doMock('../../src/features/hardware/CoreConnectModal.tsx', () => ({
    CoreConnectModal: () => null,
  }));
  vi.doMock('../../src/features/overlays/QuickOverlays.tsx', () => ({
    NotificationsDrawer: () => null,
    QuickSearchModal: () => null,
  }));

  const { default: App } = await import('../../src/app/App.tsx');
  return render(<App />);
}

describe('App lazy modal and route recovery', () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.doMock('../../src/features/energy/EnergyView.tsx', () => ({
      EnergyView: () => <div data-testid="energy-view" />,
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock('../../src/features/hardware/MqttConnectModal.tsx');
    vi.doUnmock('../../src/features/energy/EnergyView.tsx');
  });

  it('allows dismissing a pending modal chunk skeleton without opening the late modal afterwards', async () => {
    let resolveChunk!: (module: { MqttConnectModal: () => ReactElement }) => void;
    const pendingChunk = new Promise<{ MqttConnectModal: () => ReactElement }>((resolve) => {
      resolveChunk = resolve;
    });
    vi.doMock('../../src/features/hardware/MqttConnectModal.tsx', () => pendingChunk);

    await renderFreshApp(createStore());
    expect(await screen.findByTestId('dashboard-view')).toBeInTheDocument();

    const trigger = screen.getByRole('button', { name: 'Open MQTT' });
    trigger.focus();
    fireEvent.click(trigger);

    // Real modal loading dialog is present, focusable and traps focus away from background triggers.
    const loadingDialog = await screen.findByRole('dialog', { name: 'Loading Cloud Broker' });
    expect(loadingDialog).toHaveAttribute('aria-modal', 'true');
    const closeButton = screen.getByRole('button', { name: 'Close dialog' });
    expect(closeButton).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(closeButton).toHaveFocus();

    // Close via the real Close button while the import is still pending.
    fireEvent.click(closeButton);
    expect(screen.queryByRole('dialog', { name: 'Loading Cloud Broker' })).toBeNull();
    expect(screen.getByTestId('dashboard-view')).toBeInTheDocument();

    // Reopen while still pending, then dismiss via Escape.
    fireEvent.click(screen.getByRole('button', { name: 'Open MQTT' }));
    expect(await screen.findByRole('dialog', { name: 'Loading Cloud Broker' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Loading Cloud Broker' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open MQTT' })).toHaveFocus();

    // Resolving after dismissal must not open the closed modal unexpectedly.
    await act(async () => {
      resolveChunk({
        MqttConnectModal: () => <div data-testid="late-mqtt-modal">Late MQTT</div>,
      });
      await pendingChunk;
    });
    expect(screen.queryByTestId('late-mqtt-modal')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Loading Cloud Broker' })).toBeNull();
  });

  it('recovers rejected modal imports with reload or close instead of a misleading retry', async () => {
    vi.doMock('../../src/features/hardware/MqttConnectModal.tsx', () =>
      Promise.reject(new Error('Failed to fetch dynamically imported module'))
    );

    await renderFreshApp(createStore());
    const mqttTrigger = await screen.findByRole('button', { name: 'Open MQTT' });
    mqttTrigger.focus();
    fireEvent.click(mqttTrigger);

    const errorDialog = await screen.findByRole('alertdialog', {
      name: 'Cloud Broker dialog failed to load',
    });
    expect(errorDialog).toHaveAttribute('aria-modal', 'true');
    expect(errorDialog.className).not.toContain('pointer-events-none');
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-view')).toBeInTheDocument();

    // Close returns to the underlying screen without reloading.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open MQTT' })).toHaveFocus();

    // React.lazy caches the rejected promise; reopening still shows a bounded recoverable dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Open MQTT' }));
    expect(
      await screen.findByRole('alertdialog', { name: 'Cloud Broker dialog failed to load' })
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('dashboard-view')).toBeInTheDocument();
  });

  it('offers reload-only section recovery for rejected route chunks and recovers by switching sections', async () => {
    vi.doMock('../../src/features/energy/EnergyView.tsx', () =>
      Promise.reject(new Error('route chunk failed'))
    );

    await renderFreshApp(createStore());
    fireEvent.click(await screen.findByRole('button', { name: 'Open Energy' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This section failed to load.');
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();

    // Shell navigation stays mounted, so switching sections remounts and recovers the route boundary.
    fireEvent.click(screen.getByRole('button', { name: 'Open Dashboard' }));
    expect(await screen.findByTestId('dashboard-view')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
