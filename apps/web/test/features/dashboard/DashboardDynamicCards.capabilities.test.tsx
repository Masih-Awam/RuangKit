// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DashboardDeviceCard } from '../../../src/features/dashboard/DashboardDynamicCards.tsx';
import type { Device } from '@ruangkit/contracts';

function dev(overrides: Partial<Device> = {}): Device {
  return {
    id: 'd-1', name: 'Device', roomId: 'room-1', category: 'climate', protocol: 'mqtt',
    isOn: false, isFavorite: true, online: true, signalStrength: -50,
    lastSeen: '2026-01-01T00:00:00Z', ...overrides,
  };
}

describe('web/dashboard/DashboardDeviceCard - shared capability authorization', () => {
  it('does not offer a toggle for writable temperature, read-only, or empty authoritative capabilities', () => {
    const cases: Device[] = [
      dev({ id: 'd-temp', name: 'Thermostat', capabilities: [
        { id: 'temperature', access: 'read_write', valueType: 'number' },
      ], commandTopic: 'home/temp/set' }),
      dev({ id: 'd-ro', name: 'Sensor', category: 'sensors', capabilities: [
        { id: 'co2', access: 'read_only', valueType: 'number' },
      ] }),
      dev({ id: 'd-empty', name: 'Empty Caps', capabilities: [], tuyaCapabilities: [
        { id: 'power', access: 'read_write', valueType: 'boolean' },
      ], commandTopic: 'home/empty/set' }),
      dev({ id: 'd-topic', name: 'Bare Topic', commandTopic: 'home/bare/set' }),
    ];
    for (const device of cases) {
      const { unmount } = render(
        <DashboardDeviceCard device={device} interactive onToggleDevice={vi.fn()} />
      );
      expect(screen.queryByRole('switch', { name: `Toggle ${device.name}` })).toBeNull();
      expect(screen.getAllByText('Live').length).toBeGreaterThan(0);
      unmount();
    }
  });

  it('offers a toggle only for an explicitly writable power capability', () => {
    const onToggleDevice = vi.fn();
    const lamp = dev({
      id: 'd-lamp', name: 'Power Lamp', category: 'lighting',
      capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean' }],
    });
    render(<DashboardDeviceCard device={lamp} interactive onToggleDevice={onToggleDevice} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Toggle Power Lamp' }));
    expect(onToggleDevice).toHaveBeenCalledWith('d-lamp', 'Dashboard');
  });
});
