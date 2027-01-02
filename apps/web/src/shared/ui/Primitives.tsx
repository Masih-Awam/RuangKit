import React from 'react';
import { HouseholdMember } from '@ruangkit/contracts';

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
        onChange();
      }}
      className={`relative inline-flex shrink-0 items-center rounded-full transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-focus ${trackClasses} ${
        checked ? 'bg-accent' : 'bg-bar-muted'
      } ${disabled ? 'opacity-45 cursor-not-allowed' : ''}`}
    >
      <span
        style={{
          transform: `translateX(${translateX}px)`,
          transition: 'transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1)',
        }}
        className={`block rounded-full border border-border-strong bg-surface shadow-sm ${thumbSize}`}
      />
    </button>
  );
};

export const RuangKitLogo: React.FC<{ size?: number }> = ({ size = 28 }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="8"
        className="fill-surface stroke-ink/30"
        strokeWidth="1.5"
      />
      <text
        x="16"
        y="16.5"
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-ink"
        fontSize="8.8"
        fontWeight="700"
        letterSpacing="-0.03em"
        style={{ fontFamily: '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' }}
      >
        0...n
      </text>
    </svg>
  );
};

// Fixed illustration palette for logo/avatar artwork; intentionally independent of UI theme tokens.
// theme-allow-start: SVG avatar illustration artwork
const AVATAR_PALETTES: Record<
  HouseholdMember['avatarVariant'],
  { bg: string; hair: string; skin: string; shirt: string; initials: string }
> = {
  raka: { bg: '#E3F0DF', hair: '#232B24', skin: '#F2C5A2', shirt: '#4E8626', initials: 'RP' },
  nadia: { bg: '#FCEBE2', hair: '#3B2820', skin: '#F6CFB4', shirt: '#D9482B', initials: 'NK' },
  bima: { bg: '#E4F5EC', hair: '#1E242B', skin: '#E6B38F', shirt: '#2E9B6B', initials: 'BS' },
  clara: { bg: '#F2EBFA', hair: '#4A3123', skin: '#F8D6C0', shirt: '#7C5CDB', initials: 'CW' },
  dion: { bg: '#FEF4DC', hair: '#2D3139', skin: '#EAC09E', shirt: '#D99B1E', initials: 'DA' },
};
// theme-allow-end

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
      <path
        d="M9 48C9 38.6 15.7 33 24 33C32.3 33 39 38.6 39 48H9Z"
        fill={p.shirt}
      />
      <rect x="20.5" y="28" width="7" height="7" rx="3" fill={p.skin} />
      {variant === 'nadia' || variant === 'clara' ? (
        <path
          d="M14 21C14 14.5 18.5 10.5 24 10.5C29.5 10.5 34 14.5 34 21V31C34 32.2 32.8 33 31.5 33H16.5C15.2 33 14 32.2 14 31V21Z"
          fill={p.hair}
        />
      ) : null}
      <circle cx="24" cy="21" r="8.5" fill={p.skin} />
      <path
        d="M15.2 19.5C15.8 13.8 19.6 11 24.3 11C28.8 11 32.3 14 32.7 19C30.4 16.5 27.2 15.3 23.6 15.6C20.2 15.9 17.5 17.4 15.2 19.5Z"
        fill={p.hair}
      />
      {/* theme-allow-start: SVG avatar facial features */}
      <circle cx="21" cy="21.3" r="1.1" fill="#1F2329" />
      <circle cx="27" cy="21.3" r="1.1" fill="#1F2329" />
      <path
        d="M21.6 25C22.3 25.8 23.1 26.1 24 26.1C24.9 26.1 25.7 25.8 26.4 25"
        stroke="#8F5A45"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      {/* theme-allow-end */}
    </svg>
  );
};
