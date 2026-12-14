import React, { useState } from 'react';
import {
  Bell,
  ChevronDown,
  Clock,
  LayoutGrid,
  Plus,
  Search,
  Server,
  SlidersHorizontal,
} from 'lucide-react';
import type { WsConnectionStatus } from '../infrastructure/wsClient';
import {
  CloudMqttBrokerState,
  CoreNode,
  HouseholdMember,
  NavTab,
  Room,
} from '../types/iot';
import { AvatarIllustration, RuangKitLogo } from './ui/Primitives';

interface TopBarProps {
  cores: CoreNode[];
  activeCoreId: string;
  onSelectCore: (coreId: string) => void;
  onOpenAddCore: () => void;
  rooms: Room[];
  selectedRoomId: string | 'all';
  onSelectRoom: (roomId: string | 'all') => void;
  onOpenProvision: () => void;
  onOpenSearch: () => void;
  onOpenRoomManager: () => void;
  customizeMode: boolean;
  onToggleCustomize: () => void;
  wsStatus: WsConnectionStatus;
  cloudMqttStatus?: CloudMqttBrokerState;
  onOpenMqttConnect: () => void;
  unreadNotifications: number;
  onOpenNotifications: () => void;
  onSelectTab: (tab: NavTab) => void;
  activeTab: NavTab;
  profileAvatar: HouseholdMember['avatarVariant'];
}

export const TopBar: React.FC<TopBarProps> = ({
  cores,
  activeCoreId,
  onSelectCore,
  onOpenAddCore,
  rooms,
  selectedRoomId,
  onSelectRoom,
  onOpenProvision,
  onOpenSearch,
  onOpenRoomManager,
  customizeMode,
  onToggleCustomize,
  wsStatus,
  cloudMqttStatus,
  onOpenMqttConnect,
  unreadNotifications,
  onOpenNotifications,
  onSelectTab,
  activeTab,
  profileAvatar,
}) => {
  const [coreMenuOpen, setCoreMenuOpen] = useState(false);
  const activeCore = cores.find((c) => c.id === activeCoreId) ?? cores[0];
  const coreLabel = activeCore?.name ?? 'No Core';

  const brokerConnected = cloudMqttStatus?.status === 'connected';
  const isLive = wsStatus === 'open' && brokerConnected;
  const needsSetup = !cloudMqttStatus || cloudMqttStatus.status === 'unconfigured';
  const liveLabel = isLive
    ? 'Live'
    : needsSetup
    ? 'Setup Cloud'
    : cloudMqttStatus?.status === 'connecting' || wsStatus === 'connecting'
    ? 'Sync'
    : 'Offline';

  const compactLiveLabel = isLive
    ? 'Live'
    : needsSetup
    ? 'Cloud'
    : cloudMqttStatus?.status === 'connecting' || wsStatus === 'connecting'
    ? 'Sync'
    : 'Off';

  return (
    <header className="pb-4 md:pb-5 space-y-2.5 md:space-y-0">
      <div className="flex items-center justify-between gap-2 md:gap-4">
        {/* Core Switcher Dropdown + Desktop Inline Room Filter */}
        <div className="flex items-center gap-2 md:gap-5 min-w-0 flex-1">
          <div className="relative min-w-0 max-w-full lg:shrink-0">
            <button
              type="button"
              onClick={() => setCoreMenuOpen((o) => !o)}
              aria-expanded={coreMenuOpen}
              aria-label={`Core ${coreLabel}`}
              className="max-w-full inline-flex items-center gap-1.5 sm:gap-2 bg-white hover:bg-[#FAFBFD] text-[#1A1C20] font-semibold text-xs sm:text-sm px-2.5 sm:px-4 py-1.5 sm:py-2.5 rounded-full shadow-[0_2px_10px_rgba(20,24,38,0.035)] transition-colors whitespace-nowrap"
            >
              <span className="md:hidden flex items-center shrink-0">
                <RuangKitLogo size={16} />
              </span>
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  !activeCore
                    ? 'bg-[#B4BAC6]'
                    : activeCore.status === 'connected'
                    ? 'bg-[#169C57]'
                    : 'bg-[#F98B2B]'
                }`}
              />
              <span className="min-w-0 max-w-[92px] sm:max-w-[160px] md:max-w-none truncate">{coreLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#7C828E] shrink-0" />
            </button>

            {coreMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setCoreMenuOpen(false)}
                  aria-hidden="true"
                />
                <div
                  role="menu"
                  className="absolute left-0 mt-2 w-60 max-w-[calc(100vw-1.5rem)] bg-white rounded-2xl shadow-[0_12px_32px_rgba(20,24,38,0.12)] border border-[#EEF0F5] p-1.5 z-40"
                >
                  {cores.length === 0 ? (
                    <div className="px-3 py-2 text-[11px] text-[#8C92A0]">
                      No Cores added yet.
                    </div>
                  ) : (
                    cores.map((core) => (
                      <button
                        key={core.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onSelectCore(core.id);
                          onSelectRoom('all');
                          setCoreMenuOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-center justify-between gap-2 ${
                          core.id === activeCoreId
                            ? 'bg-[#F3F5FA] text-[#1A1C20] font-semibold'
                            : 'text-[#5A606D] hover:bg-[#F7F8FB]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">{core.name}</div>
                          <div className="text-[10px] text-[#8C92A0] truncate font-mono">
                            {core.urlDisplay || (core.coreKey ? `mqtt:${core.coreKey}` : core.status)}
                          </div>
                        </div>
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            core.status === 'connected' ? 'bg-[#169C57]' : 'bg-[#F98B2B]'
                          }`}
                        />
                      </button>
                    ))
                  )}
                  <div className="my-1 border-t border-[#F0F2F7]" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setCoreMenuOpen(false);
                      onOpenAddCore();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-[#1A1C20] hover:bg-[#F3F5FA] flex items-center gap-2"
                  >
                    <Server className="w-3.5 h-3.5 text-[#5B86FF]" />
                    Add Core
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setCoreMenuOpen(false);
                      onOpenRoomManager();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-[#5B86FF] hover:bg-[#F3F6FF] flex items-center gap-2"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    Rooms &amp; Groups
                  </button>
                </div>
              </>
            )}
          </div>

          <nav
            aria-label="Room filter"
            className="hidden lg:flex items-center gap-1.5 min-w-0 overflow-x-auto no-scrollbar py-0.5"
          >
            <button
              type="button"
              onClick={() => onSelectRoom('all')}
              className={`px-3 py-1.5 rounded-full text-sm transition-colors whitespace-nowrap shrink-0 ${
                selectedRoomId === 'all'
                  ? 'text-[#1A1C20] font-semibold bg-white/80 shadow-[0_1px_4px_rgba(20,24,38,0.04)]'
                  : 'text-[#8C92A0] hover:text-[#1A1C20] font-medium'
              }`}
            >
              All
            </button>
            {rooms.map((room) => (
              <button
                key={room.id}
                type="button"
                onClick={() => onSelectRoom(room.id)}
                className={`px-3 py-1.5 rounded-full text-sm transition-colors whitespace-nowrap shrink-0 ${
                  selectedRoomId === room.id
                    ? 'text-[#1A1C20] font-semibold bg-white shadow-[0_1px_6px_rgba(20,24,38,0.05)]'
                    : 'text-[#8C92A0] hover:text-[#1A1C20] font-medium'
                }`}
              >
                {room.name}
              </button>
            ))}
            <button
              type="button"
              onClick={onOpenRoomManager}
              aria-label="Manage rooms"
              title="Rooms"
              className="w-8 h-8 rounded-full flex items-center justify-center text-[#8C92A0] hover:text-[#1A1C20] hover:bg-white transition-colors shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </nav>
        </div>

        {/* Mobile Right Action Buttons */}
        <div className="flex md:hidden items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenMqttConnect}
            aria-label="MQTT status"
            className={`px-2 sm:px-2.5 h-8 sm:h-9 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 sm:gap-1.5 shadow-[0_2px_10px_rgba(20,24,38,0.04)] whitespace-nowrap ${
              isLive ? 'bg-white text-[#169C57]' : 'bg-[#FFF3E6] text-[#D97706]'
            }`}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${isLive ? 'bg-[#169C57]' : 'bg-[#F98B2B]'}`} />
            <span className="sm:hidden">{compactLiveLabel}</span>
            <span className="hidden sm:inline">{liveLabel}</span>
          </button>
          <button
            type="button"
            onClick={onOpenProvision}
            aria-label="Add device"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-white text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.04)] flex items-center justify-center"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onOpenSearch}
            aria-label="Search"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-white text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.04)] flex items-center justify-center"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('activity')}
            aria-label="Activity"
            className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full shadow-[0_2px_10px_rgba(20,24,38,0.04)] flex items-center justify-center ${
              activeTab === 'activity' ? 'bg-[#1A1C20] text-white' : 'bg-white text-[#1A1C20]'
            }`}
          >
            <Clock className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('profile')}
            aria-label="Profile"
            className={`rounded-full p-0.5 ${activeTab === 'profile' ? 'ring-2 ring-[#1A1C20]' : ''}`}
          >
            <AvatarIllustration variant={profileAvatar} size={28} />
          </button>
        </div>

        {/* Desktop Right Action Buttons */}
        <div className="hidden md:flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenMqttConnect}
            aria-label="Cloud Broker connection"
            title={cloudMqttStatus?.brokerUrl || 'Cloud MQTT Broker'}
            className={`h-10 px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-2 shadow-[0_2px_10px_rgba(20,24,38,0.04)] transition-colors ${
              isLive ? 'bg-white text-[#169C57]' : 'bg-[#FFF3E6] text-[#D97706]'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${isLive ? 'bg-[#169C57]' : 'bg-[#F98B2B]'}`} />
            {liveLabel}
          </button>

          <button
            type="button"
            onClick={onOpenProvision}
            aria-label="Add device"
            title="Add"
            className="w-10 h-10 rounded-full bg-white text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.04)] hover:shadow-[0_4px_14px_rgba(20,24,38,0.08)] flex items-center justify-center transition-all"
          >
            <Plus className="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            onClick={onOpenSearch}
            aria-label="Search"
            title="Search"
            className="w-10 h-10 rounded-full bg-white text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.04)] hover:shadow-[0_4px_14px_rgba(20,24,38,0.08)] flex items-center justify-center transition-all"
          >
            <Search className="w-[17px] h-[17px]" />
          </button>

          <button
            type="button"
            onClick={onToggleCustomize}
            aria-label="Edit widgets"
            aria-pressed={customizeMode}
            title="Widgets"
            className={`w-10 h-10 rounded-full shadow-[0_2px_10px_rgba(20,24,38,0.04)] flex items-center justify-center transition-all ${
              customizeMode
                ? 'bg-[#1A1C20] text-white'
                : 'bg-white text-[#1A1C20] hover:shadow-[0_4px_14px_rgba(20,24,38,0.08)]'
            }`}
          >
            <LayoutGrid className="w-[17px] h-[17px]" />
          </button>

          <button
            type="button"
            onClick={onOpenNotifications}
            aria-label="Notifications"
            title="Alerts"
            className="relative w-10 h-10 rounded-full bg-white text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.04)] hover:shadow-[0_4px_14px_rgba(20,24,38,0.08)] flex items-center justify-center transition-all"
          >
            <Bell className="w-[17px] h-[17px]" />
            {unreadNotifications > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#F98B2B] text-white text-[9px] font-bold flex items-center justify-center leading-none tabular-nums">
                {unreadNotifications}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Compact Room Tabs (< lg) */}
      <nav
        aria-label="Compact room filter"
        className="lg:hidden flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 md:pt-2.5"
      >
        <button
          type="button"
          onClick={() => onSelectRoom('all')}
          className={`px-3 py-1.5 rounded-full text-xs transition-colors whitespace-nowrap shrink-0 ${
            selectedRoomId === 'all'
              ? 'text-[#1A1C20] font-semibold bg-white shadow-[0_1px_4px_rgba(20,24,38,0.05)]'
              : 'text-[#8C92A0] font-medium'
          }`}
        >
          All
        </button>
        {rooms.map((room) => (
          <button
            key={room.id}
            type="button"
            onClick={() => onSelectRoom(room.id)}
            className={`px-3 py-1.5 rounded-full text-xs transition-colors whitespace-nowrap shrink-0 ${
              selectedRoomId === room.id
                ? 'text-[#1A1C20] font-semibold bg-white shadow-[0_1px_6px_rgba(20,24,38,0.05)]'
                : 'text-[#8C92A0] font-medium'
            }`}
          >
            {room.name}
          </button>
        ))}
        <button
          type="button"
          onClick={onToggleCustomize}
          aria-label="Edit widgets"
          className={`md:hidden px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
            customizeMode ? 'bg-[#1A1C20] text-white' : 'bg-white/80 text-[#5A606D]'
          }`}
        >
          <LayoutGrid className="w-3 h-3" />
          Edit
        </button>
        <button
          type="button"
          onClick={onOpenRoomManager}
          aria-label="Manage rooms"
          className="w-8 h-8 rounded-full bg-white/80 flex items-center justify-center text-[#8C92A0] hover:text-[#1A1C20] shrink-0"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
      </nav>
    </header>
  );
};
