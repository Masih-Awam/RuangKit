import React from 'react';
import { HouseholdMember } from '../../types/iot';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  ariaLabel,
  size = 'md',
  disabled = false,
}) => {
  const trackClasses = size === 'sm' ? 'w-10 h-6' : 'w-12 h-7';
  const thumbSize = size === 'sm' ? 'w-4 h-4' : 'w-5 h-5';
  const translateX = checked ? (size === 'sm' ? 17 : 21) : 3;

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange();
      }}
      className={`relative inline-flex shrink-0 items-center rounded-full transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[#5B86FF] ${trackClasses} ${
        checked ? 'bg-[#1A1C20]' : 'bg-[#E3E6EE]'
      } ${disabled ? 'opacity-45 cursor-not-allowed' : ''}`}
    >
      <span
        style={{
          transform: `translateX(${translateX}px)`,
          transition: 'transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1)',
        }}
        className={`block rounded-full bg-white shadow-sm ${thumbSize}`}
      />
    </button>
  );
};

export const RuangKitLogo: React.FC<{ size?: number }> = ({ size = 28 }) => {
  const gradId = React.useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="4" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6D9BFF" />
          <stop offset="100%" stopColor="#4670E8" />
        </linearGradient>
      </defs>
      {/* Iconic rounded architectural smart-home mark: outer modular room + inner lit roof portal */}
      <rect x="2" y="2" width="32" height="32" rx="10" fill={`url(#${gradId})`} />
      <path
        d="M10.5 17.2L18 11L25.5 17.2V24.5C25.5 25.3284 24.8284 26 24 26H12C11.1716 26 10.5 25.3284 10.5 24.5V17.2Z"
        stroke="white"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="15.75" y="18.5" width="4.5" height="7.5" rx="2.25" fill="white" />
      <circle cx="25.5" cy="10.5" r="2.2" fill="#FDE047" />
    </svg>
  );
};

const AVATAR_PALETTES: Record<
  HouseholdMember['avatarVariant'],
  { bg: string; hair: string; skin: string; shirt: string; initials: string }
> = {
  raka: { bg: '#E7EEF9', hair: '#2A2E37', skin: '#F2C5A2', shirt: '#4B74F0', initials: 'RP' },
  nadia: { bg: '#FCEBE2', hair: '#3B2820', skin: '#F6CFB4', shirt: '#F28B50', initials: 'NK' },
  bima: { bg: '#E4F5EC', hair: '#1E242B', skin: '#E6B38F', shirt: '#2E9B6B', initials: 'BS' },
  clara: { bg: '#F2EBFA', hair: '#4A3123', skin: '#F8D6C0', shirt: '#8B62F0', initials: 'CW' },
  dion: { bg: '#FEF4DC', hair: '#2D3139', skin: '#EAC09E', shirt: '#E5A926', initials: 'DA' },
};

export const AvatarIllustration: React.FC<{
  variant: HouseholdMember['avatarVariant'];
  size?: number;
  className?: string;
}> = ({ variant, size = 40, className = '' }) => {
  const p = AVATAR_PALETTES[variant] ?? AVATAR_PALETTES.raka;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={`rounded-full shrink-0 ${className}`}
      aria-hidden="true"
    >
      <rect width="48" height="48" rx="24" fill={p.bg} />
      {/* Shoulders */}
      <path
        d="M9 48C9 38.6 15.7 33 24 33C32.3 33 39 38.6 39 48H9Z"
        fill={p.shirt}
      />
      {/* Neck */}
      <rect x="20.5" y="28" width="7" height="7" rx="3" fill={p.skin} />
      {/* Hair back */}
      {variant === 'nadia' || variant === 'clara' ? (
        <path
          d="M14 21C14 14.5 18.5 10.5 24 10.5C29.5 10.5 34 14.5 34 21V31C34 32.2 32.8 33 31.5 33H16.5C15.2 33 14 32.2 14 31V21Z"
          fill={p.hair}
        />
      ) : null}
      {/* Face */}
      <circle cx="24" cy="21" r="8.5" fill={p.skin} />
      {/* Hair top */}
      <path
        d="M15.2 19.5C15.8 13.8 19.6 11 24.3 11C28.8 11 32.3 14 32.7 19C30.4 16.5 27.2 15.3 23.6 15.6C20.2 15.9 17.5 17.4 15.2 19.5Z"
        fill={p.hair}
      />
      {/* Subtle eyes & smile */}
      <circle cx="21" cy="21.3" r="1.1" fill="#1F2329" />
      <circle cx="27" cy="21.3" r="1.1" fill="#1F2329" />
      <path
        d="M21.6 25C22.3 25.8 23.1 26.1 24 26.1C24.9 26.1 25.7 25.8 26.4 25"
        stroke="#8F5A45"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
};
