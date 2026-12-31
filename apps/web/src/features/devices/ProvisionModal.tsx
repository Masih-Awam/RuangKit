import React, { useEffect, useRef, useState } from 'react';
import { Cloud, Cpu, Radio, Wifi, X } from 'lucide-react';
import {
  type AppState,
  type DeviceCategory,
  type TuyaLocalVersion,
  type TuyaRegion,
} from '@ruangkit/contracts';
import { TuyaCloudPanel, TuyaLocalPanel } from './TuyaProvisionPanels.tsx';
import {
  getCorePrerequisite,
  isValidIPv4,
  SUBMISSION_TIMEOUT_MS,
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
    addAsFavorite?: boolean;
  }) => string | undefined;
  onDiscoverTuyaLocal: (coreId?: string) => string | undefined;
  onConnectTuyaLocal: (payload: {
    coreId?: string;
    deviceId: string;
    localKey?: string;
    ip?: string;
    version: TuyaLocalVersion;
    name?: string;
    importCloudKey?: boolean;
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
  onNotifyError: (title: string, message?: string) => void;
}

type IntegrationChoice = 'tuya_local' | 'tuya_cloud' | 'zigbee' | 'mqtt';

type SubmissionState =
  | { kind: 'idle' }
  | {
      kind: 'pending';
      action: string;
      traceparent?: string;
      prevSeq: number;
      submittedAt: number;
      meta?: { deviceId?: string; name?: string };
    }
  | { kind: 'result'; tone: 'success' | 'error'; message: string };

const CHOICES: Array<{
  id: IntegrationChoice;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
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
  onNotifyError,
}) => {
  const [integration, setIntegration] = useState<IntegrationChoice>('tuya_local');
  const [name, setName] = useState('');
  const [roomId, setRoomId] = useState(state.rooms[0]?.id ?? '');
  const [category, setCategory] = useState<DeviceCategory>('switches');
  const [coreId, setCoreId] = useState(state.activeCoreId);
  const [mqttTopic, setMqttTopic] = useState('');
  const [commandTopic, setCommandTopic] = useState('');

  const [localDeviceId, setLocalDeviceId] = useState('');
  const [localKey, setLocalKey] = useState('');
  const [localIp, setLocalIp] = useState('');
  const [localVersion, setLocalVersion] = useState<TuyaLocalVersion>('3.3');
  const [importCloudKey, setImportCloudKey] = useState(false);
  const [discoveryShown, setDiscoveryShown] = useState(false);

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

  useEffect(() => {
    if (pendingSubmittedAt === null) return;
    const timer = window.setTimeout(() => {
      setSubmission((prev) =>
        prev.kind === 'pending' && prev.submittedAt === pendingSubmittedAt
          ? {
              kind: 'result',
              tone: 'error',
              message: 'Timed out waiting for server confirmation. Check the device and try again.',
            }
          : prev
      );
    }, SUBMISSION_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [pendingSubmittedAt]);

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
  useEffect(() => {
    setDiscoveryShown(false);
  }, [resolvedCoreId]);
  const prerequisite = selectedCore ? getCorePrerequisite(selectedCore, state) : null;
  const coreTuyaStatus = selectedCore?.tuyaStatus;
  const cloudConfigured = Boolean(coreTuyaStatus?.clientIdSet);
  const cloudUsage = coreTuyaStatus?.requestUsage ?? state.tuyaStatus?.requestUsage;
  const cloudGuard = tuyaCloudGuard(cloudUsage);
  const discoveredLan = state.tuyaStatus?.discoveredLan ?? [];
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
      case 'tuya:local:discover':
        message = 'Scan complete.';
        break;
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
    'w-full px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]';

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
    const traceparent = onDiscoverTuyaLocal(resolvedCoreId);
    startPending('tuya:local:discover', traceparent);
  };

  const applyDiscovered = (device: AppState['tuyaStatus']['discoveredLan'][number]) => {
    setLocalDeviceId(device.id);
    setLocalIp(device.ip);
    setLocalVersion(device.version);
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
    setError('');
    const traceparent = onConnectTuyaLocal({
      coreId: resolvedCoreId,
      deviceId: cleanId,
      ...(importCloudKey ? { importCloudKey: true } : cleanKey ? { localKey: cleanKey } : {}),
      ...(cleanIp ? { ip: cleanIp } : {}),
      version: localVersion,
      ...(name.trim() ? { name: name.trim() } : {}),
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
      addAsFavorite: true,
    });
    startPending('device:provision', traceparent, { name: name.trim() });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Add Device"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#161E1A] rounded-[24px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(16,28,18,0.28)] w-full max-w-md max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain border border-[#E3EAE4] dark:border-[#2A362F]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-[#E3EAE4] dark:border-[#2A362F]">
          <h2 className="text-base font-semibold text-[#142217] dark:text-[#EEF4EF]">Add Device</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3.5">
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
                      ? 'border-[#559129] bg-[#559129] text-white'
                      : 'border-[#DCE5DD] dark:border-[#2A362F] bg-[#F4F7F4] dark:bg-[#1E2822] text-[#142217] dark:text-[#EEF4EF]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{choice.label}</span>
                </button>
              );
            })}
          </div>

          {state.cores.length === 0 ? (
            <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] px-3.5 py-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[#8E5400] dark:text-[#FCD34D]">
                Add a Core first to connect devices.
              </p>
              <button
                type="button"
                onClick={onOpenAddCore}
                className="px-3 py-1.5 rounded-full bg-[#A3E635] text-[#14260D] text-xs font-semibold shrink-0"
              >
                Add Core
              </button>
            </div>
          ) : (
            <>
              {state.cores.length > 1 ? (
                <select
                  value={resolvedCoreId}
                  onChange={(e) => setCoreId(e.target.value)}
                  aria-label="Core"
                  className={fieldCls}
                >
                  {state.cores.map((core) => (
                    <option key={core.id} value={core.id}>
                      {core.name}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                  Core: {selectedCore?.name} · {selectedCore?.status}
                </p>
              )}

              {prerequisite && (
                <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] px-3.5 py-3 space-y-2">
                  <p className="text-xs text-[#8E5400] dark:text-[#FCD34D]">
                    {prerequisite.message}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenCoreSettings(resolvedCoreId)}
                      className="px-3 py-1.5 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-[11px] font-semibold"
                    >
                      Core settings
                    </button>
                    {prerequisite.showBroker && (
                      <button
                        type="button"
                        onClick={onOpenMqttConnect}
                        className="px-3 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#142217] dark:text-[#EEF4EF] text-[11px] font-semibold"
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
                <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] px-3.5 py-3 space-y-2">
                  <p className="text-xs text-[#8E5400] dark:text-[#FCD34D]">
                    Zigbee2MQTT is not connected on {selectedCore.name}. Check the bridge in Hardware
                    Hub before pairing.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenHardwareHub}
                    className="px-3 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#142217] dark:text-[#EEF4EF] text-[11px] font-semibold"
                  >
                    Open Hardware Hub
                  </button>
                </div>
              ) : (
                <>
                  <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
                    Put the device in pairing mode, then open a 60-second Zigbee join window.
                  </p>
                  {selectedCore.zigbeePermitJoinSeconds > 0 && (
                    <p className="text-[11px] font-medium text-[#559129] dark:text-[#8CE63C]">
                      Join window currently open: {selectedCore.zigbeePermitJoinSeconds}s
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={handleZigbeeJoin}
                    disabled={pending}
                    className="w-full py-2.5 rounded-full bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold disabled:opacity-50"
                  >
                    Open Zigbee Join (60s)
                  </button>
                  <p className="text-[10px] text-[#6C796F] dark:text-[#98A69B]">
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
                className={`${fieldCls} ${error ? 'border-[#D9482B]' : ''}`}
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={roomId}
                  onChange={(e) => setRoomId(e.target.value)}
                  aria-label="Room"
                  className={fieldCls}
                >
                  <option value="">Unassigned</option>
                  {state.rooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                    </option>
                  ))}
                </select>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as DeviceCategory)}
                  aria-label="Category"
                  className={fieldCls}
                >
                  <option value="switches">Switch</option>
                  <option value="meters">Meter</option>
                  <option value="sensors">Sensor</option>
                  <option value="lighting">Light</option>
                  <option value="climate">Climate</option>
                </select>
              </div>

              <details className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3">
                <summary className="cursor-pointer text-[11px] font-semibold text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-[#EEF4EF] select-none">
                  Advanced MQTT topics (optional)
                </summary>
                <div className="mt-2.5 space-y-2">
                  <input
                    type="text"
                    value={mqttTopic}
                    onChange={(e) => setMqttTopic(e.target.value)}
                    placeholder="Telemetry topic (optional)"
                    className={`${fieldCls} font-mono bg-white dark:bg-[#161E1A]`}
                  />
                  <input
                    type="text"
                    value={commandTopic}
                    onChange={(e) => setCommandTopic(e.target.value)}
                    placeholder="Command topic (optional)"
                    className={`${fieldCls} font-mono bg-white dark:bg-[#161E1A]`}
                  />
                </div>
              </details>

              <button
                type="submit"
                disabled={pending}
                className="w-full py-2.5 rounded-full bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold disabled:opacity-50"
              >
                Add MQTT Device
              </button>
            </form>
          )}

          {error && (
            <p role="alert" className="text-[11px] text-[#D9482B] font-medium">
              {error}
            </p>
          )}

          {submission.kind === 'pending' && (
            <p
              role="status"
              className="rounded-xl bg-[#EFF4F0] dark:bg-[#232F28] px-3 py-2 text-xs font-medium text-[#142217] dark:text-[#EEF4EF]"
            >
              Waiting for server confirmation…
            </p>
          )}
          {submission.kind === 'result' && (
            <p
              role={submission.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-xl px-3 py-2 text-xs font-medium break-words ${
                submission.tone === 'error'
                  ? 'bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5]'
                  : 'bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635]'
              }`}
            >
              {submission.message}
            </p>
          )}
        </div>

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-[#E3EAE4] dark:border-[#2A362F] bg-white dark:bg-[#161E1A] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
