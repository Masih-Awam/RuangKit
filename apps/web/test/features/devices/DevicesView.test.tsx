// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DevicesView } from '../../../src/features/devices/DevicesView.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('src/components/views/DevicesView', () => {
  it('filters by category and room, renders all device categories/modes, toggles groups/devices, and handles empty state', async () => {
    const onToggleDevice = vi.fn();
    const onSetDeviceLevel = vi.fn();
    const onToggleFavorite = vi.fn();
    const onDeleteDevice = vi.fn();
    const onToggleGroup = vi.fn();
    const onOpenProvision = vi.fn();

    const state = createMockAppState({
      devices: [
        {
          id: 'd-meter',
          name: 'Main Meter',
          roomId: 'room-1',
          category: 'meters',
          protocol: 'mqtt',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 200,
          signalStrength: 90,
          lastSeen: '2026-01-10T10:00:00Z',
          metrics: { watt: 200, extra: undefined as unknown as number },
          mqttTopic: 'home/meter',
        },
        {
          id: 'd-sensor',
          name: 'CO2 Sensor',
          roomId: 'unknown-room',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: true,
          online: true,
          wattage: 1,
          signalStrength: 80,
          lastSeen: '2026-01-10T10:00:00Z',
          metrics: {},
        },
        {
          id: 'd-light',
          name: 'Ceiling Light',
          roomId: 'room-1',
          category: 'lighting',
          protocol: 'mqtt',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 12,
          level: 75,
          commandTopic: 'home/ceiling/set',
          commandMapping: { power: 'state', level: 'brightness' },
          signalStrength: 88,
          lastSeen: '2026-01-10T10:00:00Z',
        },
        {
          id: 'd-climate',
          name: 'AC Unit',
          roomId: 'room-2',
          category: 'climate',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 85,
          lastSeen: '2026-01-10T10:00:00Z',
          tuyaDeviceId: 'ty-ac',
          tuyaMode: 'local',
          tuyaSource: 'local',
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
          tuyaCanonicalCoreId: 'core-1',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
          tuyaIrCapable: true,
          tuyaLocalIp: '192.168.1.99',
        },
        {
          id: 'd-local-unmapped',
          name: 'Unmapped Local Plug',
          roomId: 'room-2',
          category: 'switches',
          protocol: 'tuya_local',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 80,
          lastSeen: '2026-01-10T10:00:00Z',
          tuyaDeviceId: 'ty-unmapped',
          tuyaMode: 'local',
          tuyaSource: 'local',
          coreId: 'core-1',
          tuyaIrProfile: 'wifi_system_dp201_202_v1',
        },
        {
          id: 'd-switch',
          name: 'Wall Switch',
          roomId: 'room-2',
          category: 'switches',
          protocol: 'tuya_cloud',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 10,
          signalStrength: 75,
          lastSeen: '2026-01-10T10:00:00Z',
          tuyaDeviceId: 'ty-sw',
          tuyaMode: 'cloud',
        },
        {
          id: 'd-blinds',
          name: 'Smart Blinds',
          roomId: 'room-1',
          category: 'blinds',
          protocol: 'wifi',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 70,
          lastSeen: '2026-01-10T10:00:00Z',
          commandTopic: 'blinds/set',
          metrics: {},
        },
      ],
      deviceGroups: [
        { id: 'grp-1', name: 'All Lights', roomId: 'room-1', deviceIds: ['d-light'], icon: 'lightbulb' },
      ],
    });

    const { rerender } = render(
      <DevicesView
        state={state}
        selectedRoomId="all"
        onToggleDevice={onToggleDevice}
        onSetDeviceLevel={onSetDeviceLevel}
        onToggleFavorite={onToggleFavorite}
        onDeleteDevice={onDeleteDevice}
        onToggleGroup={onToggleGroup}
        onOpenProvision={onOpenProvision}
        token="test-token"
      />
    );

    expect(screen.getByText('Main Meter')).toBeInTheDocument();
    expect(screen.getByText(/Unassigned/)).toBeInTheDocument();

    // One primary Add Device action lives in the Devices header beside Sync Tuya Cloud.
    const addDeviceButtons = screen.getAllByRole('button', { name: 'Add Device' });
    expect(addDeviceButtons).toHaveLength(1);
    expect(addDeviceButtons[0].className).toContain('bg-primary');
    expect(addDeviceButtons[0].className).toContain('text-on-primary');
    expect(screen.getByRole('heading', { name: 'Devices' }).parentElement).toContainElement(addDeviceButtons[0]);
    fireEvent.click(addDeviceButtons[0]);
    expect(onOpenProvision).toHaveBeenCalledTimes(1);

    expect(screen.queryByRole('button', { name: 'Rooms' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'All Rooms' })).toBeNull();

    fireEvent.click(screen.getByRole('switch', { name: 'Toggle All Lights' }));
    expect(onToggleGroup).toHaveBeenCalledWith('grp-1');

    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Ceiling Light' }));
    expect(onToggleDevice).toHaveBeenCalledWith('d-light', 'Devices');

    // Local and Cloud sources are read-only labels; no mutable mode switch exists.
    expect(screen.queryByRole('button', { name: 'Local' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cloud' })).toBeNull();
    expect(screen.getAllByText('Local').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Cloud').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: 'Local IR unavailable for Unmapped Local Plug' })).toBeDisabled();

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/tuya/ir/remotes?')) return new Response(JSON.stringify({ remoteCount: 0, remotes: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.includes('/tuya/ir/operations?')) return new Response(JSON.stringify({ operations: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Manage Local IR for AC Unit' }));
    expect(await screen.findByRole('dialog', { name: 'Tuya Local IR' })).toBeInTheDocument();
    expect(screen.getByText(/Learned remotes are stored locally on your Core/)).toBeInTheDocument();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('deviceId=d_0123456789abcdef01234567');
    expect(String(fetchSpy.mock.calls[0]?.[0])).not.toContain('ty-ac');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Tuya Local IR' })).toBeNull();
    fetchSpy.mockRestore();

    fireEvent.click(screen.getByRole('button', { name: 'Star Ceiling Light' }));
    expect(onToggleFavorite).toHaveBeenCalledWith('d-light');

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Ceiling Light' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove Ceiling Light' }));
    expect(screen.getByRole('alertdialog', { name: 'Confirm remove device' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDeleteDevice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Ceiling Light' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove Ceiling Light' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onDeleteDevice).toHaveBeenCalledWith('d-light');

    const slider = screen.getByRole('slider', { name: 'Ceiling Light level' });
    fireEvent.change(slider, { target: { value: '42' } });
    expect(onSetDeviceLevel).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(onSetDeviceLevel).toHaveBeenCalledWith('d-light', 42);

    // Category filters remain local; global room filtering comes from the navbar prop.
    fireEvent.click(screen.getByRole('button', { name: 'Meters' }));
    expect(screen.getByText('Main Meter')).toBeInTheDocument();
    expect(screen.queryByText('Wall Switch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lighting' }));
    expect(screen.getByText('Ceiling Light')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Blinds' }));
    expect(screen.getByText('Smart Blinds')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Climate' }));
    expect(screen.getByText('AC Unit')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Meters' }));

    // Global room selection filters devices without redundant in-view room pills.
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    rerender(
      <DevicesView
        state={{ ...state, deviceGroups: [] }}
        selectedRoomId="room-1"
        onToggleDevice={onToggleDevice}
        onSetDeviceLevel={onSetDeviceLevel}
        onToggleFavorite={onToggleFavorite}
        onDeleteDevice={onDeleteDevice}
        onToggleGroup={onToggleGroup}
        onOpenProvision={onOpenProvision}
        token="test-token"
      />
    );
    expect(screen.getByText('Main Meter')).toBeInTheDocument();
    expect(screen.queryByText('AC Unit')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Meters' }));
    rerender(
      <DevicesView
        state={{ ...state, deviceGroups: [] }}
        selectedRoomId="room-2"
        onToggleDevice={onToggleDevice}
        onSetDeviceLevel={onSetDeviceLevel}
        onToggleFavorite={onToggleFavorite}
        onDeleteDevice={onDeleteDevice}
        onToggleGroup={onToggleGroup}
        onOpenProvision={onOpenProvision}
        token="test-token"
      />
    );
    expect(screen.getByText('No live devices yet.')).toBeInTheDocument();
  });
});

describe('DevicesView manual Cloud refresh controls', () => {
  it('shows explicit refresh/sync controls, timestamps, stale and request counters without implicit vendor calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const onRefreshCloudDevice = vi.fn(() => 'tp-manual-1');
    const onSyncCloud = vi.fn(() => 'tp-sync-1');
    const base = createMockAppState();
    const state = {
      ...base,
      devices: [{
        id: 'dev-cloud-manual',
        name: 'Cloud Plug Manual',
        roomId: 'room-1',
        category: 'switches' as const,
        protocol: 'tuya_cloud' as const,
        isOn: false,
        isFavorite: false,
        online: true,
        wattage: 0,
        signalStrength: -50,
        lastSeen: '2026-01-10T10:00:00.000Z',
        tuyaDeviceId: 'cloud-native-manual',
        tuyaMode: 'cloud' as const,
        tuyaSource: 'cloud' as const,
        coreId: 'core-1',
        tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
        tuyaCanonicalCoreId: 'core-1',
        tuyaCapabilities: [],
        tuyaCommand: {
          id: 'cmd_pending', requestId: 'req_pending', capability: 'power', kind: 'switch' as const,
          desiredValue: true, status: 'accepted', pending: true, submittedAt: '2026-12-31T00:00:00.000Z',
        },
      }],
      tuyaStatus: {
        ...base.tuyaStatus,
        requestUsage: {
          configured: true, manualOnly: true, localEstimate: true,
          note: 'Core-local attempted vendor request counters only; not official Tuya quota usage',
          today: { attempts: 2, failures: 1, blocked: 0, coalesced: 0, lastAttemptAt: '2026-01-10T10:00:00.000Z', byCategory: {} },
          month: { attempts: 2, failures: 1, blocked: 0, coalesced: 0, byCategory: {} },
          budget: { dailyLimit: 10, used: 2, remaining: 8, exhausted: false },
          refreshCooldownSeconds: 0,
          lastRefreshAt: null,
          retryAfterUntil: null,
          exhaustedCode: null,
        },
      },
    };
    const { rerender } = render(
      <DevicesView
        state={state}
        selectedRoomId="all"
        onToggleDevice={() => {}}
        onSetDeviceLevel={() => {}}
        onToggleFavorite={() => {}}
        onDeleteDevice={() => {}}
        onToggleGroup={() => {}}
        onRefreshCloudDevice={onRefreshCloudDevice}
        onSyncCloud={onSyncCloud}
        onOpenProvision={() => {}}
        token="jwt-token"
      />
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Cloud request usage')).toHaveTextContent(/Today requests: 2/);
    expect(screen.getByLabelText('Cloud request usage')).toHaveTextContent(/Failures: 1/);
    expect(screen.getByLabelText('Cloud request usage')).toHaveTextContent(/Daily budget: 2\/10/);
    expect(screen.getByText(/Observed 2026-01-10T10:00:00.000Z/)).toBeInTheDocument();
    expect(screen.getByText('Stale cache')).toBeInTheDocument();
    expect(screen.getByText(/Command accepted \(pending\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sync Tuya Cloud' }));
    expect(onSyncCloud).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Cloud Cloud Plug Manual' }));
    expect(onRefreshCloudDevice).toHaveBeenCalledWith('dev-cloud-manual');
    expect(screen.getByRole('button', { name: 'Refresh Cloud Cloud Plug Manual' })).toBeDisabled();
    rerender(
      <DevicesView
        state={{
          ...state,
          tuyaStatus: {
            ...state.tuyaStatus,
            requestUsage: {
              ...state.tuyaStatus.requestUsage,
              exhaustedCode: 'TUYA_CLOUD_SUBSCRIPTION_EXPIRED',
            },
          },
        }}
        selectedRoomId="all"
        onToggleDevice={() => {}}
        onSetDeviceLevel={() => {}}
        onToggleFavorite={() => {}}
        onDeleteDevice={() => {}}
        onToggleGroup={() => {}}
        onRefreshCloudDevice={onRefreshCloudDevice}
        onSyncCloud={onSyncCloud}
        onOpenProvision={() => {}}
        token="jwt-token"
      />
    );
    expect(screen.getByRole('button', { name: 'Sync Tuya Cloud' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh Cloud Cloud Plug Manual' })).toBeDisabled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});


describe('DevicesView pagination, filtering, and group semantics', () => {
  it('paginates filtered cards, resets on filters, clamps on shrink, and keeps group actions full-membership', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const onToggleGroup = vi.fn();
    const base = createMockAppState();
    const devices = Array.from({ length: 30 }, (_, index) => ({
      ...base.devices[index % base.devices.length],
      id: `pg-dev-${index}`,
      name: `Paged Device ${index + 1}`,
      category: index % 2 === 0 ? ('lighting' as const) : ('switches' as const),
      roomId: index % 2 === 0 ? 'room-1' : 'room-2',
      isOn: index % 3 === 0,
      commandTopic: undefined,
      tuyaDeviceId: undefined,
    }));
    const state = createMockAppState({
      devices,
      deviceGroups: [
        {
          id: 'grp-all',
          name: 'All Paged',
          roomId: 'all',
          deviceIds: devices.slice(0, 20).map((device) => device.id),
          icon: 'lightbulb',
        },
      ],
    });
    const renderView = (nextState: typeof state, selectedRoomId: string | 'all' = 'all') => (
      <DevicesView
        state={nextState}
        selectedRoomId={selectedRoomId}
        onToggleDevice={() => {}}
        onSetDeviceLevel={() => {}}
        onToggleFavorite={() => {}}
        onDeleteDevice={() => {}}
        onToggleGroup={onToggleGroup}
        onOpenProvision={() => {}}
        token={null}
      />
    );
    const { container, rerender } = render(renderView(state));

    expect(container.querySelectorAll('.rk-card.rk-card-hover')).toHaveLength(12);
    expect(screen.getByText('30 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();
    expect(screen.getByText('1/3')).toBeInTheDocument();
    expect(screen.getByText('Paged Device 1')).toBeInTheDocument();
    expect(screen.queryByText('Paged Device 13')).toBeNull();
    expect(screen.getByText('20 nodes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle All Paged' }));
    expect(onToggleGroup).toHaveBeenCalledWith('grp-all');

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2/3')).toBeInTheDocument();
    expect(screen.getByText('Showing 13–24')).toBeInTheDocument();
    expect(screen.getByText('Paged Device 13')).toBeInTheDocument();
    expect(screen.queryByText('Paged Device 1')).toBeNull();

    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '24' }));
    expect(screen.getByText('1/2')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–24')).toBeInTheDocument();
    expect(container.querySelectorAll('.rk-card.rk-card-hover')).toHaveLength(24);
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '12' }));

    // Category filter applies before pagination and resets to page 1.
    fireEvent.click(screen.getByRole('button', { name: 'Lighting' }));
    expect(screen.getByText('15 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();
    expect(screen.getByText('1/2')).toBeInTheDocument();
    expect(screen.getByText('Paged Device 1')).toBeInTheDocument();
    expect(screen.queryByText('Paged Device 2')).toBeNull();

    // Search filter applies before pagination and hides controls for a single result.
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'Paged Device 29' } });
    expect(screen.getByText('Paged Device 29')).toBeInTheDocument();
    expect(screen.queryByLabelText('Rows per page')).toBeNull();
    expect(screen.queryByText(/total/)).toBeNull();

    // Room filter resets pagination.
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    rerender(renderView(state, 'room-2'));
    expect(screen.getByText('15 total')).toBeInTheDocument();
    expect(screen.getByText('1/2')).toBeInTheDocument();
    expect(screen.getByText('Paged Device 2')).toBeInTheDocument();
    expect(screen.queryByText('Paged Device 1')).toBeNull();

    // Deletion/realtime shrink clamps the page instead of leaving an empty page.
    rerender(renderView(state, 'all'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '12' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('3/3')).toBeInTheDocument();
    expect(screen.getByText('Paged Device 25')).toBeInTheDocument();
    const shrunk = { ...state, devices: devices.slice(0, 13), deviceGroups: [] };
    rerender(renderView(shrunk, 'all'));
    expect(screen.getByText('13 total')).toBeInTheDocument();
    expect(screen.getByText('2/2')).toBeInTheDocument();
    expect(screen.getByText('Showing 13–13')).toBeInTheDocument();
    expect(screen.getByText('Paged Device 13')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('DevicesView pending-state cleanup and Core connectivity gating', () => {
  it('clears Sync Tuya Cloud pending state on command failure, WS disconnect, and per-device Refresh Cloud error', () => {
    const base = createMockAppState();
    const state = {
      ...base,
      devices: [
        {
          id: 'dev-cloud-a',
          name: 'Cloud Switch A',
          roomId: 'room-1',
          category: 'switches' as const,
          protocol: 'tuya_cloud' as const,
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: -50,
          lastSeen: '2026-01-10T10:00:00.000Z',
          tuyaDeviceId: 'cloud-a',
          tuyaMode: 'cloud' as const,
          tuyaSource: 'cloud' as const,
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef0123456a',
          tuyaCanonicalCoreId: 'core-1',
        },
        {
          id: 'dev-cloud-b',
          name: 'Cloud Switch B',
          roomId: 'room-1',
          category: 'switches' as const,
          protocol: 'tuya_cloud' as const,
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: -50,
          lastSeen: '2026-01-10T10:00:00.000Z',
          tuyaDeviceId: 'cloud-b',
          tuyaMode: 'cloud' as const,
          tuyaSource: 'cloud' as const,
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef0123456b',
          tuyaCanonicalCoreId: 'core-1',
        },
      ],
    };
    const onSyncCloud = vi.fn(() => '00-9890d784388afb225f4a5aec568c0170-df1cc60eb8ecad8b-01');
    const onRefreshCloudDevice = vi.fn(() => '00-aaaa1111222233334444555566667777-0000000000000001-01');

    const renderView = (
      nextState = state,
      wsStatus: 'open' | 'closed' = 'open',
      commandResult: {
        seq: number;
        action: string;
        traceparent: string;
        ok: boolean;
        problem?: { detail?: string; title?: string };
      } | null = null
    ) => (
      <DevicesView
        state={nextState}
        selectedRoomId="all"
        onToggleDevice={vi.fn()}
        onSetDeviceLevel={vi.fn()}
        onToggleFavorite={vi.fn()}
        onDeleteDevice={vi.fn()}
        onToggleGroup={vi.fn()}
        onRefreshCloudDevice={onRefreshCloudDevice}
        onSyncCloud={onSyncCloud}
        onOpenProvision={vi.fn()}
        wsStatus={wsStatus}
        commandResult={commandResult}
        token="test-token"
      />
    );

    const { rerender } = render(renderView());
    const syncBtn = screen.getByRole('button', { name: 'Sync Tuya Cloud' });
    fireEvent.click(syncBtn);
    expect(syncBtn).toHaveTextContent('Syncing Cloud…');
    expect(syncBtn).toBeDisabled();

    // Terminal 502 Upstream Core Error immediately clears the pending lock
    rerender(
      renderView(state, 'open', {
        seq: 1,
        action: 'tuya:cloud:sync',
        traceparent: '00-9890d784388afb225f4a5aec568c0170-df1cc60eb8ecad8b-01',
        ok: false,
        problem: { title: 'Upstream Core Error', detail: 'Core unreachable' },
      })
    );
    expect(screen.getByRole('button', { name: 'Sync Tuya Cloud' })).toHaveTextContent('Sync Tuya Cloud');
    expect(screen.getByRole('button', { name: 'Sync Tuya Cloud' })).not.toBeDisabled();

    // WS disconnect clears an active Syncing Cloud lock
    fireEvent.click(screen.getByRole('button', { name: 'Sync Tuya Cloud' }));
    expect(screen.getByRole('button', { name: 'Sync Tuya Cloud' })).toHaveTextContent('Syncing Cloud…');
    rerender(renderView(state, 'closed', null));
    expect(screen.getByRole('button', { name: 'Sync Tuya Cloud' })).toHaveTextContent('Sync Tuya Cloud');
    expect(screen.getByRole('button', { name: 'Sync Tuya Cloud' })).toBeDisabled();

    // Per-device Refresh Cloud pending clears only on matching device commandResult
    rerender(renderView(state, 'open', null));
    const refreshA = screen.getByRole('button', { name: 'Refresh Cloud Cloud Switch A' });
    const refreshB = screen.getByRole('button', { name: 'Refresh Cloud Cloud Switch B' });
    fireEvent.click(refreshA);
    expect(refreshA).toHaveTextContent('Refreshing…');
    expect(refreshB).toHaveTextContent('Refresh Cloud');

    rerender(
      renderView(state, 'open', {
        seq: 2,
        action: 'tuya:cloud:refresh',
        traceparent: '00-aaaa1111222233334444555566667777-0000000000000001-01',
        ok: false,
      })
    );
    expect(screen.getByRole('button', { name: 'Refresh Cloud Cloud Switch A' })).toHaveTextContent('Refresh Cloud');

    // Offline Core disables Sync Tuya Cloud & Refresh Cloud while preserving cached devices
    const offlineState = {
      ...state,
      cores: [{ ...state.cores[0], status: 'disconnected' as const, error: 'Timeout' }],
    };
    rerender(renderView(offlineState, 'open', null));
    expect(screen.getByText('Cloud Switch A')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sync Tuya Cloud' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh Cloud Cloud Switch A' })).toBeDisabled();
  });

  it('F16-F20: enforces uncorrelated timestamp isolation, independent deadlines, per-Core grid/list parity, and safe missing/late handling', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-02T09:00:00.000Z'));

    const base = createMockAppState();
    const core1 = { ...base.cores[0], id: 'core-1', name: 'Core One', status: 'connected' as const };
    const core2 = { ...base.cores[0], id: 'core-2', name: 'Core Two', status: 'disconnected' as const };
    const state = {
      ...base,
      activeCoreId: 'core-2', // activeCore is offline, core-1 is online
      cores: [core1, core2],
      devices: [
        {
          id: 'dev-c1',
          name: 'Plug Core 1',
          roomId: 'room-1',
          category: 'switches' as const,
          protocol: 'tuya_cloud' as const,
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: -50,
          lastSeen: '2026-01-10T10:00:00.000Z',
          tuyaDeviceId: 'cloud-c1',
          tuyaMode: 'cloud' as const,
          tuyaSource: 'cloud' as const,
          coreId: 'core-1',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef012345c1',
          tuyaCanonicalCoreId: 'core-1',
        },
        {
          id: 'dev-c2',
          name: 'Plug Core 2',
          roomId: 'room-1',
          category: 'switches' as const,
          protocol: 'tuya_cloud' as const,
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: -50,
          lastSeen: '2026-01-10T10:00:00.000Z',
          tuyaDeviceId: 'cloud-c2',
          tuyaMode: 'cloud' as const,
          tuyaSource: 'cloud' as const,
          coreId: 'core-2',
          tuyaCanonicalDeviceId: 'd_0123456789abcdef012345c2',
          tuyaCanonicalCoreId: 'core-2',
        },
      ],
    };

    let nextTp = '';
    const onRefreshCloudDevice = vi.fn(() => nextTp);
    const renderView = (
      s = state,
      commandResult: {
        seq: number;
        action: string;
        traceparent: string;
        ok: boolean;
      } | null = null
    ) => (
      <DevicesView
        state={s}
        selectedRoomId="all"
        onToggleDevice={vi.fn()}
        onSetDeviceLevel={vi.fn()}
        onToggleFavorite={vi.fn()}
        onDeleteDevice={vi.fn()}
        onToggleGroup={vi.fn()}
        onRefreshCloudDevice={onRefreshCloudDevice}
        onSyncCloud={vi.fn(() => '')}
        onOpenProvision={vi.fn()}
        wsStatus="open"
        commandResult={commandResult}
        token="test-token"
      />
    );

    const { rerender } = render(renderView());

    // F17: Grid parity — Core 1 is online so Plug Core 1 is enabled even though activeCoreId (core-2) is offline
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 2' })).toBeDisabled();

    // F17: List parity — switching to List view enforces the exact same per-Core guard
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 2' })).toBeDisabled();

    // F20: Missing traceparent does NOT create an orphan pending lock
    nextTp = '';
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' }));
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).toHaveTextContent('Refresh Cloud');

    // F20: Synchronous dispatch exception does NOT create an orphan pending lock
    onRefreshCloudDevice.mockImplementationOnce(() => {
      throw new Error('sync dispatch failed');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' }));
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).toHaveTextContent('Refresh Cloud');

    // F16 & F18: Start refresh on Plug Core 1 at t=0 (deadline t=20s)
    nextTp = 'tp-c1-first';
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' }));
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).toHaveTextContent('Refreshing…');

    // Duplicate click while pending is ignored
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' }));
    expect(onRefreshCloudDevice).toHaveBeenCalledTimes(3); // 1 empty-tp + 1 throw + 1 valid

    // Uncorrelated global lastRefreshAt timestamp update MUST NOT clear Plug Core 1 pending
    rerender(
      renderView({
        ...state,
        tuyaStatus: {
          ...state.tuyaStatus,
          requestUsage: {
            configured: true,
            manualOnly: true,
            localEstimate: true,
            note: 'Core-local counters',
            lastRefreshAt: '2027-01-02T09:00:05.000Z',
          },
        },
      })
    );
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).toHaveTextContent('Refreshing…');

    // Late/unrelated commandResult traceparent MUST NOT clear Plug Core 1 pending
    rerender(
      renderView(state, {
        seq: 1,
        action: 'tuya:cloud:refresh',
        traceparent: 'tp-other-old',
        ok: true,
      })
    );
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).toHaveTextContent('Refreshing…');

    // F18: Bring Core 2 online and start Plug Core 2 at t=10s; Plug Core 1 deadline must still fire at t=20s
    const bothOnline = { ...state, cores: [core1, { ...core2, status: 'connected' as const }] };
    rerender(renderView(bothOnline));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    nextTp = 'tp-c2-second';
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 2' }));
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 2' })).toHaveTextContent('Refreshing…');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    // At t=20s, Plug Core 1 expires independently while Plug Core 2 (deadline t=30s) remains pending!
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 1' })).toHaveTextContent('Refresh Cloud');
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 2' })).toHaveTextContent('Refreshing…');

    // F19: Removing/disconnecting Core 2 releases Plug Core 2 pending without affecting Core 1
    rerender(renderView({ ...bothOnline, cores: [core1] }));
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 2' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh Cloud Plug Core 2' })).toHaveTextContent('Refresh Cloud');

    vi.useRealTimers();
  });
});
