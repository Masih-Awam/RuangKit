import React from 'react';
import type { Device, Room } from '@ruangkit/contracts';
import { ModalDialog } from '../../shared/ui/ModalDialog.tsx';
import { Select } from '../../shared/ui/Select';

interface DeviceEditModalProps {
  device: Device | null;
  rooms: readonly Room[];
  editName: string;
  setEditName: (value: string) => void;
  editRoomId: string;
  setEditRoomId: (value: string) => void;
  editError: string;
  pending: boolean;
  onClose: () => void;
  onSave: () => void;
}

export const DeviceEditModal: React.FC<DeviceEditModalProps> = ({
  device,
  rooms,
  editName,
  setEditName,
  editRoomId,
  setEditRoomId,
  editError,
  pending,
  onClose,
  onSave,
}) => {
  if (!device) return null;
  return (
    <ModalDialog open closeDisabled={pending} onClose={onClose} ariaLabel="Edit device">
      <div className="bg-surface rounded-[24px] sm:rounded-[26px] border border-border shadow-modal w-full max-w-md p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">Edit {device.name}</h2>
          <button
            type="button"
            aria-label="Close edit dialog"
            disabled={pending}
            onClick={onClose}
            className="text-xs text-ink-muted hover:text-ink disabled:opacity-50"
          >
            Close
          </button>
        </div>
        <label className="block text-xs text-ink-muted">
          Name
          <input
            aria-label="Device name"
            value={editName}
            disabled={pending}
            onChange={(event) => setEditName(event.target.value)}
            className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-ink"
          />
        </label>
        <div className="block text-xs text-ink-muted space-y-1">
          <span>Room</span>
          <Select
            ariaLabel="Device room"
            variant="compact"
            value={editRoomId}
            disabled={pending}
            onChange={setEditRoomId}
            options={rooms.map((room) => ({ value: room.id, label: room.name }))}
            className="bg-surface border-border text-sm"
          />
        </div>
        {editError && (
          <p role="alert" className="text-xs text-error">
            {editError}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={onClose}
            className="px-3 py-1.5 rounded-full bg-surface border border-border text-xs font-semibold text-ink disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onSave}
            className="px-3 py-1.5 rounded-full bg-primary text-on-primary text-xs font-semibold disabled:opacity-50"
          >
            {pending ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
};
