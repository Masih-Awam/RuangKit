import React, { useEffect, useRef, useState } from 'react';
import { Cloud, Cpu, Radio, Wifi, X } from 'lucide-react';
import {
  isDeviceRemoved,
  type AppState,
  type DeviceCategory,
  type TuyaLocalVersion,
  type TuyaRegion,
} from '@ruangkit/contracts';
import { Select } from '../../shared/ui/Select.tsx';
import { TuyaCloudPanel, TuyaLocalPanel } from './TuyaProvisionPanels.tsx';
import { RemovedDevicesPanel } from './RemovedDevicesPanel.tsx';
import {
  DISCOVERY_TIMEOUT_MS,
  formatDiscoveryOutcome,
  getCorePrerequisite,
  isValidIPv4,
  SUBMISSION_TIMEOUT_MS,
  type IntegrationChoice,
  type SubmissionState,
  tuyaCloudGuard,
} from './provisionModalHelpers.ts';

interface ProvisionModalProps {
  open: boolean;
  state: AppState;
  commandResult?: {
    seq: number;
    action: string;
    traceparent: string;
    ok: boolean;
    problem?: { detail?: string; title?: string };
  } | null;
  wsStatus?: 'connecting' | 'open' | 'closed';
  onClose: () => void;
  onProvision: (payload: {
    name: string;
    roomId: string;
    category: DeviceCategory;
    protocol: 'mqtt';
    coreId?: string;
    mqttTopic?: string;
    commandTopic?: string;
    commandMapping?: { power?: string; level?: string; levelScale?: number };
    powerContract?: 'state';
    addAsFavorite?: boolean;
  }) => string | undefined;
  onDiscoverTuyaLocal: (
    coreId?: string,
    options?: { subnet?: string; forceScan?: boolean }
  ) => string | undefined;
  onConnectTuyaLocal: (payload: {
    coreId?: string;
    deviceId: string;
    localKey?: string;
    ip?: string;
    version: TuyaLocalVersion;
    name?: string;
    importCloudKey?: boolean;
    forceReimport?: true;
  }) => string | undefined;
  onConfigureTuyaCloud: (payload: {
    coreId?: string;
    region: TuyaRegion;
    clientId: string;
    clientSecret: string;
    uid?: string;
  }) => string | undefined;
  onSyncTuyaCloud: (coreId?: string) => string | undefined;
  onStartZigbeeJoin: (coreId?: string) => string | undefined;
  onOpenAddCore: () => void;
  onOpenCoreSettings: (coreId?: string) => void;
  onOpenMqttConnect: () => void;
  onOpenHardwareHub: () => void;
  onRestoreDevice?: (payload: { key: string; forceReimport: true; name?: string }) => string | undefined;
  onNotifyError: (title: string, message?: string) => void;
}

const CHOICES: Array<{ id: IntegrationChoice; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'tuya_local', label: 'Tuya Local', icon: Cpu },
  { id: 'tuya_cloud', label: 'Tuya Cloud', icon: Cloud },
  { id: 'zigbee', label: 'Zigbee', icon: Radio },
  { id: 'mqtt', label: 'MQTT', icon: Wifi },
];

export const ProvisionModal: React.FC<ProvisionModalProps> = ({
  open,
  state,
  commandResult = null,
  wsStatus = 'open',
  onClose,
  onProvision,
  onDiscoverTuyaLocal,
  onConnectTuyaLocal,
  onConfigureTuyaCloud,
  onSyncTuyaCloud,
  onStartZigbeeJoin,
  onOpenAddCore,
  onOpenCoreSettings,
  onOpenMqttConnect,
  onOpenHardwareHub,
  onRestoreDevice,
  onNotifyError,
}) => {
  const [integration, setIntegration] = useState<IntegrationChoice>('tuya_local');
  const [name, setName] = useState('');
  const [roomId, setRoomId] = useState(state.rooms[0]?.id ?? '');
  const [category, setCategory] = useState<DeviceCategory>('switches');
  const [coreId, setCoreId] = useState(state.activeCoreId);
  const [mqttTopic, setMqttTopic] = useState('');
  const [commandTopic, setCommandTopic] = useState('');
  const [powerContract, setPowerContract] = useState(false);
  const [levelCommandKey, setLevelCommandKey] = useState('');
  const [confirmLocalReimport, setConfirmLocalReimport] = useState(false);

  const [localDeviceId, setLocalDeviceId] = useState('');
  const [localKey, setLocalKey] = useState('');
  const [localIp, setLocalIp] = useState('');
  const [localVersion, setLocalVersion] = useState<TuyaLocalVersion>('3.3');
  const [importCloudKey, setImportCloudKey] = useState(false);
  const [discoveryShown, setDiscoveryShown] = useState(false);
  const [discoverySubnet, setDiscoverySubnet] = useState('');
  const [discoveryForceScan, setDiscoveryForceScan] = useState(false);

  const [cloudRegion, setCloudRegion] = useState<TuyaRegion>('sg');
  const [cloudClientId, setCloudClientId] = useState('');
  const [cloudClientSecret, setCloudClientSecret] = useState('');
  const [cloudUid, setCloudUid] = useState('');
  const [editingCloudConfig, setEditingCloudConfig] = useState(false);

  const [error, setError] = useState('');
  const [submission, setSubmission] = useState<SubmissionState>({ kind: 'idle' });
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setIntegration('tuya_local');
      setName('');
      setRoomId(state.rooms[0]?.id ?? '');
      setCategory('switches');
      setCoreId(state.activeCoreId);
      setMqttTopic('');
      setCommandTopic('');
      setPowerContract(false);
      setLevelCommandKey('');
      setConfirmLocalReimport(false);
      setLocalDeviceId('');
      setLocalKey('');
      setLocalIp('');
      setLocalVersion('3.3');
      setImportCloudKey(false);
      setDiscoveryShown(false);
      setCloudRegion(state.tuyaStatus?.region ?? 'sg');
      setCloudClientId('');
      setCloudClientSecret('');
      setCloudUid('');
      setEditingCloudConfig(false);
      setError('');
      setSubmission({ kind: 'idle' });
    } else {
      setRoomId((prev) =>
        prev && state.rooms.some((room) => room.id === prev) ? prev : (state.rooms[0]?.id ?? '')
      );
      setCoreId((prev) =>
        prev && state.cores.some((core) => core.id === prev) ? prev : state.activeCoreId
      );
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, state.rooms, state.cores, state.activeCoreId, state.tuyaStatus?.region]);

  const pendingSubmittedAt =
    submission.kind === 'pending' ? submission.submittedAt : null;

  const pendingTimeoutMs =
    submission.kind === 'pending' && submission.action === 'tuya:local:discover'
      ? DISCOVERY_TIMEOUT_MS
      : SUBMISSION_TIMEOUT_MS;
  useEffect(() => {
    if (pendingSubmittedAt === null) return;
    const timer = window.setTimeout(() => {
      setSubmission((prev) =>
        prev.kind === 'pending' && prev.submittedAt === pendingSubmittedAt
          ? { kind: 'result', tone: 'error', message: 'Timed out waiting for server confirmation. Check the device and try again.' }
          : prev
      );
    }, pendingTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [pendingSubmittedAt, pendingTimeoutMs]);

  useEffect(() => {
    if (wsStatus === 'open') return;
    setSubmission((prev) =>
      prev.kind === 'pending'
        ? {
            kind: 'result',
            tone: 'error',
            message: 'Connection lost before confirmation. Reconnect and try again.',
          }
        : prev
    );
  }, [wsStatus]);

  const selectedCore =
    state.cores.find((core) => core.id === coreId) ??
    state.cores.find((core) => core.id === state.activeCoreId) ??
    state.cores[0];
  const resolvedCoreId = selectedCore?.id ?? '';
  const removedLocalPending = Boolean(
    localDeviceId.trim() &&
    isDeviceRemoved(state.removedDeviceKeys, {
      coreId: resolvedCoreId || state.activeCoreId,
      protocol: 'tuya_local',
      tuyaMode: 'local',
      tuyaDeviceId: localDeviceId.trim(),
    })
  );
  useEffect(() => {
    setDiscoveryShown(false);
    setSubmission((prev) => (prev.kind === 'pending' && prev.action === 'tuya:local:discover' ? { kind: 'idle' } : prev));
  }, [resolvedCoreId]);
  const prerequisite = selectedCore ? getCorePrerequisite(selectedCore, state) : null;
  const coreTuyaStatus = selectedCore?.tuyaStatus;
  const cloudConfigured = Boolean(coreTuyaStatus?.clientIdSet);
  const cloudUsage = coreTuyaStatus?.requestUsage ?? state.tuyaStatus?.requestUsage;
  const cloudGuard = tuyaCloudGuard(cloudUsage);
  const discoveredLan =
    coreTuyaStatus?.discoveredLan ?? (selectedCore ? [] : state.tuyaStatus?.discoveredLan ?? []);
  const discoveryDiagnostics =
    coreTuyaStatus?.discoveryDiagnostics ??
    (!selectedCore ? state.tuyaStatus?.discoveryDiagnostics : undefined);
  const tuyaCloudCount = state.devices.filter(
    (device) =>
      device.protocol === 'tuya_cloud' &&
      (!resolvedCoreId || device.coreId === resolvedCoreId || !device.coreId)
  ).length;

  useEffect(() => {
    if (!open || submission.kind !== 'pending' || !commandResult) return;
    const pending = submission;
    const matches =
      commandResult.seq > pending.prevSeq &&
      commandResult.action === pending.action &&
      (!pending.traceparent || commandResult.traceparent === pending.traceparent);
    if (!matches) return;

    if (!commandResult.ok) {
      setSubmission({
        kind: 'result',
        tone: 'error',
        message:
          commandResult.problem?.detail ||
          commandResult.problem?.title ||
          'The server rejected this device request.',
      });
      return;
    }

    if (pending.action === 'tuya:local:discover') setDiscoveryShown(true);
    let message = 'Request confirmed.';
    switch (pending.action) {
      case 'tuya:local:discover': {
        const outcome = formatDiscoveryOutcome(discoveredLan.length, discoveryDiagnostics);
        if (outcome.tone === 'error') { setSubmission({ kind: 'result', tone: 'error', message: outcome.message }); return; }
        message = outcome.message;
        break;
      }
      case 'tuya:local:connect':
        message = `Connected ${pending.meta?.name || pending.meta?.deviceId || 'Tuya Local device'}.`;
        break;
      case 'tuya:cloud:configure':
        message = `Tuya Cloud configured. ${tuyaCloudCount} device${tuyaCloudCount === 1 ? '' : 's'} available.`;
        break;
      case 'tuya:cloud:sync':
        message = `Sync complete. ${tuyaCloudCount} Tuya Cloud device${tuyaCloudCount === 1 ? '' : 's'} available.`;
        break;
      case 'zigbee:permit-join': {
        const seconds = selectedCore?.zigbeePermitJoinSeconds || 60;
        message = `Pairing window open for ${seconds} seconds. Keep the device in pairing mode.`;
        break;
      }
      case 'device:provision':
        message = `Added ${pending.meta?.name || 'device'}.`;
        break;
    }
    setSubmission({ kind: 'result', tone: 'success', message });
  }, [commandResult, open, selectedCore?.zigbeePermitJoinSeconds, submission, tuyaCloudCount]);

  if (!open) return null;

  const pending = submission.kind === 'pending';
  const fieldCls =
    'w-full px-3.5 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink';

  const validateCoreReady = (): boolean => {
    if (!selectedCore) {
      setError('Add a Core first to connect devices.');
      return false;
    }
    if (prerequisite) {
      setError(prerequisite.message);
      return false;
    }
    return true;
  };

  const startPending = (
    action: string,
    traceparent: string | undefined,
    meta?: { deviceId?: string; name?: string }
  ) => {
    setSubmission({
      kind: 'pending',
      action,
      traceparent,
      prevSeq: commandResult?.seq ?? 0,
      submittedAt: Date.now(),
      meta,
    });
  };

  const chooseIntegration = (next: IntegrationChoice) => {
    if (pending) return;
    setIntegration(next);
    setError('');
    setSubmission({ kind: 'idle' });
  };

  const handleDiscover = () => {
    if (!validateCoreReady() || pending) return;
    setError('');
    const subnet = discoverySubnet.trim();
    const opts = subnet || discoveryForceScan ? { ...(subnet ? { subnet } : {}), ...(discoveryForceScan ? { forceScan: true } : {}) } : undefined;
    startPending('tuya:local:discover', opts ? onDiscoverTuyaLocal(resolvedCoreId, opts) : onDiscoverTuyaLocal(resolvedCoreId));
  };

  const applyDiscovered = (device: AppState['tuyaStatus']['discoveredLan'][number]) => {
    if (device.id) setLocalDeviceId(device.id);
    setLocalIp(device.ip);
    if (device.version) setLocalVersion(device.version);
    setError('');
  };

  const handleConnectLocal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateCoreReady() || pending) return;
    const cleanId = localDeviceId.trim();
    const cleanKey = localKey.trim();
    const cleanIp = localIp.trim();
    if (!cleanId) {
      const msg = 'Tuya Device ID required.';
      setError(msg);
      onNotifyError('Invalid Tuya Local device', msg);
      return;
    }
    if (!importCloudKey && !cleanKey) {
      const msg = 'Local key required.';
      setError(msg);
      onNotifyError('Invalid Tuya Local device', msg);
      return;
    }
    if (cleanIp && !isValidIPv4(cleanIp)) {
      const msg = 'Enter a valid IPv4 address.';
      setError(msg);
      onNotifyError('Invalid Tuya Local device', msg);
      return;
    }
    if (removedLocalPending && !confirmLocalReimport) {
      const msg = 'This Tuya Local device was removed. Confirm explicit reimport to reconnect it.';
      setError(msg);
      return;
    }
    setError('');
    const traceparent = onConnectTuyaLocal({
      coreId: resolvedCoreId,
      deviceId: cleanId,
      ...(importCloudKey ? { importCloudKey: true } : cleanKey ? { localKey: cleanKey } : {}),
      ...(cleanIp ? { ip: cleanIp } : {}),
      version: localVersion,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(removedLocalPending && confirmLocalReimport ? { forceReimport: true as const } : {}),
    });
    startPending('tuya:local:connect', traceparent, { deviceId: cleanId, name: name.trim() });
  };

  const handleCloudConfigure = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateCoreReady() || pending) return;
    const cleanId = cloudClientId.trim();
    const cleanSecret = cloudClientSecret.trim();
    if (!cleanId || !cleanSecret) {
      const msg = !cleanId ? 'Access ID required.' : 'Access Secret required.';
      setError(msg);
      onNotifyError('Invalid Tuya Cloud credentials', msg);
      return;
    }
    setError('');
    const traceparent = onConfigureTuyaCloud({
      coreId: resolvedCoreId,
      region: cloudRegion,
      clientId: cleanId,
      clientSecret: cleanSecret,
      ...(cloudUid.trim() ? { uid: cloudUid.trim() } : {}),
    });
    startPending('tuya:cloud:configure', traceparent);
  };

  const handleCloudSync = () => {
    if (!validateCoreReady() || pending || cloudGuard.blocked) return;
    setError('');
    const traceparent = onSyncTuyaCloud(resolvedCoreId);
    startPending('tuya:cloud:sync', traceparent);
  };

  const handleZigbeeJoin = () => {
    if (!validateCoreReady() || pending) return;
    if (!selectedCore?.zigbeeOnline) {
      setError('Zigbee2MQTT is not connected on this Core.');
      return;
    }
    setError('');
    const traceparent = onStartZigbeeJoin(resolvedCoreId);
    startPending('zigbee:permit-join', traceparent);
  };

  const handleMqttSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateCoreReady() || pending) return;
    if (name.trim().length < 2) {
      const msg = 'Name min 2 characters.';
      setError(msg);
      onNotifyError('Invalid device', msg);
      return;
    }
    setError('');
    const traceparent = onProvision({
      name: name.trim(),
      roomId,
      category,
      protocol: 'mqtt',
      coreId: resolvedCoreId,
      mqttTopic: mqttTopic.trim() || undefined,
      commandTopic: commandTopic.trim() || undefined,
      ...(powerContract ? { powerContract: 'state' as const } : {}),
      ...(levelCommandKey.trim() ? { commandMapping: { level: levelCommandKey.trim() } } : {}),
      addAsFavorite: true,
    });
    startPending('device:provision', traceparent, { name: name.trim() });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-overlay backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Add Device"
      onClick={onClose}
    >
      <div
        className="bg-surface rounded-[24px] sm:rounded-[26px] shadow-modal w-full max-w-md max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain border border-border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-border">
          <h2 className="text-base font-semibold text-ink">Add Device</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-secondary text-ink flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3.5">
          {onRestoreDevice && (
            <RemovedDevicesPanel
              removedKeys={state.removedDeviceKeys}
              removedBindings={state.removedDeviceBindings}
              commandResult={commandResult}
              onRestore={onRestoreDevice}
            />
          )}
          <div className="grid grid-cols-2 gap-2">
            {CHOICES.map((choice) => {
              const Icon = choice.icon;
              const active = integration === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  aria-pressed={active}
                  disabled={pending}
                  onClick={() => chooseIntegration(choice.id)}
                  className={`p-2.5 rounded-2xl border text-left flex items-center gap-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
                    active
                      ? 'border-selected-border bg-selected text-ink'
                      : 'border-border-strong bg-surface-subtle text-ink'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{choice.label}</span>
                </button>
              );
            })}
          </div>

          {state.cores.length === 0 ? (
            <div className="rounded-2xl bg-warning-bg border border-warning-border px-3.5 py-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-warning">
                Add a Core first to connect devices.
              </p>
              <button
                type="button"
                onClick={onOpenAddCore}
                className="px-3 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shrink-0"
              >
                Add Core
              </button>
            </div>
          ) : (
            <>
              {state.cores.length > 1 ? (
                <Select
                  ariaLabel="Core"
                  value={resolvedCoreId}
                  onChange={setCoreId}
                  options={state.cores.map((core) => ({
                    value: core.id,
                    label: core.name,
                  }))}
                />
              ) : (
                <p className="text-[11px] text-ink-muted">
                  Core: {selectedCore?.name} · {selectedCore?.status}
                </p>
              )}

              {prerequisite && (
                <div className="rounded-2xl bg-warning-bg border border-warning-border px-3.5 py-3 space-y-2">
                  <p className="text-xs text-warning">
                    {prerequisite.message}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenCoreSettings(resolvedCoreId)}
                      className="px-3 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold"
                    >
                      Core settings
                    </button>
                    {prerequisite.showBroker && (
                      <button
                        type="button"
                        onClick={onOpenMqttConnect}
                        className="px-3 py-1.5 rounded-full bg-surface text-ink text-[11px] font-semibold"
                      >
                        Cloud Broker
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {selectedCore && !prerequisite && integration === 'tuya_local' && (
            <TuyaLocalPanel
              cloudConfigured={cloudConfigured}
              discoveryShown={discoveryShown}
              discoveredLan={discoveredLan}
              discoveryDiagnostics={discoveryDiagnostics}
              subnetOverride={discoverySubnet}
              setSubnetOverride={setDiscoverySubnet}
              forceScan={discoveryForceScan}
              setForceScan={setDiscoveryForceScan}
              localDeviceId={localDeviceId}
              setLocalDeviceId={setLocalDeviceId}
              localKey={localKey}
              setLocalKey={setLocalKey}
              localIp={localIp}
              setLocalIp={setLocalIp}
              localVersion={localVersion}
              setLocalVersion={setLocalVersion}
              importCloudKey={importCloudKey}
              setImportCloudKey={setImportCloudKey}
              name={name}
              setName={setName}
              pending={pending}
              removedLocalPending={removedLocalPending}
              confirmLocalReimport={confirmLocalReimport}
              setConfirmLocalReimport={setConfirmLocalReimport}
              onDiscover={handleDiscover}
              onSelectDiscovered={applyDiscovered}
              onSubmit={handleConnectLocal}
            />
          )}

          {selectedCore && !prerequisite && integration === 'tuya_cloud' && (
            <TuyaCloudPanel
              configured={cloudConfigured}
              editingConfig={editingCloudConfig}
              region={cloudRegion}
              setRegion={setCloudRegion}
              clientId={cloudClientId}
              setClientId={setCloudClientId}
              clientSecret={cloudClientSecret}
              setClientSecret={setCloudClientSecret}
              uid={cloudUid}
              setUid={setCloudUid}
              pending={pending}
              status={coreTuyaStatus}
              guardBlocked={cloudGuard.blocked}
              guardReason={cloudGuard.reason}
              usage={cloudUsage}
              deviceCount={tuyaCloudCount}
              onConfigure={handleCloudConfigure}
              onSync={handleCloudSync}
              onEditConfig={setEditingCloudConfig}
            />
          )}

          {selectedCore && !prerequisite && integration === 'zigbee' && (
            <div className="space-y-3">
              {!selectedCore.zigbeeOnline ? (
                <div className="rounded-2xl bg-warning-bg border border-warning-border px-3.5 py-3 space-y-2">
                  <p className="text-xs text-warning">
                    Zigbee2MQTT is not connected on {selectedCore.name}. Check the bridge in Hardware
                    Hub before pairing.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenHardwareHub}
                    className="px-3 py-1.5 rounded-full bg-surface text-ink text-[11px] font-semibold"
                  >
                    Open Hubs
                  </button>
                </div>
              ) : (
                <>
                  <p className="text-xs text-ink-muted">
                    Put the device in pairing mode, then open a 60-second Zigbee join window.
                  </p>
                  {selectedCore.zigbeePermitJoinSeconds > 0 && (
                    <p className="text-[11px] font-medium text-accent">
                      Join window currently open: {selectedCore.zigbeePermitJoinSeconds}s
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={handleZigbeeJoin}
                    disabled={pending}
                    className="w-full py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
                  >
                    Open Zigbee Join (60s)
                  </button>
                  <p className="text-[10px] text-ink-muted">
                    Zigbee pairing is separate from manually adding an MQTT device.
                  </p>
                </>
              )}
            </div>
          )}

          {selectedCore && !prerequisite && integration === 'mqtt' && (
            <form onSubmit={handleMqttSubmit} className="space-y-3" noValidate>
              <input
                type="text"
                aria-label="Device name"
                aria-invalid={Boolean(error)}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Device name"
                className={`${fieldCls} ${error ? 'border-error' : ''}`}
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Select
                  ariaLabel="Room"
                  value={roomId}
                  onChange={setRoomId}
                  options={[
                    { value: '', label: 'Unassigned' },
                    ...state.rooms.map((room) => ({ value: room.id, label: room.name })),
                  ]}
                />
                <Select
                  ariaLabel="Category"
                  value={category}
                  onChange={(next) => setCategory(next as DeviceCategory)}
                  options={[
                    { value: 'switches', label: 'Switch' },
                    { value: 'meters', label: 'Meter' },
                    { value: 'sensors', label: 'Sensor' },
                    { value: 'lighting', label: 'Light' },
                    { value: 'climate', label: 'Climate' },
                  ]}
                />
              </div>

              <details className="rounded-2xl bg-surface-subtle p-3">
                <summary className="cursor-pointer text-[11px] font-semibold text-ink-muted hover:text-ink select-none">
                  Advanced MQTT topics (optional)
                </summary>
                <div className="mt-2.5 space-y-2">
                  <input
                    type="text"
                    value={mqttTopic}
                    onChange={(e) => setMqttTopic(e.target.value)}
                    placeholder="Telemetry topic (optional)"
                    className={`${fieldCls} font-mono bg-surface`}
                  />
                  <input
                    type="text"
                    value={commandTopic}
                    onChange={(e) => setCommandTopic(e.target.value)}
                    placeholder="Command topic (optional)"
                    className={`${fieldCls} font-mono bg-surface`}
                  />
                  <label className="flex items-center gap-2 text-[11px] text-ink-muted">
                    <input
                      type="checkbox"
                      checked={powerContract}
                      onChange={(e) => setPowerContract(e.target.checked)}
                      aria-label="Enable power switch command"
                    />
                    Enable power switch command (key: state)
                  </label>
                  <input
                    type="text"
                    value={levelCommandKey}
                    onChange={(e) => setLevelCommandKey(e.target.value)}
                    placeholder="Level key (optional, e.g. brightness)"
                    aria-label="Level command key"
                    className={`${fieldCls} font-mono bg-surface`}
                  />
                </div>
              </details>

              <button
                type="submit"
                disabled={pending}
                className="w-full py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
              >
                Add MQTT Device
              </button>
            </form>
          )}

          {error && (
            <p role="alert" className="text-[11px] text-error font-medium">
              {error}
            </p>
          )}

          {submission.kind === 'pending' && (
            <p
              role="status"
              className="rounded-xl bg-secondary px-3 py-2 text-xs font-medium text-ink"
            >
              Waiting for server confirmation…
            </p>
          )}
          {submission.kind === 'result' && (
            <p
              role={submission.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-xl px-3 py-2 text-xs font-medium break-words ${
                submission.tone === 'error'
                  ? 'bg-error-bg text-error'
                  : 'bg-success-bg text-success'
              }`}
            >
              {submission.message}
            </p>
          )}
        </div>

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-border bg-surface flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
