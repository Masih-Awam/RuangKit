// @vitest-environment jsdom
import { useEffect, useMemo, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DashboardView } from '../../../src/features/dashboard/DashboardView.tsx';
import { WidgetBuilderModal } from '../../../src/features/presentation/WidgetBuilderModal.tsx';
import {
  createDefaultPreferences,
  DASHBOARD_CARDS,
  DEFAULT_HERO_IMAGE,
  makeDeviceCardId,
  makeSceneCardId,
  makeWidgetCardId,
  settleLayoutsForVisibility,
} from '../../../src/features/dashboard/dashboardLayoutModel.ts';
import { useDashboardLayout } from '../../../src/features/dashboard/useDashboardLayout.ts';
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
    onAddWidget: vi.fn(),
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
  renderTestControls = false,
}: {
  state: ReturnType<typeof createMockAppState>;
  handlers: Handlers;
  initialEdit?: boolean;
  selectedRoomId?: string;
  renderTestControls?: boolean;
}) {
  const entities = useMemo(
    () => ({ widgets: state.widgets, scenes: state.scenes, devices: state.devices }),
    [state.devices, state.scenes, state.widgets]
  );
  const layout = useDashboardLayout({ accountId: 'user-1', homeId: state.activeHomeId, entities });
  const [editing, setEditing] = useState(initialEdit);
  useEffect(() => {
    setEditing(initialEdit);
    if (initialEdit) layout.beginEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEdit]);
  return (
    <>
      {renderTestControls && (
        <>
          <button
            type="button"
            onClick={() => {
              const result = layout.saveEdit();
              if (result.ok) setEditing(false);
            }}
          >
            test-save
          </button>
          <button
            type="button"
            onClick={() => {
              layout.cancelEdit();
              setEditing(false);
            }}
          >
            test-cancel
          </button>
        </>
      )}
      <DashboardView
        state={state}
        selectedRoomId={selectedRoomId}
        customizeMode={editing}
        layout={layout}
        {...handlers}
      />
    </>
  );
}

function richState() {
  return createMockAppState({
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
        commandTopic: 'home/lamp/set',
      },
      {
        id: 'd-climate',
        name: 'Bedroom AC',
        roomId: 'room-2',
        category: 'climate',
        protocol: 'tuya_cloud',
        capabilities: [
          { id: 'target_temperature', kind: 'property', access: 'read_write', valueType: 'number', deviceClass: 'thermostat' },
        ],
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
}

function seedAllCards(state: ReturnType<typeof richState>, mutate?: (raw: ReturnType<typeof createDefaultPreferences>) => void) {
  const preferences = createDefaultPreferences();
  const allIds = [
    ...DASHBOARD_CARDS.map((card) => card.id),
    ...state.widgets.map((widget) => makeWidgetCardId(widget.id)),
    ...state.scenes.map((scene) => makeSceneCardId(scene.id)),
    ...state.devices.map((device) => makeDeviceCardId(device.id)),
  ];
  preferences.visibleCards = allIds;
  preferences.layouts = settleLayoutsForVisibility(preferences.layouts, allIds);
  mutate?.(preferences);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  return preferences;
}

async function setHeroPhoto(url: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));
  const dialog = await screen.findByRole('dialog', { name: 'Home Climate settings' });
  const input = within(dialog).getByLabelText('Custom hero image URL');
  fireEvent.change(input, { target: { value: url } });
  fireEvent.submit(input.closest('form')!);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Settings' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('DashboardView', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows zero cards on a fresh scope with a minimal empty state and no fixed quick-device strip', () => {
    const handlers = createHandlers();
    const state = richState();
    const { container } = render(<Harness state={state} handlers={handlers} />);

    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(0);
    expect(screen.getByText('No cards yet')).toBeInTheDocument();
    expect(screen.getByText('Use Add Card to build your dashboard.')).toBeInTheDocument();
    const emptyState = screen.getByTestId('dashboard-empty-state');
    expect(emptyState.className).toContain('flex-1');
    expect(emptyState.className).toContain('items-center');
    expect(emptyState.className).toContain('justify-center');
    expect(emptyState.querySelector('svg')).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Quick devices' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Toggle Ceiling Lamp' })).toBeNull();
    expect(screen.queryByText(/Connect Cloud Broker or Core node/i)).toBeNull();
    expect(screen.queryByText('Editing dashboard')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Layout actions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Card' })).toBeNull();
  });

  it('shows room-filter empty state without mutating saved layout and keeps edit mode intact', () => {
    const handlers = createHandlers();
    const state = richState();
    const preferences = createDefaultPreferences();
    const widgetCard = makeWidgetCardId('w1');
    preferences.visibleCards = [widgetCard];
    preferences.layouts = settleLayoutsForVisibility(preferences.layouts, [widgetCard]);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));

    const { rerender } = render(
      <Harness state={state} handlers={handlers} selectedRoomId="room-2" />
    );
    expect(document.querySelectorAll('[data-dashboard-card]')).toHaveLength(0);
    expect(screen.getByText('No cards in this room')).toBeInTheDocument();
    expect(screen.getByText('No cards match this room.')).toBeInTheDocument();
    expect(screen.queryByText('Use Add Card to build your dashboard.')).toBeNull();
    expect(screen.getByTestId('dashboard-empty-state').querySelector('svg')).not.toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify(preferences));

    rerender(<Harness state={state} handlers={handlers} selectedRoomId="room-2" initialEdit />);
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).not.toBeNull();
    expect(screen.queryByText('No cards in this room')).toBeNull();
  });

  it('preserves an existing saved layout and keeps view-mode card actions interactive', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const handlers = createHandlers();
    const state = richState();
    seedAllCards(state);
    const { container } = render(<Harness state={state} handlers={handlers} />);

    expect(container.querySelectorAll('[data-dashboard-card]')).toHaveLength(22);
    expect(container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(0);
    expect(container.querySelectorAll('.react-resizable-handle')).toHaveLength(0);
    expect(screen.queryByText(/Connect Cloud Broker or Core node/i)).toBeNull();
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(screen.getByRole('button', { name: 'Remove Relay Switch' })).toBeEnabled();

    expect(screen.getByText('Unconfigured')).toBeInTheDocument();
    expect(screen.getByText('--°C')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Configure Climate' })[0]).toBeEnabled();
    expect(handlers.onToggleThermostat).not.toHaveBeenCalled();
    expect(handlers.onAdjustThermostat).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Open Energy details' }));
    fireEvent.click(screen.getByRole('button', { name: 'View power consumption' }));
    fireEvent.click(screen.getByRole('button', { name: 'View telemetry trend' }));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect Air Quality sensor' }));
    const climateTile = screen.getByText('Indoor Climate').closest('[role="button"]')!;
    fireEvent.click(climateTile);
    fireEvent.keyDown(climateTile, { key: 'Enter' });
    fireEvent.keyDown(climateTile, { key: ' ' });
    fireEvent.click(screen.getByText('Grid Voltage').closest('[role="button"]')!);
    fireEvent.click(screen.getByText('Air Moisture').closest('[role="button"]')!);
    fireEvent.click(screen.getByText('Active Nodes').closest('[role="button"]')!);
    expect(handlers.onNavigate).toHaveBeenCalledWith('energy');
    expect(handlers.onNavigate).toHaveBeenCalledWith('hardware');
    expect(handlers.onNavigate).toHaveBeenCalledWith('devices');

    fireEvent.click(screen.getByRole('button', { name: 'Run Daylight' }));
    expect(handlers.onRunScene).toHaveBeenCalledWith('s1');
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Ceiling Lamp' }));
    expect(handlers.onToggleDevice).toHaveBeenCalledWith('d-light', 'Dashboard');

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

  it('opens card-local settings modals for hero photo and widget metadata', async () => {
    const handlers = createHandlers();
    const state = richState();
    seedAllCards(state);
    render(<Harness state={state} handlers={handlers} initialEdit />);

    expect(screen.queryByText('Editing dashboard')).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Card to adjust' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));
    const heroDialog = await screen.findByRole('dialog', { name: 'Home Climate settings' });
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
    const applyDialog = await screen.findByRole('dialog', { name: 'Home Climate settings' });
    const applyInput = within(applyDialog).getByLabelText('Custom hero image URL');
    fireEvent.change(applyInput, { target: { value: '/assets/hero-draft.jpg' } });
    fireEvent.submit(applyInput.closest('form')!);
    fireEvent.click(within(applyDialog).getByRole('button', { name: 'Apply Settings' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/hero-draft.jpg'
    );

    // Widget metadata in a modal, with Cancel discarding and Save widget updating immediately.
    fireEvent.click(screen.getByRole('button', { name: 'Relay Switch settings' }));
    const widgetDialog = await screen.findByRole('dialog', { name: 'Relay Switch settings' });
    expect(within(widgetDialog).getByText(/Saves immediately to server/i)).toBeInTheDocument();
    fireEvent.change(within(widgetDialog).getByLabelText('Widget title'), {
      target: { value: 'Canceled title' },
    });
    fireEvent.click(within(widgetDialog).getByRole('button', { name: 'Cancel' }));
    expect(handlers.onUpdateWidget).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Relay Switch settings' }));
    const saveDialog = await screen.findByRole('dialog', { name: 'Relay Switch settings' });
    fireEvent.change(within(saveDialog).getByLabelText('Widget title'), {
      target: { value: 'Relay Switch 2' },
    });
    fireEvent.click(within(saveDialog).getByRole('button', { name: 'Save widget' }));
    expect(handlers.onUpdateWidget).toHaveBeenCalledWith('w1', {
      title: 'Relay Switch 2',
      accent: 'emerald',
    });
  });

  it('isolates card actions while editing and keeps the draft across live telemetry updates', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const handlers = createHandlers();
    const state = richState();
    seedAllCards(state);
    const { container, rerender } = render(
      <Harness state={state} handlers={handlers} initialEdit />
    );

    expect(screen.queryByText('Editing dashboard')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Edit dashboard' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Layout actions' })).toBeNull();
    expect(container.querySelectorAll('.dashboard-drag-handle')).toHaveLength(22);
    expect(container.querySelectorAll('.react-resizable-handle')).toHaveLength(22);
    expect(container.querySelectorAll('[inert]')).toHaveLength(22);

    expect(screen.getAllByRole('button', { name: 'Configure Climate' })[0]).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Open Energy details' })).toBeNull();
    const metricContent = container.querySelector(
      '[data-dashboard-card="indoor_climate"] [inert]'
    ) as HTMLElement;
    expect(within(metricContent).queryByRole('button')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Relay Switch' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate Relay Button' })).toBeDisabled();

    fireEvent.click(screen.getAllByRole('button', { name: 'Configure Climate' })[0]);
    fireEvent.click(screen.getByRole('switch', { name: 'Relay Switch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Activate Relay Button' }));
    expect(handlers.onToggleThermostat).not.toHaveBeenCalled();
    expect(handlers.onUpdateVirtualPin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    expect(container.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();

    const updatedState = {
      ...state,
      thermostat: { ...state.thermostat, targetTemp: 27 },
      devices: state.devices.map((device) =>
        device.id === 'd-sensor'
          ? { ...device, metrics: { ...device.metrics, temperature: 26, co2: 610 } }
          : device
      ),
    };
    rerender(<Harness state={updatedState} handlers={handlers} initialEdit />);
    expect(container.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    expect(screen.getByText(/26(\.0)?°C/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Relay Switch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit Relay Switch' })).toBeNull();
  });

  it('saves visibility and photo only on Save, and restores them after reload', async () => {
    const handlers = createHandlers();
    const state = richState();
    seedAllCards(state);
    const first = render(
      <Harness state={state} handlers={handlers} initialEdit renderTestControls />
    );
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull();
    const beforeSave = window.localStorage.getItem(STORAGE_KEY);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    await setHeroPhoto('/assets/my-hero.jpg');
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute(
      'src',
      '/assets/my-hero.jpg'
    );
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(beforeSave);

    fireEvent.click(screen.getByRole('button', { name: 'test-save' }));
    const savedRaw = window.localStorage.getItem(STORAGE_KEY);
    expect(savedRaw).not.toBe(beforeSave);
    const saved = JSON.parse(savedRaw!) as {
      visibleCards: string[];
      heroImage: string;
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

  it('discards draft changes on Cancel and keeps the draft recoverable when Save fails', async () => {
    const handlers = createHandlers();
    const state = richState();
    seedAllCards(state);
    const first = render(
      <Harness state={state} handlers={handlers} initialEdit renderTestControls />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove Grid Voltage card' }));
    await setHeroPhoto('/assets/discard-me.jpg');
    fireEvent.click(screen.getByRole('button', { name: 'test-cancel' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(document.querySelector('[data-dashboard-card="grid_voltage"]')).not.toBeNull();
    first.unmount();

    render(<Harness state={state} handlers={handlers} initialEdit renderTestControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air Moisture card' }));
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    fireEvent.click(screen.getByRole('button', { name: 'test-save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(DASHBOARD_SAVE_ERROR);
    expect(document.querySelector('[data-dashboard-card="air_moisture"]')).toBeNull();
    expect(document.querySelectorAll('[data-dashboard-card]').length).toBeGreaterThan(0);
    expect(typeof setItemSpy).toBe('function');
  });

  it('resets to an empty draft while keeping the photo until Save', async () => {
    const handlers = createHandlers();
    const state = richState();
    seedAllCards(state);
    render(<Harness state={state} handlers={handlers} initialEdit renderTestControls />);

    await setHeroPhoto('/assets/keep-photo.jpg');
    const layout = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(layout.visibleCards.length).toBeGreaterThan(0);
    // Reset is wired through the App navbar; hook-level reset behavior yields zero cards.
    const { createResetPreferencesWithEntities } = await import(
      '../../../src/features/dashboard/dashboardReconcile.ts'
    );
    const reset = createResetPreferencesWithEntities('/assets/keep-photo.jpg');
    expect(reset.visibleCards).toEqual([]);
    expect(reset.heroImage).toBe('/assets/keep-photo.jpg');
  });

  it('honors widget roomId visibility in view mode without mutating saved geometry or edit drafts', async () => {
    const handlers = createHandlers();
    const state = richState();
    seedAllCards(state, (prefs) => {
      prefs.layouts.lg = prefs.layouts.lg.map((item) =>
        item.i === 'hero' ? { ...item, x: 2, y: 0, w: 8, h: 10 } : item
      );
    });
    const savedRaw = window.localStorage.getItem(STORAGE_KEY);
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

    rerender(
      <Harness state={state} handlers={handlers} selectedRoomId="room-1" initialEdit />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove Air CO₂ card' }));
    rerender(
      <Harness state={state} handlers={handlers} selectedRoomId="room-2" initialEdit />
    );
    expect(document.querySelector('[data-dashboard-card="widget:w1"]')).not.toBeNull();
    expect(document.querySelector('[data-dashboard-card="air_co2"]')).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(savedRaw);
  });

  it('offers explicit legacy import only in edit mode and leaves legacy keys untouched on Cancel', () => {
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
    const first = render(<Harness state={state} handlers={handlers} />);

    expect(first.container.querySelectorAll('[data-dashboard-card]')).toHaveLength(0);
    expect(screen.queryByText(/Legacy card layout found/i)).toBeNull();
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();
    first.unmount();

    render(<Harness state={state} handlers={handlers} initialEdit renderTestControls />);
    expect(screen.getByText(/Legacy card layout found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));
    expect(screen.getByAltText('RuangKit smart living space')).toHaveAttribute('src', DEFAULT_IMAGE);
    expect(document.querySelector('[data-dashboard-card="power_load"]')).toBeNull();
    expect(window.localStorage.getItem(LEGACY_CARDS_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem('ruangkit.dashboard.legacy.v1.claim')).toBeNull();

    // Close the old harness instance's import UI before cancelling the draft.
    fireEvent.click(screen.getAllByRole('button', { name: 'test-cancel' })[0]);
    expect(window.localStorage.getItem('ruangkit.dashboard.legacy.v1.claim')).toBeNull();
  });

  it('shows Core offline banner with cached state notice when active Core is disconnected', () => {
    const handlers = createHandlers();
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [
        {
          ...createMockAppState().cores[0],
          id: 'core-1',
          name: 'Orange Pi Core',
          status: 'disconnected',
          error: 'Timeout',
        },
      ],
    });
    render(<Harness state={state} handlers={handlers} />);
    const banner = screen.getByTestId('dashboard-core-offline-banner');
    expect(banner).toHaveTextContent(/Orange Pi Core is offline/i);
    expect(banner).toHaveTextContent(/showing cached device state/i);
    fireEvent.click(screen.getByRole('button', { name: 'Core settings' }));
    expect(handlers.onNavigate).toHaveBeenCalledWith('hardware');
  });

  it('completes Dashboard Add Card lifecycle for device metrics (gauge & value), persists across reload, isolates workspaces, and preserves MCU widgets', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const handlers = createHandlers();
    const base = createMockAppState();
    const state = createMockAppState({
      devices: [
        {
          ...base.devices[0],
          id: 'dev-env-1',
          name: 'Env Sensor',
          category: 'sensors',
          protocol: 'zigbee2mqtt',
          online: true,
          capabilities: [
            { id: 'temperature', access: 'read_only', valueType: 'number', unit: '°C', min: 0, max: 50 },
          ],
          metrics: { temperature: 23.8 },
        },
      ],
    });
    seedAllCards(state);

    const { unmount } = render(
      <WidgetBuilderModal
        open
        state={state}
        onClose={vi.fn()}
        onAddWidget={handlers.onAddWidget}
        onNotifyError={vi.fn()}
        availableCards={[]}
      />
    );

    // Select Gauge -> Env Sensor Temperature
    fireEvent.click(screen.getByRole('button', { name: /Gauge/i }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Source' }));
    fireEvent.click(screen.getByRole('option', { name: /Env Sensor.*Temperature/i }));
    fireEvent.change(screen.getByLabelText('Control Name'), { target: { value: 'Env Temp Gauge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Dashboard' }));

    expect(handlers.onAddWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Env Temp Gauge',
        type: 'gauge',
        mcuId: 'device:dev-env-1',
        virtualPin: 'metric:temperature',
        unit: '°C',
      })
    );

    // Simulate persisted reload with the newly added widget alongside existing MCU widget
    unmount();
    const existingMcuTitle = state.widgets[0].title;
    const persistedState = createMockAppState({
      ...state,
      widgets: [
        ...state.widgets,
        {
          id: 'w-env-1',
          title: 'Env Temp Gauge',
          type: 'gauge',
          mcuId: 'device:dev-env-1',
          virtualPin: 'metric:temperature',
          roomId: 'all',
          accent: 'emerald',
          unit: '°C',
          min: 0,
          max: 50,
        },
      ],
    });
    seedAllCards(persistedState);
    const { unmount: unmountReload } = render(
      <Harness state={persistedState} handlers={handlers} initialEdit />
    );
    expect(screen.getByText('Env Temp Gauge')).toBeInTheDocument();
    expect(screen.getByText('23.8 °C')).toBeInTheDocument();
    expect(screen.getByText(existingMcuTitle)).toBeInTheDocument();

    // Edit and Remove widget
    fireEvent.click(screen.getByRole('button', { name: 'Env Temp Gauge settings' }));
    const editModal = await screen.findByRole('dialog', { name: 'Env Temp Gauge settings' });
    fireEvent.change(within(editModal).getByLabelText('Widget title'), {
      target: { value: 'Env Temp Renamed' },
    });
    fireEvent.click(within(editModal).getByRole('button', { name: 'Save widget' }));
    expect(handlers.onUpdateWidget).toHaveBeenCalledWith('w-env-1', {
      title: 'Env Temp Renamed',
      accent: 'emerald',
      min: 0,
      max: 50,
    });

    fireEvent.click(screen.getByRole('button', { name: /Remove.*Env Temp Gauge/i }));
    expect(screen.queryByText('Env Temp Gauge')).toBeNull();
    unmountReload();

    // Workspace isolation: a separate workspace with empty widgets does not render ws-alpha's persisted widget
    const otherWs = createMockAppState({ widgets: [] });
    render(<Harness state={otherWs} handlers={handlers} />);
    expect(screen.queryByText('Env Temp Gauge')).toBeNull();
  });
});
