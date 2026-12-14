import React, { useState } from 'react';
import {
  Cpu,
  Gauge,
  Lightbulb,
  Plus,
  Power,
  SlidersHorizontal,
  Star,
  Thermometer,
  Trash2,
  Wind,
} from 'lucide-react';
import { AppState, Device, DeviceCategory } from '../../types/iot';
import { ToggleSwitch } from '../ui/Primitives';

interface DevicesViewProps {
  state: AppState;
  selectedRoomId: string | 'all';
  onToggleDevice: (deviceId: string, source?: string) => void;
  onSetDeviceLevel: (deviceId: string, level: number) => void;
  onToggleFavorite: (deviceId: string) => void;
  onDeleteDevice: (deviceId: string) => void;
  onToggleGroup: (groupId: string) => void;
  onSwitchTuyaMode: (deviceId: string, mode: 'cloud' | 'local') => void;
  onOpenProvision: () => void;
  onOpenRoomManager: () => void;
}

const CATEGORIES: Array<{ id: 'all' | DeviceCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'switches', label: 'Switches' },
  { id: 'meters', label: 'Meters' },
  { id: 'sensors', label: 'Sensors' },
];

function getIcon(cat: DeviceCategory) {
  switch (cat) {
    case 'meters':
      return Gauge;
    case 'sensors':
      return Wind;
    case 'lighting':
      return Lightbulb;
    case 'climate':
      return Thermometer;
    case 'switches':
      return Cpu;
    default:
      return Power;
  }
}

function formatMetrics(device: Device): string {
  const m = device.metrics;
  if (!m) return device.isOn ? 'On' : 'Off';
  const keys = Object.entries(m)
    .filter(([, v]) => v !== undefined)
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${String(v)}`);
  return keys.join(' · ') || (device.isOn ? 'On' : 'Off');
}

export const DevicesView: React.FC<DevicesViewProps> = ({
  state,
  selectedRoomId,
  onToggleDevice,
  onToggleFavorite,
  onDeleteDevice,
  onToggleGroup,
  onSwitchTuyaMode,
  onOpenProvision,
  onOpenRoomManager,
}) => {
  const [category, setCategory] = useState<'all' | DeviceCategory>('all');

  const filtered = state.devices.filter((d) => {
    if (selectedRoomId !== 'all' && d.roomId !== selectedRoomId) return false;
    if (category !== 'all' && d.category !== category) return false;
    return true;
  });

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[22px] font-semibold text-[#1A1C20] tracking-[-0.015em]">Devices</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenRoomManager}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white text-xs font-semibold text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.035)]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> Rooms
          </button>
          <button
            type="button"
            onClick={onOpenProvision}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#1A1C20] text-white text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setCategory(c.id)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
              category === c.id
                ? 'bg-[#1A1C20] text-white'
                : 'bg-white text-[#7C828E] hover:text-[#1A1C20]'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Device Groups if any */}
      {state.deviceGroups.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {state.deviceGroups.map((group) => {
            const anyOn = state.devices
              .filter((d) => group.deviceIds.includes(d.id))
              .some((d) => d.isOn);
            return (
              <div key={group.id} className="rk-card p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#1A1C20] truncate">{group.name}</div>
                  <div className="text-xs text-[#8C92A0]">{group.deviceIds.length} nodes</div>
                </div>
                <ToggleSwitch
                  checked={anyOn}
                  onChange={() => onToggleGroup(group.id)}
                  ariaLabel={`Toggle ${group.name}`}
                  size="sm"
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Devices Grid */}
      {filtered.length === 0 ? (
        <div className="rk-card p-10 text-center text-xs text-[#8C92A0]">
          No live devices yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((device) => {
            const Icon = getIcon(device.category);
            const roomName = state.rooms.find((r) => r.id === device.roomId)?.name ?? 'Unassigned';
            const isControllable =
              device.category === 'switches' ||
              device.category === 'lighting' ||
              Boolean(device.commandTopic) ||
              Boolean(device.tuyaDeviceId);
            const isTuya = Boolean(device.tuyaDeviceId);
            return (
              <div key={device.id} className="rk-card p-5 flex flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                        device.isOn ? 'bg-[#1A1C20] text-white' : 'bg-[#F3F5F9] text-[#7C828E]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#1A1C20] truncate">
                        {device.name}
                      </div>
                      <div className="text-[11px] text-[#8C92A0] truncate">
                        {roomName} · {device.protocol.replace('_', ' ').toUpperCase()}
                      </div>
                    </div>
                  </div>
                  {isControllable && (
                    <ToggleSwitch
                      checked={device.isOn}
                      onChange={() => onToggleDevice(device.id, 'Devices')}
                      ariaLabel={`Toggle ${device.name}`}
                      size="sm"
                    />
                  )}
                </div>

                <div className="rounded-2xl bg-[#F8F9FC] px-3.5 py-2.5 text-xs text-[#4A505C] font-mono truncate">
                  {formatMetrics(device)}
                </div>

                <div className="flex items-center justify-between text-[11px] text-[#8C92A0] gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono">
                    {device.mqttTopic || device.tuyaLocalIp || device.tuyaDeviceId || 'local'}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {isTuya && (
                      <button
                        type="button"
                        onClick={() =>
                          onSwitchTuyaMode(
                            device.id,
                            device.tuyaMode === 'local' ? 'cloud' : 'local'
                          )
                        }
                        className="px-2 py-0.5 rounded-full bg-[#EAF1FF] text-[#4B76F2] text-[10px] font-semibold"
                      >
                        {device.tuyaMode === 'local' ? 'Local' : 'Cloud'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(device.id)}
                      aria-label={`Star ${device.name}`}
                      className={`w-7 h-7 rounded-full flex items-center justify-center ${
                        device.isFavorite ? 'text-[#F5B82E]' : 'text-[#B2B7C2]'
                      }`}
                    >
                      <Star className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteDevice(device.id)}
                      aria-label={`Remove ${device.name}`}
                      className="w-7 h-7 rounded-full text-[#B2B7C2] hover:text-[#E5484D] flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
