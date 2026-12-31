import React, { useState } from 'react';
import {
  Bell,
  Check,
  ChevronDown,
  Cloud,
  Download,
  MapPin,
  Moon,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import type { WsConnectionStatus } from '../shared/infrastructure/wsClient.ts';
import {
  CloudMqttBrokerState,
  CoreNode,
  HouseholdMember,
  Room,
} from '@ruangkit/contracts';
import type { NavTab } from '../shared/navigation.ts';
import { AvatarIllustration, RuangKitLogo } from '../shared/ui/Primitives.tsx';

interface TopBarProps {
  cores: CoreNode[];
  activeCoreId: string;
  onSelectCore: (coreId: string) => void;
  onOpenAddCore: () => void;
  onOpenCoreSettings?: (coreId?: string) => void;
  rooms?: Room[];
  selectedRoomId?: string | 'all';
  onSelectRoom: (roomId: string | 'all') => void;
  onOpenProvision: () => void;
  onOpenSearch: () => void;
  onOpenRoomManager: () => void;
  wsStatus: WsConnectionStatus;
  cloudMqttStatus?: CloudMqttBrokerState;
  onOpenMqttConnect: () => void;
  unreadNotifications: number;
  onOpenNotifications: () => void;
  onSelectTab: (tab: NavTab) => void;
  activeTab: NavTab;
  dashboardEditing?: boolean;
  dashboardDirty?: boolean;
  onOpenAddCard?: () => void;
  onStartDashboardEdit?: () => void;
  onDoneDashboardEdit?: () => void;
  onCancelDashboardEdit?: () => void;
  onResetDashboard?: () => void;
  profileAvatar: HouseholdMember['avatarVariant'];
  theme: 'light' | 'dark';
  onChangeTheme: (theme: 'light' | 'dark') => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  cores,
  activeCoreId,
  onSelectCore,
  onOpenAddCore,
  onOpenCoreSettings,
  rooms = [],
  selectedRoomId = 'all',
  onSelectRoom,
  onOpenProvision,
  onOpenSearch,
  onOpenRoomManager,
  wsStatus,
  cloudMqttStatus,
  onOpenMqttConnect,
  unreadNotifications,
  onOpenNotifications,
  onSelectTab,
  activeTab,
  dashboardEditing = false,
  dashboardDirty = false,
  onOpenAddCard,
  onStartDashboardEdit,
  onDoneDashboardEdit,
  onCancelDashboardEdit,
  onResetDashboard,
  profileAvatar,
  theme,
  onChangeTheme,
}) => {
  const [coreMenuOpen, setCoreMenuOpen] = useState(false);
  const [roomMenuOpen, setRoomMenuOpen] = useState(false);
  const activeCore = cores.find((c) => c.id === activeCoreId) ?? cores[0];
  const coreLabel = activeCore?.name ?? 'No Core';
  const roomLabel =
    selectedRoomId === 'all'
      ? 'All Rooms'
      : rooms.find((room) => room.id === selectedRoomId)?.name ?? 'All Rooms';

  const brokerConnected = cloudMqttStatus?.status === 'connected';
  const isLive = wsStatus === 'open' && brokerConnected;

  return (
    <header className="pb-4 md:pb-5 flex flex-wrap items-center justify-between gap-1.5 sm:gap-4">
      {/* Left: Brand Lockup */}
      <button
        type="button"
        onClick={() => onSelectTab('dashboard')}
        aria-label="RuangKit home"
        className="inline-flex items-center gap-2 shrink-0 rounded-2xl py-1 pr-0.5 sm:pr-2 hover:opacity-90 transition-opacity"
      >
        <RuangKitLogo size={32} />
        <span className="hidden sm:inline text-[17px] sm:text-lg font-bold tracking-[-0.02em] text-[#142217] dark:text-[#EEF4EF] whitespace-nowrap">
          RuangKit
        </span>
      </button>

      {/* Center: Pill Search Trigger + Core Node Selector Button */}
      <div className="flex items-center gap-1.5 sm:gap-2 flex-1 justify-center max-w-md min-w-0">
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Search devices, nodes, and scenes"
          className="hidden sm:flex items-center gap-2.5 flex-1 min-w-[160px] max-w-[290px] h-10 md:h-11 px-4 rounded-full bg-white dark:bg-[#161E1A] rk-pill-shadow text-sm text-[#6C796F] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white transition-colors"
        >
          <Search className="w-4 h-4 shrink-0" />
          <span className="truncate text-left flex-1">Search...</span>
        </button>

        {/* Room Dropdown */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => {
              setRoomMenuOpen((open) => !open);
              setCoreMenuOpen(false);
            }}
            aria-expanded={roomMenuOpen}
            aria-label={`Room selector (${roomLabel})`}
            title={`Room: ${roomLabel}`}
            className="h-9 sm:h-10 md:h-11 px-2 sm:px-3 md:px-3.5 rounded-full bg-white dark:bg-[#161E1A] rk-pill-shadow text-[#142217] dark:text-[#EEF4EF] hover:bg-[#FAFDFB] dark:hover:bg-[#1E2822] inline-flex items-center gap-1 sm:gap-1.5 text-xs font-semibold transition-colors whitespace-nowrap max-w-[72px] sm:max-w-[160px]"
          >
            <MapPin className="w-4 h-4 text-[#559129] dark:text-[#8CE63C] shrink-0" />
            <span className="truncate">{roomLabel}</span>
            <ChevronDown className="w-3.5 h-3.5 text-[#6C796F] dark:text-[#98A69B] shrink-0" />
          </button>

          {roomMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setRoomMenuOpen(false)}
                aria-hidden="true"
              />
              <div
                role="menu"
                aria-label="Room selector menu"
                className="absolute left-1/2 -translate-x-1/2 mt-2 w-56 max-w-[calc(100vw-1.5rem)] bg-white dark:bg-[#161E1A] rounded-2xl shadow-[0_14px_36px_rgba(16,28,18,0.16)] border border-[#E3EAE4] dark:border-[#2A362F] p-1.5 z-40 max-h-[70vh] overflow-y-auto"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSelectRoom('all');
                    setRoomMenuOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-center justify-between gap-2 ${
                    selectedRoomId === 'all'
                      ? 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-white font-semibold'
                      : 'text-[#556358] dark:text-[#98A69B] hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822]'
                  }`}
                >
                  <span className="text-xs truncate">All Rooms</span>
                </button>
                {rooms.map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onSelectRoom(room.id);
                      setRoomMenuOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-center justify-between gap-2 ${
                      selectedRoomId === room.id
                        ? 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-white font-semibold'
                        : 'text-[#556358] dark:text-[#98A69B] hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822]'
                    }`}
                  >
                    <span className="text-xs truncate">{room.name}</span>
                  </button>
                ))}
                <div className="my-1 border-t border-[#E3EAE4] dark:border-[#2A362F]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setRoomMenuOpen(false);
                    onOpenRoomManager();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-[#559129] dark:text-[#8CE63C] hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822] flex items-center gap-2"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Rooms &amp; Groups
                </button>
              </div>
            </>
          )}
        </div>

        {/* Core Switcher Circle / Compact Pill */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => {
              setCoreMenuOpen((o) => !o);
              setRoomMenuOpen(false);
            }}
            aria-expanded={coreMenuOpen}
            aria-label={`Core selector (${coreLabel})`}
            title={`Core: ${coreLabel}`}
            className="relative h-9 sm:h-10 md:h-11 px-2.5 sm:px-3 md:px-3.5 rounded-full bg-white dark:bg-[#161E1A] rk-pill-shadow text-[#142217] dark:text-[#EEF4EF] hover:bg-[#FAFDFB] dark:hover:bg-[#1E2822] inline-flex items-center gap-1.5 sm:gap-2 text-xs font-semibold transition-colors whitespace-nowrap"
          >
            <Server className="w-4 h-4 text-[#559129] dark:text-[#8CE63C] shrink-0" />
            <span className="hidden lg:inline max-w-[120px] truncate">{coreLabel}</span>
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                !activeCore
                  ? 'bg-[#9AA79D]'
                  : activeCore.status === 'connected'
                  ? 'bg-[#559129] dark:bg-[#8CE63C]'
                  : 'bg-[#D9482B]'
              }`}
            />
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
                className="absolute left-1/2 -translate-x-1/2 sm:left-0 sm:translate-x-0 mt-2 w-60 max-w-[calc(100vw-1.5rem)] bg-white dark:bg-[#161E1A] rounded-2xl shadow-[0_14px_36px_rgba(16,28,18,0.16)] border border-[#E3EAE4] dark:border-[#2A362F] p-1.5 z-40"
              >
                {cores.length === 0 ? (
                  <div className="px-3 py-2 text-[11px] text-[#6C796F] dark:text-[#98A69B]">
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
                          ? 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-white font-semibold'
                          : 'text-[#556358] dark:text-[#98A69B] hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{core.name}</div>
                        <div className="text-[10px] text-[#6C796F] dark:text-[#98A69B] truncate font-mono">
                          {core.urlDisplay || core.status}
                        </div>
                      </div>
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          core.status === 'connected' ? 'bg-[#559129]' : 'bg-[#D9482B]'
                        }`}
                      />
                    </button>
                  ))
                )}
                <div className="my-1 border-t border-[#E3EAE4] dark:border-[#2A362F]" />
                {activeCore && onOpenCoreSettings && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setCoreMenuOpen(false);
                      onOpenCoreSettings(activeCore.id);
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-[#142217] dark:text-[#EEF4EF] hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822] flex items-center gap-2"
                  >
                    <Settings className="w-3.5 h-3.5 text-[#559129] dark:text-[#8CE63C]" />
                    Core settings
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCoreMenuOpen(false);
                    onOpenAddCore();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-xs font-medium text-[#142217] dark:text-[#EEF4EF] hover:bg-[#F4F7F4] dark:hover:bg-[#1E2822] flex items-center gap-2"
                >
                  <Server className="w-3.5 h-3.5 text-[#559129] dark:text-[#8CE63C]" />
                  Add Core
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Right: Dashboard actions + Lime CTA + Utility Pill + Light/Dark Switcher */}
      <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 shrink-0">
        {activeTab === 'dashboard' && onOpenAddCard && (
          <div
            data-testid="topbar-dashboard-actions"
            className="inline-flex items-center bg-white dark:bg-[#161E1A] rk-pill-shadow rounded-full h-9 md:h-11 px-0.5 md:px-1 gap-0.5"
          >
            <button
              type="button"
              onClick={onOpenAddCard}
              aria-label="Add Card"
              title="Add Card"
              className="h-8 md:h-9 px-2 md:px-2.5 rounded-full flex items-center gap-1.5 text-[#142217] dark:text-[#EEF4EF] hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822] text-xs font-semibold transition-colors"
            >
              <Plus className="w-4 h-4 text-[#559129] dark:text-[#8CE63C] shrink-0" />
              <span className="hidden md:inline">Add Card</span>
            </button>
            {dashboardEditing ? (
              <>
                <button
                  type="button"
                  onClick={onResetDashboard}
                  aria-label="Reset Dashboard"
                  title="Reset Dashboard (clear all cards)"
                  className="h-8 md:h-9 px-2 md:px-2.5 rounded-full flex items-center gap-1.5 text-[#C94127] dark:text-[#FCA5A5] hover:bg-[#FDE8E4] dark:hover:bg-[#3B1B16] text-xs font-semibold transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden lg:inline">Reset</span>
                </button>
                <button
                  type="button"
                  onClick={onCancelDashboardEdit}
                  aria-label="Cancel dashboard edits"
                  title="Cancel"
                  className="h-8 md:h-9 px-2 md:px-2.5 rounded-full flex items-center gap-1.5 text-[#556358] dark:text-[#98A69B] hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822] text-xs font-semibold transition-colors"
                >
                  <X className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden lg:inline">Cancel</span>
                </button>
                <button
                  type="button"
                  onClick={onDoneDashboardEdit}
                  aria-label="Done editing dashboard"
                  title="Done"
                  className="relative h-8 md:h-9 px-2.5 md:px-3 rounded-full flex items-center gap-1.5 bg-[#559129] dark:bg-[#66AA35] text-white text-xs font-semibold"
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden lg:inline">Done</span>
                  {dashboardDirty && (
                    <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#A3E635] ring-2 ring-white dark:ring-[#161E1A]" />
                  )}
                </button>
              </>
            ) : (
              onStartDashboardEdit && (
                <button
                  type="button"
                  onClick={onStartDashboardEdit}
                  aria-label="Edit Dashboard"
                  title="Edit Dashboard"
                  className="h-8 md:h-9 px-2 md:px-2.5 rounded-full flex items-center gap-1.5 text-[#556358] dark:text-[#98A69B] hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822] text-xs font-semibold transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden lg:inline">Edit</span>
                </button>
              )
            )}
          </div>
        )}

        {/* Mobile compact Search */}
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Search"
          className="sm:hidden w-8 h-8 rounded-full bg-white dark:bg-[#161E1A] rk-pill-shadow text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0"
        >
          <Search className="w-4 h-4" />
        </button>

        {/* Primary Lime CTA matching screenshot */}
        <button
          type="button"
          onClick={onOpenProvision}
          aria-label="Add Device"
          className="h-9 sm:h-10 md:h-11 w-9 sm:w-auto px-0 sm:px-4.5 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1 sm:gap-1.5 shadow-[0_4px_14px_rgba(132,204,22,0.28)] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
          <span className="hidden sm:inline">Add Device</span>
        </button>

        {/* Grouped Utility Pill (Cloud MQTT, Core Installer, Notifications) */}
        <div data-testid="topbar-connection-utilities" className="inline-flex items-center bg-white dark:bg-[#161E1A] rk-pill-shadow rounded-full h-9 md:h-11 px-0.5 md:px-1.5 gap-0 md:gap-0.5">
          <button
            type="button"
            onClick={onOpenMqttConnect}
            aria-label="Cloud MQTT Broker"
            title={
              isLive
                ? `Cloud Broker Live (${cloudMqttStatus?.brokerUrl || ''})`
                : 'Configure Cloud Broker'
            }
            className="relative w-8 h-8 md:w-9 md:h-9 rounded-full flex items-center justify-center text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822] transition-colors"
          >
            <Cloud className="w-4 h-4 md:w-[17px] md:h-[17px]" />
            <span
              className={`absolute top-1.5 right-1.5 w-2 h-2 rounded-full ring-2 ring-white dark:ring-[#161E1A] ${
                isLive ? 'bg-[#559129] dark:bg-[#8CE63C]' : 'bg-[#D9482B]'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('profile')}
            aria-label="Core Installer & Settings"
            title="Core Installer & Settings"
            className={`hidden md:flex w-9 h-9 rounded-full items-center justify-center transition-colors ${
              activeTab === 'profile'
                ? 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-white'
                : 'text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822]'
            }`}
          >
            <Download className="w-[17px] h-[17px]" />
          </button>

          <button
            type="button"
            onClick={onOpenNotifications}
            aria-label="Notifications"
            title="Alerts"
            className="relative w-8 h-8 md:w-9 md:h-9 rounded-full flex items-center justify-center text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822] transition-colors"
          >
            <Bell className="w-4 h-4 md:w-[17px] md:h-[17px]" />
            {unreadNotifications > 0 && (
              <span className="absolute top-1 right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-[#D9482B] text-white text-[9px] font-bold flex items-center justify-center leading-none tabular-nums">
                {unreadNotifications}
              </span>
            )}
          </button>
        </div>

        {/* Light / Dark Theme Switcher Pill */}
        <div
          role="group"
          aria-label="Color theme"
          className="hidden sm:inline-flex items-center bg-white dark:bg-[#161E1A] rk-pill-shadow rounded-full h-9 sm:h-10 md:h-11 p-1 gap-0.5 shrink-0"
        >
          <button
            type="button"
            onClick={() => onChangeTheme('dark')}
            aria-label="Dark mode"
            aria-pressed={theme === 'dark'}
            className={`w-7 h-7 sm:w-8 sm:h-8 md:w-9 md:h-9 rounded-full flex items-center justify-center transition-colors ${
              theme === 'dark'
                ? 'bg-[#232F28] text-[#A3E635]'
                : 'text-[#6C796F] hover:text-[#142217]'
            }`}
          >
            <Moon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>
          <button
            type="button"
            onClick={() => onChangeTheme('light')}
            aria-label="Light mode"
            aria-pressed={theme === 'light'}
            className={`w-7 h-7 sm:w-8 sm:h-8 md:w-9 md:h-9 rounded-full flex items-center justify-center transition-colors ${
              theme === 'light'
                ? 'bg-[#EFF4F0] text-[#142217]'
                : 'text-[#98A69B] hover:text-white'
            }`}
          >
            <Sun className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Mobile Profile Avatar */}
        <button
          type="button"
          onClick={() => onSelectTab('profile')}
          aria-label="Profile"
          className={`md:hidden rounded-full p-0.5 shrink-0 ${
            activeTab === 'profile' ? 'ring-2 ring-[#559129]' : ''
          }`}
        >
          <AvatarIllustration variant={profileAvatar} size={30} />
        </button>
      </div>
    </header>
  );
};
