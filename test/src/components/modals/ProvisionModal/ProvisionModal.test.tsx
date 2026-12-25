// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ProvisionModal } from '../../../../../src/components/modals/ProvisionModal';
import { createMockAppState, createMockCoreNode } from '../../../../fixtures/mockAppState';

describe('src/components/modals/ProvisionModal', () => {
  it('validates, syncs core, changes fields across multiple cores, and provisions device', () => {
    const onClose = vi.fn();
    const onSyncCore = vi.fn();
    const onProvision = vi.fn();
    const onNotifyError = vi.fn();

    const baseState = createMockAppState({
      cores: [
        createMockCoreNode({ id: 'core-1', name: 'Core 1' }),
        createMockCoreNode({ id: 'core-2', name: 'Core 2' }),
      ],
    });

    const { rerender } = render(
      <ProvisionModal
        open={false}
        state={baseState}
        onClose={onClose}
        onSyncCore={onSyncCore}
        onProvision={onProvision}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <ProvisionModal
        open={true}
        state={baseState}
        onClose={onClose}
        onSyncCore={onSyncCore}
        onProvision={onProvision}
        onNotifyError={onNotifyError}
      />
    );

    fireEvent.keyDown(window, { key: 'Tab' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Sync Core/i }));
    expect(onSyncCore).toHaveBeenCalledWith('core-1');

    const form = screen.getByRole('button', { name: 'Add' }).closest('form')!;
    fireEvent.submit(form);
    expect(screen.getByText('Name min 2 characters.')).toBeInTheDocument();
    expect(onNotifyError).toHaveBeenCalledWith('Invalid device', 'Name min 2 characters.');

    fireEvent.click(screen.getByRole('button', { name: /Zigbee/i }));
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Hall Sensor' } });
    fireEvent.change(screen.getByLabelText('Core'), { target: { value: 'core-2' } });
    fireEvent.change(screen.getByLabelText('Room'), { target: { value: 'room-2' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'sensors' } });
    fireEvent.change(screen.getByPlaceholderText('Telemetry topic (optional)'), {
      target: { value: 'zigbee2mqtt/hall' },
    });
    fireEvent.change(screen.getByPlaceholderText('Command topic (optional)'), {
      target: { value: 'zigbee2mqtt/hall/set' },
    });

    fireEvent.submit(form);
    expect(onProvision).toHaveBeenCalledWith({
      name: 'Hall Sensor',
      roomId: 'room-2',
      category: 'sensors',
      protocol: 'zigbee2mqtt',
      coreId: 'core-2',
      mqttTopic: 'zigbee2mqtt/hall',
      commandTopic: 'zigbee2mqtt/hall/set',
      addAsFavorite: true,
    });

    // Render with empty rooms and stale selected room/core reset
    const emptyState = createMockAppState({ rooms: [], cores: [], activeCoreId: '' });
    rerender(
      <ProvisionModal
        open={true}
        state={emptyState}
        onClose={onClose}
        onSyncCore={onSyncCore}
        onProvision={onProvision}
        onNotifyError={onNotifyError}
      />
    );
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'NoRoomDev' } });
    fireEvent.change(screen.getByPlaceholderText('Telemetry topic (optional)'), { target: { value: '' } });
    fireEvent.change(screen.getByPlaceholderText('Command topic (optional)'), { target: { value: '' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Add' }).closest('form')!);
    expect(onProvision).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: 'NoRoomDev',
        roomId: '',
        mqttTopic: undefined,
        commandTopic: undefined,
      })
    );

    rerender(
      <ProvisionModal
        open={false}
        state={baseState}
        onClose={onClose}
        onSyncCore={onSyncCore}
        onProvision={onProvision}
        onNotifyError={onNotifyError}
      />
    );
    rerender(
      <ProvisionModal
        open={true}
        state={baseState}
        onClose={onClose}
        onSyncCore={onSyncCore}
        onProvision={onProvision}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByLabelText('Device name')).toHaveValue('');
    expect(screen.getByLabelText('Core')).toHaveValue('core-1');
  });
});
