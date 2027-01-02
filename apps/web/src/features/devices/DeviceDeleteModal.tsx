import React from 'react';
import { ModalDialog } from '../../shared/ui/ModalDialog';

interface DeviceDeleteModalProps {
  deviceName?: string;
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const DeviceDeleteModal: React.FC<DeviceDeleteModalProps> = ({
  deviceName,
  open,
  onCancel,
  onConfirm,
}) => (
  <ModalDialog
    open={open}
    role="alertdialog"
    ariaLabel="Confirm remove device"
    onClose={onCancel}
  >
    <div className="bg-surface rounded-[24px] shadow-modal w-full max-w-sm border border-border p-5 space-y-4">
      <div className="space-y-1.5">
        <h2 className="text-base font-semibold text-ink">
          Remove {deviceName ?? 'device'}?
        </h2>
        <p className="text-xs text-ink-muted">
          Unlinks this device from the workspace and disables any active Tuya Local session without resetting the physical device.
        </p>
      </div>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded-full bg-secondary hover:bg-secondary-hover text-xs font-semibold text-ink"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="px-4 py-2 rounded-full bg-error-solid text-on-error text-xs font-semibold"
        >
          Remove
        </button>
      </div>
    </div>
  </ModalDialog>
);
