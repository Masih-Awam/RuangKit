// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { createMockAppState, createMockCoreNode, mockUser } from '../../fixtures/mockAppState.ts';

vi.mock('../../../src/features/profile/CoreInstallerCard.tsx', () => ({
  CoreInstallerCard: () => <div data-testid="core-installer-card" />,
}));

import { ProfileSettingsView } from '../../../src/features/profile/ProfileSettingsView.tsx';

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

    // Nonfunctional 2FA placeholder is removed from Gateway.
    expect(screen.queryByText(/2FA/i)).toBeNull();
    expect(screen.queryByText('Coming soon')).toBeNull();

    const configureButtons = screen.getAllByRole('button', { name: 'Configure' });
    fireEvent.click(configureButtons[0]);
    expect(onOpenMqttConnect).toHaveBeenCalledTimes(1);

    fireEvent.click(configureButtons[1]);
    expect(onOpenCoreConnect).toHaveBeenCalledWith('c1');

    fireEvent.click(screen.getByRole('button', { name: 'Sync Core Hybrid' }));
    expect(onSyncCore).toHaveBeenCalledWith('c1');

    fireEvent.click(screen.getByRole('button', { name: 'Remove Core Hybrid' }));
    expect(onRemoveCore).toHaveBeenCalledWith('c1');
    expect(screen.queryByRole('button', { name: /Core$/i })).toBeNull();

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
        onRemoveCore={onRemoveCore}
        onResetWorkspace={onResetWorkspace}
        onLogout={onLogout}
        onNotifyError={onNotifyError}
      />
    );

    expect(screen.getByText('No Core nodes saved yet.')).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Core' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Core$/i })).toBeNull();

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

describe('ProfileSettingsView pagination', () => {
  it('paginates members and Core nodes independently when lists grow', () => {
    const base = createMockAppState();
    const state = createMockAppState({
      members: Array.from({ length: 20 }, (_, index) => ({
        ...base.members[0],
        id: `pg-member-${index}`,
        name: `Member ${index + 1}`,
        role: index === 0 ? ('Administrator' as const) : ('Member' as const),
      })),
      cores: Array.from({ length: 10 }, (_, index) =>
        createMockCoreNode({ id: `pg-core-${index}`, name: `Core ${index + 1}` })
      ),
      activeCoreId: 'pg-core-0',
    });
    render(
      <ProfileSettingsView
        state={state}
        user={mockUser}
        onUpdateProfile={vi.fn()}
        onAddMember={vi.fn()}
        onRemoveMember={vi.fn()}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={vi.fn()}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    const access = screen.getByRole('heading', { name: 'Access' }).closest('section')!;
    const gateway = screen.getByRole('heading', { name: 'Gateway' }).closest('section')!;
    expect(within(access).getByText('20 total')).toBeInTheDocument();
    expect(within(access).getByText('1/3')).toBeInTheDocument();
    expect(within(access).getByText('Member 8')).toBeInTheDocument();
    expect(within(access).queryByText('Member 9')).toBeNull();
    fireEvent.click(within(access).getByRole('button', { name: 'Next' }));
    expect(within(access).getByText('2/3')).toBeInTheDocument();
    expect(within(access).getByText('Member 9')).toBeInTheDocument();

    expect(within(gateway).getByText('10 total')).toBeInTheDocument();
    expect(within(gateway).getByText('1/2')).toBeInTheDocument();
    expect(within(gateway).getByText(/Core 6/)).toBeInTheDocument();
    expect(within(gateway).queryByText(/Core 7/)).toBeNull();
    fireEvent.click(within(gateway).getByRole('button', { name: 'Next' }));
    expect(within(gateway).getByText('2/2')).toBeInTheDocument();
    expect(within(gateway).getByText(/Core 7/)).toBeInTheDocument();
  });
});
