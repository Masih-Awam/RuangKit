import React, { useEffect, useRef, useState } from 'react';
import { Cloud, Radio, RefreshCw, X } from 'lucide-react';
import {
  AppState,
  DeviceCategory,
  IntegrationProtocol,
} from '@ruangkit/contracts';

interface ProvisionModalProps {
  open: boolean;
  state: AppState;
  onClose: () => void;
  onSyncCore: (coreId?: string) => void;
  onProvision: (payload: {
    name: string;
    roomId: string;
    category: DeviceCategory;
    protocol: IntegrationProtocol;
    coreId?: string;
    mqttTopic?: string;
    commandTopic?: string;
    wattage?: number;
    addAsFavorite?: boolean;
  }) => void;
  onNotifyError: (title: string, message?: string) => void;
}

const PROTOCOLS: Array<{
  id: IntegrationProtocol;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'mqtt', title: 'MQTT', icon: Cloud },
  { id: 'zigbee2mqtt', title: 'Zigbee', icon: Radio },
];

export const ProvisionModal: React.FC<ProvisionModalProps> = ({
  open,
  state,
  onClose,
  onSyncCore,
  onProvision,
  onNotifyError,
}) => {
  const [name, setName] = useState('');
  const [roomId, setRoomId] = useState(state.rooms[0]?.id ?? '');
  const [category, setCategory] = useState<DeviceCategory>('switches');
  const [protocol, setProtocol] = useState<IntegrationProtocol>('mqtt');
  const [coreId, setCoreId] = useState(state.activeCoreId);
  const [mqttTopic, setMqttTopic] = useState('');
  const [commandTopic, setCommandTopic] = useState('');
  const [error, setError] = useState('');
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setName('');
      setRoomId(state.rooms[0]?.id ?? '');
      setCategory('switches');
      setProtocol('mqtt');
      setCoreId(state.activeCoreId);
      setMqttTopic('');
      setCommandTopic('');
      setError('');
    } else {
      setRoomId((prev) =>
        prev && state.rooms.some((r) => r.id === prev) ? prev : (state.rooms[0]?.id ?? '')
      );
      setCoreId((prev) =>
        prev && state.cores.some((c) => c.id === prev) ? prev : state.activeCoreId
      );
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, state.rooms, state.cores, state.activeCoreId]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) {
      const msg = 'Name min 2 characters.';
      setError(msg);
      onNotifyError('Invalid device', msg);
      return;
    }
    onProvision({
      name: name.trim(),
      roomId,
      category,
      protocol,
      coreId,
      mqttTopic: mqttTopic.trim() || undefined,
      commandTopic: commandTopic.trim() || undefined,
      addAsFavorite: true,
    });
    setName('');
    setError('');
    onClose();
  };

  const fieldCls =
    'w-full px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Add Device"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        noValidate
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

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3">
          <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-[#556358] dark:text-[#98A69B]">
              Tuya Local and Tuya Cloud are independent optional integrations managed in Core; same hardware may appear once per adapter with separate IDs.
            </span>
            {state.activeCoreId && (
              <button
                type="button"
                onClick={() => {
                  onSyncCore(state.activeCoreId);
                  onClose();
                }}
                className="px-2.5 py-1 rounded-full bg-white dark:bg-[#232F28] border border-[#DCE5DD] dark:border-[#2A362F] text-[11px] font-semibold text-[#142217] dark:text-[#EEF4EF] inline-flex items-center gap-1 shrink-0"
              >
                <RefreshCw className="w-3 h-3" /> Sync Core
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            {PROTOCOLS.map((p) => {
              const Icon = p.icon;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setProtocol(p.id)}
                  className={`p-2.5 rounded-2xl border text-left flex items-center gap-2 text-xs font-semibold ${
                    protocol === p.id
                      ? 'border-[#559129] bg-[#559129] text-white'
                      : 'border-[#DCE5DD] dark:border-[#2A362F] bg-[#F4F7F4] dark:bg-[#1E2822] text-[#142217] dark:text-[#EEF4EF]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{p.title}</span>
                </button>
              );
            })}
          </div>

          <div>
            <input
              type="text"
              aria-label="Device name"
              aria-invalid={Boolean(error)}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Device name"
              className={`${fieldCls} ${error ? 'border-[#D9482B]' : ''}`}
            />
            {error && (
              <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                {error}
              </p>
            )}
          </div>

          {state.cores.length > 1 && (
            <select value={coreId} onChange={(e) => setCoreId(e.target.value)} aria-label="Core" className={fieldCls}>
              {state.cores.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label="Room" className={fieldCls}>
              <option value="">Unassigned</option>
              {state.rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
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

          {state.cores.length === 0 && (
            <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] px-3.5 py-2.5 text-[11px] text-[#8E5400] dark:text-[#FCD34D]">
              No RuangKitCore added yet. Connect a Core first to sync devices or route commands.
            </div>
          )}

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
        </div>

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-[#E3EAE4] dark:border-[#2A362F] bg-white dark:bg-[#161E1A]">
          <button
            type="submit"
            className="w-full py-2.5 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs font-semibold transition-colors"
          >
            Add
          </button>
        </div>
      </form>
    </div>
  );
};
