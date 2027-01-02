import React from 'react';
import { TUYA_IR_PROFILE_WIFI_SYSTEM, type Device, type Room } from '@ruangkit/contracts';
import { ModalDialog } from '../../shared/ui/ModalDialog.tsx';
import { Select } from '../../shared/ui/Select';
import { getTuyaLocalIrEditAvailability } from './deviceEditHelpers.ts';

interface DeviceEditModalProps {
  device: Device | null;
  rooms: readonly Room[];
  editName: string;
  setEditName: (value: string) => void;
  editRoomId: string;
  setEditRoomId: (value: string) => void;
  editIrProfile?: string;
  setEditIrProfile?: (value: string) => void;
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
  editIrProfile = '',
  setEditIrProfile,
  editError,
  pending,
  onClose,
  onSave,
}) => {
  if (!device) return null;
  const irAvailability = getTuyaLocalIrEditAvailability(device);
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
        {irAvailability.isTuyaLocal && setEditIrProfile && (
          <div className="block text-xs text-ink-muted space-y-1">
            <span>Tuya Local IR Profile</span>
            <Select
              ariaLabel="Tuya Local IR Profile"
              variant="compact"
              value={editIrProfile}
              disabled={pending || !irAvailability.canConfigureIrProfile}
              onChange={setEditIrProfile}
              options={[
                { value: '', label: 'None — standard Tuya Local device' },
                {
                  value: TUYA_IR_PROFILE_WIFI_SYSTEM,
                  label: 'Wi-Fi Smart IR (DP 201/202 · wifi_system_dp201_202_v1)',
                },
              ]}
              className="bg-surface border-border text-sm"
            />
            <p className="text-[11px] text-ink-muted leading-snug">
              {irAvailability.unavailableReason ??
                `Uses stored Local Key and verifies LAN reachability only (${device.tuyaLocalIp} · v${device.tuyaLocalVersion ?? '3.3'}). Does not probe or verify IR blaster hardware; canonical ID and learned IR data are preserved.`}
            </p>
          </div>
        )}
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
