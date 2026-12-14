import React, { useEffect, useMemo, useState } from 'react';
import { Bell, CheckCheck, Cpu, Power, Search, Sparkles, X } from 'lucide-react';
import { formatIsoTime } from '../../domain/standards';
import { AppState, NavTab } from '../../types/iot';

interface NotificationsDrawerProps {
  open: boolean;
  state: AppState;
  onClose: () => void;
  onMarkAllRead: () => void;
}

export const NotificationsDrawer: React.FC<NotificationsDrawerProps> = ({
  open,
  state,
  onClose,
  onMarkAllRead,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/25 backdrop-blur-xs flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Notifications"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bg-white h-dvh max-h-dvh p-4 sm:p-6 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-4 border-b border-[#F0F2F6] shrink-0">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#1A1C20]" />
            <h2 className="text-base font-semibold text-[#1A1C20]">Alerts</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onMarkAllRead}
              className="text-xs font-semibold text-[#5B86FF] inline-flex items-center gap-1"
            >
              <CheckCheck className="w-3.5 h-3.5" /> Read
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="w-8 h-8 rounded-full bg-[#F4F6FA] flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto py-4 space-y-2.5">
          {state.notifications.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#8C92A0]">No alerts.</div>
          ) : (
            state.notifications.map((n) => (
              <div
                key={n.id}
                className={`rounded-2xl p-3.5 ${
                  n.read ? 'bg-[#F8F9FC]' : 'bg-[#F1F5FF] border border-[#D8E4FF]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#1A1C20]">{n.title}</span>
                  <span className="text-[10px] font-mono text-[#8C92A0]">
                    {formatIsoTime(n.timestamp)}
                  </span>
                </div>
                <p className="text-xs text-[#5A606D] mt-1 break-words">{n.message}</p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

interface QuickSearchModalProps {
  open: boolean;
  state: AppState;
  onClose: () => void;
  onToggleDevice: (deviceId: string) => void;
  onRunScene: (sceneId: string) => void;
  onNavigate: (tab: NavTab) => void;
}

export const QuickSearchModal: React.FC<QuickSearchModalProps> = ({
  open,
  state,
  onClose,
  onToggleDevice,
  onRunScene,
  onNavigate,
}) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const devices = state.devices
      .filter(
        (d) =>
          !q ||
          d.name.toLowerCase().includes(q) ||
          d.protocol.toLowerCase().includes(q) ||
          (d.mqttTopic?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 5);
    const mcus = state.microcontrollers
      .filter((m) => !q || m.name.toLowerCase().includes(q))
      .slice(0, 3);
    const scenes = state.scenes.filter((s) => !q || s.name.toLowerCase().includes(q)).slice(0, 3);
    return { devices, mcus, scenes };
  }, [query, state]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 backdrop-blur-xs flex items-start justify-center pt-6 sm:pt-16 p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Quick search"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-[24px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(17,24,39,0.22)] w-full max-w-lg overflow-hidden max-h-[calc(100dvh-2rem)] sm:max-h-[82dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#F0F2F6] shrink-0">
          <Search className="w-4 h-4 text-[#8C92A0] shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search..."
            aria-label="Search RuangKit"
            className="flex-1 min-w-0 text-sm text-[#1A1C20] placeholder-[#9CA3B2] outline-none bg-transparent"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-[#F4F6FA] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 flex-auto min-h-0 overflow-y-auto overscroll-contain space-y-4">
          {results.devices.length === 0 && results.mcus.length === 0 && results.scenes.length === 0 && (
            <div className="py-10 text-center text-xs text-[#8C92A0]">
              No matching devices, nodes, or scenes.
            </div>
          )}

          {results.devices.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-[#8C92A0] px-2 mb-1">Devices</div>
              {results.devices.map((dev) => (
                <button
                  key={dev.id}
                  type="button"
                  onClick={() => onToggleDevice(dev.id)}
                  className="w-full px-3 py-2 rounded-xl hover:bg-[#F4F6FA] flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <Power className="w-4 h-4 text-[#5B86FF]" />
                    <span className="text-sm font-medium text-[#1A1C20]">{dev.name}</span>
                  </div>
                  <span className="text-xs font-semibold text-[#1A1C20]">
                    {dev.isOn ? 'Off' : 'On'}
                  </span>
                </button>
              ))}
            </div>
          )}

          {results.mcus.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-[#8C92A0] px-2 mb-1">Nodes</div>
              {results.mcus.map((mcu) => (
                <button
                  key={mcu.id}
                  type="button"
                  onClick={() => {
                    onNavigate('hardware');
                    onClose();
                  }}
                  className="w-full px-3 py-2 rounded-xl hover:bg-[#F4F6FA] flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <Cpu className="w-4 h-4 text-[#169C57]" />
                    <span className="text-sm font-medium text-[#1A1C20]">{mcu.name}</span>
                  </div>
                  <span className="text-xs font-mono text-[#8C92A0]">{mcu.pins.length} pins</span>
                </button>
              ))}
            </div>
          )}

          {results.scenes.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-[#8C92A0] px-2 mb-1">Scenes</div>
              {results.scenes.map((scene) => (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() => {
                    onRunScene(scene.id);
                    onClose();
                  }}
                  className="w-full px-3 py-2 rounded-xl hover:bg-[#F4F6FA] flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="w-4 h-4 text-[#F5B82E]" />
                    <span className="text-sm font-medium text-[#1A1C20]">{scene.name}</span>
                  </div>
                  <span className="text-xs font-semibold text-[#5B86FF]">Run</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
