import React from 'react';
import {
  Bell,
  Clock,
  Cpu,
  Grid2x2,
  Home,
  Settings,
  Sparkles,
  Zap,
} from 'lucide-react';
import { HouseholdMember, NavTab } from '../types/iot';
import { AvatarIllustration, RuangKitLogo } from './ui/Primitives';

interface SidebarRailProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  unreadNotifications: number;
  onOpenNotifications: () => void;
  onOpenSettings: () => void;
  profileAvatar: HouseholdMember['avatarVariant'];
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Home', icon: Home },
  { id: 'devices', label: 'Devices', icon: Grid2x2 },
  { id: 'automations', label: 'Automations', icon: Sparkles },
  { id: 'hardware', label: 'Hardware Hub', icon: Cpu },
  { id: 'energy', label: 'Energy', icon: Zap },
  { id: 'activity', label: 'Activity', icon: Clock },
];

const MOBILE_TABS: Array<{
  id: NavTab;
  shortLabel: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', shortLabel: 'Home', label: 'Home', icon: Home },
  { id: 'devices', shortLabel: 'Devices', label: 'Devices', icon: Grid2x2 },
  { id: 'hardware', shortLabel: 'Hub', label: 'Hardware Hub', icon: Cpu },
  { id: 'automations', shortLabel: 'Auto', label: 'Automations', icon: Sparkles },
  { id: 'energy', shortLabel: 'Energy', label: 'Energy', icon: Zap },
];

export const SidebarRail: React.FC<SidebarRailProps> = ({
  activeTab,
  onSelectTab,
  unreadNotifications,
  onOpenNotifications,
  onOpenSettings,
  profileAvatar,
}) => {
  return (
    <>
      {/* Desktop Floating White Pill Rail */}
      <aside
        aria-label="Primary navigation"
        className="hidden md:flex flex-col items-center justify-between gap-2.5 lg:gap-4 w-[68px] shrink-0 self-start bg-white rounded-[34px] py-3 lg:py-4 px-1.5 shadow-[0_4px_24px_rgba(20,24,38,0.04)] sticky top-3 lg:top-5 h-[calc(100dvh-24px)] lg:h-[calc(100dvh-40px)] max-h-[820px] overflow-y-auto no-scrollbar"
      >
        {/* Top brand mark */}
        <button
          type="button"
          onClick={() => onSelectTab('dashboard')}
          aria-label="RuangKit Home"
          title="RuangKit"
          className="w-9 h-9 lg:w-10 lg:h-10 shrink-0 rounded-2xl flex items-center justify-center hover:bg-[#F3F5FA] transition-colors"
        >
          <RuangKitLogo size={26} />
        </button>

        {/* Center 6 primary nav icons */}
        <nav className="flex flex-col items-center gap-1.5 lg:gap-2 shrink-0" aria-label="Main sections">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                title={item.label}
                className={`relative w-9 h-9 lg:w-10 lg:h-10 shrink-0 rounded-full flex items-center justify-center transition-all duration-200 ${
                  isActive
                    ? 'bg-[#1A1C20] text-white shadow-[0_6px_14px_rgba(26,28,32,0.22)]'
                    : 'text-[#8C92A0] hover:text-[#1A1C20] hover:bg-[#F4F6FA]'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" />
              </button>
            );
          })}
        </nav>

        {/* Bottom utilities: Settings, Notifications, Profile Avatar */}
        <div className="flex flex-col items-center gap-1.5 lg:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Settings and Connection Config"
            title="Settings"
            className={`w-9 h-9 lg:w-10 lg:h-10 shrink-0 rounded-full flex items-center justify-center transition-colors ${
              activeTab === 'profile'
                ? 'bg-[#F0F2F7] text-[#1A1C20]'
                : 'text-[#8C92A0] hover:text-[#1A1C20] hover:bg-[#F4F6FA]'
            }`}
          >
            <Settings className="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            onClick={onOpenNotifications}
            aria-label={`Notifications (${unreadNotifications} unread)`}
            title="Notifications"
            className="relative w-9 h-9 lg:w-10 lg:h-10 shrink-0 rounded-full flex items-center justify-center text-[#8C92A0] hover:text-[#1A1C20] hover:bg-[#F4F6FA] transition-colors"
          >
            <Bell className="w-[18px] h-[18px]" />
            {unreadNotifications > 0 && (
              <span className="absolute top-1 right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[#F98B2B] text-white text-[10px] font-semibold flex items-center justify-center leading-none tabular-nums">
                {unreadNotifications}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('profile')}
            aria-label="User Profile and Access"
            title="Profile & Family"
            className={`mt-0.5 shrink-0 rounded-full p-0.5 transition-all ${
              activeTab === 'profile' ? 'ring-2 ring-[#1A1C20]' : 'hover:ring-2 hover:ring-[#D7DCE6]'
            }`}
          >
            <AvatarIllustration variant={profileAvatar} size={34} />
          </button>
        </div>
      </aside>

      {/* Mobile Bottom Navigation Bar (5 labeled tabs, ~7.5% of 844px viewport) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 min-h-16 bg-white/95 backdrop-blur-md border-t border-[#E8EBF2] px-1.5 sm:px-2 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] flex items-center justify-around gap-0.5 shadow-[0_-6px_24px_rgba(20,24,38,0.06)]"
      >
        {MOBILE_TABS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-label={item.label}
              aria-current={isActive ? 'page' : undefined}
              className={`flex-1 min-w-0 max-w-[76px] min-h-[46px] px-1 py-1 rounded-2xl flex flex-col items-center justify-center gap-0.5 transition-colors ${
                isActive ? 'text-[#1A1C20]' : 'text-[#8C92A0]'
              }`}
            >
              <span
                className={`px-2.5 sm:px-3 py-1 rounded-full flex items-center justify-center transition-colors ${
                  isActive ? 'bg-[#1A1C20] text-white' : ''
                }`}
              >
                <Icon className="w-[17px] h-[17px]" />
              </span>
              <span className="text-[10px] font-semibold leading-none truncate max-w-full">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
};
