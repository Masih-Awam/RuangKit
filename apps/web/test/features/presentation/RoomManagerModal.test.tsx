// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RoomManagerModal } from '../../../src/features/presentation/RoomManagerModal.tsx';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('src/components/modals/RoomManagerModal', () => {
  it('manages rooms and device groups including empty states and validation', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onClose = vi.fn();
    const onAddRoom = vi.fn();
    const onDeleteRoom = vi.fn();
    const onAddGroup = vi.fn();
    const onDeleteGroup = vi.fn();
    const onNotifyError = vi.fn();

    const state = createMockAppState();
    const { rerender } = render(
      <RoomManagerModal
        open={false}
        state={state}
        onClose={onClose}
        onAddRoom={onAddRoom}
        onDeleteRoom={onDeleteRoom}
        onAddGroup={onAddGroup}
        onDeleteGroup={onDeleteGroup}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <RoomManagerModal
        open={true}
        state={state}
        onClose={onClose}
        onAddRoom={onAddRoom}
        onDeleteRoom={onDeleteRoom}
        onAddGroup={onAddGroup}
        onDeleteGroup={onDeleteGroup}
        onNotifyError={onNotifyError}
      />
    );

    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Room validation & creation
    const roomInput = screen.getByLabelText('New room name');
    fireEvent.submit(roomInput.closest('form')!);
    expect(screen.getByText('Enter a room name.')).toBeInTheDocument();

    fireEvent.change(roomInput, { target: { value: 'Study' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Floor level' }));
    fireEvent.click(screen.getByRole('option', { name: '2nd Floor' }));
    fireEvent.submit(roomInput.closest('form')!);
    expect(onAddRoom).toHaveBeenCalledWith({
      name: 'Study',
      floor: '2nd Floor',
      targetTemp: 23,
      icon: 'bed',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete room Living Room' }));
    expect(onDeleteRoom).toHaveBeenCalledWith('room-1');

    // Switch to Device Groups tab
    fireEvent.click(screen.getByRole('button', { name: /Device Groups/i }));
    const groupInput = screen.getByLabelText('New device group name');

    // Empty group name error
    fireEvent.submit(groupInput.closest('form')!);
    expect(screen.getByText('Enter a group name.')).toBeInTheDocument();

    // Missing devices selected error
    fireEvent.change(groupInput, { target: { value: 'Evening' } });
    fireEvent.submit(groupInput.closest('form')!);
    expect(screen.getByText('Select at least one device for this group.')).toBeInTheDocument();

    // Toggle device selection on and off, then select dev-1 and submit
    const devBtn = screen.getByRole('button', { name: 'Living Lamp' });
    fireEvent.click(devBtn);
    fireEvent.click(devBtn);
    fireEvent.click(devBtn);
    fireEvent.submit(groupInput.closest('form')!);
    expect(onAddGroup).toHaveBeenCalledWith({
      name: 'Evening',
      roomId: 'all',
      deviceIds: ['dev-1'],
      icon: 'lightbulb',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete group All Lights' }));
    expect(onDeleteGroup).toHaveBeenCalledWith('grp-1');

    rerender(
      <RoomManagerModal
        open={false}
        state={state}
        onClose={onClose}
        onAddRoom={onAddRoom}
        onDeleteRoom={onDeleteRoom}
        onAddGroup={onAddGroup}
        onDeleteGroup={onDeleteGroup}
        onNotifyError={onNotifyError}
      />
    );
    rerender(
      <RoomManagerModal
        open={true}
        state={state}
        onClose={onClose}
        onAddRoom={onAddRoom}
        onDeleteRoom={onDeleteRoom}
        onAddGroup={onAddGroup}
        onDeleteGroup={onDeleteGroup}
        onNotifyError={onNotifyError}
      />
    );
    expect(screen.getByRole('button', { name: 'Rooms (2)' })).toBeInTheDocument();
    expect(screen.getByLabelText('New room name')).toHaveValue('');

    // Empty devices & groups
    rerender(
      <RoomManagerModal
        open={true}
        state={createMockAppState({ rooms: [], devices: [], deviceGroups: [] })}
        onClose={onClose}
        onAddRoom={onAddRoom}
        onDeleteRoom={onDeleteRoom}
        onAddGroup={onAddGroup}
        onDeleteGroup={onDeleteGroup}
        onNotifyError={onNotifyError}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Device Groups/i }));
    expect(screen.getByText('No device groups yet.')).toBeInTheDocument();
    expect(screen.getByText(/No devices available yet/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Rooms \(0\)/i }));
    expect(screen.getByText(/No rooms created yet/)).toBeInTheDocument();
  });
});

describe('RoomManagerModal pagination and bounded pickers', () => {
  it('paginates rooms/groups independently and bounds the searchable device selector', () => {
    const base = createMockAppState();
    const state = createMockAppState({
      rooms: Array.from({ length: 20 }, (_, index) => ({
        ...base.rooms[0],
        id: `pg-room-${index}`,
        name: `Room ${index + 1}`,
      })),
      deviceGroups: Array.from({ length: 20 }, (_, index) => ({
        ...base.deviceGroups[0],
        id: `pg-group-${index}`,
        name: `Group ${index + 1}`,
      })),
      devices: Array.from({ length: 40 }, (_, index) => ({
        ...base.devices[index % base.devices.length],
        id: `pg-device-${index}`,
        name: `Picker Device ${index + 1}`,
      })),
    });
    render(
      <RoomManagerModal
        open
        state={state}
        onClose={vi.fn()}
        onAddRoom={vi.fn()}
        onDeleteRoom={vi.fn()}
        onAddGroup={vi.fn()}
        onDeleteGroup={vi.fn()}
        onNotifyError={vi.fn()}
      />
    );
    expect(screen.getByText('20 total')).toBeInTheDocument();
    expect(screen.getByText('1/3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete room Room 8' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete room Room 9' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2/3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete room Room 9' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Device Groups/i }));
    expect(screen.getAllByRole('button', { name: /^Picker Device / })).toHaveLength(24);
    expect(screen.getByText(/Showing first 24 of 40 devices/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'Picker Device 40' } });
    expect(screen.getAllByRole('button', { name: /^Picker Device / })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Picker Device 40' }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: '' } });

    expect(screen.getByRole('button', { name: 'Delete group Group 8' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete group Group 9' })).toBeNull();
  });
});
