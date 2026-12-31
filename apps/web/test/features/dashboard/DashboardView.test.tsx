// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DashboardView } from '../../../src/features/dashboard/DashboardView.tsx';
import {
  createDefaultPreferences,
  DEFAULT_HERO_IMAGE,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import {
  DASHBOARD_SAVE_ERROR,
  dashboardPreferencesStorageKey,
  LEGACY_CARDS_STORAGE_KEY,
  LEGACY_HERO_IMAGE_STORAGE_KEY,
} from '../../../src/features/dashboard/dashboardLayoutStorage.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

const STORAGE_KEY = dashboardPreferencesStorageKey({ accountId: 'user-1', homeId: 'home-1' });
const DEFAULT_IMAGE = DEFAULT_HERO_IMAGE;

function createHandlers() {
  return {
    onSelectRoom: vi.fn(),
    onOpenRoomManager: vi.fn(),
    onOpenAddWidget: vi.fn(),
    onRemoveWidget: vi.fn(),
    onToggleDevice: vi.fn(),
    onAdjustThermostat: vi.fn(),
    onToggleThermostat: vi.fn(),
    onUpdateVirtualPin: vi.fn(),
    onRunScene: vi.fn(),
    onOpenMqttConnect: vi.fn(),
    onSyncCore: vi.fn(),
    onNavigate: vi.fn(),
  };
}

type Handlers = ReturnType<typeof createHandlers>;

function Harness({
  state,
  handlers,
  initialEdit = false,
  selectedRoomId = 'all',
  accountId = 'user-1',
}: {
  state: ReturnType<typeof createMockAppState>;
  handlers: Handlers;
  initialEdit?: boolean;
  selectedRoomId?: string;
  accountId?: string;
}) {
  const [editing, setEditing] = useState(initialEdit);
  return (
    <DashboardView
      state={state}
      accountId={accountId}
      selectedRoomId={selectedRoomId}
      customizeMode={editing}
      onToggleCustomize={() => setEditing((value) => !value)}
      {...handlers}
    />
  );
}

function richState() {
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
      { id: 'slider', title: 'Dimmer Slider', type: 'slider', mcuId: 'mcu-1', virtualPin: 'V1', roomId: 'room-1', accent: 'blue', min: 0, max: 100 },
      { id: 'button', title: 'Relay Button', type: 'button', mcuId: 'mcu-1', virtualPin: 'V0', roomId: 'room-1', accent: 'coral' },
      { id: 'gauge', title: 'Temperature Gauge', type: 'gauge', mcuId: 'mcu-1', virtualPin: 'V2', roomId: 'room-1', accent: 'amber', min: 0, max: 50 },
    ],
  });
  return state;
}

describe('DashboardView', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps view mode fully interactive for climate, navigation, rooms, devices, scenes and pinned widgets', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const handlers = createHandlers();
    const state = richState();
    const { container } = render(<Harness state={state} handlers={handlers} />);

    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(14);
    expect(container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(0);
    expect(container.querySelectorAll('.react-resizable-handle')).toHaveLength(0);
    expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove Relay Switch' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle climate power' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause climate' }));
    expect(handlers.onToggleThermostat).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Decrease target temperature' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase target temperature' }));
    expect(handlers.onAdjustThermostat).toHaveBeenCalledWith(-1);
    expect(handlers.onAdjustThermostat).toHaveBeenCalledWith(1);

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
    expect(handlers.onNavigate).toHaveBeenCalledWith('energy');
    expect(handlers.onNavigate).toHaveBeenCalledWith('hardware');
    expect(handlers.onNavigate).toHaveBeenCalledWith('devices');

    fireEvent.click(screen.getByRole('button', { name: 'Living Room' }));
    fireEvent.click(screen.getByRole('button', { name: 'All Rooms' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage rooms' }));
    fireEvent.click(screen.getByRole('button', { name: /All Devices/i }));
    expect(handlers.onSelectRoom).toHaveBeenCalledWith('room-1');
    expect(handlers.onSelectRoom).toHaveBeenCalledWith('all');
    expect(handlers.onOpenRoomManager).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Ceiling Lamp' }));
    expect(handlers.onToggleDevice).toHaveBeenCalledWith('d-light', 'Dashboard');
    fireEvent.click(screen.getByRole('button', { name: /Pin Control/i }));
    expect(handlers.onOpenAddWidget).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('switch', { name: 'Relay Switch' }));
    expect(handlers.onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V0', false);
    fireEvent.change(screen.getByRole('slider', { name: 'Dimmer Slider level' }), {
      target: { value: '80' },
    });
    expect(handlers.onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V1', 80);
    fireEvent.click(screen.getByRole('button', { name: 'Activate Relay Button' }));
    expect(handlers.onUpdateVirtualPin).toHaveBeenCalledWith('mcu-1', 'V0', false);
    expect(screen.getByRole('meter', { name: 'Current CO₂ level' })).toHaveAttribute(
      'aria-valuenow',
      '520'
    );
    expect(screen.queryByText('No CO₂ sensor data available.')).toBeNull();
  });

  it('isolates card actions while editing and keeps the draft across live telemetry updates', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const handlers = createHandlers();
    const state = richState();
    const { container, rerender } = render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    const panel = await screen.findByRole('region', { name: 'Edit dashboard' });
    expect(panel).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Widget/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Pin Control/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset Layout' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(14);
    expect(container.querySelectorAll('.react-resizable-handle')).toHaveLength(14);
    expect(container.querySelectorAll('[inert]')).toHaveLength(14);

    expect(screen.getByRole('button', { name: 'Toggle climate power' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Open Energy details' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'View power consumption' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'View telemetry trend' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Inspect Air Quality sensor' })).toBeNull();
    const metricContent = container.querySelector(
      '[data-dashboard-card="indoor_climate"] [inert]'
    ) as HTMLElement;
    expect(within(metricContent).queryByRole('button')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Toggle Ceiling Lamp' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /All Devices/i })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Relay Switch' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate Relay Button' })).toBeDisabled();
    expect(screen.getByRole('slider', { name: 'Dimmer Slider level' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle climate power' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Ceiling Lamp' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Relay Switch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Activate Relay Button' }));
    fireEvent.click(screen.getByRole('button', { name: /All Devices/i }));
    expect(handlers.onToggleThermostat).not.toHaveBeenCalled();
    expect(handlers.onNavigate).not.toHaveBeenCalled();
    expect(handlers.onToggleDevice).not.toHaveBeenCalled();
    expect(handlers.onRunScene).not.toHaveBeenCalled();
    expect(handlers.onUpdateVirtualPin).not.toHaveBeenCalled();

    // Room filtering stays outside movable content and remains usable.
    fireEvent.click(screen.getByRole('button', { name: 'Living Room' }));
    expect(handlers.onSelectRoom).toHaveBeenCalledWith('room-1');

    // Explicit edit actions still work.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    expect(container.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Air CO₂' })).toBeInTheDocument();
    const initialHiddenText = screen.getByText(/Add Card \(\d+ hidden\)/).textContent!;

    const updatedState = {
      ...state,
      thermostat: { ...state.thermostat, targetTemp: 27 },
      devices: state.devices.map((device) =>
        device.id === 'd-sensor'
          ? { ...device, metrics: { ...device.metrics, temperature: 26, co2: 610 } }
          : device
      ),
    };
    rerender(<Harness state={updatedState} handlers={handlers} />);
    expect(container.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    expect(screen.getByText(initialHiddenText)).toBeInTheDocument();
    expect(screen.getByText('27°C')).toBeInTheDocument();

    // Immediate server-mutating widget add/remove actions are unavailable while editing.
    expect(screen.queryByRole('button', { name: 'Remove Relay Switch' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Pin Control/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(handlers.onOpenAddWidget).not.toHaveBeenCalled();
    expect(handlers.onRemoveWidget).not.toHaveBeenCalled();
  });

  it('saves geometry, visibility and photo only on Save, and restores them after reload', async () => {
    const handlers = createHandlers();
    const state = richState();
    const first = render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase Home Climate Hero size' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    fireEvent.change(screen.getByLabelText('Custom hero image URL'), {
      target: { value: '/assets/my-hero.jpg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply URL' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/my-hero.jpg'
    );
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(handlers.onRemoveWidget).not.toHaveBeenCalled();
    const savedRaw = window.localStorage.getItem(STORAGE_KEY);
    expect(savedRaw).not.toBeNull();
    const saved = JSON.parse(savedRaw!) as {
      visibleCards: string[];
      heroImage: string;
      layouts: { lg: Array<{ i: string; x: number; y: number; w: number; h: number }> };
    };
    expect(saved.visibleCards).not.toContain('air_co2');
    expect(saved.heroImage).toBe('/assets/my-hero.jpg');
    const savedHero = saved.layouts.lg.find((item) => item.i === 'hero')!;
    expect(savedHero.x).toBeGreaterThan(0);
    expect(savedHero.h).toBeGreaterThan(10);
    const savedTransform = (
      first.container.querySelector('[data-dashboard-card="hero"]') as HTMLElement
    ).style.transform;
    expect(savedTransform).toContain('translate');

    first.unmount();
    const reload = render(<Harness state={state} handlers={handlers} />);
    expect(reload.container.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/my-hero.jpg'
    );
    const reloadedHero = reload.container.querySelector(
      '[data-dashboard-card="hero"]'
    ) as HTMLElement;
    expect(reloadedHero.style.transform).toBe(savedTransform);
  });

  it('discards draft changes on Cancel and resets layout in the draft while keeping photos and widgets', async () => {
    const handlers = createHandlers();
    const state = richState();
    render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Grid Voltage card' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero right' }));
    fireEvent.change(screen.getByLabelText('Custom hero image URL'), {
      target: { value: '/assets/discard-me.jpg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply URL' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/discard-me.jpg'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(document.querySelector('[data-dashboard-card="grid_voltage"]')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    // Reset Layout restores defaults within the draft, preserves the photo and does not touch widgets/devices.
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Power Consumption card' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero right' }));
    fireEvent.change(screen.getByLabelText('Custom hero image URL'), {
      target: { value: '/assets/keep-photo.jpg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply URL' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Layout' }));
    expect(document.querySelector('[data-dashboard-card="power_consumption"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Reset Photo' })).toBeInTheDocument();
    expect(screen.getAllByText('Relay Switch').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Ceiling Lamp').length).toBeGreaterThanOrEqual(1);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as {
      visibleCards: string[];
      heroImage: string;
      layouts: { lg: Array<{ i: string; x: number; y: number; w: number; h: number }> };
    };
    expect(saved.visibleCards).toHaveLength(14);
    expect(saved.heroImage).toBe('/assets/keep-photo.jpg');
    expect(saved.layouts.lg.find((item) => item.i === 'hero')).toMatchObject({
      x: 0,
      y: 0,
      w: 8,
      h: 10,
    });
    expect(screen.getByText('Relay Switch')).toBeInTheDocument();
    expect(screen.getByText('Ceiling Lamp')).toBeInTheDocument();
  });

  it('keeps the draft open with an actionable error when storage rejects Save', async () => {
    const handlers = createHandlers();
    const state = richState();
    render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air Moisture card' }));

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(DASHBOARD_SAVE_ERROR);
    expect(screen.getByRole('region', { name: 'Edit dashboard' })).toBeInTheDocument();
    expect(document.querySelector('[data-dashboard-card="air_moisture"]')).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    setItemSpy.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull();
    expect(document.querySelector('[data-dashboard-card="air_moisture"]')).toBeNull();
  });

  it('exits edit mode and reloads defaults when the account scope changes', async () => {
    const handlers = createHandlers();
    const state = createMockAppState();
    const { rerender } = render(<Harness state={state} handlers={handlers} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Home Climate Hero card' }));
    expect(document.querySelector('[data-dashboard-card="hero"]')).toBeNull();

    rerender(<Harness state={state} handlers={handlers} accountId="user-2" />);
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(document.querySelector('[data-dashboard-card="hero"]')).not.toBeNull();
  });

  it('recovers an empty customized dashboard and keeps zero-Core connection entry points working', async () => {
    const preferences = createDefaultPreferences();
    preferences.visibleCards = [];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    const handlers = createHandlers();
    const state = createMockAppState({
      cores: [],
      devices: [],
      scenes: [],
      widgets: [],
      cloudMqtt: { ...createMockAppState().cloudMqtt, status: 'disconnected' },
      coreStatus: { ...createMockAppState().coreStatus, status: 'disconnected' },
    });
    render(<Harness state={state} handlers={handlers} />);

    expect(screen.getByText('Your dashboard is empty')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cloud Broker' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cloud Broker' }));
    expect(handlers.onOpenMqttConnect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit Dashboard' })[0]);
    await screen.findByRole('region', { name: 'Edit dashboard' });
    expect(screen.getByText('Add Card (9 hidden)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset Layout' }));
    expect(document.querySelectorAll('[data-dashboard-card]')).toHaveLength(9);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(screen.queryByText('Your dashboard is empty')).toBeNull();
    expect(document.querySelectorAll('[data-dashboard-card]')).toHaveLength(9);
  });

  it('imports legacy card visibility only through explicit opt-in without claiming on Cancel or importing photos', async () => {
    window.localStorage.setItem(
      LEGACY_CARDS_STORAGE_KEY,
      JSON.stringify(['hero', 'indoor_climate'])
    );
    window.localStorage.setItem(
      LEGACY_HERO_IMAGE_STORAGE_KEY,
      'https://example.com/legacy.jpg'
    );
    const handlers = createHandlers();
    const state = createMockAppState();
    const { container } = render(<Harness state={state} handlers={handlers} />);

    // View mode and default draft keep loaded preferences untouched until opt-in.
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(14);
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    expect(screen.getByText('Legacy card layout found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(container.querySelector('[data-dashboard-card="power_load"]')).toBeNull();
    expect(screen.getByText(/Add Card \(\d+ hidden\)/)).toBeInTheDocument();
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem('ruangkit.dashboard.legacy.v1.claim')).toBeNull();

    // Cancel discards the imported draft and re-offers legacy import next time.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(14);
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(window.localStorage.getItem('ruangkit.dashboard.legacy.v1.claim')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    expect(screen.getByText('Legacy card layout found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(LEGACY_HERO_IMAGE_STORAGE_KEY)).toBe(
      'https://example.com/legacy.jpg'
    );
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as {
      visibleCards: string[];
      heroImage: string;
    };
    expect(saved.visibleCards).toEqual(['hero', 'indoor_climate']);
    expect(saved.heroImage).toBe(DEFAULT_IMAGE);
  });

  it('does not duplicate a device that is already pinned in the grid in the quick strip', async () => {
    const handlers = createHandlers();
    const state = richState();
    render(<Harness state={state} handlers={handlers} />);

    expect(screen.getAllByRole('switch', { name: 'Toggle Ceiling Lamp' })).toHaveLength(1);
    expect(screen.getByRole('switch', { name: 'Toggle Bedroom AC' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Ceiling Lamp' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );

    expect(document.querySelector('[data-dashboard-card="device:d-light"]')).not.toBeNull();
    expect(screen.getAllByRole('switch', { name: 'Toggle Ceiling Lamp' })).toHaveLength(1);
    expect(screen.getByRole('switch', { name: 'Toggle Bedroom AC' })).toBeInTheDocument();
  });

  it('honors widget roomId visibility in view mode without mutating saved geometry or edit drafts', async () => {
    const handlers = createHandlers();
    const state = richState();
    const { rerender } = render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    const savedRaw = window.localStorage.getItem(STORAGE_KEY);
    expect(savedRaw).not.toBeNull();
    expect(screen.getByText('Relay Switch')).toBeInTheDocument();

    rerender(<Harness state={state} handlers={handlers} selectedRoomId="room-2" />);
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).toBeNull();
    expect(document.querySelector('[data-dashboard-card="widget:w2"]')).not.toBeNull();
    expect(document.querySelector('[data-dashboard-card="hero"]')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);

    rerender(<Harness state={state} handlers={handlers} selectedRoomId="room-1" />);
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    await screen.findByRole('region', { name: 'Edit dashboard' });
    fireEvent.click(screen.getByRole('button', { name: 'Move Home Climate Hero right' }));
    const draftTransform = (
      document.querySelector('[data-dashboard-card="hero"]') as HTMLElement
    ).style.transform;

    rerender(<Harness state={state} handlers={handlers} selectedRoomId="room-2" />);
    expect(screen.getByRole('region', { name: 'Edit dashboard' })).toBeInTheDocument();
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).not.toBeNull();
    expect(
      (document.querySelector('[data-dashboard-card="hero"]') as HTMLElement).style.transform
    ).toBe(draftTransform);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull()
    );
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);
  });
});
