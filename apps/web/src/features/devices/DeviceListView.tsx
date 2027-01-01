import React from 'react';
import { Trash2 } from 'lucide-react';
import { deviceSupportsPower, type Device } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { formatAdapterBadge, getDeviceConnectivity } from './deviceCardHelpers.ts';

interface DeviceListViewProps {
  devices: Device[];
  roomNameById: Map<string, string>;
  getIcon: (cat: Device['category']) => React.ComponentType<{ className?: string }>;
  formatMetrics: (device: Device) => string;
  onToggleDevice: (deviceId: string, source?: string) => void;
  onDeleteDevice: (deviceId: string) => void;
}

export const DeviceListView: React.FC<DeviceListViewProps> = ({
  devices,
  roomNameById,
  getIcon,
  formatMetrics,
  onToggleDevice,
  onDeleteDevice,
}) => (
  <div className="rk-card divide-y divide-border overflow-hidden">
    {devices.map((device) => {
      const Icon = getIcon(device.category);
      const roomName = roomNameById.get(device.roomId) ?? 'Unassigned';
      const isControllable = deviceSupportsPower(device);
      const adapterLabel = formatAdapterBadge(device);
      const connectivity = getDeviceConnectivity(device);

      return (
        <div
          key={device.id}
          className="px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 hover:bg-surface-subtle transition-colors text-xs"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                device.online && device.isOn ? 'bg-success-bg text-success' : 'bg-secondary text-ink-subtle'
              }`}
            >
              <Icon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-ink truncate">{device.name}</div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                <span className="truncate">{roomName} · {adapterLabel}</span>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${connectivity.badgeClass}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${connectivity.dotClass}`} aria-hidden="true" />
                  <span>{connectivity.label}</span>
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden md:inline font-mono text-[11px] text-ink-muted">
              {formatMetrics(device)}
            </span>
            {isControllable && (
              <ToggleSwitch
                checked={device.isOn}
                disabled={!device.online}
                onChange={() => onToggleDevice(device.id, 'Devices List')}
                ariaLabel={`Toggle ${device.name}`}
                size="sm"
              />
            )}
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`Remove ${device.name} from this workspace?`)) onDeleteDevice(device.id);
              }}
              aria-label={`Remove ${device.name}`}
              className="w-7 h-7 rounded-full hover:bg-secondary flex items-center justify-center text-ink-subtle hover:text-error"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      );
    })}
  </div>
);
