// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TUYA_IR_PROFILE_WIFI_SYSTEM } from '@ruangkit/contracts';
import { ProvisionModal } from '../../../src/features/devices/ProvisionModal.tsx';
import { createMockAppState, createMockCoreNode } from '../../fixtures/mockAppState.ts';

function baseProps(state = createMockAppState({ cores: [createMockCoreNode({ id: 'core-1', name: 'Core 1' })] })) {
  return {
    open: true,
    state,
    onClose: vi.fn(),
    onProvision: vi.fn(() => '00-prov'),
    onDiscoverTuyaLocal: vi.fn(() => '00-disc'),
    onConnectTuyaLocal: vi.fn((_payload: Record<string, unknown>) => '00-conn'),
    onConfigureTuyaCloud: vi.fn(() => '00-cfg'),
    onSyncTuyaCloud: vi.fn(() => '00-sync'),
    onStartZigbeeJoin: vi.fn(() => '00-zig'),
    onOpenAddCore: vi.fn(),
    onOpenCoreSettings: vi.fn(),
    onOpenMqttConnect: vi.fn(),
    onOpenHardwareHub: vi.fn(),
    onNotifyError: vi.fn(),
  };
}

describe('ProvisionModal Tuya Local IR profile selection', () => {
  it('omits irProfile by default and sends explicit TUYA_IR_PROFILE_WIFI_SYSTEM when selected', () => {
    const props = baseProps();
    render(<ProvisionModal {...props} />);

    fireEvent.click(screen.getByText('Advanced / Manual Setup'));
    fireEvent.change(screen.getByLabelText('Tuya Device ID'), { target: { value: 'a36d8e212f67a0ea2dbgnl' } });
    fireEvent.change(screen.getByLabelText('Local Key'), { target: { value: '0123456789abcdef' } });
    fireEvent.change(screen.getByLabelText('Device IP'), { target: { value: '10.10.1.88' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Local Device' }));

    expect(props.onConnectTuyaLocal).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'a36d8e212f67a0ea2dbgnl', localKey: '0123456789abcdef' })
    );
    expect(props.onConnectTuyaLocal.mock.calls[0]?.[0]).not.toHaveProperty('irProfile');
  });

  it('sends explicit TUYA_IR_PROFILE_WIFI_SYSTEM when selected', () => {
    const props = baseProps();
    render(<ProvisionModal {...props} />);

    // UX65-A05: Default label is human-readable without internal profile ID; DP 201/202 details available via info disclosure.
    expect(screen.queryByText(/wifi_system_dp201_202_v1/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'DP 201/202 info' }));
    expect(screen.getByText(/wifi_system_dp201_202_v1/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Advanced / Manual Setup'));
    fireEvent.change(screen.getByLabelText('Tuya Device ID'), { target: { value: 'a36d8e212f67a0ea2dbgnl' } });
    fireEvent.change(screen.getByLabelText('Local Key'), { target: { value: '0123456789abcdef' } });
    fireEvent.change(screen.getByLabelText('Device IP'), { target: { value: '10.10.1.88' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' }));
    fireEvent.click(screen.getByRole('option', { name: /Wi-Fi Smart IR/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect Local Device' }));

    expect(props.onConnectTuyaLocal).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'a36d8e212f67a0ea2dbgnl',
        irProfile: TUYA_IR_PROFILE_WIFI_SYSTEM,
      })
    );
  });

  it('shows wnykq hint without auto-selecting irProfile and resets irProfile when switching Cores', () => {
    const core1 = createMockCoreNode({ id: 'core-1', name: 'Main Core' });
    const core2 = createMockCoreNode({ id: 'core-2', name: 'Second Core' });
    const state = createMockAppState({
      activeCoreId: 'core-1',
      cores: [core1, core2],
      devices: [
        {
          id: 'cloud-ir',
          name: 'IR AC Rumah',
          roomId: 'room-1',
          category: 'climate',
          protocol: 'tuya_cloud',
          isOn: false,
          isFavorite: false,
          online: true,
          wattage: 0,
          lastSeen: '2026-01-01T00:00:00Z',
          tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
          tuyaMode: 'cloud',
          coreId: 'core-1',
        },
      ],
    });
    const props = baseProps(state);
    render(<ProvisionModal {...props} />);

    // Select Wi-Fi Smart IR, then switch Cores -> resets back to None.
    fireEvent.click(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' }));
    fireEvent.click(screen.getByRole('option', { name: /Wi-Fi Smart IR/i }));
    expect(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' })).toHaveTextContent(/Wi-Fi Smart IR/i);

    fireEvent.click(screen.getByRole('combobox', { name: 'Core' }));
    fireEvent.click(screen.getByRole('option', { name: /Second Core/i }));
    expect(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' })).toHaveTextContent(/None/i);
  });

  it('IR14: resets irProfile when selecting another discovered LAN device', () => {
    const core = createMockCoreNode({
      id: 'core-1',
      name: 'Main Core',
      tuyaStatus: {
        cloudStatus: 'connected',
        region: 'sg',
        pulsarStatus: 'connected',
        clientIdSet: true,
        localDevicesOnline: 2,
        discoveredLan: [
          { id: 'dev-a', ip: '10.10.1.88', version: '3.3', productKey: 'pk-a' },
          { id: 'dev-b', ip: '10.10.1.89', version: '3.3', productKey: 'pk-b' },
        ],
      },
    });
    const state = createMockAppState({ activeCoreId: 'core-1', cores: [core], tuyaStatus: core.tuyaStatus });
    const props = baseProps(state);
    const { rerender } = render(<ProvisionModal {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Scan LAN' }));
    rerender(
      <ProvisionModal
        {...props}
        commandResult={{ seq: 1, action: 'tuya:local:discover', traceparent: '00-disc', ok: true }}
      />
    );
    fireEvent.click(screen.getByText(/10\.10\.1\.88/));
    fireEvent.click(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' }));
    fireEvent.click(screen.getByRole('option', { name: /Wi-Fi Smart IR/i }));
    expect(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' })).toHaveTextContent(/Wi-Fi Smart IR/i);

    // Selecting another discovered device resets irProfile back to None.
    fireEvent.click(screen.getByText(/10\.10\.1\.89/));
    expect(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' })).toHaveTextContent(/None/i);
  });
});
