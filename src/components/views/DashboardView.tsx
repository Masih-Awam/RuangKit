import React from 'react';
import {
  Activity,
  CloudSun,
  Cpu,
  Droplets,
  Gauge,
  Lightbulb,
  Minus,
  Moon,
  Plus,
  Power,
  Shield,
  Sparkles,
  Sun,
  Thermometer,
  Trash2,
  Wind,
  Zap,
} from 'lucide-react';
import { AppState, DashboardWidget, Device, NavTab, SecurityMode } from '../../types/iot';
import { calculateActiveWatts } from '../../utils/iotHelpers';
import { ToggleSwitch } from '../ui/Primitives';

interface DashboardViewProps {
  state: AppState;
  selectedRoomId: string | 'all';
  customizeMode: boolean;
  onOpenAddWidget: () => void;
  onRemoveWidget: (widgetId: string) => void;
  onToggleDevice: (deviceId: string, source?: string) => void;
  onAdjustThermostat: (delta: number) => void;
  onToggleThermostat: () => void;
  onSetSecurityMode: (mode: SecurityMode) => void;
  onUpdateVirtualPin: (mcuId: string, pin: string, value: number | boolean | string) => void;
  onRunScene: (sceneId: string) => void;
  onOpenMqttConnect: () => void;
  onSyncCore: (coreId?: string) => void;
  onNavigate: (tab: NavTab) => void;
}

function getDeviceIcon(device: Device) {
  switch (device.category) {
    case 'meters':
      return Gauge;
    case 'sensors':
      return Wind;
    case 'lighting':
      return Lightbulb;
    case 'climate':
      return Thermometer;
    default:
      return Power;
  }
}

function getDeviceSummary(device: Device): string {
  const m = device.metrics ?? {};
  if (device.category === 'meters') {
    const v = m.volt !== undefined ? `${m.volt}V` : '';
    const w = m.watt !== undefined ? `${m.watt}W` : '';
    const k = m.kwh !== undefined ? `${m.kwh}kWh` : '';
    return [v, w, k].filter(Boolean).join(' · ') || 'Live';
  }
  if (device.category === 'sensors') {
    const t = m.temperature !== undefined ? `${m.temperature}°C` : '';
    const c = m.co2 !== undefined ? `${m.co2}ppm` : '';
    return [t, c].filter(Boolean).join(' · ') || 'Live';
  }
  if (device.commandKey) {
    return device.isOn ? 'ON' : 'OFF';
  }
  return device.isOn ? 'On' : 'Off';
}

function getAccentStyle(accent: DashboardWidget['accent']) {
  switch (accent) {
    case 'amber':
      return 'bg-[#FFF5D6] text-[#D49108]';
    case 'emerald':
      return 'bg-[#E6F8EE] text-[#169C57]';
    case 'coral':
      return 'bg-[#FFEBE9] text-[#E5484D]';
    case 'purple':
      return 'bg-[#F2ECFE] text-[#7C4DFF]';
    default:
      return 'bg-[#EAF1FF] text-[#4B76F2]';
  }
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  state,
  selectedRoomId,
  customizeMode,
  onOpenAddWidget,
  onRemoveWidget,
  onToggleDevice,
  onAdjustThermostat,
  onToggleThermostat,
  onSetSecurityMode,
  onUpdateVirtualPin,
  onRunScene,
  onOpenMqttConnect,
  onSyncCore,
  onNavigate,
}) => {
  const visibleDevices =
    selectedRoomId === 'all'
      ? state.devices
      : state.devices.filter((d) => d.roomId === selectedRoomId);

  const featuredDevices = visibleDevices.slice(0, 4);
  const visibleWidgets =
    selectedRoomId === 'all'
      ? state.widgets
      : state.widgets.filter((w) => w.roomId === 'all' || w.roomId === selectedRoomId);

  // Live metrics from MQTT devices
  const activeWatts = calculateActiveWatts(state.devices);
  const meterDevice =
    state.devices.find((d) => d.category === 'meters' && Number(d.metrics?.volt) > 0) ??
    state.devices.find((d) => Number(d.metrics?.volt) > 0);
  const zigbeeAir = state.devices.find((d) => d.category === 'sensors');
  const liveVolt = meterDevice?.metrics?.volt ?? '--';
  const liveTemp = zigbeeAir?.metrics?.temperature ?? state.thermostat.currentTemp;
  const liveCo2 = zigbeeAir?.metrics?.co2 ?? '--';
  const liveHumidity = zigbeeAir?.metrics?.humidity ?? '--';

  const tempRatio = (state.thermostat.targetTemp - 16) / (30 - 16);
  const radius = 64;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * 0.75;
  const dashOffset = arcLength * (1 - tempRatio);

  const cycleSecurityMode = () => {
    const modes: SecurityMode[] = ['Armed Away', 'Armed Home', 'Disarmed'];
    const idx = modes.indexOf(state.securityMode);
    onSetSecurityMode(modes[(idx + 1) % modes.length]);
  };

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      {/* Row 1: 4 Live Summary Pills */}
      <section aria-label="Status" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <button
          type="button"
          onClick={() => onNavigate('energy')}
          className="rk-card rk-card-hover px-3 sm:px-4 py-3 sm:py-3.5 flex items-center gap-2.5 sm:gap-3 text-left min-w-0"
        >
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#FFF5D6] text-[#D49108] flex items-center justify-center shrink-0">
            <Zap className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#1A1C20] tabular-nums truncate">
              {activeWatts} W
            </div>
            <div className="text-xs text-[#7C828E] truncate">Power</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('hardware')}
          className="rk-card rk-card-hover px-3 sm:px-4 py-3 sm:py-3.5 flex items-center gap-2.5 sm:gap-3 text-left min-w-0"
        >
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#EAF1FF] text-[#4B76F2] flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#1A1C20] tabular-nums truncate">
              {liveVolt} V
            </div>
            <div className="text-xs text-[#7C828E] truncate">Grid</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('hardware')}
          className="rk-card rk-card-hover px-3 sm:px-4 py-3 sm:py-3.5 flex items-center gap-2.5 sm:gap-3 text-left min-w-0"
        >
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#FFF0E6] text-[#F98B2B] flex items-center justify-center shrink-0">
            <CloudSun className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#1A1C20] tabular-nums truncate">
              {liveTemp} °C
            </div>
            <div className="text-xs text-[#7C828E] truncate">{liveHumidity}% RH</div>
          </div>
        </button>

        <button
          type="button"
          onClick={cycleSecurityMode}
          className="rk-card rk-card-hover px-3 sm:px-4 py-3 sm:py-3.5 flex items-center gap-2.5 sm:gap-3 text-left min-w-0"
        >
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#E6F8EE] text-[#169C57] flex items-center justify-center shrink-0">
            <Shield className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#1A1C20] tabular-nums truncate">
              {liveCo2} ppm
            </div>
            <div className="text-xs text-[#7C828E] truncate">
              CO₂ · {state.securityMode.replace('Armed ', '')}
            </div>
          </div>
        </button>
      </section>

      {/* Row 2: Live Devices */}
      <section aria-label="Live devices" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#1A1C20]">Devices</h2>
          <button
            type="button"
            onClick={() => onNavigate('devices')}
            className="text-xs font-medium text-[#7C828E] hover:text-[#1A1C20]"
          >
            All ({state.devices.length})
          </button>
        </div>

        {featuredDevices.length === 0 ? (
          <div className="rk-card p-6 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#7C828E]">
              {state.cloudMqtt?.status === 'connected' || state.coreStatus.status === 'connected'
                ? 'Waiting for RuangKitCore telemetry...'
                : 'Connect Cloud Broker to stream devices from RuangKitCore.'}
            </span>
            {state.cloudMqtt?.status === 'connected' || state.coreStatus.status === 'connected' ? (
              state.activeCoreId && (
                <button
                  type="button"
                  onClick={() => onSyncCore(state.activeCoreId)}
                  className="px-4 py-2 rounded-full bg-[#1A1C20] text-white text-xs font-semibold"
                >
                  Sync Core
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={onOpenMqttConnect}
                className="px-4 py-2 rounded-full bg-[#1A1C20] text-white text-xs font-semibold"
              >
                Cloud Broker
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {featuredDevices.map((device) => {
              const Icon = getDeviceIcon(device);
              const isControllable =
                device.category === 'switches' ||
                device.category === 'lighting' ||
                Boolean(device.commandTopic) ||
                Boolean(device.tuyaDeviceId);
              return (
                <div key={device.id} className="rk-card rk-card-hover p-4 flex flex-col justify-between gap-4">
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center ${
                        device.isOn ? 'bg-[#1A1C20] text-white' : 'bg-[#F3F5F9] text-[#7C828E]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    {isControllable ? (
                      <ToggleSwitch
                        checked={device.isOn}
                        onChange={() => onToggleDevice(device.id, 'Dashboard')}
                        ariaLabel={`Toggle ${device.name}`}
                        size="sm"
                      />
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-[#E6F8EE] text-[#169C57] text-[10px] font-semibold">
                        Live
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#1A1C20] truncate">{device.name}</div>
                    <div className="text-xs text-[#8C92A0] tabular-nums truncate mt-0.5">
                      {getDeviceSummary(device)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Row 3: Climate Arc + Air Quality + Custom Widgets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Thermostat Dial */}
        <section className="lg:col-span-4 rk-card p-5 flex flex-col items-center justify-between">
          <div className="w-full flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-[#FFEBE9] text-[#E5484D] flex items-center justify-center">
                <Thermometer className="w-4 h-4" />
              </div>
              <span className="text-sm font-semibold text-[#1A1C20]">Climate</span>
            </div>
            <ToggleSwitch
              checked={state.thermostat.isOn}
              onChange={onToggleThermostat}
              ariaLabel="Toggle climate"
              size="sm"
            />
          </div>

          <div className="relative w-40 h-36 flex items-center justify-center">
            <svg className="w-40 h-40 -rotate-[225deg]" viewBox="0 0 160 160" aria-hidden="true">
              <circle
                cx="80"
                cy="80"
                r={radius}
                fill="none"
                stroke="#EEF1F6"
                strokeWidth="12"
                strokeLinecap="round"
                strokeDasharray={`${arcLength} ${circumference}`}
              />
              <circle
                cx="80"
                cy="80"
                r={radius}
                fill="none"
                stroke={state.thermostat.isOn ? '#5B86FF' : '#CBD5E1'}
                strokeWidth="12"
                strokeLinecap="round"
                strokeDasharray={`${arcLength} ${circumference}`}
                strokeDashoffset={dashOffset}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center pt-2">
              <span className="text-2xl font-bold text-[#1A1C20] tabular-nums">
                {state.thermostat.targetTemp}°C
              </span>
              <span className="text-[11px] text-[#8C92A0] tabular-nums">
                Now {liveTemp}°C
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onAdjustThermostat(-1)}
              aria-label="Decrease temperature"
              className="w-9 h-9 rounded-full bg-[#F4F6FA] hover:bg-[#E7ECF5] flex items-center justify-center"
            >
              <Minus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onAdjustThermostat(1)}
              aria-label="Increase temperature"
              className="w-9 h-9 rounded-full bg-[#F4F6FA] hover:bg-[#E7ECF5] flex items-center justify-center"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </section>

        {/* Live Air Quality & MQTT Summary */}
        <section className="lg:col-span-4 rk-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-[#1A1C20]">Air Quality</span>
            <span className="text-[11px] font-semibold text-[#4B76F2]">
              LQI {zigbeeAir?.signalStrength ?? '--'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {[
              { label: 'CO₂', value: `${zigbeeAir?.metrics?.co2 ?? '--'}`, unit: 'ppm' },
              { label: 'PM2.5', value: `${zigbeeAir?.metrics?.pm25 ?? '--'}`, unit: 'µg/m³' },
              { label: 'VOC', value: `${zigbeeAir?.metrics?.voc ?? '--'}`, unit: 'ppb' },
              { label: 'HCHO', value: `${zigbeeAir?.metrics?.formaldehyd ?? '--'}`, unit: 'µg/m³' },
            ].map((item) => (
              <div key={item.label} className="rounded-2xl bg-[#F8F9FC] p-3">
                <div className="text-[11px] text-[#8C92A0]">{item.label}</div>
                <div className="text-base font-bold text-[#1A1C20] tabular-nums mt-0.5">
                  {item.value} <span className="text-[10px] font-medium text-[#8C92A0]">{item.unit}</span>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('hardware')}
            className="mt-4 w-full py-2.5 rounded-full bg-[#F4F6FA] hover:bg-[#EAEFF7] text-xs font-semibold text-[#1A1C20] transition-colors"
          >
            Core Stream ({state.mqttEvents.length})
          </button>
        </section>

        {/* Quick Scenes */}
        <section className="lg:col-span-4 rk-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-[#1A1C20]">Scenes</span>
            <button
              type="button"
              onClick={() => onNavigate('automations')}
              className="text-xs text-[#7C828E] hover:text-[#1A1C20]"
            >
              Rules
            </button>
          </div>
          <div className="space-y-2.5 flex-1 flex flex-col justify-center">
            {state.scenes.length === 0 ? (
              <div className="rounded-2xl bg-[#F8F9FC] px-4 py-6 text-center space-y-2">
                <p className="text-xs text-[#8C92A0]">No scenes saved yet.</p>
                <button
                  type="button"
                  onClick={() => onNavigate('automations')}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#1A1C20] text-white text-[11px] font-semibold"
                >
                  <Plus className="w-3 h-3" /> Create Scene
                </button>
              </div>
            ) : (
              state.scenes.map((scene) => (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() => onRunScene(scene.id)}
                  className="w-full rounded-2xl bg-[#F8F9FC] hover:bg-[#EFF3FB] px-4 py-3 flex items-center justify-between gap-2 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(scene.accent)}`}>
                      {scene.icon === 'moon' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                    </span>
                    <span className="text-sm font-semibold text-[#1A1C20] truncate">{scene.name}</span>
                  </div>
                  <span className="text-xs font-semibold text-[#5B86FF] shrink-0">Run</span>
                </button>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Row 4: Live MQTT Pin Widgets */}
      <section aria-label="Pinned telemetry" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#1A1C20]">Pins</h2>
          {customizeMode && (
            <button
              type="button"
              onClick={onOpenAddWidget}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1A1C20] text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          )}
        </div>

        {visibleWidgets.length === 0 ? (
          <div className="rk-card p-6 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#8C92A0]">
              No pinned telemetry widgets yet.
            </span>
            <button
              type="button"
              onClick={onOpenAddWidget}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1A1C20] text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" /> Pin Control
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {visibleWidgets.map((widget) => {
              const mcu = state.microcontrollers.find((m) => m.id === widget.mcuId);
              const pin = mcu?.pins.find((p) => p.pin === widget.virtualPin);
              const val = pin?.value;
              return (
                <div key={widget.id} className="rk-card p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(widget.accent)}`}>
                      {widget.type === 'toggle' ? <Cpu className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#1A1C20] truncate">{widget.title}</div>
                      <div className="text-sm font-bold text-[#1A1C20] tabular-nums truncate">
                        {typeof val === 'boolean'
                          ? val
                            ? 'ON'
                            : 'OFF'
                          : val !== undefined
                          ? `${val} ${widget.unit ?? pin?.unit ?? ''}`.trim()
                          : '--'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {widget.type === 'toggle' && mcu && pin && (
                      <ToggleSwitch
                        checked={Boolean(val)}
                        onChange={() => onUpdateVirtualPin(mcu.id, pin.pin, !val)}
                        ariaLabel={widget.title}
                        size="sm"
                      />
                    )}
                    {customizeMode && (
                      <button
                        type="button"
                        onClick={() => onRemoveWidget(widget.id)}
                        aria-label={`Remove ${widget.title}`}
                        className="w-7 h-7 rounded-full bg-[#FFEBE9] text-[#E5484D] flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
