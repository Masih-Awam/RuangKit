// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  getTuyaIrCommandRequest,
  listTuyaIrCodesRequest,
  listTuyaIrRemotesRequest,
  sendTuyaIrCodeRequest,
} from '../../../src/shared/infrastructure/authClient.ts';
import { renderDashboardCard } from '../../../src/features/dashboard/DashboardCards.tsx';
import { buildDashboardModel } from '../../../src/features/dashboard/model.ts';
import { DEFAULT_HERO_IMAGE } from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

vi.mock('../../../src/shared/infrastructure/authClient.ts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../src/shared/infrastructure/authClient.ts')>();
  return {
    ...actual,
    getTuyaIrCommandRequest: vi.fn(),
    listTuyaIrRemotesRequest: vi.fn(),
    listTuyaIrCodesRequest: vi.fn(),
    sendTuyaIrCodeRequest: vi.fn(),
  };
});

function renderHeroCard(
  _cardId: 'hero',
  overrides: Partial<Parameters<typeof renderDashboardCard>[1]> = {}
) {
  const state = overrides.state ?? createMockAppState();
  const model = buildDashboardModel(state, 'all');
  const props = {
    state,
    model,
    interactive: true,
    onToggleThermostat: vi.fn(),
    onAdjustThermostat: vi.fn(),
    onNavigate: vi.fn(),
    heroImage: DEFAULT_HERO_IMAGE,
    ...overrides,
  };
  return { props, ...render(renderDashboardCard('hero', props)) };
}

describe('DashboardHeroCard IR & recovery', () => {
  it('distinguishes loading, Core unavailable, and confirmed deleted IR remote (F09)', async () => {
    const mockedList = vi.mocked(listTuyaIrRemotesRequest);
    const irConfig = {
      name: 'Bedroom AC',
      sourceKind: 'ir' as const,
      coreId: 'core-1',
      deviceId: 'dev-ir-1',
      remoteId: 'rem-deleted',
      remoteName: 'Daikin',
    };
    const connectedState = createMockAppState({
      cores: [{ ...createMockAppState().cores[0], id: 'core-1', name: 'Home', status: 'connected' }],
      devices: [
        {
          id: 'dev-ir-1',
          name: 'IR Blaster',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
          tuyaDeviceId: 'ty-ir-1',
          tuyaMode: 'local',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
          tuyaCanonicalCoreId: 'core-1',
        },
      ],
    });

    // Confirmed deletion -> Source unavailable + Rebind Climate
    mockedList.mockResolvedValueOnce({
      remoteCount: 1,
      remotes: [
        {
          id: 'rem-other',
          deviceId: 'd_0123456789abcdef01234567',
          name: 'Other',
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
      ],
    });
    const deletedView = renderHeroCard('hero', {
      state: connectedState,
      token: 'tok-1',
      climateConfig: irConfig,
      onConfigureClimate: vi.fn(),
    });
    expect(screen.getByText('Verifying IR remote…')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Source unavailable')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Rebind Climate' })).toBeInTheDocument();
    deletedView.unmount();

    // Disconnected Core -> Core unavailable (not falsely labeled deleted)
    const offlineCoreState = {
      ...connectedState,
      cores: [{ ...connectedState.cores[0], status: 'disconnected' as const }],
    };
    const offlineCoreView = renderHeroCard('hero', {
      state: offlineCoreState,
      token: 'tok-1',
      climateConfig: irConfig,
    });
    expect(screen.getByText('Core unavailable — cannot verify IR remote')).toBeInTheDocument();
    expect(screen.queryByText('Source unavailable')).toBeNull();
    offlineCoreView.unmount();
  });

  it('stabilizes IR verification on telemetry updates and dispatches sparse exact codes', async () => {
    const mockedRemotes = vi.mocked(listTuyaIrRemotesRequest);
    const mockedCodes = vi.mocked(listTuyaIrCodesRequest);
    const mockedSend = vi.mocked(sendTuyaIrCodeRequest);
    mockedRemotes.mockReset();
    mockedCodes.mockReset();
    mockedSend.mockReset();

    mockedRemotes.mockResolvedValue({
      remoteCount: 1,
      remotes: [
        {
          id: 'rem-ac-1',
          deviceId: 'd_0123456789abcdef01234567',
          name: 'Living AC',
          remoteType: 'ac',
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
      ],
    });
    mockedCodes.mockResolvedValue({
      codes: [
        {
          id: 'code-16',
          remoteId: 'rem-ac-1',
          commandName: 'AC Cool 16C Auto',
          encodingFormat: 'wifi_system_dp_base64_v1',
          profile: 'wifi_system_dp201_202_v1',
          climateState: { power: 'on', mode: 'cool', tempC: 16, fan: 'auto' },
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
        {
          id: 'code-20',
          remoteId: 'rem-ac-1',
          commandName: 'AC Cool 20C Auto',
          encodingFormat: 'wifi_system_dp_base64_v1',
          profile: 'wifi_system_dp201_202_v1',
          climateState: { power: 'on', mode: 'cool', tempC: 20, fan: 'auto' },
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
        {
          id: 'code-off',
          remoteId: 'rem-ac-1',
          commandName: 'AC Off',
          encodingFormat: 'wifi_system_dp_base64_v1',
          profile: 'wifi_system_dp201_202_v1',
          climateState: { power: 'off' },
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
      ],
    });
    mockedSend.mockResolvedValueOnce({
      id: 'cmd-1',
      deviceId: 'd_0123456789abcdef01234567',
      requestId: 'req-1',
      capability: 'ir_code_20',
      value: 'press',
      status: 'confirmed',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:05:00Z',
    });
    mockedSend.mockResolvedValueOnce({
      id: 'cmd-2',
      deviceId: 'd_0123456789abcdef01234567',
      requestId: 'req-2',
      capability: 'ir_code_off',
      value: 'press',
      status: 'failed',
      error: 'Blaster timeout',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:05:00Z',
    });

    const baseState = createMockAppState({
      cores: [{ ...createMockAppState().cores[0], id: 'core-1', name: 'Home', status: 'connected' }],
      devices: [
        {
          id: 'dev-ir-1',
          name: 'IR Blaster',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
          tuyaDeviceId: 'ty-ir-1',
          tuyaMode: 'local',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
          tuyaCanonicalCoreId: 'core-1',
        },
      ],
    });

    const config = {
      name: 'Living AC',
      sourceKind: 'ir' as const,
      coreId: 'core-1',
      deviceId: 'dev-ir-1',
      remoteId: 'rem-ac-1',
      remoteName: 'Living AC',
    };
    const model = buildDashboardModel(baseState, 'all');
    const view = render(
      renderDashboardCard('hero', {
        state: baseState,
        token: 'tok-1',
        model,
        interactive: true,
        onToggleThermostat: vi.fn(),
        onAdjustThermostat: vi.fn(),
        onNavigate: vi.fn(),
        heroImage: DEFAULT_HERO_IMAGE,
        climateConfig: config,
      })
    );

    await waitFor(() => {
      expect(screen.getByText('16°C')).toBeInTheDocument();
    });
    expect(mockedRemotes).toHaveBeenCalledTimes(1);

    // Unrelated telemetry update does not re-trigger IR remote verification
    const updatedTelemetryState = {
      ...baseState,
      devices: baseState.devices.map((d) => ({ ...d, lastSeen: new Date().toISOString() })),
    };
    view.rerender(
      renderDashboardCard('hero', {
        state: updatedTelemetryState,
        token: 'tok-1',
        model: buildDashboardModel(updatedTelemetryState, 'all'),
        interactive: true,
        onToggleThermostat: vi.fn(),
        onAdjustThermostat: vi.fn(),
        onNavigate: vi.fn(),
        heroImage: DEFAULT_HERO_IMAGE,
        climateConfig: config,
      })
    );
    expect(mockedRemotes).toHaveBeenCalledTimes(1);

    // Sparse + jumps directly from 16°C to 20°C via exact code-20
    fireEvent.click(screen.getByRole('button', { name: 'Increase target temperature' }));
    await waitFor(() => {
      expect(mockedSend).toHaveBeenCalledWith('tok-1', 'core-1', 'code-20', expect.any(String));
    });
    expect(screen.getByText(/Last sent: Cool · 20°C · Auto/)).toBeInTheDocument();
    expect(screen.getByText(/Sent \(unconfirmed IR\)/)).toBeInTheDocument();

    // F15: Failed Off dispatch does not overwrite last confirmed state or label as Sent
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    await waitFor(() => {
      expect(mockedSend).toHaveBeenCalledWith('tok-1', 'core-1', 'code-off', expect.any(String));
    });
    expect(screen.getByText(/Dispatch failed: Blaster timeout/)).toBeInTheDocument();
    expect(screen.getByText(/Last sent: Cool · 20°C · Auto/)).toBeInTheDocument();

    // F16: Changing bound remote clears stale codes and dispatch feedback immediately
    view.rerender(
      renderDashboardCard('hero', {
        state: baseState,
        token: 'tok-1',
        model,
        interactive: true,
        onToggleThermostat: vi.fn(),
        onAdjustThermostat: vi.fn(),
        onNavigate: vi.fn(),
        heroImage: DEFAULT_HERO_IMAGE,
        climateConfig: { ...config, remoteId: 'rem-other', remoteName: 'Other' },
      })
    );
    expect(screen.queryByText(/Last sent:/)).toBeNull();
    expect(screen.queryByText(/Dispatch failed/)).toBeNull();
  });

  it('locks controls on unknown outcome until Refresh status resolves (F20) and distinguishes code load errors (F21)', async () => {
    const mockedRemotes = vi.mocked(listTuyaIrRemotesRequest);
    const mockedCodes = vi.mocked(listTuyaIrCodesRequest);
    const mockedSend = vi.mocked(sendTuyaIrCodeRequest);
    const mockedGetCmd = vi.mocked(getTuyaIrCommandRequest);
    mockedRemotes.mockReset();
    mockedCodes.mockReset();
    mockedSend.mockReset();
    mockedGetCmd.mockReset();

    mockedRemotes.mockResolvedValue({
      remoteCount: 1,
      remotes: [
        {
          id: 'rem-ac-1',
          deviceId: 'd_0123456789abcdef01234567',
          name: 'Living AC',
          remoteType: 'ac',
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
      ],
    });
    // F21: first code load fails, Retry succeeds
    mockedCodes.mockRejectedValueOnce(new Error('Core timeout'));
    mockedCodes.mockResolvedValueOnce({
      codes: [
        {
          id: 'code-16',
          remoteId: 'rem-ac-1',
          commandName: 'AC Cool 16C Auto',
          encodingFormat: 'wifi_system_dp_base64_v1',
          profile: 'wifi_system_dp201_202_v1',
          climateState: { power: 'on', mode: 'cool', tempC: 16, fan: 'auto' },
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
        {
          id: 'code-20',
          remoteId: 'rem-ac-1',
          commandName: 'AC Cool 20C Auto',
          encodingFormat: 'wifi_system_dp_base64_v1',
          profile: 'wifi_system_dp201_202_v1',
          climateState: { power: 'on', mode: 'cool', tempC: 20, fan: 'auto' },
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
      ],
    });

    const state = createMockAppState({
      cores: [{ ...createMockAppState().cores[0], id: 'core-1', name: 'Home', status: 'connected' }],
      devices: [
        {
          id: 'dev-ir-1',
          name: 'IR Blaster',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
          tuyaDeviceId: 'ty-ir-1',
          tuyaMode: 'local',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
          tuyaCanonicalCoreId: 'core-1',
        },
      ],
    });

    renderHeroCard('hero', {
      state,
      token: 'tok-1',
      climateConfig: {
        name: 'Living AC',
        sourceKind: 'ir',
        coreId: 'core-1',
        deviceId: 'dev-ir-1',
        remoteId: 'rem-ac-1',
        remoteName: 'Living AC',
      },
    });

    await waitFor(() => {
      expect(screen.getByText('Failed to load AC mappings')).toBeInTheDocument();
    });
    expect(screen.queryByText(/Awaiting AC mapping/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getByText('16°C')).toBeInTheDocument();
    });

    // F20: unknown outcome locks controls until Refresh status resolves without resending
    mockedSend.mockResolvedValueOnce({
      id: 'cmd-unk',
      deviceId: 'd_0123456789abcdef01234567',
      requestId: 'req-unk',
      capability: 'ir_code_20',
      value: 'press',
      status: 'unknown',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:05:00Z',
    });
    mockedGetCmd.mockResolvedValueOnce({
      id: 'cmd-unk',
      deviceId: 'd_0123456789abcdef01234567',
      requestId: 'req-unk',
      capability: 'ir_code_20',
      value: 'press',
      status: 'confirmed',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:05:00Z',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Increase target temperature' }));
    await waitFor(() => {
      expect(screen.getByText(/Outcome unknown/)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Increase target temperature' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => {
      expect(screen.getByText(/Last sent: Cool · 20°C · Auto/)).toBeInTheDocument();
    });
    expect(mockedSend).toHaveBeenCalledTimes(1);
    expect(mockedGetCmd).toHaveBeenCalledWith('tok-1', 'core-1', 'cmd-unk');
  });

  it('persists unresolved playback across remount and guards stale Refresh status across binding changes', async () => {
    window.sessionStorage.clear();
    const mockedRemotes = vi.mocked(listTuyaIrRemotesRequest);
    const mockedCodes = vi.mocked(listTuyaIrCodesRequest);
    const mockedSend = vi.mocked(sendTuyaIrCodeRequest);
    const mockedGetCmd = vi.mocked(getTuyaIrCommandRequest);
    mockedRemotes.mockReset();
    mockedCodes.mockReset();
    mockedSend.mockReset();
    mockedGetCmd.mockReset();

    mockedRemotes.mockResolvedValue({
      remoteCount: 1,
      remotes: [
        {
          id: 'rem-ac-1',
          deviceId: 'd_0123456789abcdef01234567',
          name: 'Living AC',
          remoteType: 'ac',
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
      ],
    });
    mockedCodes.mockResolvedValue({
      codes: [
        {
          id: 'code-16',
          remoteId: 'rem-ac-1',
          commandName: 'AC Cool 16C Auto',
          encodingFormat: 'wifi_system_dp_base64_v1',
          profile: 'wifi_system_dp201_202_v1',
          climateState: { power: 'on', mode: 'cool', tempC: 16, fan: 'auto' },
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
        {
          id: 'code-20',
          remoteId: 'rem-ac-1',
          commandName: 'AC Cool 20C Auto',
          encodingFormat: 'wifi_system_dp_base64_v1',
          profile: 'wifi_system_dp201_202_v1',
          climateState: { power: 'on', mode: 'cool', tempC: 20, fan: 'auto' },
          createdAt: '2027-01-01T00:00:00Z',
          updatedAt: '2027-01-01T00:00:00Z',
        },
      ],
    });
    mockedSend.mockResolvedValueOnce({
      id: 'cmd-remount',
      deviceId: 'd_0123456789abcdef01234567',
      requestId: 'req-remount',
      capability: 'ir_code_20',
      value: 'press',
      status: 'unknown',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:05:00Z',
    });

    const state = createMockAppState({
      cores: [{ ...createMockAppState().cores[0], id: 'core-1', name: 'Home', status: 'connected' }],
      devices: [
        {
          id: 'dev-ir-1',
          name: 'IR Blaster',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
          tuyaDeviceId: 'ty-ir-1',
          tuyaMode: 'local',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
          tuyaCanonicalCoreId: 'core-1',
        },
      ],
    });
    const config = {
      name: 'Living AC',
      sourceKind: 'ir' as const,
      coreId: 'core-1',
      deviceId: 'dev-ir-1',
      remoteId: 'rem-ac-1',
      remoteName: 'Living AC',
    };

    const first = renderHeroCard('hero', { state, token: 'tok-1', climateConfig: config });
    await waitFor(() => expect(screen.getByText('16°C')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Increase target temperature' }));
    await waitFor(() => expect(screen.getByText(/Outcome unknown/)).toBeInTheDocument());
    first.unmount();

    // Remount restores unresolved lock and Refresh status without automatic resend
    const second = renderHeroCard('hero', { state, token: 'tok-1', climateConfig: config });
    await waitFor(() => expect(screen.getByText('16°C')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Increase target temperature' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh status' })).toBeInTheDocument();
    expect(mockedSend).toHaveBeenCalledTimes(1);

    // Stale Refresh status after binding change is ignored
    let resolveRefresh!: (val: Awaited<ReturnType<typeof getTuyaIrCommandRequest>>) => void;
    mockedGetCmd.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    second.rerender(
      renderDashboardCard('hero', {
        state,
        token: 'tok-1',
        model: buildDashboardModel(state, 'all'),
        interactive: true,
        onToggleThermostat: vi.fn(),
        onAdjustThermostat: vi.fn(),
        onNavigate: vi.fn(),
        heroImage: DEFAULT_HERO_IMAGE,
        climateConfig: { ...config, remoteId: 'rem-ac-2', remoteName: 'Other AC' },
      })
    );
    resolveRefresh({
      id: 'cmd-remount',
      deviceId: 'd_0123456789abcdef01234567',
      requestId: 'req-remount',
      capability: 'ir_code_20',
      value: 'press',
      status: 'confirmed',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:05:00Z',
    });
    await waitFor(() => expect(screen.queryByText(/Last sent:/)).toBeNull());
  });

});
