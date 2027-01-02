// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DevicesView } from '../../../src/features/devices/DevicesView.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';
import type { Device } from '@ruangkit/contracts';

const TRACE = '00-11111111111111111111111111111111-2222222222222222-01';

function dev(overrides: Partial<Device> = {}): Device {
  return {
    id: 'd-1', name: 'Hall Lamp', roomId: 'room-1', category: 'lighting',
    protocol: 'mqtt', isOn: false, isFavorite: true, online: true,
    wattage: 0, signalStrength: -50, lastSeen: '2026-01-01T00:00:00Z',
    level: 40,
    ...overrides,
  };
}

function view(stateDevices: Device[], onEditDevice?: (id: string, name?: string, roomId?: string) => string | undefined,
  commandResult: Parameters<typeof DevicesView>[0]['commandResult'] = null,
  onSetDeviceLevel = vi.fn()) {
  const state = createMockAppState({ devices: stateDevices });
  return render(
    <DevicesView
      state={state}
      selectedRoomId="all"
      onToggleDevice={vi.fn()}
      onSetDeviceLevel={onSetDeviceLevel}
      onToggleFavorite={vi.fn()}
      onDeleteDevice={vi.fn()}
      onEditDevice={onEditDevice}
      onToggleGroup={vi.fn()}
      onOpenProvision={vi.fn()}
      commandResult={commandResult}
    />
  );
}

describe('DevicesView - reachable edit dialog and capability-scoped controls', () => {
  it('opens modal with current values, cancels safely, and closes only on matching traceparent success', async () => {
    const onEditDevice = vi.fn(() => TRACE);
    const onSetDeviceLevel = vi.fn();
    const device = dev({ commandTopic: 'home/lamp/set', commandMapping: { power: 'state', level: 'brightness' } });
    const { rerender } = view([device], onEditDevice, null, onSetDeviceLevel);

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Hall Lamp' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit Hall Lamp' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit device' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText('Device name')).toHaveValue('Hall Lamp');
    expect(screen.getByRole('combobox', { name: 'Device room' })).toHaveTextContent('Living Room');

    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Draft Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Edit device' })).toBeNull();
    expect(onEditDevice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Hall Lamp' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit Hall Lamp' }));
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Renamed Lamp' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Device room' }));
    fireEvent.click(screen.getByRole('option', { name: 'Kitchen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onEditDevice).toHaveBeenCalledWith('d-1', 'Renamed Lamp', 'room-2');
    expect(screen.getByRole('dialog', { name: 'Edit device' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();

    // An unrelated traceparent result must not close this dialog.
    const state = createMockAppState({ devices: [device] });
    const props = {
      state, selectedRoomId: 'all' as const, onToggleDevice: vi.fn(),
      onSetDeviceLevel: onSetDeviceLevel, onToggleFavorite: vi.fn(), onDeleteDevice: vi.fn(),
      onEditDevice, onToggleGroup: vi.fn(), onOpenProvision: vi.fn(),
    };
    rerender(<DevicesView {...props} commandResult={{ seq: 1, action: 'device:update', traceparent: '00-other', ok: true }} />);
    expect(screen.getByRole('dialog', { name: 'Edit device' })).toBeInTheDocument();
    rerender(<DevicesView {...props} commandResult={{ seq: 2, action: 'device:update', traceparent: TRACE, ok: true }} />);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit device' })).toBeNull());
  });

  it('retains draft and shows actionable error on server rejection without closing', () => {
    const onEditDevice = vi.fn(() => TRACE);
    const device = dev();
    const { rerender } = view([device], onEditDevice, null);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Hall Lamp' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit Hall Lamp' }));
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Room Changed Lamp' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Device room' }));
    fireEvent.click(screen.getByRole('option', { name: 'Kitchen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    rerender(
      <DevicesView
        state={createMockAppState({ devices: [device] })}
        selectedRoomId="all"
        onToggleDevice={vi.fn()}
        onSetDeviceLevel={vi.fn()}
        onToggleFavorite={vi.fn()}
        onDeleteDevice={vi.fn()}
        onEditDevice={onEditDevice}
        onToggleGroup={vi.fn()}
        onOpenProvision={vi.fn()}
        commandResult={{ seq: 1, action: 'device:update', traceparent: TRACE, ok: false, problem: { detail: 'Room change would invalidate group scope.' } }}
      />
    );
    expect(screen.getByRole('dialog', { name: 'Edit device' })).toBeInTheDocument();
    expect(screen.getByLabelText('Device name')).toHaveValue('Room Changed Lamp');
    expect(screen.getByRole('combobox', { name: 'Device room' })).toHaveTextContent('Kitchen');
    expect(screen.getByRole('alert')).toHaveTextContent('Room change would invalidate group scope.');
  });

  it('uses separate level predicate and commits slider only on keyboard/pointer completion', () => {
    const onSetDeviceLevel = vi.fn();
    const levelOnly = dev({
      id: 'd-dim', name: 'Dimmer Only',
      commandTopic: 'home/dim/set', commandMapping: { level: 'brightness' },
    });
    const tempOnly = dev({
      id: 'd-temp', name: 'Writable Temp', category: 'climate',
      capabilities: [{ id: 'temperature', access: 'read_write', valueType: 'number' }],
    });
    const emptyCaps = dev({
      id: 'd-empty', name: 'Empty Caps', tuyaCapabilities: [
        { id: 'power', access: 'read_write', valueType: 'boolean' },
      ], capabilities: [],
    });
    const readOnly = dev({
      id: 'd-ro', name: 'Read-only Sensor', category: 'sensors',
      capabilities: [{ id: 'co2', access: 'read_only', valueType: 'number' }],
      metrics: { co2: 500, watt: 0 }, wattage: 0,
    });
    const unobserved = dev({ id: 'd-new', name: 'Unobserved Sensor', lastSeen: '', wattage: undefined, signalStrength: undefined });
    view([levelOnly, tempOnly, emptyCaps, readOnly, unobserved], undefined, null, onSetDeviceLevel);

    expect(screen.queryByRole('switch', { name: 'Toggle Dimmer Only' })).toBeNull();
    const slider = screen.getByRole('slider', { name: 'Dimmer Only level' });
    fireEvent.change(slider, { target: { value: '65' } });
    expect(onSetLevelCalls(onSetDeviceLevel)).toEqual([]);
    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    expect(onSetDeviceLevel).toHaveBeenCalledWith('d-dim', 65);

    expect(screen.queryByRole('switch', { name: 'Toggle Writable Temp' })).toBeNull();
    expect(screen.queryByRole('slider', { name: 'Writable Temp level' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Toggle Empty Caps' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Toggle Read-only Sensor' })).toBeNull();
    // Default inventory hides raw metrics; View details reveals them on demand
    expect(screen.queryByText('co2: 500 · watt: 0')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Read-only Sensor' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'View details' }));
    expect(screen.getByText(/co2: 500 · watt: 0/)).toBeInTheDocument();
  });

  it('renders Online connectivity and Open IR Remote for Local IR without generic Off or telemetry', () => {
    const irDevice = dev({
      id: 'd-ir',
      name: 'IR AC Rumah',
      category: 'climate',
      protocol: 'tuya_local',
      isOn: false,
      online: true,
      wattage: 0,
      tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
      tuyaMode: 'local',
      tuyaIrProfile: 'wifi_system_dp201_202_v1',
      coreId: 'core-1',
      tuyaCanonicalDeviceId: 'd_0123456789abcdef01234567',
      tuyaCanonicalCoreId: 'core-1',
      capabilities: [],
    });
    view([irDevice]);
    expect(screen.getByText('Online')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage Local IR for IR AC Rumah' })).toBeEnabled();
    expect(screen.queryByText('Off')).toBeNull();
    expect(screen.queryByText('watt: 0')).toBeNull();
  });

  function onSetLevelCalls(fn: ReturnType<typeof vi.fn>): unknown[][] {
    return fn.mock.calls as unknown[][];
  }

  it('configures IR profile in-place on online Tuya Local device without localKey and blocks offline/clearing', async () => {
    const onEditDevice = vi.fn(() => TRACE);
    const onConnectTuyaLocal = vi.fn(() => '00-33333333333333333333333333333333-4444444444444444-01');
    const onlineLocal = dev({
      id: 'd-local',
      name: '10.10.1.88',
      roomId: 'room-1',
      category: 'switches',
      protocol: 'tuya_local',
      online: true,
      tuyaDeviceId: 'a36d8e212f67a0ea2dbgnl',
      tuyaMode: 'local',
      tuyaLocalIp: '10.10.1.88',
      tuyaLocalVersion: '3.3',
      tuyaLocalDpIndex: 1,
      tuyaDpCode: 'switch_1',
      coreId: 'core-1',
    });
    const offlineLocal = dev({
      ...onlineLocal,
      id: 'd-offline',
      name: 'Offline Tuya',
      online: false,
    });
    const configuredLocal = dev({
      ...onlineLocal,
      id: 'd-configured',
      name: 'Configured IR',
      tuyaIrProfile: 'wifi_system_dp201_202_v1',
    });

    const props = {
      state: createMockAppState({ devices: [onlineLocal, offlineLocal, configuredLocal] }),
      selectedRoomId: 'all' as const,
      onToggleDevice: vi.fn(),
      onSetDeviceLevel: vi.fn(),
      onToggleFavorite: vi.fn(),
      onDeleteDevice: vi.fn(),
      onEditDevice,
      onConnectTuyaLocal,
      onToggleGroup: vi.fn(),
      onOpenProvision: vi.fn(),
    };
    const { rerender } = render(<DevicesView {...props} commandResult={null} />);

    // Offline device: IR Profile selector is disabled, name/room still editable.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Offline Tuya' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit Offline Tuya' }));
    expect(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' })).toBeDisabled();
    expect(screen.getByText(/Device is offline on LAN/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Already configured device: IR Profile selector is locked against unsupported clearing.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Configured IR' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit Configured IR' }));
    expect(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' })).toBeDisabled();
    expect(screen.getByText(/cannot be cleared in-place/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Online unconfigured device: enabling Wi-Fi Smart IR dispatches tuya:local:connect without localKey.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for 10.10.1.88' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit 10.10.1.88' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Tuya Local IR Profile' }));
    fireEvent.click(screen.getByRole('option', { name: /Wi-Fi Smart IR/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onEditDevice).not.toHaveBeenCalled();
    expect(onConnectTuyaLocal).toHaveBeenCalledWith({
      coreId: 'core-1',
      deviceId: 'a36d8e212f67a0ea2dbgnl',
      ip: '10.10.1.88',
      version: '3.3',
      name: '10.10.1.88',
      roomId: 'room-1',
      category: 'switches',
      dpIndex: 1,
      dpCode: 'switch_1',
      irProfile: 'wifi_system_dp201_202_v1',
    });
    expect(screen.getByRole('dialog', { name: 'Edit device' })).toBeInTheDocument();

    rerender(
      <DevicesView
        {...props}
        commandResult={{
          seq: 1,
          action: 'tuya:local:connect',
          traceparent: '00-33333333333333333333333333333333-4444444444444444-01',
          ok: true,
        }}
      />
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit device' })).toBeNull());
  });
});
