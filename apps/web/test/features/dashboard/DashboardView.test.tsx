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
    onOpenAddWidget: vi.fn(),
    onUpdateWidget: vi.fn(),
    onRemoveWidget: vi.fn(),
    onToggleDevice: vi.fn(),
    onAdjustThermostat: vi.fn(),
    onToggleThermostat: vi.fn(),
    onUpdateVirtualPin: vi.fn(),
    onRunScene: vi.fn(),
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

async function setHeroPhoto(url: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));
  const dialog = await screen.findByRole('dialog', { name: 'Home Climate settings' });
  const input = within(dialog).getByLabelText('Custom hero image URL');
  fireEvent.change(input, { target: { value: url } });
  fireEvent.submit(input.closest('form')!);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Photo' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

async function resetLayoutFromMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Layout actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /Reset Layout/i }));
}

describe('DashboardView', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps view mode interactive with compact actions, quick devices, and no bottom setup banner', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const handlers = createHandlers();
    const state = richState();
    const { container } = render(<Harness state={state} handlers={handlers} />);

    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(14);
    expect(container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(0);
    expect(container.querySelectorAll('.react-resizable-handle')).toHaveLength(0);
    expect(screen.queryByText(/Connect Cloud Broker or Core node/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cloud Broker' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Quick devices' })).toBeInTheDocument();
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

    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Ceiling Lamp' }));
    expect(handlers.onToggleDevice).toHaveBeenCalledWith('d-light', 'Dashboard');
    fireEvent.click(screen.getByRole('button', { name: 'Add Widget' }));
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
  });

  it('opens focused card-local settings modals for hero photo and widget metadata', () => {
    const handlers = createHandlers();
    const state = richState();
    render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    expect(screen.getByText('Editing dashboard')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Card to adjust' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));
    const heroDialog = screen.getByRole('dialog', { name: 'Home Climate settings' });
    const urlInput = within(heroDialog).getByLabelText('Custom hero image URL');
    fireEvent.change(urlInput, { target: { value: '/assets/staged.jpg' } });
    fireEvent.submit(urlInput.closest('form')!);
    expect(within(heroDialog).getByAltText('Hero photo preview')).toHaveAttribute(
      'src',
      '/assets/staged.jpg'
    );
    fireEvent.click(within(heroDialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);

    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));
    const applyDialog = screen.getByRole('dialog', { name: 'Home Climate settings' });
    const applyInput = within(applyDialog).getByLabelText('Custom hero image URL');
    fireEvent.change(applyInput, { target: { value: '/assets/hero-draft.jpg' } });
    fireEvent.submit(applyInput.closest('form')!);
    fireEvent.click(within(applyDialog).getByRole('button', { name: 'Apply Photo' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/hero-draft.jpg'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);

    // Widget metadata opens in a modal, with immediate server-save distinction and Cancel discard.
    fireEvent.click(screen.getByRole('button', { name: 'Edit Relay Switch' }));
    const widgetDialog = screen.getByRole('dialog', { name: 'Relay Switch settings' });
    expect(within(widgetDialog).getByText(/Saves immediately to server/i)).toBeInTheDocument();
    expect(within(widgetDialog).getByText(/Layout Cancel does not undo/i)).toBeInTheDocument();
    fireEvent.change(within(widgetDialog).getByLabelText('Widget title'), {
      target: { value: 'Canceled title' },
    });
    fireEvent.click(within(widgetDialog).getByRole('button', { name: 'Cancel' }));
    expect(handlers.onUpdateWidget).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Relay Switch' }));
    const saveDialog = screen.getByRole('dialog', { name: 'Relay Switch settings' });
    fireEvent.change(within(saveDialog).getByLabelText('Widget title'), {
      target: { value: 'Relay Switch 2' },
    });
    fireEvent.click(within(saveDialog).getByRole('button', { name: 'Save widget' }));
    expect(handlers.onUpdateWidget).toHaveBeenCalledWith('w1', {
      title: 'Relay Switch 2',
      accent: 'emerald',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('isolates card actions while editing and keeps the draft across live telemetry updates', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const handlers = createHandlers();
    const state = richState();
    const { container, rerender } = render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    expect(screen.getByText('Editing dashboard')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Widget' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Pin Control/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Add Card/i })).toBeEnabled();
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
    expect(screen.getByRole('switch', { name: 'Relay Switch' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate Relay Button' })).toBeDisabled();
    expect(screen.getByRole('slider', { name: 'Dimmer Slider level' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle climate power' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Ceiling Lamp' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Relay Switch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Activate Relay Button' }));
    expect(handlers.onToggleThermostat).not.toHaveBeenCalled();
    expect(handlers.onNavigate).not.toHaveBeenCalled();
    expect(handlers.onToggleDevice).not.toHaveBeenCalled();
    expect(handlers.onRunScene).not.toHaveBeenCalled();
    expect(handlers.onUpdateVirtualPin).not.toHaveBeenCalled();

    // Explicit edit actions still work.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    expect(container.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    const addCardButton = screen.getByRole('button', { name: /Add Card/i });
    const hiddenCountText = addCardButton.textContent;
    expect(hiddenCountText).toMatch(/Add Card\s*\d+/);
    fireEvent.click(addCardButton);
    const catalog = screen.getByRole('dialog', { name: 'Add Card' });
    expect(within(catalog).getByRole('button', { name: 'Air CO₂' })).toBeInTheDocument();
    fireEvent.click(within(catalog).getByRole('button', { name: 'Close Add Card' }));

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
    expect(screen.getByRole('button', { name: /Add Card/i }).textContent).toBe(hiddenCountText);
    expect(screen.getByText('27°C')).toBeInTheDocument();

    // Immediate server-mutating widget remove/edit actions are unavailable while editing.
    expect(screen.queryByRole('button', { name: 'Remove Relay Switch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit Relay Switch' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
    expect(handlers.onOpenAddWidget).not.toHaveBeenCalled();
    expect(handlers.onRemoveWidget).not.toHaveBeenCalled();
  });

  it('saves visibility and photo only on Save, and restores them after reload', async () => {
    const handlers = createHandlers();
    const state = richState();
    const first = render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    await setHeroPhoto('/assets/my-hero.jpg');
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/my-hero.jpg'
    );
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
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

    first.unmount();
    const reload = render(<Harness state={state} handlers={handlers} />);
    expect(reload.container.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/my-hero.jpg'
    );
  });

  it('discards draft changes on Cancel and resets layout in the draft while keeping photos and widgets', async () => {
    const handlers = createHandlers();
    const state = richState();
    render(<Harness state={state} handlers={handlers} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Grid Voltage card' }));
    await setHeroPhoto('/assets/discard-me.jpg');
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/discard-me.jpg'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(document.querySelector('[data-dashboard-card="grid_voltage"]')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Power Consumption card' }));
    await setHeroPhoto('/assets/keep-photo.jpg');
    await resetLayoutFromMenu();
    expect(document.querySelector('[data-dashboard-card="power_consumption"]')).not.toBeNull();
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/keep-photo.jpg'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));
    const resetDialog = screen.getByRole('dialog', { name: 'Home Climate settings' });
    expect(within(resetDialog).getByRole('button', { name: 'Reset Photo' })).toBeInTheDocument();
    fireEvent.click(within(resetDialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getAllByText('Relay Switch').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Ceiling Lamp').length).toBeGreaterThanOrEqual(1);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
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
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air Moisture card' }));

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(DASHBOARD_SAVE_ERROR);
    expect(screen.getByText('Editing dashboard')).toBeInTheDocument();
    expect(document.querySelector('[data-dashboard-card="air_moisture"]')).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    setItemSpy.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull();
    expect(document.querySelector('[data-dashboard-card="air_moisture"]')).toBeNull();
  });

  it('exits edit mode and reloads defaults when the account scope changes', async () => {
    const handlers = createHandlers();
    const state = createMockAppState();
    const { rerender } = render(<Harness state={state} handlers={handlers} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Home Climate Hero card' }));
    expect(document.querySelector('[data-dashboard-card="hero"]')).toBeNull();

    rerender(<Harness state={state} handlers={handlers} accountId="user-2" />);
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
    expect(document.querySelector('[data-dashboard-card="hero"]')).not.toBeNull();
  });

  it('recovers an empty customized dashboard through the compact catalog without a bottom setup banner', async () => {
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
    expect(screen.queryByText(/Connect Cloud Broker or Core node/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cloud Broker' })).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit Dashboard' })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Add Card/i }));
    const catalog = screen.getByRole('dialog', { name: 'Add Card' });
    expect(within(catalog).getByText('Add Card (9 hidden)')).toBeInTheDocument();
    fireEvent.click(within(catalog).getByRole('button', { name: 'Close Add Card' }));

    await resetLayoutFromMenu();
    expect(document.querySelectorAll('[data-dashboard-card]')).toHaveLength(9);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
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

    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(14);
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    expect(screen.getByText(/Legacy card layout found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(container.querySelector('[data-dashboard-card="power_load"]')).toBeNull();
    expect(screen.getByRole('button', { name: /Add Card/i }).textContent).toMatch(/Add Card\s*\d+/);
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem('ruangkit.dashboard.legacy.v1.claim')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(14);
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(window.localStorage.getItem('ruangkit.dashboard.legacy.v1.claim')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    expect(screen.getByText(/Legacy card layout found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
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
    fireEvent.click(screen.getByRole('button', { name: /Add Card/i }));
    const catalog = screen.getByRole('dialog', { name: 'Add Card' });
    fireEvent.click(within(catalog).getByRole('button', { name: 'Ceiling Lamp' }));
    fireEvent.click(within(catalog).getByRole('button', { name: 'Close Add Card' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());

    expect(document.querySelector('[data-dashboard-card="device:d-light"]')).not.toBeNull();
    expect(screen.getAllByRole('switch', { name: 'Toggle Ceiling Lamp' })).toHaveLength(1);
    expect(screen.getByRole('switch', { name: 'Toggle Bedroom AC' })).toBeInTheDocument();
  });

  it('honors widget roomId visibility in view mode without mutating saved geometry or edit drafts', async () => {
    const preferences = createDefaultPreferences();
    preferences.layouts.lg = preferences.layouts.lg.map((item) =>
      item.i === 'hero' ? { ...item, x: 2, y: 0, w: 8, h: 10 } : item
    );
    const savedRaw = JSON.stringify(preferences);
    window.localStorage.setItem(STORAGE_KEY, savedRaw);
    const handlers = createHandlers();
    const state = richState();
    const { rerender } = render(<Harness state={state} handlers={handlers} />);
    expect(document.querySelector('[data-dashboard-card="hero"]')).not.toBeNull();

    rerender(<Harness state={state} handlers={handlers} selectedRoomId="room-2" />);
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).toBeNull();
    expect(document.querySelector('[data-dashboard-card="widget:w2"]')).not.toBeNull();
    expect(document.querySelector('[data-dashboard-card="hero"]')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);

    rerender(<Harness state={state} handlers={handlers} selectedRoomId="room-1" />);
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);

    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    rerender(<Harness state={state} handlers={handlers} selectedRoomId="room-2" />);
    expect(screen.getByText('Editing dashboard')).toBeInTheDocument();
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).not.toBeNull();
    expect(document.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Editing dashboard')).toBeNull());
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).toBeNull();
    expect(document.querySelector('[data-dashboard-card="air_co2"]')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);
  });
});
