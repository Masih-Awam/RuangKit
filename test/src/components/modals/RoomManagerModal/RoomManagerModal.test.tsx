// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RoomManagerModal } from '../../../../../src/components/modals/RoomManagerModal';
import { createMockAppState } from '../../../../fixtures/mockAppState';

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
    fireEvent.change(screen.getByLabelText('Floor level'), { target: { value: '2nd Floor' } });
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
