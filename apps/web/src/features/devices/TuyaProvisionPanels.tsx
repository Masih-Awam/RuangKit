import React, { useMemo, useState } from 'react';
import { Check, Cpu, KeyRound, RefreshCw } from 'lucide-react';
import {
  TUYA_IR_PROFILE_WIFI_SYSTEM,
  TUYA_LOCAL_VERSIONS,
  TUYA_REGIONS,
  type DeviceCategory,
  type TuyaCloudRequestUsage,
  type TuyaConnectionState,
  type TuyaDiscoveredLanDevice,
  type TuyaDiscoveryDiagnostics,
  type TuyaLocalVersion,
  type TuyaRegion,
} from '@ruangkit/contracts';
import { Select } from '../../shared/ui/Select';

const TUYA_REGION_LABELS: Record<TuyaRegion, string> = {
  sg: 'Singapore (sg)',
  us: 'Western America (us)',
  'us-e': 'Eastern America (us-e)',
  eu: 'Central Europe (eu)',
  'eu-w': 'Western Europe (eu-w)',
  in: 'India (in)',
  cn: 'China (cn)',
};

const MAX_DISCOVERED_CHOICES = 32;

const FIELD_CLS =
  'w-full px-3.5 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink';

export interface TuyaInventoryMatch {
  name: string;
  category: DeviceCategory;
  hasCloudKey: boolean;
  alreadyLocal: boolean;
}

export interface TuyaLocalPanelProps {
  cloudConfigured: boolean;
  discoveryShown: boolean;
  discoveredLan: readonly TuyaDiscoveredLanDevice[];
  discoveryDiagnostics?: TuyaDiscoveryDiagnostics;
  inventoryMatches?: Record<string, TuyaInventoryMatch>;
  scanning?: boolean;
  subnetOverride?: string;
  setSubnetOverride?: (value: string) => void;
  forceScan?: boolean;
  setForceScan?: (value: boolean) => void;
  localDeviceId: string;
  setLocalDeviceId: (value: string) => void;
  localKey: string;
  setLocalKey: (value: string) => void;
  localIp: string;
  setLocalIp: (value: string) => void;
  localVersion: TuyaLocalVersion;
  setLocalVersion: (value: TuyaLocalVersion) => void;
  hasManualFieldError?: boolean;
  importCloudKey: boolean;
  setImportCloudKey: (value: boolean) => void;
  irProfile?: string;
  setIrProfile?: (value: string) => void;
  name: string;
  setName: (value: string) => void;
  pending: boolean;
  removedLocalPending?: boolean;
  confirmLocalReimport?: boolean;
  setConfirmLocalReimport?: (value: boolean) => void;
  onDiscover: () => void;
  onSelectDiscovered: (device: TuyaDiscoveredLanDevice) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export const TuyaLocalPanel: React.FC<TuyaLocalPanelProps> = ({
  cloudConfigured,
  discoveryShown,
  discoveredLan,
  discoveryDiagnostics,
  inventoryMatches = {},
  scanning = false,
  subnetOverride = '',
  setSubnetOverride,
  forceScan = false,
  setForceScan,
  localDeviceId,
  setLocalDeviceId,
  localKey,
  setLocalKey,
  localIp,
  setLocalIp,
  localVersion,
  setLocalVersion,
  hasManualFieldError = false,
  importCloudKey,
  setImportCloudKey,
  irProfile = '',
  setIrProfile,
  name,
  setName,
  pending,
  removedLocalPending = false,
  confirmLocalReimport = false,
  setConfirmLocalReimport,
  onDiscover,
  onSelectDiscovered,
  onSubmit,
}) => {
  const [discoveryQuery, setDiscoveryQuery] = useState('');
  const [irInfoOpen, setIrInfoOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const normalizedQuery = discoveryQuery.trim().toLowerCase();
  const filteredLan = useMemo(() => {
    if (!normalizedQuery) return discoveredLan;
    return discoveredLan.filter((device) =>
      [device.id, device.ip, device.version, device.productKey ?? ''].some((value) =>
        value.toLowerCase().includes(normalizedQuery)
      )
    );
  }, [discoveredLan, normalizedQuery]);
  const visibleLan = filteredLan.slice(0, MAX_DISCOVERED_CHOICES);
  const selectedMatch = localDeviceId.trim() ? inventoryMatches[localDeviceId.trim()] : undefined;
  const isAdvancedOpen = advancedOpen || (discoveryShown && discoveredLan.length === 0) || hasManualFieldError;

  return (
  <form onSubmit={onSubmit} className="space-y-3" noValidate>
    <div className="flex items-center justify-between gap-2">
      <p className="text-[11px] text-ink-muted">
        Scan LAN for nearby devices or open Advanced below.
      </p>
      <button
        type="button"
        onClick={onDiscover}
        disabled={pending}
        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold disabled:opacity-50 shrink-0"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
        {scanning ? 'Scanning…' : 'Scan LAN'}
      </button>
    </div>

    {discoveryShown && (
      <div className="rounded-2xl bg-surface-subtle p-3 space-y-2 border border-border">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-semibold text-ink">
            {discoveredLan.length > 0
              ? `Found ${discoveredLan.length} device${discoveredLan.length === 1 ? '' : 's'}`
              : 'No Tuya Local devices found on LAN.'}
          </p>
          {discoveredLan.length === 0 && (
            <span className="text-[10px] text-ink-muted">Use Advanced / Manual Setup below</span>
          )}
        </div>
        {discoveryDiagnostics && discoveryDiagnostics.partialErrors.length > 0 && (
          <p role="alert" className="text-[10px] text-error">
            {discoveryDiagnostics.partialErrors.join('; ')}
          </p>
        )}
        {discoveredLan.length > 3 && (
          <input
            type="search"
            value={discoveryQuery}
            onChange={(event) => setDiscoveryQuery(event.target.value)}
            placeholder="Filter discovered devices..."
            aria-label="Search discovered devices"
            className="w-full px-3 py-1.5 rounded-xl bg-surface border border-border-strong text-[11px] text-ink placeholder:text-ink-subtle"
          />
        )}
        {discoveredLan.length > 0 && (
          visibleLan.length === 0 ? (
            <p className="text-[11px] text-ink-muted">No matching discovered devices.</p>
          ) : (
            <div className="space-y-1.5">
              {visibleLan.map((device) => {
                const isTcpOnly =
                  !device.id || device.identityConfidence === 'open_port_only_unverified';
                const match = device.id ? inventoryMatches[device.id] : undefined;
                const isSelected = Boolean(device.id && localDeviceId.trim() === device.id);
                const displayName = isTcpOnly
                  ? `${device.ip} (TCP 6668 open)`
                  : match?.name || `Tuya Device (${device.id.slice(-6)})`;
                return (
                  <button
                    key={device.id || `tcp-${device.ip}`}
                    type="button"
                    onClick={() => onSelectDiscovered(device)}
                    className={`w-full text-left rounded-xl px-3 py-2 flex items-center justify-between gap-2 border transition-colors ${
                      isSelected
                        ? 'border-selected-border bg-selected text-ink'
                        : 'border-border bg-surface hover:bg-secondary-hover'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-7 h-7 rounded-full bg-surface-subtle flex items-center justify-center shrink-0 text-ink-muted">
                        {isSelected ? <Check className="w-3.5 h-3.5 text-success" /> : <Cpu className="w-3.5 h-3.5" />}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-ink truncate">{displayName}</div>
                        <div className="text-[10px] text-ink-muted truncate">
                          {isTcpOnly
                            ? 'Unverified · enter Device ID in Advanced'
                            : match
                              ? `${match.category} · matched in Core inventory`
                              : `${device.ip} · v${device.version || '3.3'}`}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {match?.hasCloudKey && (
                        <span className="px-2 py-0.5 rounded-full bg-success-bg text-success text-[10px] font-semibold">
                          Saved key
                        </span>
                      )}
                      {match?.alreadyLocal && (
                        <span className="px-2 py-0.5 rounded-full bg-secondary text-ink-muted text-[10px] font-semibold">
                          Enrolled
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )
        )}
        {filteredLan.length > MAX_DISCOVERED_CHOICES && (
          <p className="text-[10px] text-ink-muted">
            Showing first {MAX_DISCOVERED_CHOICES} of {filteredLan.length} discovered devices. Search to narrow.
          </p>
        )}
      </div>
    )}

    <div className="space-y-2.5">
      <input
        type="text"
        aria-label="Local device name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Device name (e.g. Living Room AC)"
        className={FIELD_CLS}
      />

      {cloudConfigured ? (
        <div className="rounded-2xl bg-surface-subtle border border-border px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-ink inline-flex items-center gap-1">
              <KeyRound className="w-3 h-3 text-accent" />
              Local Key
            </span>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={importCloudKey}
                onChange={(e) => setImportCloudKey(e.target.checked)}
                className="accent-accent"
              />
              Use saved key
            </label>
          </div>
          {importCloudKey ? (
            <p className="text-[11px] text-ink-muted">
              {selectedMatch?.hasCloudKey
                ? 'Matched in Core inventory (decrypted locally).'
                : 'Core looks up saved key by Device ID; uncheck to enter manually.'}
            </p>
          ) : (
            <input
              type="password"
              aria-label="Local Key"
              value={localKey}
              onChange={(e) => setLocalKey(e.target.value)}
              placeholder="16-character Local Key"
              className={`${FIELD_CLS} bg-surface`}
            />
          )}
        </div>
      ) : (
        <div className="space-y-1">
          <input
            type="password"
            aria-label="Local Key"
            value={localKey}
            onChange={(e) => setLocalKey(e.target.value)}
            placeholder="Local Key (16 characters)"
            className={FIELD_CLS}
          />
          <p className="text-[11px] text-ink-muted px-1">
            Enter the 16-character Local Key manually.
          </p>
        </div>
      )}

      {setIrProfile && (
        <div className="rounded-2xl bg-surface-subtle border border-border px-3.5 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-ink">IR Profile (optional)</span>
            <button
              type="button"
              aria-expanded={irInfoOpen}
              onClick={() => setIrInfoOpen((prev) => !prev)}
              className="text-[11px] font-medium text-ink-muted hover:text-ink underline underline-offset-2"
            >
              {irInfoOpen ? 'Hide details' : 'DP 201/202 info'}
            </button>
          </div>
          <Select
            ariaLabel="Tuya Local IR Profile"
            variant="compact"
            value={irProfile}
            onChange={setIrProfile}
            options={[
              { value: '', label: 'None — standard Tuya Local device' },
              {
                value: TUYA_IR_PROFILE_WIFI_SYSTEM,
                label: 'Wi-Fi Smart IR',
              },
            ]}
            className="bg-surface border-border text-xs"
          />
          {(irProfile === TUYA_IR_PROFILE_WIFI_SYSTEM || irInfoOpen) && (
            <p className="text-[11px] text-ink-muted">
              Requires a verified DP 201/202 blaster (<code className="font-mono">{TUYA_IR_PROFILE_WIFI_SYSTEM}</code>). LAN connect does not verify IR hardware.
            </p>
          )}
          {selectedMatch?.category === 'climate' && irProfile !== TUYA_IR_PROFILE_WIFI_SYSTEM && (
            <p className="text-[11px] text-accent">
              Inventory category is <code className="font-mono">climate</code>; select Wi-Fi Smart IR only for a DP 201/202 blaster.
            </p>
          )}
        </div>
      )}
    </div>

    <details
      open={isAdvancedOpen ? true : undefined}
      onToggle={(e) => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="rounded-2xl bg-surface-subtle border border-border px-3.5 py-2.5"
    >
      <summary className="cursor-pointer text-[11px] font-semibold text-ink-muted hover:text-ink select-none">
        Advanced / Manual Setup
      </summary>
      <div className="mt-2.5 space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            aria-label="Tuya Device ID"
            value={localDeviceId}
            onChange={(e) => setLocalDeviceId(e.target.value)}
            placeholder="Device ID"
            className={`${FIELD_CLS} bg-surface font-mono`}
          />
          <input
            type="text"
            aria-label="Device IP"
            value={localIp}
            onChange={(e) => setLocalIp(e.target.value)}
            placeholder="IP e.g. 192.168.1.50 (optional)"
            className={`${FIELD_CLS} bg-surface font-mono`}
          />
          <Select
            ariaLabel="Protocol Version"
            value={localVersion}
            onChange={(next) => setLocalVersion(next as TuyaLocalVersion)}
            options={TUYA_LOCAL_VERSIONS.map((version) => ({
              value: version,
              label: `v${version}`,
            }))}
          />
          {setSubnetOverride && (
            <input
              type="text"
              aria-label="Subnet override (optional)"
              value={subnetOverride}
              onChange={(e) => setSubnetOverride(e.target.value)}
              placeholder="Subnet CIDR e.g. 10.10.1.0/24"
              className={`${FIELD_CLS} bg-surface font-mono`}
            />
          )}
        </div>
        {setForceScan && (
          <label className="flex items-center gap-2 text-[11px] text-ink-muted">
            <input
              type="checkbox"
              checked={forceScan}
              onChange={(e) => setForceScan(e.target.checked)}
              className="rounded border-border-strong"
            />
            <span>Include bounded TCP 6668 probe (opt-in, unverified)</span>
          </label>
        )}
        {discoveryDiagnostics && discoveryDiagnostics.subnets.length > 0 && (
          <p className="text-[10px] text-ink-muted font-mono">
            Scanned subnets: {discoveryDiagnostics.subnets.join(', ')}
          </p>
        )}
      </div>
    </details>

    {removedLocalPending && (
      <label className="flex items-start gap-2 rounded-2xl bg-warning-bg px-3 py-2 text-[11px] text-warning">
        <input
          type="checkbox"
          checked={confirmLocalReimport}
          onChange={(e) => setConfirmLocalReimport?.(e.target.checked)}
          aria-label="Confirm explicit Tuya Local reimport"
          className="mt-0.5 accent-accent"
        />
        <span>This device was removed from the workspace. Confirm explicit reimport to reconnect its local session (no cloud fallback).</span>
      </label>
    )}

    <button
      type="submit"
      disabled={pending}
      className="w-full py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
    >
      {removedLocalPending ? 'Confirm and Connect Local Device' : 'Connect Local Device'}
    </button>
  </form>
  );
};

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
          <Select
            ariaLabel="Region"
            value={region}
            onChange={(next) => setRegion(next as TuyaRegion)}
            options={TUYA_REGIONS.map((entry) => ({
              value: entry,
              label: TUYA_REGION_LABELS[entry] ?? entry,
            }))}
          />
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
              className="flex-1 py-2.5 rounded-full bg-secondary text-ink-muted text-xs font-semibold"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={pending}
            className="flex-1 py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
          >
            {configured ? 'Save Credentials' : 'Configure Tuya Cloud'}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-surface-subtle p-3.5 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-ink">
            Tuya Cloud · {status?.region || 'sg'}
          </p>
          <span className="text-[10px] font-mono text-ink-muted">
            {status?.cloudStatus || 'configured'}
          </span>
        </div>
        <p className="text-[11px] text-ink-muted">
          {deviceCount} Tuya Cloud device{deviceCount === 1 ? '' : 's'} available
          {status?.lastSyncIso ? ` · last sync ${status.lastSyncIso}` : ''}
        </p>
        {status?.error && (
          <p role="alert" className="text-[11px] text-error">
            {status.error}
          </p>
        )}
      </div>
      {guardBlocked && (
        <p
          role="alert"
          className="rounded-2xl bg-warning-bg border border-warning-border px-3.5 py-2.5 text-[11px] text-warning"
        >
          Cloud manual request guard active: {guardReason}.
        </p>
      )}
      {usage && (
        <p className="text-[10px] text-ink-muted">
          Today: {usage.today?.attempts ?? 0} attempts · failures {usage.today?.failures ?? 0}
          {usage.budget ? ` · budget ${usage.budget.used}/${usage.budget.dailyLimit}` : ''}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onSync}
          disabled={pending || guardBlocked}
          className="flex-1 py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
        >
          Sync Devices
        </button>
        <button
          type="button"
          onClick={() => onEditConfig(true)}
          disabled={pending}
          className="px-4 py-2.5 rounded-full bg-secondary text-ink text-xs font-semibold disabled:opacity-50"
        >
          Reconfigure
        </button>
      </div>
    </div>
  );
};
