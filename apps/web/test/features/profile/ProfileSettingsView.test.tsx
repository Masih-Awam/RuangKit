// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createMockAppState, createMockCoreNode, mockUser } from '../../fixtures/mockAppState.ts';

vi.mock('../../../src/features/profile/CoreInstallerCard.tsx', () => ({
  CoreInstallerCard: ({ defaultExpanded }: { defaultExpanded?: boolean }) => (
    <div data-testid="core-installer-card" data-expanded={String(Boolean(defaultExpanded))} />
  ),
}));

import { ProfileSettingsView } from '../../../src/features/profile/ProfileSettingsView.tsx';

describe('src/features/profile/ProfileSettingsView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders read-only Nexus Account tab with theme toggle and sign out, removing legacy access & profile edit', () => {
    const onChangeTheme = vi.fn();
    const onLogout = vi.fn();
    const state = createMockAppState();

    render(
      <ProfileSettingsView
        section="account"
        state={state}
        user={mockUser}
        theme="light"
        onChangeTheme={onChangeTheme}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={vi.fn()}
        onLogout={onLogout}
        onNotifyError={vi.fn()}
      />
    );

    expect(screen.getByText(mockUser.name)).toBeInTheDocument();
    expect(screen.getByText(mockUser.email)).toBeInTheDocument();
    expect(screen.getByText('Masih Awam Nexus')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByText('Access')).toBeNull();
    expect(screen.queryByText('Administrator')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Dark/i }));
    expect(onChangeTheme).toHaveBeenCalledWith('dark');

    fireEvent.click(screen.getByRole('button', { name: /Sign out/i }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('renders Connections tab with Add Core, human-readable status, Cloud MQTT, and collapsible CoreInstallerCard', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onOpenMqttConnect = vi.fn();
    const onOpenAddCore = vi.fn();
    const onOpenCoreConnect = vi.fn();
    const onSyncCore = vi.fn();
    const onRemoveCore = vi.fn();

    const state = createMockAppState({
      activeCoreId: 'c1',
      cores: [
        createMockCoreNode({ id: 'c1', name: 'Core Hybrid', transportMode: 'hybrid', status: 'connected', deviceCount: 4, zigbeeOnline: true }),
        createMockCoreNode({ id: 'c2', name: 'Core Local', transportMode: 'http', status: 'disconnected', deviceCount: 1, urlDisplay: '' }),
      ],
    });

    render(
      <ProfileSettingsView
        section="connections"
        state={state}
        user={mockUser}
        onOpenMqttConnect={onOpenMqttConnect}
        onOpenAddCore={onOpenAddCore}
        onOpenCoreConnect={onOpenCoreConnect}
        onSyncCore={onSyncCore}
        onRemoveCore={onRemoveCore}
        onResetWorkspace={vi.fn()}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('Offline')).toBeInTheDocument();
    expect(screen.getByText('4 devices')).toBeInTheDocument();
    expect(screen.getByText('1 device')).toBeInTheDocument();
    expect(screen.getByTestId('core-installer-card').getAttribute('data-expanded')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: /Add Core/i }));
    expect(onOpenAddCore).toHaveBeenCalledTimes(1);

    const configureButtons = screen.getAllByRole('button', { name: 'Configure' });
    fireEvent.click(configureButtons[0]);
    expect(onOpenCoreConnect).toHaveBeenCalledWith('c1');

    fireEvent.click(configureButtons[2]);
    expect(onOpenMqttConnect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Sync Core Hybrid' }));
    expect(onSyncCore).toHaveBeenCalledWith('c1');

    fireEvent.click(screen.getByRole('button', { name: 'Remove Core Hybrid' }));
    expect(onRemoveCore).toHaveBeenCalledWith('c1');
  });

  it('renders Workspace tab with owner-only Danger Zone reset', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onResetWorkspace = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            role: 'owner',
            members: [{ userId: mockUser.id, name: mockUser.name, email: mockUser.email, role: 'owner', joinedAt: '2027-01-01T00:00:00.000Z' }],
            invitations: [],
          }),
          { status: 200 }
        )
      )
    );

    render(
      <ProfileSettingsView
        section="workspace"
        state={createMockAppState()}
        user={mockUser}
        token="tok-1"
        workspaces={[{ id: mockUser.id, name: 'Personal', role: 'owner', ownerUserId: mockUser.id }]}
        activeWorkspaceId={mockUser.id}
        pendingInvitations={[]}
        onSwitchWorkspace={vi.fn()}
        onRefreshWorkspaces={vi.fn(async () => {})}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={onResetWorkspace}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    expect(await screen.findByText('Danger Zone')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Reset Workspace/i }));
    expect(onResetWorkspace).toHaveBeenCalledTimes(1);
  });

  it('fails closed on workspace switch: clears stale state/tokens, hides owner actions until verified, and ignores stale responses', async () => {
    let resolveWsA!: (res: Response) => void;
    let resolveWsB!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspaces/ws-a/members')) {
          return new Promise<Response>((res) => { resolveWsA = res; });
        }
        return new Promise<Response>((res) => { resolveWsB = res; });
      })
    );

    const workspaces = [
      { id: 'ws-a', name: 'Workspace A', role: 'owner' as const, ownerUserId: 'u1' },
      { id: 'ws-b', name: 'Workspace B', role: 'collaborator' as const, ownerUserId: 'u2' },
    ];

    const { rerender } = render(
      <ProfileSettingsView
        section="workspace"
        state={createMockAppState()}
        user={mockUser}
        token="tok-1"
        workspaces={workspaces}
        activeWorkspaceId="ws-a"
        pendingInvitations={[]}
        onSwitchWorkspace={vi.fn()}
        onRefreshWorkspaces={vi.fn(async () => {})}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={vi.fn()}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    // Before ws-a resolves, owner actions must NOT be exposed
    expect(screen.queryByText('Danger Zone')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Invite$/i })).toBeNull();

    // Switch to ws-b before ws-a resolves
    rerender(
      <ProfileSettingsView
        section="workspace"
        state={createMockAppState()}
        user={mockUser}
        token="tok-1"
        workspaces={workspaces}
        activeWorkspaceId="ws-b"
        pendingInvitations={[]}
        onSwitchWorkspace={vi.fn()}
        onRefreshWorkspaces={vi.fn(async () => {})}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={vi.fn()}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    // Resolve stale ws-a response as owner — must be ignored!
    resolveWsA(
      new Response(
        JSON.stringify({
          role: 'owner',
          members: [{ userId: 'u1', name: 'Alice', email: 'a@example.com', role: 'owner', joinedAt: '2027-01-01T00:00:00Z' }],
          invitations: [],
        }),
        { status: 200 }
      )
    );
    await Promise.resolve();
    expect(screen.queryByText('Danger Zone')).toBeNull();
    expect(screen.queryByText('Alice')).toBeNull();

    // Resolve ws-b as collaborator — shows Leave Workspace, never Danger Zone
    resolveWsB(
      new Response(
        JSON.stringify({
          role: 'collaborator',
          members: [{ userId: 'u2', name: 'Bob', email: 'b@example.com', role: 'owner', joinedAt: '2027-01-01T00:00:00Z' }],
          invitations: [],
        }),
        { status: 200 }
      )
    );
    expect(await screen.findByText('Bob')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Leave Workspace/i })).toBeInTheDocument();
    expect(screen.queryByText('Danger Zone')).toBeNull();
  });

  it('ignores delayed invitation mutation response after workspace switch so inviteToken never leaks', async () => {
    let resolveInvite!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspaces/ws-a/invitations') && init?.method === 'POST') {
          return new Promise<Response>((res) => { resolveInvite = res; });
        }
        if (url.includes('/workspaces/ws-a/members')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                role: 'owner',
                members: [{ userId: 'u1', name: 'Alice', email: 'a@example.com', role: 'owner', joinedAt: '2027-01-01T00:00:00Z' }],
                invitations: [],
              }),
              { status: 200 }
            )
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              role: 'owner',
              members: [{ userId: 'u1', name: 'Alice', email: 'a@example.com', role: 'owner', joinedAt: '2027-01-01T00:00:00Z' }],
              invitations: [],
            }),
            { status: 200 }
          )
        );
      })
    );

    const workspaces = [
      { id: 'ws-a', name: 'Workspace A', role: 'owner' as const, ownerUserId: 'u1' },
      { id: 'ws-b', name: 'Workspace B', role: 'owner' as const, ownerUserId: 'u1' },
    ];

    const { rerender } = render(
      <ProfileSettingsView
        section="workspace"
        state={createMockAppState()}
        user={mockUser}
        token="tok-1"
        workspaces={workspaces}
        activeWorkspaceId="ws-a"
        pendingInvitations={[]}
        onSwitchWorkspace={vi.fn()}
        onRefreshWorkspaces={vi.fn(async () => {})}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={vi.fn()}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    // Open Invite form and submit while on ws-a
    const inviteBtn = await screen.findByRole('button', { name: /^Invite$/i });
    fireEvent.click(inviteBtn);
    fireEvent.change(screen.getByLabelText('Collaborator email'), { target: { value: 'collab@example.com' } });
    fireEvent.submit(screen.getByRole('button', { name: /Send Invite/i }).closest('form')!);

    // Switch to ws-b while invite request is still in-flight
    rerender(
      <ProfileSettingsView
        section="workspace"
        state={createMockAppState()}
        user={mockUser}
        token="tok-1"
        workspaces={workspaces}
        activeWorkspaceId="ws-b"
        pendingInvitations={[]}
        onSwitchWorkspace={vi.fn()}
        onRefreshWorkspaces={vi.fn(async () => {})}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={vi.fn()}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    // Resolve delayed ws-a invite response — token must NOT appear in ws-b!
    resolveInvite(
      new Response(JSON.stringify({ inviteToken: 'secret-ws-a-token' }), { status: 201 })
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText('secret-ws-a-token')).toBeNull();
  });

  it('completes invite, revoke, and remove operations and resets busy state after loadMembers', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let invitationsState: Array<{ id: string; recipientEmail: string; createdAt: string; expiresAt: string }> = [];
    let membersState = [
      { userId: 'u1', name: 'Alice', email: 'a@example.com', role: 'owner', joinedAt: '2027-01-01T00:00:00Z' },
      { userId: 'u2', name: 'Bob', email: 'b@example.com', role: 'collaborator', joinedAt: '2027-01-01T00:00:00Z' },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method || 'GET').toUpperCase();
        if (url.includes('/workspaces/ws-a/invitations/inv-1') && method === 'DELETE') {
          invitationsState = [];
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes('/workspaces/ws-a/invitations') && method === 'POST') {
          invitationsState = [
            { id: 'inv-1', recipientEmail: 'collab@example.com', createdAt: '2027-01-01T00:00:00Z', expiresAt: '2027-01-08T00:00:00Z' },
          ];
          return new Response(JSON.stringify({ inviteToken: 'tok-invite-123' }), { status: 201 });
        }
        if (url.includes('/workspaces/ws-a/members/u2') && method === 'DELETE') {
          membersState = membersState.filter((m) => m.userId !== 'u2');
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            role: 'owner',
            members: membersState,
            invitations: invitationsState,
          }),
          { status: 200 }
        );
      })
    );

    render(
      <ProfileSettingsView
        section="workspace"
        state={createMockAppState()}
        user={mockUser}
        token="tok-1"
        workspaces={[{ id: 'ws-a', name: 'Workspace A', role: 'owner', ownerUserId: 'u1' }]}
        activeWorkspaceId="ws-a"
        pendingInvitations={[]}
        onSwitchWorkspace={vi.fn()}
        onRefreshWorkspaces={vi.fn(async () => {})}
        onOpenMqttConnect={vi.fn()}
        onOpenCoreConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onRemoveCore={vi.fn()}
        onResetWorkspace={vi.fn()}
        onLogout={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );

    // 1. Invite succeeds, shows issuedToken, adds pending invite, and clears busy
    fireEvent.click(await screen.findByRole('button', { name: /^Invite$/i }));
    fireEvent.change(screen.getByLabelText('Collaborator email'), { target: { value: 'collab@example.com' } });
    fireEvent.submit(screen.getByRole('button', { name: /Send Invite/i }).closest('form')!);

    expect(await screen.findByText('tok-invite-123')).toBeInTheDocument();
    const revokeBtn = await screen.findByRole('button', { name: 'Revoke' });
    expect(revokeBtn).not.toBeDisabled();

    // 2. Revoke succeeds and clears pending invite + busy
    fireEvent.click(revokeBtn);
    await waitFor(() => {
      expect(screen.queryByText('collab@example.com')).toBeNull();
    });
    const removeBobBtn = screen.getByRole('button', { name: 'Remove Bob' });
    expect(removeBobBtn).not.toBeDisabled();

    // 3. Remove collaborator succeeds and clears Bob
    fireEvent.click(removeBobBtn);
    await waitFor(() => {
      expect(screen.queryByText('Bob')).toBeNull();
    });
  });
});
