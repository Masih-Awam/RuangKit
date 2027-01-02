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

  it('preserves 24/page Grid default with 12/24/50 pagination, ARIA26 nav semantics, boundary controls, and clamping on shrink', () => {
    const fiftyOne = Array.from({ length: 51 }, (_, i) => makeDevice(i + 1));
    const { rerender } = renderDevices(fiftyOne);

    const nav = screen.getByRole('navigation', { name: 'Pagination' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByText('51 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–24')).toBeInTheDocument();
    expect(screen.getByLabelText('Page 1 of 3')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    // Navigate to last page (3 of 3) and verify boundary disabled state
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    }
    expect(screen.getByLabelText('Page 3 of 3')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Showing 49–51')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    // Shrink list from 51 -> 25 items while on page 3: clamps cleanly to page 2 of 2
    const twentyFive = fiftyOne.slice(0, 25);
    rerender(
      <DevicesView
        state={createMockAppState({ devices: twentyFive })}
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
    expect(screen.getByText('Showing 25–25')).toBeInTheDocument();

    // Change page size to 50 -> single page, resets to page 1
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '50' }));
    expect(screen.getByText('Showing 1–25')).toBeInTheDocument();
  });
});
