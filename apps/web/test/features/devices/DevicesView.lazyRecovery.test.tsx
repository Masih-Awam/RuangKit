// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

function createIrState() {
  return createMockAppState({
    devices: [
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
    ],
  });
}

async function renderDevices() {
  const { DevicesView } = await import('../../../src/features/devices/DevicesView.tsx');
  render(
    <DevicesView
      state={createIrState()}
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

describe('DevicesView nested TuyaIrModal lazy recovery', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock('../../../src/features/devices/TuyaIrModal.tsx');
  });

  it('lets users dismiss the pending Local IR modal skeleton and ignores a late chunk resolution', async () => {
    let resolveChunk!: (module: { TuyaIrModal: () => ReactElement }) => void;
    const pendingChunk = new Promise<{ TuyaIrModal: () => ReactElement }>((resolve) => {
      resolveChunk = resolve;
    });
    vi.doMock('../../../src/features/devices/TuyaIrModal.tsx', () => pendingChunk);

    await renderDevices();
    const trigger = screen.getByRole('button', { name: 'Manage Local IR for AC Unit' });
    trigger.focus();
    fireEvent.click(trigger);

    const loadingDialog = await screen.findByRole('dialog', { name: 'Loading Local IR' });
    expect(loadingDialog).toHaveAttribute('aria-modal', 'true');
    expect(loadingDialog.className).not.toContain('pointer-events-none');
    expect(screen.getByRole('button', { name: 'Close dialog' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog', { name: 'Loading Local IR' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Manage Local IR for AC Unit' }));
    expect(await screen.findByRole('dialog', { name: 'Loading Local IR' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Loading Local IR' })).toBeNull();

    await act(async () => {
      resolveChunk({
        TuyaIrModal: () => <div data-testid="late-ir-modal">IR Modal</div>,
      });
      await pendingChunk;
    });
    expect(screen.queryByTestId('late-ir-modal')).toBeNull();
    expect(screen.getByRole('button', { name: 'Manage Local IR for AC Unit' })).toBeInTheDocument();
  });

  it('contains a rejected Local IR chunk locally with reload and close recovery', async () => {
    vi.doMock('../../../src/features/devices/TuyaIrModal.tsx', () =>
      Promise.reject(new Error('Failed to fetch dynamically imported module'))
    );

    await renderDevices();
    fireEvent.click(screen.getByRole('button', { name: 'Manage Local IR for AC Unit' }));

    expect(
      await screen.findByRole('alertdialog', { name: 'Local IR failed to load' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();

    // Scoped boundary keeps DevicesView mounted behind the error dialog.
    expect(screen.getByRole('button', { name: 'Manage Local IR for AC Unit' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Manage Local IR for AC Unit' })).toBeInTheDocument();
  });
});
