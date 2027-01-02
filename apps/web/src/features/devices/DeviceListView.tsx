import React, { useState } from 'react';
import { MoreHorizontal, Star, Trash2 } from 'lucide-react';
import { deviceSupportsPower, type Device } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { isTimestampStale } from '../../shared/utils/deviceConnectivity.ts';
import {
  formatAdapterBadge,
  formatRawTelemetry,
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
  onToggleFavorite?: (deviceId: string) => void;
  onEditDevice?: (device: Device) => void;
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
  onToggleFavorite,
  onEditDevice,
  onDeleteDevice,
  onOpenIr,
  onRefreshCloudDevice,
}) => {
  const [openMenuDeviceId, setOpenMenuDeviceId] = useState<string | null>(null);
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({});

  return (
  <div className="rk-card divide-y divide-border overflow-visible">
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
      const cloudStale = isTuyaCloud && isTimestampStale(device.lastSeen);
      const refreshPending = Boolean(cloudRefreshPending[device.id]);
      const iconActive = isIr ? device.online : device.isOn;
      const detailsOpen = Boolean(expandedDetails[device.id]);
      const menuOpen = openMenuDeviceId === device.id;

      return (
        <div
          key={device.id}
          className="px-4 py-2.5 space-y-2 hover:bg-surface-subtle transition-colors text-xs"
        >
          <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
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
            {onToggleFavorite && (
              <button
                type="button"
                onClick={() => onToggleFavorite(device.id)}
                aria-label={`Star ${device.name}`}
                aria-pressed={device.isFavorite}
                className={`w-7 h-7 rounded-full flex items-center justify-center hover:bg-secondary ${
                  device.isFavorite ? 'text-warning' : 'text-ink-subtle'
                }`}
              >
                <Star className="w-3.5 h-3.5" />
              </button>
            )}
            <div className="relative">
              <button
                type="button"
                aria-label={`More actions for ${device.name}`}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                onClick={() => setOpenMenuDeviceId(menuOpen ? null : device.id)}
                className="w-7 h-7 rounded-full hover:bg-secondary flex items-center justify-center text-ink-subtle hover:text-ink"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  aria-label={`Actions for ${device.name}`}
                  className="absolute right-0 top-8 z-20 w-40 rounded-2xl border border-border bg-surface p-1.5 shadow-popover space-y-0.5"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setExpandedDetails((prev) => ({ ...prev, [device.id]: !detailsOpen }));
                      setOpenMenuDeviceId(null);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs text-ink hover:bg-surface-subtle"
                  >
                    {detailsOpen ? 'Hide details' : 'View details'}
                  </button>
                  {onEditDevice && (
                    <button
                      type="button"
                      role="menuitem"
                      aria-label={`Edit ${device.name}`}
                      onClick={() => {
                        setOpenMenuDeviceId(null);
                        onEditDevice(device);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs text-ink hover:bg-surface-subtle"
                    >
                      Edit device
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={`Remove ${device.name}`}
                    onClick={() => {
                      setOpenMenuDeviceId(null);
                      onDeleteDevice(device.id);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs text-error hover:bg-error-bg inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3 h-3" />
                    Remove
                  </button>
                </div>
              )}
            </div>
          </div>
          </div>
          {detailsOpen && (
            <div className="rounded-xl bg-surface-subtle border border-border px-3 py-2 text-[10px] text-ink-muted space-y-1">
              <div className="font-mono break-all">
                Endpoint: {device.mqttTopic || device.tuyaLocalIp || device.tuyaDeviceId || 'local'}
              </div>
              <div className="font-mono break-all">
                Raw: {formatRawTelemetry(device)}
              </div>
              {device.lastSeen && (
                <div className="font-mono">Last seen: {device.lastSeen}</div>
              )}
            </div>
          )}
        </div>
      );
    })}
  </div>
  );
};
