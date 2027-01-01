import React from 'react';
import type { DeviceCategory, Room } from '@ruangkit/contracts';
import { Select } from '../../shared/ui/Select';

interface MqttProvisionFormProps {
  name: string;
  setName: (value: string) => void;
  roomId: string;
  setRoomId: (value: string) => void;
  rooms: readonly Room[];
  category: DeviceCategory;
  setCategory: (value: DeviceCategory) => void;
  mqttTopic: string;
  setMqttTopic: (value: string) => void;
  commandTopic: string;
  setCommandTopic: (value: string) => void;
  powerContract: boolean;
  setPowerContract: (value: boolean) => void;
  levelCommandKey: string;
  setLevelCommandKey: (value: string) => void;
  hasError: boolean;
  pending: boolean;
  fieldCls: string;
  onSubmit: (e: React.FormEvent) => void;
}

export const MqttProvisionForm: React.FC<MqttProvisionFormProps> = ({
  name,
  setName,
  roomId,
  setRoomId,
  rooms,
  category,
  setCategory,
  mqttTopic,
  setMqttTopic,
  commandTopic,
  setCommandTopic,
  powerContract,
  setPowerContract,
  levelCommandKey,
  setLevelCommandKey,
  hasError,
  pending,
  fieldCls,
  onSubmit,
}) => (
  <form onSubmit={onSubmit} className="space-y-3" noValidate>
    <input
      type="text"
      aria-label="Device name"
      aria-invalid={hasError}
      value={name}
      onChange={(e) => setName(e.target.value)}
      placeholder="Device name"
      className={`${fieldCls} ${hasError ? 'border-error' : ''}`}
    />

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      <Select
        ariaLabel="Room"
        value={roomId}
        onChange={setRoomId}
        options={[
          { value: '', label: 'Unassigned' },
          ...rooms.map((room) => ({ value: room.id, label: room.name })),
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
);
