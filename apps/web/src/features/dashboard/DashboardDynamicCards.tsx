import React, { useState } from 'react';
import {
  Cpu,
  Gauge,
  Pencil,
  Power,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  WIDGET_ACCENTS,
  type AppState,
  type DashboardWidget,
  type Device,
  type Scene,
  type VirtualPin,
  type WidgetAccent,
} from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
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
  onUpdateWidget?: (widgetId: string, patch: UpdateWidgetPatch) => void;
}

export const DashboardWidgetCard: React.FC<DashboardWidgetCardProps> = ({
  widget,
  state,
  interactive,
  onUpdateVirtualPin,
  onRemoveWidget,
  onUpdateWidget,
}) => {
  const [editingWidget, setEditingWidget] = useState(false);
  const [titleDraft, setTitleDraft] = useState(widget.title);
  const [accentDraft, setAccentDraft] = useState<WidgetAccent>(widget.accent);
  const [minDraft, setMinDraft] = useState(widget.min !== undefined ? String(widget.min) : '');
  const [maxDraft, setMaxDraft] = useState(widget.max !== undefined ? String(widget.max) : '');
  const [formError, setFormError] = useState<string | null>(null);

  const mcu = state.microcontrollers.find((item) => item.id === widget.mcuId);
  const pin: VirtualPin | undefined = mcu?.pins.find((item) => item.pin === widget.virtualPin);
  const val = pin?.value;
  const numericMin = widget.min ?? pin?.min ?? 0;
  const numericMaxCandidate = widget.max ?? pin?.max ?? 100;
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
  const showRangeFields = widget.type === 'slider' || widget.type === 'gauge';

  const openEditor = () => {
    setTitleDraft(widget.title);
    setAccentDraft(widget.accent);
    setMinDraft(widget.min !== undefined ? String(widget.min) : '');
    setMaxDraft(widget.max !== undefined ? String(widget.max) : '');
    setFormError(null);
    setEditingWidget(true);
  };

  const handleSaveWidget = (event: React.FormEvent) => {
    event.preventDefault();
    if (!onUpdateWidget) return;
    const trimmedTitle = titleDraft.trim();
    if (!trimmedTitle) {
      setFormError('Title is required.');
      return;
    }
    const patch: UpdateWidgetPatch = {
      title: trimmedTitle,
      accent: accentDraft,
    };
    if (showRangeFields && (minDraft.trim() !== '' || maxDraft.trim() !== '')) {
      const nextMin = minDraft.trim() !== '' ? Number(minDraft) : widget.min ?? pin?.min ?? 0;
      const nextMax = maxDraft.trim() !== '' ? Number(maxDraft) : widget.max ?? pin?.max ?? 100;
      if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax) || nextMax <= nextMin) {
        setFormError('Max must be greater than Min using finite numbers.');
        return;
      }
      patch.min = nextMin;
      patch.max = nextMax;
    }
    setFormError(null);
    onUpdateWidget(widget.id, patch);
    setEditingWidget(false);
  };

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
              <span className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                {widget.title}
              </span>
              {!mcu || !pin ? (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5] text-[9px] font-semibold">
                  Source unavailable
                </span>
              ) : !mcu.online ? (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-[#FFF6E8] dark:bg-[#261E12] text-[#8E5400] dark:text-[#FCD34D] text-[9px] font-semibold">
                  Offline
                </span>
              ) : incompatibleControl ? (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] text-[9px] font-semibold">
                  {pin.direction === 'input' ? 'Read-only' : 'Incompatible'}
                </span>
              ) : null}
            </div>
            <div className="text-sm font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums truncate">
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

        <div className="flex items-center gap-1.5 shrink-0">
          {!editingWidget && canToggle && mcu && pin && (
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
          {!editingWidget && canPush && mcu && pin && (
            <button
              type="button"
              onClick={() => {
                if (interactive && mcu.online) {
                  onUpdateVirtualPin(mcu.id, pin.pin, getButtonPinValue(widget, pin));
                }
              }}
              disabled={!interactive || !mcu.online}
              aria-label={`Activate ${widget.title}`}
              className="px-2.5 py-1 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-[11px] font-semibold disabled:opacity-50 disabled:cursor-default"
            >
              Activate
            </button>
          )}
          {interactive && onUpdateWidget && !editingWidget && (
            <button
              type="button"
              onClick={openEditor}
              aria-label={`Edit ${widget.title}`}
              title={`Edit ${widget.title}`}
              className="w-7 h-7 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white flex items-center justify-center"
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}
          {interactive && !editingWidget && (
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
              className="w-7 h-7 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5] flex items-center justify-center"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {editingWidget && interactive ? (
        <form
          onSubmit={handleSaveWidget}
          data-no-drag
          className="space-y-1.5 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] p-2.5 overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold text-[#556358] dark:text-[#98A69B]">
              Saves immediately to server
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            <input
              type="text"
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              aria-label="Widget title"
              placeholder="Widget title"
              className="min-w-0 rounded-lg bg-white dark:bg-[#161E1A] px-2 py-1 text-[11px] text-[#142217] dark:text-[#EEF4EF] border border-[#DDE3DE] dark:border-[#2C3831]"
            />
            <select
              value={accentDraft}
              onChange={(event) => setAccentDraft(event.target.value as WidgetAccent)}
              aria-label="Widget accent"
              className="min-w-0 rounded-lg bg-white dark:bg-[#161E1A] px-2 py-1 text-[11px] text-[#142217] dark:text-[#EEF4EF] border border-[#DDE3DE] dark:border-[#2C3831]"
            >
              {WIDGET_ACCENTS.map((accent) => (
                <option key={accent} value={accent}>
                  {accent}
                </option>
              ))}
            </select>
          </div>
          {showRangeFields && (
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="number"
                step="any"
                value={minDraft}
                onChange={(event) => setMinDraft(event.target.value)}
                aria-label="Widget min"
                placeholder="Min"
                className="min-w-0 rounded-lg bg-white dark:bg-[#161E1A] px-2 py-1 text-[11px] text-[#142217] dark:text-[#EEF4EF] border border-[#DDE3DE] dark:border-[#2C3831]"
              />
              <input
                type="number"
                step="any"
                value={maxDraft}
                onChange={(event) => setMaxDraft(event.target.value)}
                aria-label="Widget max"
                placeholder="Max"
                className="min-w-0 rounded-lg bg-white dark:bg-[#161E1A] px-2 py-1 text-[11px] text-[#142217] dark:text-[#EEF4EF] border border-[#DDE3DE] dark:border-[#2C3831]"
              />
            </div>
          )}
          {formError && (
            <p role="alert" className="text-[10px] font-medium text-[#C94127] dark:text-[#FCA5A5]">
              {formError}
            </p>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setEditingWidget(false)}
              className="px-2.5 py-1 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#98A69B] text-[10px] font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-2.5 py-1 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-[10px] font-semibold"
            >
              Save widget
            </button>
          </div>
        </form>
      ) : (
        <>
          {canSlide && mcu && pin && (
            <label className="flex items-center gap-2 text-[11px] text-[#6C796F] dark:text-[#98A69B]">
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
                className="min-w-0 flex-1 accent-[#559129] disabled:opacity-50"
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
              className="h-2.5 rounded-full bg-[#E3EAE4] dark:bg-[#2A362F] overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-[#559129] dark:bg-[#8CE63C]"
                style={{ width: `${((numericValue - numericMin) / (numericMax - numericMin)) * 100}%` }}
              />
            </div>
          )}
        </>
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
        <div className="text-[10px] font-medium uppercase tracking-wide text-[#6C796F] dark:text-[#98A69B]">
          Scene
        </div>
        <div className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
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
      className="px-3 py-1.5 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-xs font-semibold shrink-0 disabled:opacity-45 disabled:cursor-default"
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
  const isControllable =
    device.category === 'switches' ||
    device.category === 'lighting' ||
    Boolean(device.commandTopic) ||
    Boolean(device.tuyaDeviceId);

  return (
    <div className="rk-card h-full w-full p-4 flex flex-col justify-between gap-2.5 overflow-hidden">
      <div className="flex items-start justify-between gap-2">
        <div
          className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
            device.isOn
              ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
              : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#6C796F] dark:text-[#98A69B]'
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
          <span className="px-2 py-0.5 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] text-[10px] font-semibold">
            Live
          </span>
        )}
      </div>
      <div className="min-w-0">
        <div className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
          {device.name}
        </div>
        <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B] tabular-nums truncate mt-0.5">
          {getDeviceSummary(device)}
        </div>
      </div>
    </div>
  );
};
