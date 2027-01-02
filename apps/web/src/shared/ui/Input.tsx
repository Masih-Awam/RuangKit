import React from 'react';
import { Search } from 'lucide-react';

export type InputVariant = 'field' | 'compact' | 'pill';

export const INPUT_VARIANT_CLASSES: Record<InputVariant, string> = {
  field:
    'w-full px-3.5 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary/40',
  compact:
    'w-full px-3 py-2 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary/40',
  pill:
    'w-full px-4 py-2 rounded-full bg-surface border border-border text-xs text-ink rk-pill-shadow placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary/40',
};

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  variant?: InputVariant;
}

/**
 * Shared form/toolbar text input primitive with unified light/dark surface,
 * border, radius, and focus ring tokens.
 */
export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  { variant = 'field', className = '', ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={`${INPUT_VARIANT_CLASSES[variant]} ${className}`.trim()}
      {...props}
    />
  );
});

export interface SearchInputProps extends InputProps {
  containerClassName?: string;
}

/**
 * Shared search input with leading search icon and consistent pill/field styling.
 */
export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
  function SearchInput(
    { variant = 'pill', type = 'search', containerClassName = '', className = '', ...props },
    ref,
  ) {
    return (
      <div className={`relative ${containerClassName}`.trim()}>
        <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          ref={ref}
          type={type}
          variant={variant}
          className={`pl-10 pr-4 ${className}`.trim()}
          {...props}
        />
      </div>
    );
  },
);
