import React from 'react';
import { Trash2 } from 'lucide-react';
import { deviceSupportsPower, type Device } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import {
  formatAdapterBadge,
  getCloudIrAvailability,
  getDeviceConnectivity,
  getLocalIrAvailability,
  isIrRemoteDevice,
} from './deviceCardHelpers.ts';

interface DeviceListViewProps {
  devices: Device[];
  roomNameById: Map<string, string>;
  activeCoreId: string;
  token?: string | null;
  cloudRefreshPending?: Record<string, boolean>;
  getCloudRefreshGuard?: (device: Device) => { blocked: boolean; reason?: string };
  getIcon: (cat: Device['category'], device?: Device) => React.ComponentType<{ className?: string }>;
  onToggleDevice: (deviceId: string, source?: string) => void;
  onDeleteDevice: (deviceId: string) => void;
  onOpenIr?: (deviceId: string) => void;
  onRefreshCloudDevice?: (device: Device) => void;
}

export const DeviceListView: React.FC<DeviceListViewProps> = ({
  devices,
  roomNameById,
  activeCoreId,
  token = null,
  cloudRefreshPending = {},
  getCloudRefreshGuard,
  getIcon,
  onToggleDevice,
  onDeleteDevice,
  onOpenIr,
  onRefreshCloudDevice,
}) => (
  <div className="rk-card divide-y divide-border overflow-hidden">
    {devices.map((device) => {
      const Icon = getIcon(device.category, device);
      const roomName = roomNameById.get(device.roomId) ?? 'Unassigned';
      const isControllable = deviceSupportsPower(device);
      const adapterLabel = formatAdapterBadge(device);
      const connectivity = getDeviceConnectivity(device);
      const isIr = isIrRemoteDevice(device);
      const irInfo = getLocalIrAvailability(device, activeCoreId);
      const cloudIrInfo = getCloudIrAvailability(device, activeCoreId);
      const isTuyaCloud = Boolean(device.tuyaDeviceId && device.tuyaMode === 'cloud');
      const cloudCanRefresh = Boolean(
        isTuyaCloud &&
        typeof device.tuyaCanonicalDeviceId === 'string' &&
        /^d_[A-Za-z0-9_-]+$/.test(device.tuyaCanonicalDeviceId) &&
        (!device.tuyaCanonicalCoreId || device.tuyaCanonicalCoreId === (device.coreId || activeCoreId))
      );
      const observedMs = device.lastSeen ? Date.parse(device.lastSeen) : NaN;
      const cloudStale =
        isTuyaCloud && Number.isFinite(observedMs) && Date.now() - observedMs > 5 * 60 * 1000;
      const refreshPending = Boolean(cloudRefreshPending[device.id]);
      const iconActive = isIr ? device.online : device.isOn;

      return (
        <div
          key={device.id}
          className="px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 hover:bg-surface-subtle transition-colors text-xs"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                iconActive ? 'bg-success-bg text-success' : 'bg-secondary text-ink-subtle'
              }`}
            >
              <Icon className="w-4 h-4" />
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="font-semibold text-ink truncate">{device.name}</div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                <span className="truncate">{roomName} · {adapterLabel}</span>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${connectivity.badgeClass}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${connectivity.dotClass}`} aria-hidden="true" />
                  <span>{connectivity.label}</span>
                </span>
                {isTuyaCloud && (
                  <>
                    <span className="text-[10px]">Observed {device.lastSeen || 'never'}</span>
                    {cloudStale && (
                      <span className="px-1.5 py-0.5 rounded-full bg-warning-bg text-warning text-[10px] font-semibold">
                        Stale cache
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {irInfo.isTuyaLocal && (
              <button
                type="button"
                disabled={!irInfo.supported}
                onClick={() => {
                  if (irInfo.supported) onOpenIr?.(device.id);
                }}
                aria-label={irInfo.supported ? `Manage Local IR for ${device.name}` : `Local IR unavailable for ${device.name}`}
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                  irInfo.supported
                    ? 'bg-primary hover:bg-primary-hover text-on-primary'
                    : 'bg-disabled text-disabled-ink cursor-not-allowed'
                }`}
              >
                {irInfo.supported ? 'Open IR Remote' : 'Local IR'}
              </button>
            )}
            {cloudIrInfo.isTuyaCloudIr && (
              <button
                type="button"
                disabled={!cloudIrInfo.supported}
                onClick={() => {
                  if (cloudIrInfo.supported) onOpenIr?.(device.id);
                }}
                aria-label={cloudIrInfo.supported ? `Manage Cloud IR for ${device.name}` : `Cloud IR unavailable for ${device.name}`}
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                  cloudIrInfo.supported
                    ? 'bg-primary hover:bg-primary-hover text-on-primary'
                    : 'bg-disabled text-disabled-ink cursor-not-allowed'
                }`}
              >
                {cloudIrInfo.supported ? 'Open Cloud IR' : 'Cloud IR'}
              </button>
            )}
            {cloudCanRefresh && onRefreshCloudDevice && (() => {
              const refreshGuard = getCloudRefreshGuard ? getCloudRefreshGuard(device) : { blocked: false };
              return (
                <button
                  type="button"
                  disabled={!token || refreshPending || refreshGuard.blocked}
                  onClick={() => onRefreshCloudDevice(device)}
                  aria-label={`Refresh Cloud ${device.name}`}
                  title={refreshGuard.reason || 'Explicit manual Tuya Cloud status refresh (one vendor API action; no polling)'}
                  className="px-2 py-0.5 rounded-full bg-secondary hover:bg-secondary-hover text-[10px] font-semibold text-ink disabled:opacity-50"
                >
                  {refreshPending ? 'Refreshing…' : 'Refresh Cloud'}
                </button>
              );
            })()}
            {isControllable && (
              <ToggleSwitch
                checked={device.isOn}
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
