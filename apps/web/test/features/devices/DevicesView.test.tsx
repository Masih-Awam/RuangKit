// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DevicesView } from '../../../src/features/devices/DevicesView.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('src/components/views/DevicesView', () => {
  it('filters by category and room, renders all device categories/modes, toggles groups/devices, and handles empty state', () => {
    const onSelectRoom = vi.fn();
    const onToggleDevice = vi.fn();
    const onSetDeviceLevel = vi.fn();
    const onToggleFavorite = vi.fn();
    const onDeleteDevice = vi.fn();
    const onToggleGroup = vi.fn();
    const onOpenProvision = vi.fn();
    const onOpenRoomManager = vi.fn();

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
        onSelectRoom={onSelectRoom}
        onToggleDevice={onToggleDevice}
        onSetDeviceLevel={onSetDeviceLevel}
        onToggleFavorite={onToggleFavorite}
        onDeleteDevice={onDeleteDevice}
        onToggleGroup={onToggleGroup}
        onOpenProvision={onOpenProvision}
        onOpenRoomManager={onOpenRoomManager}
        token="test-token"
      />
    );

    expect(screen.getByText('Main Meter')).toBeInTheDocument();
    expect(screen.getByText(/Unassigned/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rooms' }));
    expect(onOpenRoomManager).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onOpenProvision).toHaveBeenCalledTimes(1);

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
    expect(screen.getByRole('dialog', { name: 'Tuya Local IR' })).toBeInTheDocument();
    expect(screen.getByText(/independent from Tuya Cloud/)).toBeInTheDocument();
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('deviceId=d_0123456789abcdef01234567');
    expect(String(fetchSpy.mock.calls[0]?.[0])).not.toContain('ty-ac');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Tuya Local IR' })).toBeNull();
    fetchSpy.mockRestore();

    fireEvent.click(screen.getByRole('button', { name: 'Star Ceiling Light' }));
    expect(onToggleFavorite).toHaveBeenCalledWith('d-light');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ceiling Light' }));
    expect(onDeleteDevice).not.toHaveBeenCalled();
    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ceiling Light' }));
    expect(onDeleteDevice).toHaveBeenCalledWith('d-light');

    fireEvent.change(screen.getByRole('slider', { name: 'Ceiling Light level' }), { target: { value: '42' } });
    expect(onSetDeviceLevel).toHaveBeenCalledWith('d-light', 42);

    // Room buttons & Category filter
    fireEvent.click(screen.getByRole('button', { name: 'All Rooms' }));
    expect(onSelectRoom).toHaveBeenCalledWith('all');
    fireEvent.click(screen.getByRole('button', { name: 'Living Room' }));
    expect(onSelectRoom).toHaveBeenCalledWith('room-1');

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

    // Room-filtered view with no matching devices & empty groups
    rerender(
      <DevicesView
        state={{ ...state, deviceGroups: [] }}
        selectedRoomId="room-2"
        onSelectRoom={onSelectRoom}
        onToggleDevice={onToggleDevice}
        onSetDeviceLevel={onSetDeviceLevel}
        onToggleFavorite={onToggleFavorite}
        onDeleteDevice={onDeleteDevice}
        onToggleGroup={onToggleGroup}
        onOpenProvision={onOpenProvision}
        onOpenRoomManager={onOpenRoomManager}
        token="test-token"
      />
    );
    expect(screen.getByText('No live devices yet.')).toBeInTheDocument();
  });
});
