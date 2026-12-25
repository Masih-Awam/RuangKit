// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DashboardView } from '../../../../../src/components/views/DashboardView';
import { createMockAppState } from '../../../../fixtures/mockAppState';

describe('src/components/views/DashboardView', () => {
  afterEach(() => vi.restoreAllMocks());

  it('handles climate controls, navigation tiles, room filtering, devices, scenes, and pinned widgets', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onSelectRoom = vi.fn();
    const onOpenRoomManager = vi.fn();
    const onToggleCustomize = vi.fn();
    const onOpenAddWidget = vi.fn();
    const onRemoveWidget = vi.fn();
    const onToggleDevice = vi.fn();
    const onAdjustThermostat = vi.fn();
    const onToggleThermostat = vi.fn();
    const onUpdateVirtualPin = vi.fn();
    const onRunScene = vi.fn();
    const onOpenMqttConnect = vi.fn();
    const onSyncCore = vi.fn();
    const onNavigate = vi.fn();

    const state = createMockAppState({
      devices: [
        {
          id: 'd-meter',
          name: 'Meter',
          roomId: 'room-1',
          category: 'meters',
          protocol: 'mqtt',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 500,
          signalStrength: 90,
          lastSeen: '2026-01-10T10:00:00Z',
          metrics: { volt: 228, watt: 500, kwh: 12.4 },
        },
        {
          id: 'd-sensor',
          name: 'Air Sensor',
          roomId: 'room-1',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          isOn: false,
          isFavorite: true,
          online: true,
          wattage: 0,
          signalStrength: 88,
          lastSeen: '2026-01-10T10:00:00Z',
          metrics: { temperature: 24, co2: 520, humidity: 58 },
        },
        {
          id: 'd-light',
          name: 'Ceiling Lamp',
          roomId: 'room-1',
          category: 'lighting',
          protocol: 'mqtt',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 20,
          signalStrength: 85,
          lastSeen: '2026-01-10T10:00:00Z',
          commandKey: 'power',
        },
        {
          id: 'd-climate',
          name: 'Bedroom AC',
          roomId: 'room-2',
          category: 'climate',
          protocol: 'tuya_cloud',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 82,
          lastSeen: '2026-01-10T10:00:00Z',
          tuyaDeviceId: 'ty-ac',
        },
      ],
      energySeries: [
        { label: '', kwh: 0, watt: 0, maxKwh: 3 },
        { label: '09:00', kwh: 1.5, watt: 600, maxKwh: 3 },
        { label: '10:00', kwh: 2.6, watt: 1000, maxKwh: 3 },
      ],
      scenes: [
        { id: 's1', name: 'Daylight', accent: 'emerald', icon: 'sun', actions: [] },
        { id: 's2', name: 'Sleep', accent: 'blue', icon: 'moon', actions: [] },
        { id: 's3', name: 'Warm', accent: 'amber', icon: 'sun', actions: [] },
        { id: 's4', name: 'Alert', accent: 'coral', icon: 'sun', actions: [] },
      ],
      widgets: [
        { id: 'w1', title: 'Relay Switch', type: 'toggle', mcuId: 'mcu-1', virtualPin: 'V0', roomId: 'room-1', accent: 'emerald' },
        { id: 'w2', title: 'Missing Pin Stat', type: 'value', mcuId: 'missing-mcu', virtualPin: 'V99', roomId: 'all', accent: 'coral' },
        { id: 'w3', title: 'Bool Off Widget', type: 'value', mcuId: 'mcu-1', virtualPin: 'V3', roomId: 'room-1', accent: 'purple' },
        { id: 'w4', title: 'Unit From Pin', type: 'gauge', mcuId: 'mcu-1', virtualPin: 'V2', roomId: 'room-1', accent: 'blue' },
        { id: 'w5', title: 'Unitless Stat', type: 'value', mcuId: 'mcu-1', virtualPin: 'V5', roomId: 'room-2', accent: 'amber' },
      ],
    });
    state.microcontrollers[0].pins.push(
      {
        pin: 'V3',
        label: 'Gate',
        dataType: 'boolean',
        direction: 'input',
        value: false,
        lastUpdated: '2026-01-10T10:00:00Z',
      },
      {
        pin: 'V5',
        label: 'Counter',
        dataType: 'integer',
        direction: 'input',
        value: 42,
        lastUpdated: '2026-01-10T10:00:00Z',
      }
    );

    const { rerender } = render(
      <DashboardView
        state={state}
        selectedRoomId="all"
        onSelectRoom={onSelectRoom}
        onOpenRoomManager={onOpenRoomManager}
        customizeMode={true}
        onToggleCustomize={onToggleCustomize}
        onOpenAddWidget={onOpenAddWidget}
        onRemoveWidget={onRemoveWidget}
        onToggleDevice={onToggleDevice}
        onAdjustThermostat={onAdjustThermostat}
        onToggleThermostat={onToggleThermostat}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onRunScene={onRunScene}
        onOpenMqttConnect={onOpenMqttConnect}
        onSyncCore={onSyncCore}
        onNavigate={onNavigate}
      />
    );

    // Thermostat actions
    fireEvent.click(screen.getByRole('button', { name: 'Toggle climate power' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause climate' }));
    expect(onToggleThermostat).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Decrease target temperature' }));
    expect(onAdjustThermostat).toHaveBeenCalledWith(-1);
    fireEvent.click(screen.getByRole('button', { name: 'Increase target temperature' }));
    expect(onAdjustThermostat).toHaveBeenCalledWith(1);

    // Nav arrows & tiles (including keyboard Enter / Space / non-activating key)
    fireEvent.click(screen.getByRole('button', { name: 'Open Energy details' }));
    fireEvent.click(screen.getByRole('button', { name: 'View power consumption' }));
    fireEvent.click(screen.getByRole('button', { name: 'View telemetry trend' }));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Air Quality sensor' }));
    const climateTile = screen.getByText('Indoor Climate').closest('[role="button"]')!;
    fireEvent.click(climateTile);
    fireEvent.keyDown(climateTile, { key: 'Enter' });
    fireEvent.keyDown(climateTile, { key: ' ' });
    fireEvent.keyDown(climateTile, { key: 'Escape' });
    fireEvent.click(screen.getByText('Grid Voltage').closest('[role="button"]')!);
    fireEvent.click(screen.getByText('Air Moisture').closest('[role="button"]')!);
    fireEvent.click(screen.getByText('Active Nodes').closest('[role="button"]')!);
    expect(onNavigate).toHaveBeenCalledWith('energy');
    expect(onNavigate).toHaveBeenCalledWith('hardware');
    expect(onNavigate).toHaveBeenCalledWith('devices');

    // Room bar & customize
    fireEvent.click(screen.getByRole('button', { name: 'Living Room' }));
    fireEvent.click(screen.getByRole('button', { name: 'All Rooms' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage rooms' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(screen.getByRole('button', { name: /All Devices/i }));
    expect(onSelectRoom).toHaveBeenCalledWith('room-1');
    expect(onOpenRoomManager).toHaveBeenCalledTimes(1);
    expect(onToggleCustomize).toHaveBeenCalledTimes(1);

    // Featured device toggle, scene run, widget toggle & remove
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Ceiling Lamp' }));
    expect(onToggleDevice).toHaveBeenCalledWith('d-light', 'Dashboard');

    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.click(screen.getByRole('button', { name: /Daylight/i }));
    expect(onRunScene).toHaveBeenCalledWith('s1');

    fireEvent.click(screen.getByRole('button', { name: /Pin Control/i }));
    expect(onOpenAddWidget).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('switch', { name: 'Relay Switch' }));
    expect(onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V0', false);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Relay Switch' }));
    expect(onRemoveWidget).toHaveBeenCalledWith('w1');

    // Room-filtered view, connected empty devices (Sync Core), thermostat OFF, sparse device metrics, empty widgets/scenes
    const stateRoom2Connected = createMockAppState({
      devices: [
        {
          id: 'd-plain-on',
          name: 'Plain On',
          roomId: 'room-1',
          category: 'lighting',
          protocol: 'mqtt',
          isOn: true,
          isFavorite: false,
          online: true,
          wattage: 10,
          signalStrength: 80,
          lastSeen: '2026-01-10T10:00:00Z',
        },
        {
          id: 'd-m-empty',
          name: 'Empty Meter',
          roomId: 'room-1',
          category: 'meters',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 80,
          lastSeen: '2026-01-10T10:00:00Z',
        },
        {
          id: 'd-s-empty',
          name: 'Empty Sensor',
          roomId: 'room-1',
          category: 'sensors',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 80,
          lastSeen: '2026-01-10T10:00:00Z',
        },
        {
          id: 'd-c-off',
          name: 'Cmd Off',
          roomId: 'room-1',
          category: 'switches',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 80,
          lastSeen: '2026-01-10T10:00:00Z',
          commandKey: 'switch',
        },
        {
          id: 'd-plain-off',
          name: 'Plain Off',
          roomId: 'room-1',
          category: 'lighting',
          protocol: 'mqtt',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          signalStrength: 80,
          lastSeen: '2026-01-10T10:00:00Z',
        },
      ],
      thermostat: { ...state.thermostat, isOn: false },
      energySeries: [],
      scenes: [],
      widgets: [],
    });
    rerender(
      <DashboardView
        state={stateRoom2Connected}
        selectedRoomId="room-2"
        onSelectRoom={onSelectRoom}
        onOpenRoomManager={onOpenRoomManager}
        customizeMode={true}
        onToggleCustomize={onToggleCustomize}
        onOpenAddWidget={onOpenAddWidget}
        onRemoveWidget={onRemoveWidget}
        onToggleDevice={onToggleDevice}
        onAdjustThermostat={onAdjustThermostat}
        onToggleThermostat={onToggleThermostat}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onRunScene={onRunScene}
        onOpenMqttConnect={onOpenMqttConnect}
        onSyncCore={onSyncCore}
        onNavigate={onNavigate}
      />
    );
    expect(screen.getByText('Climate Paused')).toBeInTheDocument();
    expect(screen.getByText('No scenes created yet.')).toBeInTheDocument();
    expect(screen.getByText('No pinned telemetry widgets yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sync Core' }));
    expect(onSyncCore).toHaveBeenCalledWith('core-1');

    // Disconnected broker & core -> Cloud Broker CTA, room-1 devices render
    const disconnectedState = createMockAppState({
      devices: [],
      cloudMqtt: { ...state.cloudMqtt, status: 'disconnected' },
      coreStatus: { ...state.coreStatus, status: 'disconnected' },
      scenes: [],
      widgets: [],
    });
    rerender(
      <DashboardView
        state={disconnectedState}
        selectedRoomId="all"
        onSelectRoom={onSelectRoom}
        onOpenRoomManager={onOpenRoomManager}
        customizeMode={false}
        onToggleCustomize={onToggleCustomize}
        onOpenAddWidget={onOpenAddWidget}
        onRemoveWidget={onRemoveWidget}
        onToggleDevice={onToggleDevice}
        onAdjustThermostat={onAdjustThermostat}
        onToggleThermostat={onToggleThermostat}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onRunScene={onRunScene}
        onOpenMqttConnect={onOpenMqttConnect}
        onSyncCore={onSyncCore}
        onNavigate={onNavigate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cloud Broker' }));
    expect(onOpenMqttConnect).toHaveBeenCalledTimes(1);

    // Room-1 sparse metrics & room-filtered widgets coverage
    rerender(
      <DashboardView
        state={{ ...stateRoom2Connected, widgets: state.widgets }}
        selectedRoomId="room-1"
        onSelectRoom={onSelectRoom}
        onOpenRoomManager={onOpenRoomManager}
        customizeMode={false}
        onToggleCustomize={onToggleCustomize}
        onOpenAddWidget={onOpenAddWidget}
        onRemoveWidget={onRemoveWidget}
        onToggleDevice={onToggleDevice}
        onAdjustThermostat={onAdjustThermostat}
        onToggleThermostat={onToggleThermostat}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onRunScene={onRunScene}
        onOpenMqttConnect={onOpenMqttConnect}
        onSyncCore={onSyncCore}
        onNavigate={onNavigate}
      />
    );
    expect(screen.getByText('Empty Meter')).toBeInTheDocument();
    expect(screen.getByText('Relay Switch')).toBeInTheDocument();
    expect(screen.queryByText('Unitless Stat')).toBeNull();
  });

  it('renders live CO2 only, all scene icons, and slider/button/gauge widgets with delete confirmation', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onUpdateVirtualPin = vi.fn();
    const onRemoveWidget = vi.fn();
    const state = createMockAppState({
      scenes: [
        { id: 'film', name: 'Film', accent: 'blue', icon: 'film', actions: [] },
        { id: 'briefcase', name: 'Away', accent: 'amber', icon: 'briefcase', actions: [] },
        { id: 'shield', name: 'Guard', accent: 'coral', icon: 'shield', actions: [] },
        { id: 'moon', name: 'Sleep', accent: 'purple', icon: 'moon', actions: [] },
      ],
      widgets: [
        { id: 'slider', title: 'Dimmer Slider', type: 'slider', mcuId: 'mcu-1', virtualPin: 'V1', roomId: 'all', accent: 'blue', min: 0, max: 100 },
        { id: 'button', title: 'Relay Button', type: 'button', mcuId: 'mcu-1', virtualPin: 'V0', roomId: 'all', accent: 'coral' },
        { id: 'gauge', title: 'Temperature Gauge', type: 'gauge', mcuId: 'mcu-1', virtualPin: 'V2', roomId: 'all', accent: 'amber', min: 0, max: 50 },
      ],
    });
    const view = render(
      <DashboardView
        state={state}
        selectedRoomId="all"
        onSelectRoom={vi.fn()}
        onOpenRoomManager={vi.fn()}
        customizeMode
        onToggleCustomize={vi.fn()}
        onOpenAddWidget={vi.fn()}
        onRemoveWidget={onRemoveWidget}
        onToggleDevice={vi.fn()}
        onAdjustThermostat={vi.fn()}
        onToggleThermostat={vi.fn()}
        onUpdateVirtualPin={onUpdateVirtualPin}
        onRunScene={vi.fn()}
        onOpenMqttConnect={vi.fn()}
        onSyncCore={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent('No CO₂ sensor data available.');
    expect(screen.queryByText('420')).not.toBeInTheDocument();
    expect([...view.container.querySelectorAll('[data-scene-icon]')].map((node) => node.getAttribute('data-scene-icon')))
      .toEqual(['film', 'briefcase', 'shield', 'moon']);
    expect(screen.getByRole('meter', { name: 'Temperature Gauge' })).toHaveAttribute('aria-valuenow', '24.5');

    fireEvent.change(screen.getByRole('slider', { name: 'Dimmer Slider level' }), { target: { value: '80' } });
    expect(onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V1', 80);
    fireEvent.click(screen.getByRole('button', { name: 'Activate Relay Button' }));
    expect(onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V0', false);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Dimmer Slider' }));
    expect(confirm).toHaveBeenCalledWith('Remove widget Dimmer Slider? This action cannot be undone.');
    expect(onRemoveWidget).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dimmer Slider' }));
    expect(onRemoveWidget).toHaveBeenCalledWith('slider');
  });
});
