import React from 'react';
import {
  Clock,
  Cpu,
  Grid2x2,
  Home,
  Settings,
  Sparkles,
  Zap,
} from 'lucide-react';
import { HouseholdMember } from '@ruangkit/contracts';
import type { NavTab } from '../shared/navigation.ts';
import { AvatarIllustration } from '../shared/ui/Primitives.tsx';

interface SidebarRailProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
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
  { id: 'activity', shortLabel: 'Activity', label: 'Activity', icon: Clock },
];

export const SidebarRail: React.FC<SidebarRailProps> = ({
  activeTab,
  onSelectTab,
  onOpenSettings,
  profileAvatar,
}) => {
  return (
    <>
      {/* Desktop Detached Floating Pill Rails */}
      <aside
        aria-label="Primary navigation"
        className="hidden md:flex flex-col items-center justify-between w-[58px] shrink-0 self-start sticky top-5 h-[calc(100dvh-116px)] min-h-[420px] max-h-[760px]"
      >
        {/* Top Navigation Pill */}
        <nav
          aria-label="Main sections"
          className="bg-white dark:bg-[#161E1A] rk-pill-shadow rounded-full p-2 flex flex-col items-center gap-2"
        >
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
                className={`w-10 h-10 shrink-0 rounded-[15px] flex items-center justify-center transition-all duration-150 ${
                  isActive
                    ? 'bg-[#559129] dark:bg-[#66AA35] text-white shadow-[0_6px_14px_rgba(85,145,41,0.28)]'
                    : 'text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822]'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" />
              </button>
            );
          })}
        </nav>

        {/* Bottom Utility Pill: Settings + Profile Avatar */}
        <div className="bg-white dark:bg-[#161E1A] rk-pill-shadow rounded-full p-2 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Settings and Connection Config"
            title="Settings"
            className={`w-10 h-10 shrink-0 rounded-full flex items-center justify-center transition-colors ${
              activeTab === 'profile'
                ? 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-white'
                : 'text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822]'
            }`}
          >
            <Settings className="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('profile')}
            aria-label="User Profile and Access"
            title="Profile & Gateway"
            className={`shrink-0 rounded-full p-0.5 transition-all ${
              activeTab === 'profile'
                ? 'ring-2 ring-[#559129] dark:ring-[#8CE63C]'
                : 'hover:ring-2 hover:ring-[#C7D4C9] dark:hover:ring-[#3A4A40]'
            }`}
          >
            <AvatarIllustration variant={profileAvatar} size={36} />
          </button>
        </div>
      </aside>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 min-h-16 bg-white/95 dark:bg-[#161E1A]/95 backdrop-blur-md border-t border-[#E3EAE4] dark:border-[#2A362F] px-1.5 sm:px-2 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] flex items-center justify-around gap-0.5 shadow-[0_-6px_24px_rgba(16,28,18,0.06)]"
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
                isActive ? 'text-[#142217] dark:text-white' : 'text-[#6C796F] dark:text-[#98A69B]'
              }`}
            >
              <span
                className={`px-2.5 sm:px-3 py-1 rounded-full flex items-center justify-center transition-colors ${
                  isActive ? 'bg-[#559129] dark:bg-[#66AA35] text-white' : ''
                }`}
              >
                <Icon className="w-[17px] h-[17px]" />
              </span>
              <span className="text-[10px] font-semibold leading-none truncate max-w-full">
                {item.shortLabel}
              </span>
            </button>
          );
        })}
      </nav>
    </>
  );
};
