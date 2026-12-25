// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { createMockAppState, createMockCoreNode, mockUser } from '../../../../fixtures/mockAppState';

vi.mock('../../../../../src/components/settings/CoreInstallerCard', () => ({
  CoreInstallerCard: () => <div data-testid="core-installer-card" />,
}));

import { ProfileSettingsView } from '../../../../../src/components/views/ProfileSettingsView';

describe('src/components/views/ProfileSettingsView', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('handles profile editing, member management, 2FA, broker/core actions, and workspace actions', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onUpdateProfile = vi.fn();
    const onAddMember = vi.fn();
    const onRemoveMember = vi.fn();
    const onOpenMqttConnect = vi.fn();
    const onOpenCoreConnect = vi.fn();
    const onSyncCore = vi.fn();
    const onAddCore = vi.fn();
    const onRemoveCore = vi.fn();
    const onResetWorkspace = vi.fn();
    const onLogout = vi.fn();
    const onNotifyError = vi.fn();

    const state = createMockAppState({
      activeCoreId: 'c1',
      cores: [
        createMockCoreNode({ id: 'c1', name: 'Core Hybrid', transportMode: 'hybrid', status: 'connected', zigbeeOnline: true }),
        createMockCoreNode({ id: 'c2', name: 'Core Cloud', transportMode: 'cloud-mqtt', status: 'connected', urlDisplay: '', zigbeeOnline: false }),
        createMockCoreNode({ id: 'c3', name: 'Core Local', transportMode: 'http', status: 'disconnected', urlDisplay: '' }),
      ],
    });

    const { rerender } = render(
      <ProfileSettingsView
        state={state}
        user={mockUser}
        onUpdateProfile={onUpdateProfile}
        onAddMember={onAddMember}
        onRemoveMember={onRemoveMember}
        onOpenMqttConnect={onOpenMqttConnect}
        onOpenCoreConnect={onOpenCoreConnect}
        onSyncCore={onSyncCore}
        onAddCore={onAddCore}
        onRemoveCore={onRemoveCore}
        onResetWorkspace={onResetWorkspace}
        onLogout={onLogout}
        onNotifyError={onNotifyError}
      />
    );

    // Edit profile validation + save
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Profile email'), { target: { value: 'invalid' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save' }).closest('form')!);
    expect(screen.getByText('Name min 2 characters.')).toBeInTheDocument();
    expect(screen.getByText('Valid email required.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Raka Updated' } });
    fireEvent.change(screen.getByLabelText('Profile email'), { target: { value: 'raka2@ruangkit.io' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save' }).closest('form')!);
    expect(onUpdateProfile).toHaveBeenCalledWith({
      name: 'Raka Updated',
      email: 'raka2@ruangkit.io',
    });
    expect(screen.getByText('Saved')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.queryByText('Saved')).toBeNull();

    // Add member validation + submit
    fireEvent.click(screen.getByRole('button', { name: 'Add member' }));
    const memInput = screen.getByLabelText('Member name');
    fireEvent.submit(memInput.closest('form')!);
    expect(screen.getByText('Name min 2 characters.')).toBeInTheDocument();

    fireEvent.change(memInput, { target: { value: 'Bima Surya' } });
    fireEvent.change(screen.getByDisplayValue('Member'), { target: { value: 'Guest' } });
    fireEvent.submit(memInput.closest('form')!);
    expect(onAddMember).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Bima Surya',
        email: 'bima.surya@ruangkit.io',
        role: 'Guest',
        locationLabel: 'Core Hybrid',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove Nadia Kusuma' }));
    expect(onRemoveMember).toHaveBeenCalledWith('mem-2');

    // 2FA is clearly disabled until real enrollment and login challenge support exists.
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Toggle 2FA' })).toBeNull();

    const configureButtons = screen.getAllByRole('button', { name: 'Configure' });
    fireEvent.click(configureButtons[0]);
    expect(onOpenMqttConnect).toHaveBeenCalledTimes(1);

    fireEvent.click(configureButtons[1]);
    expect(onOpenCoreConnect).toHaveBeenCalledWith('c1');

    fireEvent.click(screen.getByRole('button', { name: 'Sync Core Hybrid' }));
    expect(onSyncCore).toHaveBeenCalledWith('c1');

    fireEvent.click(screen.getByRole('button', { name: 'Remove Core Hybrid' }));
    expect(onRemoveCore).toHaveBeenCalledWith('c1');

    fireEvent.click(screen.getByRole('button', { name: /Core$/i }));
    expect(onAddCore).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
    expect(onResetWorkspace).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Sign out/i }));
    expect(onLogout).toHaveBeenCalledTimes(1);

    // Empty cores, empty cloudMqtt brokerUrl, fallback home name
    const emptyCoreState = createMockAppState({
      cores: [],
      members: [],
      homes: [],
      cloudMqtt: {
        status: 'unconfigured',
        brokerUrl: '',
        usernameSet: false,
        clientGroup: 'g',
        useSharedSub: true,
        connectedCoreKeys: [],
        messageCount: 0,
      },
    });
    rerender(
      <ProfileSettingsView
        state={emptyCoreState}
        user={mockUser}
        onUpdateProfile={onUpdateProfile}
        onAddMember={onAddMember}
        onRemoveMember={onRemoveMember}
        onOpenMqttConnect={onOpenMqttConnect}
        onOpenCoreConnect={onOpenCoreConnect}
        onSyncCore={onSyncCore}
        onAddCore={onAddCore}
        onRemoveCore={onRemoveCore}
        onResetWorkspace={onResetWorkspace}
        onLogout={onLogout}
        onNotifyError={onNotifyError}
      />
    );

    expect(screen.getByText('No Core nodes saved yet.')).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Core' }));
    expect(onAddCore).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Add member' }));
    fireEvent.change(screen.getByLabelText('Member name'), { target: { value: 'Clara' } });
    fireEvent.submit(screen.getByLabelText('Member name').closest('form')!);
    expect(onAddMember).toHaveBeenLastCalledWith(
      expect.objectContaining({ locationLabel: 'Home' })
    );
  });

  it('syncs edited profile inputs with refreshed profile data and sanitizes generated emails', () => {
    const onAddMember = vi.fn();
    const props = {
      state: createMockAppState(),
      user: mockUser,
      onUpdateProfile: vi.fn(),
      onAddMember,
      onRemoveMember: vi.fn(),
      onOpenMqttConnect: vi.fn(),
      onOpenCoreConnect: vi.fn(),
      onSyncCore: vi.fn(),
      onAddCore: vi.fn(),
      onRemoveCore: vi.fn(),
      onResetWorkspace: vi.fn(),
      onLogout: vi.fn(),
      onNotifyError: vi.fn(),
    };
    const { rerender } = render(<ProfileSettingsView {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Unsaved' } });
    rerender(
      <ProfileSettingsView
        {...props}
        state={{ ...props.state, profile: { ...props.state.profile, name: 'Updated Profile', email: 'updated@example.com' } }}
      />
    );
    expect(screen.getByLabelText('Profile name')).toHaveValue('Updated Profile');
    expect(screen.getByLabelText('Profile email')).toHaveValue('updated@example.com');

    fireEvent.click(screen.getByRole('button', { name: 'Add member' }));
    fireEvent.change(screen.getByLabelText('Member name'), { target: { value: "Ava O'Neil!" } });
    fireEvent.submit(screen.getByLabelText('Member name').closest('form')!);
    expect(onAddMember).toHaveBeenCalledWith(expect.objectContaining({ email: 'ava.o.neil@ruangkit.io' }));
  });

  it('cancels a destructive workspace reset when confirmation is declined', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onResetWorkspace = vi.fn();
    render(
      <ProfileSettingsView
        state={createMockAppState()}
        user={mockUser}
        onUpdateProfile={vi.fn()}
        onAddMember={vi.fn()}
        onRemoveMember={vi.fn()}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onAddCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={onResetWorkspace}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
    expect(confirm).toHaveBeenCalled();
    expect(onResetWorkspace).not.toHaveBeenCalled();
  });
});
