// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  getTuyaIrCommandRequest,
  listTuyaIrCodesRequest,
  listTuyaIrRemotesRequest,
  sendTuyaIrCodeRequest,
} from '../../../src/shared/infrastructure/authClient.ts';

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
import {
  renderDashboardCard,
  type DashboardCardProps,
} from '../../../src/features/dashboard/DashboardCards.tsx';
import {
  DASHBOARD_CARDS,
  DEFAULT_HERO_IMAGE,
  type DashboardCardId,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import { buildDashboardModel } from '../../../src/features/dashboard/model.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

function renderCard(
  cardId: DashboardCardId,
  overrides: Partial<Omit<DashboardCardProps, 'cardId'>> = {}
) {
  const state = overrides.state ?? createMockAppState();
  const props = {
    state,
    model: buildDashboardModel(state, 'all'),
    interactive: true,
    onToggleThermostat: vi.fn(),
    onAdjustThermostat: vi.fn(),
    onNavigate: vi.fn(),
    heroImage: DEFAULT_HERO_IMAGE,
    ...overrides,
  };
  const view = render(<>{renderDashboardCard(cardId, props)}</>);
  return { ...view, props };
}

describe('DashboardCards', () => {
  it('renders every built-in card with its expected title and content', () => {
    renderCard('hero');
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      DEFAULT_HERO_IMAGE
    );
    expect(screen.getByText('Home Climate')).toBeInTheDocument();

    const titles: Array<[DashboardCardId, string]> = [
      ['power_load', 'Power Load'],
      ['power_consumption', 'Power Consumption'],
      ['indoor_climate', 'Indoor Climate'],
      ['air_moisture', 'Air Moisture'],
      ['active_nodes', 'Active Nodes'],
      ['grid_voltage', 'Grid Voltage'],
      ['telemetry_trend', 'Telemetry Trend'],
      ['air_co2', 'Air CO₂'],
    ];
    for (const [cardId, title] of titles) {
      expect(DASHBOARD_CARDS.some((card) => card.id === cardId)).toBe(true);
      const view = renderCard(cardId);
      expect(screen.getByText(title)).toBeInTheDocument();
      view.unmount();
    }
  });

  it('keeps card controls interactive only in view mode and shows truthful unbound/bound climate states', () => {
    const onConfigureClimate = vi.fn();
    const interactive = renderCard('hero', { onConfigureClimate });
    expect(screen.getByText('--°C')).toBeInTheDocument();
    expect(screen.getByText('Unconfigured')).toBeInTheDocument();
    expect(screen.queryByText('24°C')).toBeNull();
    expect(screen.queryByText('Climate Paused')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Configure Climate' })[0]);
    expect(onConfigureClimate).toHaveBeenCalled();
    interactive.unmount();

    const metric = renderCard('indoor_climate');
    fireEvent.click(screen.getByRole('button', { name: /Indoor Climate/ }));
    fireEvent.keyDown(screen.getByRole('button', { name: /Indoor Climate/ }), { key: 'Enter' });
    expect(metric.props.onNavigate).toHaveBeenCalledWith('hardware');
    metric.unmount();

    const editHero = renderCard('hero', { interactive: false, onConfigureClimate });
    expect(screen.getAllByRole('button', { name: 'Configure Climate' })[0]).toBeDisabled();
    editHero.unmount();

    // Bound IR blaster + independent room sensor renders measured room temp and bound source
    const boundState = createMockAppState({
      cores: [{ ...createMockAppState().cores[0], id: 'core-1', name: 'Home', status: 'connected' }],
      devices: [
        {
          id: 'dev-ir-1',
          name: 'IR AC Rumah',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2027-01-01T20:00:00Z',
          tuyaDeviceId: 'ty-ir-1',
          tuyaMode: 'local',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
        },
        {
          id: 'dev-sensor-1',
          name: 'Living Sensor',
          roomId: 'room-1',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
          coreId: 'core-1',
          metrics: { temperature: 26.4 },
        },
      ],
    });
    const boundView = renderCard('hero', {
      state: boundState,
      climateConfig: {
        name: 'Living Room AC',
        sourceKind: 'ir',
        coreId: 'core-1',
        deviceId: 'dev-ir-1',
        remoteId: 'rem-1',
        remoteName: 'Bedroom AC',
        sensorCoreId: 'core-1',
        sensorDeviceId: 'dev-sensor-1',
      },
    });
    expect(screen.getByText('Living Room AC')).toBeInTheDocument();
    expect(screen.getByText('26.4°C')).toBeInTheDocument();
    expect(screen.getByText('Room · Living Sensor')).toBeInTheDocument();
    expect(screen.getByText(/Home · IR AC Rumah \(Bedroom AC\)/)).toBeInTheDocument();
    boundView.unmount();

    // F10: stale, offline, cached, and missing sensor freshness states
    const staleState = createMockAppState({
      cores: [{ ...createMockAppState().cores[0], id: 'core-1', name: 'Home', status: 'connected' }],
      devices: [
        {
          id: 'dev-native-1',
          name: 'Living AC',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: new Date().toISOString(),
          coreId: 'core-1',
        },
        {
          id: 'dev-sensor-stale',
          name: 'Stale Sensor',
          roomId: 'room-1',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          lastSeen: '2026-01-01T00:00:00Z',
          coreId: 'core-1',
          metrics: { temperature: 25.1 },
        },
        {
          id: 'dev-sensor-cached-offline',
          name: 'Cloud Sensor',
          roomId: 'room-1',
          category: 'sensors',
          protocol: 'tuya_cloud',
          tuyaDeviceId: 'ty-c-1',
          tuyaMode: 'cloud',
          isOn: false,
          isFavorite: false,
          online: false,
          lastSeen: new Date().toISOString(),
          coreId: 'core-1',
          metrics: { temperature: 28.0 },
        },
      ],
    });
    const staleView = renderCard('hero', {
      state: staleState,
      climateConfig: {
        name: 'Home Climate',
        sourceKind: 'native',
        coreId: 'core-1',
        deviceId: 'dev-native-1',
        sensorCoreId: 'core-1',
        sensorDeviceId: 'dev-sensor-stale',
      },
    });
    expect(screen.getByText('25.1°C')).toBeInTheDocument();
    expect(screen.getByText('Stale · Stale Sensor')).toBeInTheDocument();
    staleView.unmount();

    const cachedOfflineView = renderCard('hero', {
      state: staleState,
      climateConfig: {
        name: 'Home Climate',
        sourceKind: 'native',
        coreId: 'core-1',
        deviceId: 'dev-native-1',
        sensorCoreId: 'core-1',
        sensorDeviceId: 'dev-sensor-cached-offline',
      },
    });
    expect(screen.getByText('28°C')).toBeInTheDocument();
    expect(screen.getByText('Cached offline · Cloud Sensor')).toBeInTheDocument();
    cachedOfflineView.unmount();

    const missingSensorView = renderCard('hero', {
      state: staleState,
      climateConfig: {
        name: 'Home Climate',
        sourceKind: 'native',
        coreId: 'core-1',
        deviceId: 'dev-native-1',
        sensorCoreId: 'core-1',
        sensorDeviceId: 'deleted-sensor',
      },
    });
    expect(screen.getByText('--°C')).toBeInTheDocument();
    expect(screen.getByText('Sensor unavailable')).toBeInTheDocument();
    missingSensorView.unmount();

    renderCard('indoor_climate', { interactive: false });
    expect(screen.getByText('Indoor Climate').closest('[role="button"]')).toBeNull();
  });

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
    const deletedView = renderCard('hero', {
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
    const offlineCoreView = renderCard('hero', {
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
        },
      ],
    });

    renderCard('hero', {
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

  it('uses card-specific navigation and handles missing CO2 telemetry', () => {
    const state = createMockAppState();
    const model = buildDashboardModel(state, 'all');
    const props = {
      state,
      model,
      interactive: true,
      onToggleThermostat: vi.fn(),
      onAdjustThermostat: vi.fn(),
      onNavigate: vi.fn(),
      heroImage: DEFAULT_HERO_IMAGE,
    };
    render(
      <>
        {renderDashboardCard('power_load', props)}
        {renderDashboardCard('power_consumption', props)}
        {renderDashboardCard('telemetry_trend', props)}
        {renderDashboardCard('air_co2', props)}
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open Energy details' }));
    fireEvent.click(screen.getByRole('button', { name: 'View power consumption' }));
    fireEvent.click(screen.getByRole('button', { name: 'View telemetry trend' }));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Air Quality sensor' }));
    expect(props.onNavigate).toHaveBeenCalledTimes(4);
    expect(props.onNavigate).toHaveBeenNthCalledWith(1, 'energy');
    expect(props.onNavigate).toHaveBeenNthCalledWith(2, 'energy');
    expect(props.onNavigate).toHaveBeenNthCalledWith(3, 'energy');
    expect(props.onNavigate).toHaveBeenNthCalledWith(4, 'hardware');
    expect(screen.getByRole('status')).toHaveTextContent('No CO₂ sensor data available.');
    expect(screen.queryByRole('meter', { name: 'Current CO₂ level' })).toBeNull();
  });

  it('falls back to DEFAULT_HERO_IMAGE when a custom hero image fails to load', () => {
    renderCard('hero', { heroImage: 'https://broken.example.com/missing.jpg' });
    const img = screen.getByAltText('RuangKit smart living space');
    expect(img).toHaveAttribute('src', 'https://broken.example.com/missing.jpg');
    fireEvent.error(img);
    expect(img).toHaveAttribute('src', DEFAULT_HERO_IMAGE);
  });

  it('distinguishes empty energy series from measured telemetry', () => {
    const emptyEnergyState = createMockAppState({ energySeries: [] });
    const view1 = renderCard('power_consumption', { state: emptyEnergyState });
    expect(screen.getByText(/Waiting for data/)).toBeInTheDocument();
    view1.unmount();

    renderCard('telemetry_trend', { state: emptyEnergyState });
    expect(screen.getByText(/Waiting for data/)).toBeInTheDocument();
  });
});
