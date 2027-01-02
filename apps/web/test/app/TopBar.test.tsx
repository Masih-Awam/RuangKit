// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TopBar } from '../../src/app/TopBar.tsx';
import type { CoreNode } from '@ruangkit/contracts';
import { createMockAppState, createMockCoreNode } from '../fixtures/mockAppState.ts';

describe('src/components/TopBar', () => {
  it('handles room dropdown, core dropdown menu, live/offline states, theme toggle, and notifications', () => {
    const onSelectCore = vi.fn();
    const onOpenAddCore = vi.fn();
    const onOpenCoreSettings = vi.fn();
    const onSelectRoom = vi.fn();
    const onOpenSearch = vi.fn();
    const onOpenRoomManager = vi.fn();
    const onOpenMqttConnect = vi.fn();
    const onOpenNotifications = vi.fn();
    const onSelectTab = vi.fn();
    const onChangeTheme = vi.fn();
    const onOpenAddCard = vi.fn();
    const onStartDashboardEdit = vi.fn();
    const onDoneDashboardEdit = vi.fn();
    const onCancelDashboardEdit = vi.fn();
    const onResetDashboard = vi.fn();

    const rooms = createMockAppState().rooms;
    const core1 = createMockCoreNode({ id: 'c1', name: 'Alpha', status: 'connected', urlDisplay: 'https://alpha' });
    const core2 = createMockCoreNode({ id: 'c2', name: 'Beta', status: 'disconnected', urlDisplay: '' });

    const { rerender } = render(
      <TopBar
        cores={[core1, core2]}
        activeCoreId="c1"
        onSelectCore={onSelectCore}
        onOpenAddCore={onOpenAddCore}
        onOpenCoreSettings={onOpenCoreSettings}
        rooms={rooms}
        selectedRoomId="room-1"
        onSelectRoom={onSelectRoom}
        onOpenSearch={onOpenSearch}
        onOpenRoomManager={onOpenRoomManager}
        wsStatus="open"
        cloudMqttStatus={{
          status: 'connected',
          brokerUrl: 'mqtts://broker',
          usernameSet: true,
          clientGroup: 'g',
          useSharedSub: true,
          connectedCoreKeys: [],
          messageCount: 1,
        }}
        onOpenMqttConnect={onOpenMqttConnect}
        unreadNotifications={3}
        onOpenNotifications={onOpenNotifications}
        onSelectTab={onSelectTab}
        activeTab="dashboard"
        dashboardEditing={false}
        dashboardDirty
        onOpenAddCard={onOpenAddCard}
        onStartDashboardEdit={onStartDashboardEdit}
        onDoneDashboardEdit={onDoneDashboardEdit}
        onCancelDashboardEdit={onCancelDashboardEdit}
        onResetDashboard={onResetDashboard}
        profileAvatar="raka"
        theme="light"
        onChangeTheme={onChangeTheme}
      />
    );

    fireEvent.click(screen.getByText('RuangKit'));
    expect(onSelectTab).toHaveBeenCalledWith('dashboard');

    // Room dropdown shows current room, switches rooms, and opens room manager.
    const roomSelector = screen.getByRole('button', { name: 'Room selector (Living Room)' });
    expect(roomSelector).toHaveTextContent('Living Room');
    fireEvent.click(roomSelector);
    expect(screen.getByRole('menu', { name: 'Room selector menu' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'All Rooms' }));
    expect(onSelectRoom).toHaveBeenCalledWith('all');
    expect(screen.queryByRole('menu', { name: 'Room selector menu' })).toBeNull();
    fireEvent.click(roomSelector);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Kitchen' }));
    expect(onSelectRoom).toHaveBeenCalledWith('room-2');
    fireEvent.click(roomSelector);
    fireEvent.click(screen.getByRole('menuitem', { name: /Rooms & Groups/i }));
    expect(onOpenRoomManager).toHaveBeenCalledTimes(1);

    // Open & close via backdrop
    const selectorBtn = screen.getByRole('button', { name: 'Core selector (Alpha)' });
    fireEvent.click(selectorBtn);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(document.querySelector('.fixed.inset-0')!);
    expect(screen.queryByRole('menu')).toBeNull();

    // Open & select core2
    fireEvent.click(selectorBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: /Beta/i }));
    expect(onSelectCore).toHaveBeenCalledWith('c2');
    expect(onSelectRoom).toHaveBeenCalledWith('all');

    // Open & click Core settings
    fireEvent.click(selectorBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: /Core settings/i }));
    expect(onOpenCoreSettings).toHaveBeenCalledWith('c1');

    // Open & click Add Core
    fireEvent.click(selectorBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: /Add Core/i }));
    expect(onOpenAddCore).toHaveBeenCalledTimes(1);

    // Action buttons
    fireEvent.click(screen.getByRole('button', { name: 'Search devices, nodes, and scenes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(onOpenSearch).toHaveBeenCalledTimes(2);

    // Add Device is owned by DevicesView, never by the global TopBar.
    expect(screen.queryByRole('button', { name: 'Add Device' })).toBeNull();
    expect(screen.queryByText('Add Device')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cloud MQTT Broker' }));
    expect(onOpenMqttConnect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('topbar-connection-utilities').className).not.toContain('hidden');

    expect(screen.queryByRole('button', { name: 'Core Installer & Settings' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    expect(onSelectTab).toHaveBeenCalledWith('profile');

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(onOpenNotifications).toHaveBeenCalledTimes(1);
    expect(screen.getByText('3')).toBeInTheDocument();

    // Dashboard actions live in the existing navbar.
    fireEvent.click(screen.getByRole('button', { name: 'Add Card' }));
    expect(onOpenAddCard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    expect(onStartDashboardEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Reset Dashboard' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    fireEvent.click(screen.getByRole('button', { name: 'Light mode' }));
    expect(onChangeTheme).toHaveBeenCalledWith('dark');
    expect(onChangeTheme).toHaveBeenCalledWith('light');

    // Empty cores, profile tab, dark theme, offline broker
    rerender(
      <TopBar
        cores={[core2]}
        activeCoreId="c2"
        onSelectCore={onSelectCore}
        onOpenAddCore={onOpenAddCore}
        rooms={rooms}
        selectedRoomId="all"
        onSelectRoom={onSelectRoom}
        onOpenSearch={onOpenSearch}
        onOpenRoomManager={onOpenRoomManager}
        wsStatus="open"
        cloudMqttStatus={{
          status: 'connected',
          brokerUrl: '',
          usernameSet: false,
          clientGroup: 'g',
          useSharedSub: true,
          connectedCoreKeys: [],
          messageCount: 0,
        }}
        onOpenMqttConnect={onOpenMqttConnect}
        unreadNotifications={0}
        onOpenNotifications={onOpenNotifications}
        onSelectTab={onSelectTab}
        activeTab="profile"
        profileAvatar="raka"
        theme="dark"
        onChangeTheme={onChangeTheme}
      />
    );
    expect(screen.getByRole('button', { name: 'Room selector (All Rooms)' })).toBeInTheDocument();
    expect(screen.queryByTestId('topbar-dashboard-actions')).toBeNull();

    rerender(
      <TopBar
        cores={[]}
        activeCoreId="none"
        onSelectCore={onSelectCore}
        onOpenAddCore={onOpenAddCore}
        rooms={[]}
        selectedRoomId="all"
        onSelectRoom={onSelectRoom}
        onOpenSearch={onOpenSearch}
        onOpenRoomManager={onOpenRoomManager}
        wsStatus="closed"
        cloudMqttStatus={{
          status: 'disconnected',
          brokerUrl: '',
          usernameSet: false,
          clientGroup: 'g',
          useSharedSub: true,
          connectedCoreKeys: [],
          messageCount: 0,
        }}
        onOpenMqttConnect={onOpenMqttConnect}
        unreadNotifications={0}
        onOpenNotifications={onOpenNotifications}
        onSelectTab={onSelectTab}
        activeTab="profile"
        profileAvatar="raka"
        theme="dark"
        onChangeTheme={onChangeTheme}
      />
    );

    expect(screen.queryByRole('button', { name: 'Core selector (No Core)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Core' }));
    expect(onOpenAddCore).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('shows direct edit, reset, cancel, and done actions in the navbar while editing dashboard', () => {
    const onDoneDashboardEdit = vi.fn();
    const onCancelDashboardEdit = vi.fn();
    const onResetDashboard = vi.fn();
    const onOpenAddCard = vi.fn();
    render(
      <TopBar
        cores={[]}
        activeCoreId="none"
        onSelectCore={vi.fn()}
        onOpenAddCore={vi.fn()}
        rooms={[]}
        selectedRoomId="all"
        onSelectRoom={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenRoomManager={vi.fn()}
        wsStatus="open"
        onOpenMqttConnect={vi.fn()}
        unreadNotifications={0}
        onOpenNotifications={vi.fn()}
        onSelectTab={vi.fn()}
        activeTab="dashboard"
        dashboardEditing
        dashboardDirty
        onOpenAddCard={onOpenAddCard}
        onStartDashboardEdit={vi.fn()}
        onDoneDashboardEdit={onDoneDashboardEdit}
        onCancelDashboardEdit={onCancelDashboardEdit}
        onResetDashboard={onResetDashboard}
        profileAvatar="raka"
        theme="light"
        onChangeTheme={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Edit Dashboard' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Card' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel dashboard edits' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done editing dashboard' }));
    expect(onOpenAddCard).toHaveBeenCalledTimes(1);
    expect(onResetDashboard).toHaveBeenCalledTimes(1);
    expect(onCancelDashboardEdit).toHaveBeenCalledTimes(1);
    expect(onDoneDashboardEdit).toHaveBeenCalledTimes(1);
  });

  it('F07: separates selected Core styling from offline connectivity styling in pill and menu', () => {
    const cores: CoreNode[] = [
      createMockCoreNode({
        id: 'core-off',
        name: 'Retired Core',
        coreKey: 'key_off',
        transportMode: 'http',
        status: 'disconnected',
      }),
      createMockCoreNode({
        id: 'core-on',
        name: 'Active Core',
        coreKey: 'key_on',
        transportMode: 'http',
        status: 'connected',
      }),
    ];

    render(
      <TopBar
        cores={cores}
        activeCoreId="core-off"
        onSelectCore={vi.fn()}
        onOpenAddCore={vi.fn()}
        rooms={[]}
        selectedRoomId="all"
        onSelectRoom={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenRoomManager={vi.fn()}
        wsStatus="open"
        onOpenMqttConnect={vi.fn()}
        unreadNotifications={0}
        onOpenNotifications={vi.fn()}
        onSelectTab={vi.fn()}
        activeTab="dashboard"
        profileAvatar="raka"
        theme="light"
        onChangeTheme={vi.fn()}
      />
    );

    const pill = screen.getByRole('button', { name: 'Core selector (Retired Core)' });
    expect(pill).toHaveTextContent('Retired Core');
    expect(pill.querySelector('.bg-error-solid')).not.toBeNull();
    expect(pill.querySelector('.bg-accent')).toBeNull();

    fireEvent.click(pill);
    const retiredMenuItem = screen.getByRole('menuitem', { name: /Retired Core/i });
    expect(retiredMenuItem.className).not.toContain('bg-selected');
    expect(retiredMenuItem).toHaveTextContent('Offline');
    expect(retiredMenuItem.querySelector('[aria-label="Selected Core"]')).not.toBeNull();
    expect(retiredMenuItem.querySelector('.bg-error-solid')).not.toBeNull();
  });
});
