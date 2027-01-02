// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { Device } from '@ruangkit/contracts';
import { DevicesView } from '../../../src/features/devices/DevicesView.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

function makeDevice(index: number, overrides: Partial<Device> = {}): Device {
  return {
    id: `dev-${index}`,
    name: `Device ${String(index).padStart(2, '0')}`,
    roomId: 'room-1',
    category: 'switches',
    protocol: 'mqtt',
    isOn: false,
    isFavorite: false,
    online: true,
    lastSeen: '2027-01-01T20:00:00.000Z',
    coreId: 'core-1',
    ...overrides,
  };
}

function renderDevices(devices: Device[]) {
  const state = createMockAppState({ devices });
  return render(
    <DevicesView
      state={state}
      selectedRoomId="all"
      onToggleDevice={vi.fn()}
      onSetDeviceLevel={vi.fn()}
      onToggleFavorite={vi.fn()}
      onDeleteDevice={vi.fn()}
      onToggleGroup={vi.fn()}
      onOpenProvision={vi.fn()}
    />
  );
}

describe('DevicesView connectivity & pagination (REQ-65-C1..C3, P1..P2)', () => {
  it('renders explicit connectivity badges in both Grid and List views and filters Unknown/Cached accurately', () => {
    const devices: Device[] = [
      makeDevice(1, {
        name: 'Live Switch',
        online: true,
        isOn: false,
        metrics: { play: false, switch_1: true },
      }),
      makeDevice(2, {
        name: 'Stale Lamp',
        online: false,
        isOn: true,
        commandTopic: 'home/lamp/set',
        commandMapping: { power: 'state' },
      }),
      makeDevice(3, { name: 'Unobserved Node', online: false, lastSeen: '' }),
      makeDevice(4, {
        name: 'Cloud Lock',
        protocol: 'tuya_cloud',
        tuyaDeviceId: 'tc-1',
        tuyaMode: 'cloud',
        online: true,
      }),
    ];
    renderDevices(devices);

    expect(screen.getByText('Online')).toBeInTheDocument();
    expect(screen.getByText('Offline')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getByText('Cached: Online')).toBeInTheDocument();
    // Default general inventory does not show raw DP / telemetry strips
    expect(screen.queryByText(/switch_1/i)).toBeNull();
    expect(screen.queryByText(/play:/i)).toBeNull();

    // Switch to List view and verify identical connectivity, no default telemetry, and control availability (F06)
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getByText('Cached: Online')).toBeInTheDocument();
    expect(screen.getByText(/Observed 2027-01-01T20:00:00\.000Z/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Toggle Stale Lamp' })).not.toBeDisabled();
    expect(screen.queryByText(/switch_1/i)).toBeNull();

    // F04: Explicit live vs cached filter semantics
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Online (live)' }));
    expect(screen.getByText('Live Switch')).toBeInTheDocument();
    expect(screen.queryByText('Cloud Lock')).toBeNull();

    // Filter by Unknown / unobserved
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Unknown / unobserved' }));
    expect(screen.getByText('Unobserved Node')).toBeInTheDocument();
    expect(screen.queryByText('Live Switch')).toBeNull();
    expect(screen.queryByText('Stale Lamp')).toBeNull();

    // Filter by Cached: Online
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Cached: Online' }));
    expect(screen.getByText('Cloud Lock')).toBeInTheDocument();
    expect(screen.queryByText('Unobserved Node')).toBeNull();
  });

  it('preserves 12/page Grid default with 12/24/50 pagination, ARIA26 nav semantics, boundary controls, and clamping on shrink', () => {
    const fiftyOne = Array.from({ length: 51 }, (_, i) => makeDevice(i + 1));
    const { rerender } = renderDevices(fiftyOne);

    const nav = screen.getByRole('navigation', { name: 'Pagination' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByText('51 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();
    expect(screen.getByLabelText('Page 1 of 5')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    // Navigate to last page (5 of 5) and verify boundary disabled state
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    }
    expect(screen.getByLabelText('Page 5 of 5')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Showing 49–51')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    // Shrink list from 51 -> 13 items while on page 5: clamps cleanly to page 2 of 2
    const thirteen = fiftyOne.slice(0, 13);
    rerender(
      <DevicesView
        state={createMockAppState({ devices: thirteen })}
        selectedRoomId="all"
        onToggleDevice={vi.fn()}
        onSetDeviceLevel={vi.fn()}
        onToggleFavorite={vi.fn()}
        onDeleteDevice={vi.fn()}
        onToggleGroup={vi.fn()}
        onOpenProvision={vi.fn()}
      />
    );
    expect(screen.getByLabelText('Page 2 of 2')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Showing 13–13')).toBeInTheDocument();

    // Change page size to 24 -> single page, resets to page 1
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '24' }));
    expect(screen.getByText('Showing 1–13')).toBeInTheDocument();
  });

  it('applies deterministic Grid->List (50) and List->Grid (12) defaults, preserves active-mode choices, and issues zero REST calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const fiftyFive = Array.from({ length: 55 }, (_, i) => makeDevice(i + 1));
    renderDevices(fiftyFive);

    // Starts in Grid at 12/page
    expect(screen.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();

    // Manually choose 24/page in Grid, then click active Grid button -> preserves 24
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '24' }));
    expect(screen.getByText('Showing 1–24')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.getByText('Showing 1–24')).toBeInTheDocument();

    // Actual transition Grid (24) -> List -> deterministically sets 50/page
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByRole('button', { name: 'List view' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Showing 1–50')).toBeInTheDocument();

    // Manually choose 24/page in List, then click active List button -> preserves 24
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '24' }));
    expect(screen.getByText('Showing 1–24')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByText('Showing 1–24')).toBeInTheDocument();

    // Actual transition List (24) -> Grid -> deterministically sets 12/page
    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();

    // Transition Grid (50) -> List -> 50, then List (50) -> Grid -> 12
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '50' }));
    expect(screen.getByText('Showing 1–50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByText('Showing 1–50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('keeps Tuya Local & Cloud separate, supports combined filters, quick controls, and capability details with zero REST calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const onToggleDevice = vi.fn();
    const onToggleFavorite = vi.fn();
    const baseCore = createMockAppState().cores[0];
    const state = createMockAppState({
      cores: [
        { ...baseCore, id: 'core-1', name: 'Core One', status: 'connected' },
        { ...baseCore, id: 'core-2', name: 'Core Two', status: 'connected' },
      ],
      devices: [
        makeDevice(1, {
          id: 'tuya-local-1',
          name: 'Local Plug',
          protocol: 'tuya_local',
          tuyaDeviceId: 'tuya-local-dev-1',
          tuyaMode: 'local',
          coreId: 'core-1',
          online: true,
          capabilities: [{ id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean' }],
        }),
        makeDevice(2, {
          id: 'tuya-cloud-1',
          name: 'Cloud Plug',
          protocol: 'tuya_cloud',
          tuyaDeviceId: 'tuya-cloud-dev-1',
          tuyaMode: 'cloud',
          coreId: 'core-2',
          online: false,
          capabilities: [{ id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean' }],
        }),
      ],
    });

    render(
      <DevicesView
        state={state}
        selectedRoomId="all"
        onToggleDevice={onToggleDevice}
        onSetDeviceLevel={vi.fn()}
        onToggleFavorite={onToggleFavorite}
        onDeleteDevice={vi.fn()}
        onToggleGroup={vi.fn()}
        onOpenProvision={vi.fn()}
      />
    );

    // Filter Tuya Local only -> excludes Tuya Cloud
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by adapter' }));
    fireEvent.click(screen.getByRole('option', { name: 'Tuya Local' }));
    expect(screen.getByText('Local Plug')).toBeInTheDocument();
    expect(screen.queryByText('Cloud Plug')).toBeNull();

    // Filter Tuya Cloud + Offline + Core Two
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by adapter' }));
    fireEvent.click(screen.getByRole('option', { name: 'Tuya Cloud' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Cached: Offline' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by Core node' }));
    fireEvent.click(screen.getByRole('option', { name: 'Core Two' }));
    expect(screen.getByText('Cloud Plug')).toBeInTheDocument();
    expect(screen.queryByText('Local Plug')).toBeNull();

    // Reset filters, switch to List view, exercise quick controls & capability details
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by adapter' }));
    fireEvent.click(screen.getByRole('option', { name: 'All adapters' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'All statuses' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter by Core node' }));
    fireEvent.click(screen.getByRole('option', { name: 'All Cores' }));
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));

    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Local Plug' }));
    expect(onToggleDevice).toHaveBeenCalledWith('tuya-local-1', 'Devices List');
    fireEvent.click(screen.getByRole('button', { name: 'Star Local Plug' }));
    expect(onToggleFavorite).toHaveBeenCalledWith('tuya-local-1');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Local Plug' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'View details' }));
    expect(screen.getByText(/tuya-local-dev-1/)).toBeInTheDocument();

    // Switch back to Grid view -> 12/page default restored
    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true');

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('enforces unified 15-minute stale-cache threshold across Grid and List views', () => {
    vi.useFakeTimers();
    const now = new Date('2027-01-02T11:00:00.000Z');
    vi.setSystemTime(now);
    const freshIso = new Date(now.getTime() - (15 * 60 * 1000 - 1)).toISOString();
    const staleIso = new Date(now.getTime() - (15 * 60 * 1000 + 1)).toISOString();

    renderDevices([
      makeDevice(1, {
        id: 'cloud-fresh',
        name: 'Cloud Fresh',
        protocol: 'tuya_cloud',
        tuyaDeviceId: 'tc-fresh',
        tuyaMode: 'cloud',
        online: true,
        lastSeen: freshIso,
      }),
      makeDevice(2, {
        id: 'cloud-stale',
        name: 'Cloud Stale',
        protocol: 'tuya_cloud',
        tuyaDeviceId: 'tc-stale',
        tuyaMode: 'cloud',
        online: true,
        lastSeen: staleIso,
      }),
    ]);

    // Grid view: exactly 1 'Stale cache' badge (for Cloud Stale only)
    expect(screen.getAllByText('Stale cache')).toHaveLength(1);

    // List view: also exactly 1 'Stale cache' badge
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getAllByText('Stale cache')).toHaveLength(1);
    vi.useRealTimers();
  });
});
