import React, { useEffect, useRef, useState } from 'react';
import { Layers, Plus, Trash2, X } from 'lucide-react';
import { AppState, DeviceGroup, Room } from '@ruangkit/contracts';

interface RoomManagerModalProps {
  open: boolean;
  state: AppState;
  onClose: () => void;
  onAddRoom: (room: Omit<Room, 'id' | 'homeId' | 'mapX' | 'mapY'>) => void;
  onDeleteRoom: (roomId: string) => void;
  onAddGroup: (group: Omit<DeviceGroup, 'id'>) => void;
  onDeleteGroup: (groupId: string) => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const RoomManagerModal: React.FC<RoomManagerModalProps> = ({
  open,
  state,
  onClose,
  onAddRoom,
  onDeleteRoom,
  onAddGroup,
  onDeleteGroup,
  onNotifyError,
}) => {
  const [tab, setTab] = useState<'rooms' | 'groups'>('rooms');
  const [roomName, setRoomName] = useState('');
  const [roomFloor, setRoomFloor] = useState('1st Floor');
  const [roomError, setRoomError] = useState('');

  const [groupName, setGroupName] = useState('');
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<string[]>([]);
  const [groupError, setGroupError] = useState('');
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setTab('rooms');
      setRoomName('');
      setRoomFloor('1st Floor');
      setRoomError('');
      setGroupName('');
      setSelectedDeviceIds([]);
      setGroupError('');
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleCreateRoom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomName.trim()) {
      setRoomError('Enter a room name.');
      onNotifyError('Invalid room', 'Enter a room name.');
      return;
    }
    onAddRoom({
      name: roomName.trim(),
      floor: roomFloor,
      targetTemp: 23,
      icon: 'bed',
    });
    setRoomName('');
    setRoomError('');
  };

  const toggleDevSelection = (id: string) => {
    setSelectedDeviceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleCreateGroup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) {
      setGroupError('Enter a group name.');
      onNotifyError('Invalid group', 'Enter a group name.');
      return;
    }
    if (selectedDeviceIds.length === 0) {
      setGroupError('Select at least one device for this group.');
      onNotifyError('Invalid group', 'Select at least one device.');
      return;
    }
    onAddGroup({
      name: groupName.trim(),
      roomId: 'all',
      deviceIds: selectedDeviceIds,
      icon: 'lightbulb',
    });
    setGroupName('');
    setSelectedDeviceIds([]);
    setGroupError('');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-manager-title"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#161E1A] rounded-[24px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(16,28,18,0.28)] w-full max-w-lg max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-[#E3EAE4] dark:border-[#2A362F]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-[#E3EAE4] dark:border-[#2A362F] space-y-3.5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 id="room-manager-title" className="text-base sm:text-lg font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                Rooms &amp; Groups
              </h2>
              <p className="text-xs text-[#6C796F] dark:text-[#98A69B] truncate">
                Organize spaces and bundle devices
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close room manager"
              className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#EFF4F0] dark:bg-[#1E2822] rounded-full">
            <button
              type="button"
              onClick={() => setTab('rooms')}
              className={`flex-1 py-2 rounded-full text-xs font-semibold transition-colors ${
                tab === 'rooms' ? 'bg-[#559129] text-white' : 'text-[#6C796F] dark:text-[#98A69B]'
              }`}
            >
              Rooms ({state.rooms.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('groups')}
              className={`flex-1 py-2 rounded-full text-xs font-semibold transition-colors ${
                tab === 'groups' ? 'bg-[#559129] text-white' : 'text-[#6C796F] dark:text-[#98A69B]'
              }`}
            >
              Device Groups ({state.deviceGroups.length})
            </button>
          </div>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4">
          {tab === 'rooms' ? (
            <div className="space-y-4">
              <form onSubmit={handleCreateRoom} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder="New room name (e.g., Master Bedroom)"
                  aria-label="New room name"
                  className="flex-1 min-w-0 px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]"
                />
                <div className="flex gap-2">
                  <select
                    aria-label="Floor level"
                    value={roomFloor}
                    onChange={(e) => setRoomFloor(e.target.value)}
                    className="flex-1 sm:flex-initial px-3 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]"
                  >
                    <option value="1st Floor">1st Floor</option>
                    <option value="2nd Floor">2nd Floor</option>
                    <option value="Garden">Garden</option>
                    <option value="Garage">Garage</option>
                  </select>
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add
                  </button>
                </div>
              </form>
              {roomError && <p className="text-xs text-[#D9482B]">{roomError}</p>}

              <div className="space-y-2">
                {state.rooms.length === 0 ? (
                  <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-6 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
                    No rooms created yet. Add one above to organize devices.
                  </div>
                ) : (
                  state.rooms.map((room) => {
                    const count = state.devices.filter((d) => d.roomId === room.id).length;
                    return (
                      <div
                        key={room.id}
                        className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-3 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                            {room.name}
                          </div>
                          <div className="text-xs text-[#6C796F] dark:text-[#98A69B]">
                            {room.floor} · {count} devices
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(`Delete room ${room.name}? Devices in this room may be moved to the default room.`)) {
                              onDeleteRoom(room.id);
                            }
                          }}
                          aria-label={`Delete room ${room.name}`}
                          className="w-8 h-8 rounded-full text-[#9AA79D] hover:text-[#D9482B] hover:bg-[#FDE8E4] dark:hover:bg-[#3B1B16] flex items-center justify-center shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <form onSubmit={handleCreateGroup} className="space-y-3 bg-[#F4F7F4] dark:bg-[#1E2822] p-4 rounded-2xl">
                <input
                  type="text"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="Group name (e.g., Nighttime Downstairs)"
                  aria-label="New device group name"
                  className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#161E1A] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]"
                />
                {state.devices.length === 0 ? (
                  <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B] py-1">
                    No devices available yet. Sync a Core or add a device first.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {state.devices.map((dev) => {
                      const picked = selectedDeviceIds.includes(dev.id);
                      return (
                        <button
                          key={dev.id}
                          type="button"
                          onClick={() => toggleDevSelection(dev.id)}
                          className={`px-3 py-1.5 rounded-full text-[11px] font-medium transition-colors ${
                            picked
                              ? 'bg-[#559129] text-white'
                              : 'bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] border border-[#DCE5DD] dark:border-[#2A362F]'
                          }`}
                        >
                          {dev.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                {groupError && <p className="text-xs text-[#D9482B]">{groupError}</p>}
                <button
                  type="submit"
                  disabled={state.devices.length === 0}
                  className="w-full py-2 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold disabled:opacity-40"
                >
                  Create Device Group
                </button>
              </form>

              <div className="space-y-2">
                {state.deviceGroups.length === 0 ? (
                  <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-6 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
                    No device groups yet.
                  </div>
                ) : (
                  state.deviceGroups.map((grp) => (
                    <div
                      key={grp.id}
                      className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-3 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Layers className="w-4 h-4 text-[#559129] dark:text-[#8CE63C] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                            {grp.name}
                          </div>
                          <div className="text-xs text-[#6C796F] dark:text-[#98A69B]">
                            {grp.deviceIds.length} devices
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm(`Delete device group ${grp.name}?`)) onDeleteGroup(grp.id);
                        }}
                        aria-label={`Delete group ${grp.name}`}
                        className="w-8 h-8 rounded-full text-[#9AA79D] hover:text-[#D9482B] hover:bg-[#FDE8E4] dark:hover:bg-[#3B1B16] flex items-center justify-center shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
