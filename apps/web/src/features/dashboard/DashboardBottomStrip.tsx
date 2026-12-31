import React from 'react';
import {
  Cpu,
  Gauge,
  Power,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { AppState, DashboardWidget, VirtualPin } from '@ruangkit/contracts';
import type { NavTab } from '../../shared/navigation.ts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { getAccentStyle, getButtonPinValue, getSceneIcon } from './helpers.ts';

interface DashboardBottomStripProps {
  state: AppState;
  visibleWidgets: DashboardWidget[];
  editMode: boolean;
  onNavigate: (tab: NavTab) => void;
  onRunScene: (sceneId: string) => void;
  onOpenAddWidget: () => void;
  onRemoveWidget: (widgetId: string) => void;
  onUpdateVirtualPin: (mcuId: string, pin: string, value: string | number | boolean) => void;
}

export const DashboardBottomStrip: React.FC<DashboardBottomStripProps> = ({
  state,
  visibleWidgets,
  editMode,
  onNavigate,
  onRunScene,
  onOpenAddWidget,
  onRemoveWidget,
  onUpdateVirtualPin,
}) => (
  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
    {/* Quick Scenes */}
    <section className="lg:col-span-4 rk-card p-5 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">Scenes</h2>
        <button
          type="button"
          onClick={() => onNavigate('automations')}
          disabled={editMode}
          className="text-xs font-medium text-[#6C796F] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white disabled:opacity-40 disabled:cursor-default"
        >
          Manage
        </button>
      </div>
      {state.scenes.length === 0 ? (
        <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-5 text-center">
          <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">No scenes created yet.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {state.scenes.slice(0, 4).map((scene) => (
            <button
              key={scene.id}
              type="button"
              onClick={() => {
                if (!editMode) onRunScene(scene.id);
              }}
              disabled={editMode}
              className="w-full rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] hover:bg-[#E6EFE7] dark:hover:bg-[#26322B] px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors disabled:opacity-55 disabled:cursor-default"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(
                    scene.accent
                  )}`}
                >
                  <span data-scene-icon={scene.icon}>
                    {React.createElement(getSceneIcon(scene.icon), { className: 'w-4 h-4' })}
                  </span>
                </span>
                <span className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                  {scene.name}
                </span>
              </div>
              <span className="text-xs font-semibold text-[#559129] dark:text-[#8CE63C] shrink-0">
                Run
              </span>
            </button>
          ))}
        </div>
      )}
    </section>

    {/* Pinned Virtual Pins */}
    <section className="lg:col-span-8 rk-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
          Pinned Telemetry
        </h2>
        <button
          type="button"
          onClick={() => {
            if (!editMode) onOpenAddWidget();
          }}
          disabled={editMode}
          title={editMode ? 'Exit Edit Dashboard to add or remove pinned widgets.' : undefined}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold disabled:opacity-40 disabled:cursor-default"
        >
          <Plus className="w-3.5 h-3.5" /> Pin Control
        </button>
      </div>
      {editMode && (
        <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
          Pinned widgets save immediately to the server. Exit Edit Dashboard to add or remove them.
        </p>
      )}
      {visibleWidgets.length === 0 ? (
        <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-6 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
          No pinned telemetry widgets yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {visibleWidgets.map((widget) => {
            const mcu = state.microcontrollers.find((item) => item.id === widget.mcuId);
            const pin: VirtualPin | undefined = mcu?.pins.find((item) => item.pin === widget.virtualPin);
            const val = pin?.value;
            const numericMin = widget.min ?? pin?.min ?? 0;
            const numericMaxCandidate = widget.max ?? pin?.max ?? 100;
            const numericMax = numericMaxCandidate > numericMin ? numericMaxCandidate : numericMin + 1;
            const parsedValue = typeof val === 'number'
              ? val
              : typeof val === 'string' && val.trim() !== ''
                ? Number(val)
                : Number.NaN;
            const numericValue = Number.isFinite(parsedValue)
              ? Math.max(numericMin, Math.min(numericMax, parsedValue))
              : numericMin;
            const WidgetIcon = widget.type === 'toggle'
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
            const canToggle = Boolean(mcu && pin && widget.type === 'toggle' && isWritable && pin.dataType === 'boolean');
            const canSlide = Boolean(
              mcu && pin && widget.type === 'slider' && isWritable && (pin.dataType === 'integer' || pin.dataType === 'float')
            );
            const canPush = Boolean(mcu && pin && widget.type === 'button' && isWritable);
            const incompatibleControl = Boolean(
              mcu && pin && (widget.type === 'toggle' || widget.type === 'slider' || widget.type === 'button') && !(canToggle || canSlide || canPush)
            );
            return (
              <div key={widget.id} className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${getAccentStyle(widget.accent)}`}>
                      <WidgetIcon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <div className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">{widget.title}</div>
                        {(!mcu || !pin) ? (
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
                          ? val ? 'ON' : 'OFF'
                          : val !== undefined ? `${val} ${widget.unit ?? pin?.unit ?? ''}`.trim() : '--'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {canToggle && mcu && pin && (
                      <ToggleSwitch checked={Boolean(val)} disabled={editMode || !mcu.online} onChange={() => { if (!editMode && mcu.online) onUpdateVirtualPin(mcu.id, pin.pin, !val); }} ariaLabel={widget.title} size="sm" />
                    )}
                    {canPush && mcu && pin && (
                      <button
                        type="button"
                        onClick={() => {
                          if (!editMode && mcu.online) onUpdateVirtualPin(mcu.id, pin.pin, getButtonPinValue(widget, pin));
                        }}
                        disabled={editMode || !mcu.online}
                        aria-label={`Activate ${widget.title}`}
                        className="px-3 py-1.5 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-[11px] font-semibold disabled:opacity-50 disabled:cursor-default"
                      >
                        Activate
                      </button>
                    )}
                    {!editMode && (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm(`Permanently remove widget ${widget.title}? The underlying hub/device will not be deleted.`)) {
                            onRemoveWidget(widget.id);
                          }
                        }}
                        aria-label={`Remove ${widget.title}`}
                        className="w-7 h-7 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5] flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {canSlide && mcu && pin && (
                  <label className="flex items-center gap-2 text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                    <span className="tabular-nums">{numericMin}</span>
                    <input
                      type="range"
                      min={numericMin}
                      max={numericMax}
                      step={pin.dataType === 'integer' ? 1 : 'any'}
                      value={numericValue}
                      disabled={editMode || !mcu.online}
                      aria-label={`${widget.title} level`}
                      onChange={(event) => {
                        if (!editMode && mcu.online) onUpdateVirtualPin(mcu.id, pin.pin, Number(event.target.value));
                      }}
                      className="min-w-0 flex-1 accent-[#559129] disabled:opacity-50"
                    />
                    <span className="tabular-nums">{numericMax} {widget.unit ?? pin?.unit ?? ''}</span>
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
                    <div className="h-full rounded-full bg-[#559129] dark:bg-[#8CE63C]" style={{ width: `${((numericValue - numericMin) / (numericMax - numericMin)) * 100}%` }} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  </div>
);
