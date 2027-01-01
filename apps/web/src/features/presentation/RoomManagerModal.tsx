import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Plus, Trash2, X } from 'lucide-react';
import { AppState, DeviceGroup, Room } from '@ruangkit/contracts';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';

const ROOM_PAGE_SIZES = [8, 16, 32] as const;
const GROUP_PAGE_SIZES = [8, 16, 32] as const;
const MAX_DEVICE_CHOICES = 24;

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
  const [deviceQuery, setDeviceQuery] = useState('');
  const wasOpenRef = useRef(false);
  const roomPagination = usePagination({
    totalItems: state.rooms.length,
    initialPageSize: 8,
    pageSizeOptions: ROOM_PAGE_SIZES,
  });
  const groupPagination = usePagination({
    totalItems: state.deviceGroups.length,
    initialPageSize: 8,
    pageSizeOptions: GROUP_PAGE_SIZES,
  });
  const deviceCountByRoom = useMemo(() => {
    const counts = new Map<string, number>();
    for (const device of state.devices) {
      counts.set(device.roomId, (counts.get(device.roomId) ?? 0) + 1);
    }
    return counts;
  }, [state.devices]);
  const filteredDevices = useMemo(() => {
    const query = deviceQuery.trim().toLowerCase();
    if (!query) return state.devices;
    return state.devices.filter(
      (device) =>
        device.name.toLowerCase().includes(query) ||
        device.protocol.toLowerCase().includes(query) ||
        (device.mqttTopic?.toLowerCase().includes(query) ?? false)
    );
  }, [deviceQuery, state.devices]);
  const visibleDevices = filteredDevices.slice(0, MAX_DEVICE_CHOICES);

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
      setDeviceQuery('');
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
      className="fixed inset-0 z-50 bg-overlay backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-manager-title"
      onClick={onClose}
    >
      <div
        className="bg-surface rounded-[24px] sm:rounded-[26px] shadow-modal w-full max-w-lg max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-border space-y-3.5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 id="room-manager-title" className="text-base sm:text-lg font-semibold text-ink truncate">
                Rooms &amp; Groups
              </h2>
              <p className="text-xs text-ink-muted truncate">
                Organize spaces and bundle devices
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close room manager"
              className="w-8 h-8 rounded-full bg-secondary text-ink flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1 p-1 bg-secondary rounded-full">
            <button
              type="button"
              onClick={() => setTab('rooms')}
              className={`flex-1 py-2 rounded-full text-xs font-semibold transition-colors ${
                tab === 'rooms' ? 'bg-selected text-ink ring-1 ring-selected-border' : 'text-ink-muted hover:text-ink'
              }`}
            >
              Rooms ({state.rooms.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('groups')}
              className={`flex-1 py-2 rounded-full text-xs font-semibold transition-colors ${
                tab === 'groups' ? 'bg-selected text-ink ring-1 ring-selected-border' : 'text-ink-muted hover:text-ink'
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
                  className="flex-1 min-w-0 px-3.5 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink"
                />
                <div className="flex gap-2">
                  <select
                    aria-label="Floor level"
                    value={roomFloor}
                    onChange={(e) => setRoomFloor(e.target.value)}
                    className="flex-1 sm:flex-initial px-3 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink"
                  >
                    <option value="1st Floor">1st Floor</option>
                    <option value="2nd Floor">2nd Floor</option>
                    <option value="Garden">Garden</option>
                    <option value="Garage">Garage</option>
                  </select>
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add
                  </button>
                </div>
              </form>
              {roomError && <p className="text-xs text-error">{roomError}</p>}

              <div className="space-y-2">
                {state.rooms.length === 0 ? (
                  <div className="rounded-2xl bg-surface-subtle px-4 py-6 text-center text-xs text-ink-muted">
                    No rooms created yet. Add one above to organize devices.
                  </div>
                ) : (
                  roomPagination.slicePage(state.rooms).map((room) => {
                    const count = deviceCountByRoom.get(room.id) ?? 0;
                    return (
                      <div
                        key={room.id}
                        className="rounded-2xl bg-surface-subtle px-4 py-3 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-ink truncate">
                            {room.name}
                          </div>
                          <div className="text-xs text-ink-muted">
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
                          className="w-8 h-8 rounded-full text-ink-subtle hover:text-error hover:bg-error-bg flex items-center justify-center shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
              <Pagination
                page={roomPagination.page}
                pageCount={roomPagination.pageCount}
                pageSize={roomPagination.pageSize}
                totalItems={state.rooms.length}
                pageSizeOptions={ROOM_PAGE_SIZES}
                onPageChange={roomPagination.setPage}
                onPageSizeChange={roomPagination.setPageSize}
              />
            </div>
          ) : (
            <div className="space-y-4">
              <form onSubmit={handleCreateGroup} className="space-y-3 bg-surface-subtle p-4 rounded-2xl">
                <input
                  type="text"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="Group name (e.g., Nighttime Downstairs)"
                  aria-label="New device group name"
                  className="w-full px-3.5 py-2 rounded-xl bg-surface border border-border-strong text-xs text-ink"
                />
                {state.devices.length === 0 ? (
                  <div className="text-[11px] text-ink-muted py-1">
                    No devices available yet. Sync a Core or add a device first.
                  </div>
                ) : (
                  <>
                    <input
                      type="search"
                      value={deviceQuery}
                      onChange={(event) => setDeviceQuery(event.target.value)}
                      placeholder="Search devices..."
                      aria-label="Search devices"
                      className="w-full px-3.5 py-2 rounded-xl bg-surface border border-border-strong text-xs text-ink placeholder:text-ink-subtle"
                    />
                    {visibleDevices.length === 0 ? (
                      <div className="text-[11px] text-ink-muted py-1">No matching devices.</div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                        {visibleDevices.map((dev) => {
                          const picked = selectedDeviceIds.includes(dev.id);
                          return (
                            <button
                              key={dev.id}
                              type="button"
                              onClick={() => toggleDevSelection(dev.id)}
                              className={`px-3 py-1.5 rounded-full text-[11px] font-medium transition-colors ${
                                picked
                                  ? 'border border-selected-border bg-selected text-ink'
                                  : 'bg-surface text-ink-muted border border-border-strong'
                              }`}
                            >
                              {dev.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {filteredDevices.length > MAX_DEVICE_CHOICES && (
                      <p className="text-[10px] text-ink-muted">
                        Showing first {MAX_DEVICE_CHOICES} of {filteredDevices.length} devices. Search to narrow.
                      </p>
                    )}
                    {selectedDeviceIds.length > 0 && (
                      <p className="text-[10px] text-ink-muted">{selectedDeviceIds.length} selected</p>
                    )}
                  </>
                )}
                {groupError && <p className="text-xs text-error">{groupError}</p>}
                <button
                  type="submit"
                  disabled={state.devices.length === 0}
                  className="w-full py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-40"
                >
                  Create Device Group
                </button>
              </form>

              <div className="space-y-2">
                {state.deviceGroups.length === 0 ? (
                  <div className="rounded-2xl bg-surface-subtle px-4 py-6 text-center text-xs text-ink-muted">
                    No device groups yet.
                  </div>
                ) : (
                  groupPagination.slicePage(state.deviceGroups).map((grp) => (
                    <div
                      key={grp.id}
                      className="rounded-2xl bg-surface-subtle px-4 py-3 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Layers className="w-4 h-4 text-accent shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-ink truncate">
                            {grp.name}
                          </div>
                          <div className="text-xs text-ink-muted">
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
                        className="w-8 h-8 rounded-full text-ink-subtle hover:text-error hover:bg-error-bg flex items-center justify-center shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
              <Pagination
                page={groupPagination.page}
                pageCount={groupPagination.pageCount}
                pageSize={groupPagination.pageSize}
                totalItems={state.deviceGroups.length}
                pageSizeOptions={GROUP_PAGE_SIZES}
                onPageChange={groupPagination.setPage}
                onPageSizeChange={groupPagination.setPageSize}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
