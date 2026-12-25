import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { AppState, DashboardWidget, WidgetAccent, WidgetType } from '../../types/iot';

interface WidgetBuilderModalProps {
  open: boolean;
  state: AppState;
  onClose: () => void;
  onAddWidget: (widget: Omit<DashboardWidget, 'id'>) => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const WidgetBuilderModal: React.FC<WidgetBuilderModalProps> = ({
  open,
  state,
  onClose,
  onAddWidget,
  onNotifyError,
}) => {
  const defaultMcu = state.microcontrollers[0];
  const [title, setTitle] = useState('');
  const [mcuId, setMcuId] = useState(defaultMcu?.id ?? '');
  const [virtualPin, setVirtualPin] = useState(defaultMcu?.pins[0]?.pin ?? '');
  const [type, setType] = useState<WidgetType>('gauge');
  const [accent, setAccent] = useState<WidgetAccent>('emerald');
  const [roomId, setRoomId] = useState<string | 'all'>('all');
  const [error, setError] = useState('');
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const currentMcu = state.microcontrollers.find((m) => m.id === mcuId) ?? state.microcontrollers[0];
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const firstMcu = state.microcontrollers[0];
      setTitle('');
      setMcuId(firstMcu?.id ?? '');
      setVirtualPin(firstMcu?.pins[0]?.pin ?? '');
      setType('gauge');
      setAccent('emerald');
      setRoomId('all');
      setError('');
    } else {
      const currentMcu = state.microcontrollers.find((m) => m.id === mcuId) ?? state.microcontrollers[0];
      setMcuId(currentMcu?.id ?? '');
      if (currentMcu && !currentMcu.pins.some((p) => p.pin === virtualPin)) {
        setVirtualPin(currentMcu.pins[0]?.pin ?? '');
      } else if (!currentMcu) {
        setVirtualPin('');
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, state.microcontrollers, mcuId, virtualPin]);

  if (!open) return null;

  const selectedMcu = state.microcontrollers.find((m) => m.id === mcuId) ?? defaultMcu;
  const selectedPinObj = selectedMcu?.pins.find((p) => p.pin === virtualPin);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      const msg = 'Enter a widget title.';
      setError(msg);
      onNotifyError('Invalid widget', msg);
      return;
    }
    if (!selectedMcu) {
      const msg = 'No active node available.';
      setError(msg);
      onNotifyError('Invalid widget', msg);
      return;
    }
    if (!virtualPin.trim() || !selectedMcu.pins.some((pin) => pin.pin === virtualPin)) {
      const msg = 'Select a valid virtual pin.';
      setError(msg);
      onNotifyError('Invalid widget', msg);
      return;
    }

    onAddWidget({
      title: title.trim(),
      type,
      mcuId: selectedMcu.id,
      virtualPin,
      roomId,
      accent,
      unit: selectedPinObj?.unit,
      min: selectedPinObj?.min,
      max: selectedPinObj?.max,
    });

    setTitle('');
    setError('');
    onClose();
  };

  const selectCls =
    'w-full px-3 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="widget-builder-title"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="bg-white dark:bg-[#161E1A] rounded-[24px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(16,28,18,0.28)] w-full max-w-md max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain border border-[#E3EAE4] dark:border-[#2A362F]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-[#E3EAE4] dark:border-[#2A362F]">
          <div className="min-w-0">
            <h2 id="widget-builder-title" className="text-base sm:text-lg font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
              Add Quick Control
            </h2>
            <p className="text-xs text-[#6C796F] dark:text-[#98A69B] mt-0.5 truncate">
              Pin a live control or sensor to your Home screen
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close widget builder"
            className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-4">
          <div>
            <label htmlFor="wgt-title" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
              Control Name
            </label>
            <input
              id="wgt-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Living Room Air Quality"
              className="w-full px-4 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-sm text-[#142217] dark:text-[#EEF4EF]"
            />
          </div>

          {state.microcontrollers.length === 0 ? (
            <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3.5 text-xs text-[#6C796F] dark:text-[#98A69B]">
              No live telemetry nodes yet. Sync a Core or stream MQTT telemetry first.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="wgt-mcu" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                  Smart Hub
                </label>
                <select
                  id="wgt-mcu"
                  value={mcuId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setMcuId(nextId);
                    const nextMcu = state.microcontrollers.find((m) => m.id === nextId);
                    setVirtualPin(nextMcu?.pins[0]?.pin ?? '');
                  }}
                  className={selectCls}
                >
                  {state.microcontrollers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="wgt-pin" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                  Control / Sensor
                </label>
                <select
                  id="wgt-pin"
                  value={virtualPin}
                  onChange={(e) => setVirtualPin(e.target.value)}
                  className={`${selectCls} font-mono`}
                >
                  {selectedMcu!.pins.map((p) => (
                    <option key={p.pin} value={p.pin}>
                      {p.pin} — {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="wgt-type" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                Widget Control Type
              </label>
              <select
                id="wgt-type"
                value={type}
                onChange={(e) => setType(e.target.value as WidgetType)}
                className={selectCls}
              >
                <option value="toggle">Toggle Switch</option>
                <option value="slider">Range Slider</option>
                <option value="gauge">Progress Gauge</option>
                <option value="value">Value Readout</option>
                <option value="button">Push Trigger</option>
              </select>
            </div>

            <div>
              <label htmlFor="wgt-room" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
                Room Visibility
              </label>
              <select
                id="wgt-room"
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
                className={selectCls}
              >
                <option value="all">All Rooms</option>
                {state.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <span className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-2">
              Accent Color
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              {(
                [
                  { id: 'emerald', dot: 'bg-[#559129]' },
                  { id: 'blue', dot: 'bg-[#3E764D]' },
                  { id: 'amber', dot: 'bg-[#EAB308]' },
                  { id: 'purple', dot: 'bg-[#7C5CDB]' },
                  { id: 'coral', dot: 'bg-[#D9482B]' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setAccent(c.id)}
                  aria-label={`Select ${c.id} accent`}
                  className={`w-8 h-8 rounded-full ${c.dot} transition-transform ${
                    accent === c.id
                      ? 'ring-2 ring-offset-2 ring-[#559129] dark:ring-[#A3E635] scale-110'
                      : 'opacity-75 hover:opacity-100'
                  }`}
                />
              ))}
            </div>
          </div>

          {error && <p className="text-xs text-[#D9482B]">{error}</p>}
        </div>

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-[#E3EAE4] dark:border-[#2A362F] bg-white dark:bg-[#161E1A] flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-full text-xs font-semibold text-[#6C796F] dark:text-[#98A69B] hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!selectedMcu || !virtualPin}
            className="px-5 py-2.5 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs font-semibold disabled:opacity-40"
          >
            Add to Dashboard
          </button>
        </div>
      </form>
    </div>
  );
};
