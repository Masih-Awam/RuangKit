import React from 'react';
import {
  Cpu,
  Gauge,
  Pencil,
  Power,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AppState,
  DashboardWidget,
  Device,
  Scene,
  VirtualPin,
} from '@ruangkit/contracts';
import { deviceSupportsPower } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { resolveDeviceMetricValue } from '../../shared/utils/deviceMetricHelpers.ts';
import { getDeviceConnectivity } from '../../shared/utils/deviceConnectivity.ts';
import {
  getAccentStyle,
  getButtonPinValue,
  getDeviceIcon,
  getDeviceSummary,
  getSceneIcon,
} from './helpers.ts';

export type UpdateWidgetPatch = Partial<
  Omit<DashboardWidget, 'id' | 'mcuId' | 'virtualPin' | 'type'>
>;

interface DashboardWidgetCardProps {
  widget: DashboardWidget;
  state: AppState;
  interactive: boolean;
  onUpdateVirtualPin: (mcuId: string, pin: string, value: string | number | boolean) => void;
  onRemoveWidget: (widgetId: string) => void;
  onEditWidget?: (widgetId: string) => void;
}

export const DashboardWidgetCard: React.FC<DashboardWidgetCardProps> = ({
  widget,
  state,
  interactive,
  onUpdateVirtualPin,
  onRemoveWidget,
  onEditWidget,
}) => {
  const isDeviceMetric =
    widget.mcuId.startsWith('device:') && widget.virtualPin.startsWith('metric:');
  const deviceSource = isDeviceMetric
    ? state.devices.find((item) => item.id === widget.mcuId.slice('device:'.length))
    : undefined;
  const deviceMetric = isDeviceMetric
    ? resolveDeviceMetricValue(deviceSource, widget.virtualPin.slice('metric:'.length), widget.type)
    : undefined;
  const deviceConnectivity = isDeviceMetric && deviceSource ? getDeviceConnectivity(deviceSource) : undefined;

  const mcu = isDeviceMetric
    ? undefined
    : state.microcontrollers.find((item) => item.id === widget.mcuId);
  const pin: VirtualPin | undefined = mcu?.pins.find((item) => item.pin === widget.virtualPin);
  const val = isDeviceMetric ? deviceMetric?.value : pin?.value;
  const sourceAvailable = isDeviceMetric ? Boolean(deviceSource && deviceMetric?.available) : Boolean(mcu && pin);
  const sourceOnline = isDeviceMetric ? Boolean(deviceSource?.online && !deviceConnectivity?.isCached) : Boolean(mcu?.online);
  const resolvedUnit = isDeviceMetric
    ? widget.unit ?? deviceMetric?.unit ?? ''
    : widget.unit ?? pin?.unit ?? '';
  const numericMin = widget.min ?? (isDeviceMetric ? deviceMetric?.min : pin?.min) ?? 0;
  const numericMaxCandidate =
    widget.max ?? (isDeviceMetric ? deviceMetric?.max : pin?.max) ?? 100;
  const numericMax = numericMaxCandidate > numericMin ? numericMaxCandidate : numericMin + 1;
  const parsedValue =
    typeof val === 'number'
      ? val
      : typeof val === 'string' && val.trim() !== ''
        ? Number(val)
        : Number.NaN;
  const numericValue = Number.isFinite(parsedValue)
    ? Math.max(numericMin, Math.min(numericMax, parsedValue))
    : numericMin;

  const WidgetIcon =
    widget.type === 'toggle'
      ? Cpu
      : widget.type === 'slider'
        ? SlidersHorizontal
        : widget.type === 'gauge'
          ? Gauge
          : widget.type === 'button'
            ? Power
            : Sparkles;

  const isWritable = Boolean(
    pin && (pin.direction === 'output' || pin.direction === 'bidirectional')
  );
  const canToggle = Boolean(
    mcu && pin && widget.type === 'toggle' && isWritable && pin.dataType === 'boolean'
  );
  const canSlide = Boolean(
    mcu &&
      pin &&
      widget.type === 'slider' &&
      isWritable &&
      (pin.dataType === 'integer' || pin.dataType === 'float')
  );
  const canPush = Boolean(mcu && pin && widget.type === 'button' && isWritable);
  const incompatibleControl = Boolean(
    mcu &&
      pin &&
      (widget.type === 'toggle' || widget.type === 'slider' || widget.type === 'button') &&
      !(canToggle || canSlide || canPush)
  );
  const sourceIncompatible = isDeviceMetric ? Boolean(deviceMetric?.incompatible) : incompatibleControl;
  return (
    <div className="rk-card h-full w-full p-4 flex flex-col justify-between gap-2.5 overflow-hidden">
      <div className="flex items-center justify-between gap-2.5 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(
              widget.accent
            )}`}
          >
            <WidgetIcon className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold text-ink truncate">
                {widget.title}
              </span>
              {!sourceAvailable ? (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-error-bg text-error text-[9px] font-semibold">
                  Source unavailable
                </span>
              ) : sourceIncompatible ? (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-secondary text-ink-muted text-[9px] font-semibold">
                  {pin?.direction === 'input' ? 'Read-only' : 'Incompatible'}
                </span>
              ) : isDeviceMetric && deviceConnectivity?.isCached ? (
                <span className={`shrink-0 px-1.5 py-0.5 rounded-full text-[9px] font-semibold ${deviceConnectivity.badgeClass}`}>
                  {deviceConnectivity.label}
                </span>
              ) : !sourceOnline ? (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-warning-bg text-warning text-[9px] font-semibold">
                  Offline
                </span>
              ) : null}
            </div>
            <div className="text-sm font-bold text-ink tabular-nums truncate">
              {typeof val === 'boolean'
                ? val
                  ? 'ON'
                  : 'OFF'
                : val !== undefined
                  ? `${val} ${resolvedUnit}`.trim()
                  : '--'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canToggle && mcu && pin && (
            <ToggleSwitch
              checked={Boolean(val)}
              disabled={!interactive || !mcu.online}
              onChange={() => {
                if (interactive && mcu.online) onUpdateVirtualPin(mcu.id, pin.pin, !val);
              }}
              ariaLabel={widget.title}
              size="sm"
            />
          )}
          {canPush && mcu && pin && (
            <button
              type="button"
              onClick={() => {
                if (interactive && mcu.online) {
                  onUpdateVirtualPin(mcu.id, pin.pin, getButtonPinValue(widget, pin));
                }
              }}
              disabled={!interactive || !mcu.online}
              aria-label={`Activate ${widget.title}`}
              className="px-2.5 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold disabled:opacity-50 disabled:cursor-default"
            >
              Activate
            </button>
          )}
          {interactive && onEditWidget && (
            <button
              type="button"
              onClick={() => onEditWidget(widget.id)}
              aria-label={`Edit ${widget.title}`}
              title={`Edit ${widget.title}`}
              className="w-7 h-7 rounded-full bg-secondary text-ink-muted hover:text-ink flex items-center justify-center"
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}
          {interactive && (
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    `Permanently remove widget ${widget.title}? The underlying hub/device will not be deleted.`
                  )
                ) {
                  onRemoveWidget(widget.id);
                }
              }}
              aria-label={`Remove ${widget.title}`}
              title={`Delete ${widget.title}`}
              className="w-7 h-7 rounded-full bg-error-bg text-error flex items-center justify-center"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {canSlide && mcu && pin && (
        <label className="flex items-center gap-2 text-[11px] text-ink-muted">
          <span className="tabular-nums">{numericMin}</span>
          <input
            type="range"
            min={numericMin}
            max={numericMax}
            step={pin.dataType === 'integer' ? 1 : 'any'}
            value={numericValue}
            disabled={!interactive || !mcu.online}
            aria-label={`${widget.title} level`}
            onChange={(event) => {
              if (interactive && mcu.online) {
                onUpdateVirtualPin(mcu.id, pin.pin, Number(event.target.value));
              }
            }}
            className="min-w-0 flex-1 accent-accent disabled:opacity-50"
          />
          <span className="tabular-nums">
            {numericMax} {widget.unit ?? pin?.unit ?? ''}
          </span>
        </label>
      )}
      {widget.type === 'gauge' && pin && (
        <div
          role="meter"
          aria-label={widget.title}
          aria-valuemin={numericMin}
          aria-valuemax={numericMax}
          aria-valuenow={numericValue}
          className="h-2.5 rounded-full bg-bar-muted overflow-hidden"
        >
          <div
            className="h-full rounded-full bg-accent"
            style={{ width: `${((numericValue - numericMin) / (numericMax - numericMin)) * 100}%` }}
          />
        </div>
      )}
    </div>
  );
};

interface DashboardSceneCardProps {
  scene: Scene;
  interactive: boolean;
  onRunScene: (sceneId: string) => void;
}

export const DashboardSceneCard: React.FC<DashboardSceneCardProps> = ({
  scene,
  interactive,
  onRunScene,
}) => (
  <div className="rk-card h-full w-full p-4 flex items-center justify-between gap-3 overflow-hidden">
    <div className="flex items-center gap-2.5 min-w-0">
      <span
        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(
          scene.accent
        )}`}
      >
        <span data-scene-icon={scene.icon}>
          {React.createElement(getSceneIcon(scene.icon), { className: 'w-4 h-4' })}
        </span>
      </span>
      <div className="min-w-0">
        <div className="text-[10px] font-medium uppercase tracking-wide text-ink-muted">
          Scene
        </div>
        <div className="text-xs font-semibold text-ink truncate">
          {scene.name}
        </div>
      </div>
    </div>
    <button
      type="button"
      disabled={!interactive}
      onClick={() => {
        if (interactive) onRunScene(scene.id);
      }}
      aria-label={`Run ${scene.name}`}
      className="px-3 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shrink-0 disabled:opacity-45 disabled:cursor-default"
    >
      Run
    </button>
  </div>
);

interface DashboardDeviceCardProps {
  device: Device;
  interactive: boolean;
  onToggleDevice: (deviceId: string, source?: string) => void;
}

export const DashboardDeviceCard: React.FC<DashboardDeviceCardProps> = ({
  device,
  interactive,
  onToggleDevice,
}) => {
  const Icon = getDeviceIcon(device);
  const isControllable = deviceSupportsPower(device);

  return (
    <div className="rk-card h-full w-full p-4 flex flex-col justify-between gap-2.5 overflow-hidden">
      <div className="flex items-start justify-between gap-2">
        <div
          className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
            device.isOn
              ? 'bg-success-bg text-success'
              : 'bg-secondary text-ink-muted'
          }`}
        >
          <Icon className="w-4 h-4" />
        </div>
        {isControllable ? (
          <ToggleSwitch
            checked={device.isOn}
            disabled={!interactive}
            onChange={() => {
              if (interactive) onToggleDevice(device.id, 'Dashboard');
            }}
            ariaLabel={`Toggle ${device.name}`}
            size="sm"
          />
        ) : (
          <span className="px-2 py-0.5 rounded-full bg-success-bg text-success text-[10px] font-semibold">
            Live
          </span>
        )}
      </div>
      <div className="min-w-0">
        <div className="text-xs font-semibold text-ink truncate">
          {device.name}
        </div>
        <div className="text-[11px] text-ink-muted tabular-nums truncate mt-0.5">
          {getDeviceSummary(device)}
        </div>
      </div>
    </div>
  );
};
