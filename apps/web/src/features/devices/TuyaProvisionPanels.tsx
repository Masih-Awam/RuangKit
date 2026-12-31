import React from 'react';
import { RefreshCw } from 'lucide-react';
import {
  TUYA_LOCAL_VERSIONS,
  TUYA_REGIONS,
  type TuyaCloudRequestUsage,
  type TuyaConnectionState,
  type TuyaDiscoveredLanDevice,
  type TuyaLocalVersion,
  type TuyaRegion,
} from '@ruangkit/contracts';

const FIELD_CLS =
  'w-full px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]';

export interface TuyaLocalPanelProps {
  cloudConfigured: boolean;
  discoveryShown: boolean;
  discoveredLan: readonly TuyaDiscoveredLanDevice[];
  localDeviceId: string;
  setLocalDeviceId: (value: string) => void;
  localKey: string;
  setLocalKey: (value: string) => void;
  localIp: string;
  setLocalIp: (value: string) => void;
  localVersion: TuyaLocalVersion;
  setLocalVersion: (value: TuyaLocalVersion) => void;
  importCloudKey: boolean;
  setImportCloudKey: (value: boolean) => void;
  name: string;
  setName: (value: string) => void;
  pending: boolean;
  onDiscover: () => void;
  onSelectDiscovered: (device: TuyaDiscoveredLanDevice) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const TuyaLocalPanel: React.FC<TuyaLocalPanelProps> = ({
  cloudConfigured,
  discoveryShown,
  discoveredLan,
  localDeviceId,
  setLocalDeviceId,
  localKey,
  setLocalKey,
  localIp,
  setLocalIp,
  localVersion,
  setLocalVersion,
  importCloudKey,
  setImportCloudKey,
  name,
  setName,
  pending,
  onDiscover,
  onSelectDiscovered,
  onSubmit,
}) => (
  <form onSubmit={onSubmit} className="space-y-3" noValidate>
    <div className="flex items-center justify-between gap-2">
      <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
        Direct LAN control over TCP 6668.
      </p>
      <button
        type="button"
        onClick={onDiscover}
        disabled={pending}
        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-[11px] font-semibold disabled:opacity-50"
      >
        <RefreshCw className="w-3 h-3" /> Scan LAN
      </button>
    </div>

    {discoveryShown && (
      <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3 space-y-2">
        <p className="text-[11px] font-semibold text-[#142217] dark:text-[#EEF4EF]">
          {discoveredLan.length > 0
            ? `Found ${discoveredLan.length} device${discoveredLan.length === 1 ? '' : 's'}`
            : 'No Tuya Local devices returned. Enter details manually.'}
        </p>
        {discoveredLan.map((device) => (
          <button
            key={device.id}
            type="button"
            onClick={() => onSelectDiscovered(device)}
            className="w-full text-left rounded-xl bg-white dark:bg-[#161E1A] px-3 py-2 flex items-center justify-between gap-2 hover:bg-[#E6EFE7] dark:hover:bg-[#26322B]"
          >
            <span className="text-[11px] font-mono text-[#142217] dark:text-[#EEF4EF] truncate">
              {device.id}
            </span>
            <span className="text-[10px] text-[#6C796F] dark:text-[#98A69B] shrink-0">
              {device.ip} · v{device.version}
            </span>
          </button>
        ))}
      </div>
    )}

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      <input
        type="text"
        aria-label="Tuya Device ID"
        value={localDeviceId}
        onChange={(e) => setLocalDeviceId(e.target.value)}
        placeholder="Device ID"
        className={`${FIELD_CLS} font-mono`}
      />
      <input
        type="password"
        aria-label="Local Key"
        value={localKey}
        onChange={(e) => setLocalKey(e.target.value)}
        disabled={importCloudKey}
        placeholder="Local key"
        className={`${FIELD_CLS} disabled:opacity-50`}
      />
      <input
        type="text"
        aria-label="Device IP"
        value={localIp}
        onChange={(e) => setLocalIp(e.target.value)}
        placeholder="IP e.g. 192.168.1.50 (optional)"
        className={`${FIELD_CLS} font-mono`}
      />
      <select
        aria-label="Protocol Version"
        value={localVersion}
        onChange={(e) => setLocalVersion(e.target.value as TuyaLocalVersion)}
        className={FIELD_CLS}
      >
        {TUYA_LOCAL_VERSIONS.map((version) => (
          <option key={version} value={version}>
            v{version}
          </option>
        ))}
      </select>
    </div>

    <input
      type="text"
      aria-label="Local device name"
      value={name}
      onChange={(e) => setName(e.target.value)}
      placeholder="Device name (optional)"
      className={FIELD_CLS}
    />

    {cloudConfigured && (
      <label className="flex items-center gap-2 text-[11px] text-[#556358] dark:text-[#98A69B]">
        <input
          type="checkbox"
          checked={importCloudKey}
          onChange={(e) => setImportCloudKey(e.target.checked)}
          className="accent-[#559129]"
        />
        Import local key from Tuya Cloud if available (optional)
      </label>
    )}

    <button
      type="submit"
      disabled={pending}
      className="w-full py-2.5 rounded-full bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold disabled:opacity-50"
    >
      Connect Local Device
    </button>
  </form>
);

export interface TuyaCloudPanelProps {
  configured: boolean;
  editingConfig: boolean;
  region: TuyaRegion;
  setRegion: (value: TuyaRegion) => void;
  clientId: string;
  setClientId: (value: string) => void;
  clientSecret: string;
  setClientSecret: (value: string) => void;
  uid: string;
  setUid: (value: string) => void;
  pending: boolean;
  status?: TuyaConnectionState;
  guardBlocked: boolean;
  guardReason: string;
  usage?: TuyaCloudRequestUsage;
  deviceCount: number;
  onConfigure: (e: React.FormEvent) => void;
  onSync: () => void;
  onEditConfig: (editing: boolean) => void;
}

export const TuyaCloudPanel: React.FC<TuyaCloudPanelProps> = ({
  configured,
  editingConfig,
  region,
  setRegion,
  clientId,
  setClientId,
  clientSecret,
  setClientSecret,
  uid,
  setUid,
  pending,
  status,
  guardBlocked,
  guardReason,
  usage,
  deviceCount,
  onConfigure,
  onSync,
  onEditConfig,
}) => {
  if (!configured || editingConfig) {
    return (
      <form onSubmit={onConfigure} className="space-y-3" noValidate>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select
            aria-label="Region"
            value={region}
            onChange={(e) => setRegion(e.target.value as TuyaRegion)}
            className={FIELD_CLS}
          >
            {TUYA_REGIONS.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
          <input
            type="text"
            aria-label="Access ID"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="Access ID"
            className={`${FIELD_CLS} font-mono`}
          />
          <input
            type="password"
            aria-label="Access Secret"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder="Access Secret"
            className={`${FIELD_CLS} font-mono`}
          />
          <input
            type="text"
            aria-label="UID (optional)"
            value={uid}
            onChange={(e) => setUid(e.target.value)}
            placeholder="UID (optional)"
            className={`${FIELD_CLS} font-mono`}
          />
        </div>
        <div className="flex gap-2">
          {configured && (
            <button
              type="button"
              onClick={() => onEditConfig(false)}
              className="flex-1 py-2.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] text-xs font-semibold"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={pending}
            className="flex-1 py-2.5 rounded-full bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold disabled:opacity-50"
          >
            {configured ? 'Save Credentials' : 'Configure Tuya Cloud'}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3.5 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
            Tuya Cloud · {status?.region || 'sg'}
          </p>
          <span className="text-[10px] font-mono text-[#6C796F] dark:text-[#98A69B]">
            {status?.cloudStatus || 'configured'}
          </span>
        </div>
        <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
          {deviceCount} Tuya Cloud device{deviceCount === 1 ? '' : 's'} available
          {status?.lastSyncIso ? ` · last sync ${status.lastSyncIso}` : ''}
        </p>
        {status?.error && (
          <p role="alert" className="text-[11px] text-[#C94127] dark:text-[#FCA5A5]">
            {status.error}
          </p>
        )}
      </div>
      {guardBlocked && (
        <p
          role="alert"
          className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] px-3.5 py-2.5 text-[11px] text-[#8E5400] dark:text-[#FCD34D]"
        >
          Cloud manual request guard active: {guardReason}.
        </p>
      )}
      {usage && (
        <p className="text-[10px] text-[#6C796F] dark:text-[#98A69B]">
          Today: {usage.today?.attempts ?? 0} attempts · failures {usage.today?.failures ?? 0}
          {usage.budget ? ` · budget ${usage.budget.used}/${usage.budget.dailyLimit}` : ''}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onSync}
          disabled={pending || guardBlocked}
          className="flex-1 py-2.5 rounded-full bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold disabled:opacity-50"
        >
          Sync Devices
        </button>
        <button
          type="button"
          onClick={() => onEditConfig(true)}
          disabled={pending}
          className="px-4 py-2.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold disabled:opacity-50"
        >
          Reconfigure
        </button>
      </div>
    </div>
  );
};
