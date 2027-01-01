import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export type SelectVariant = 'field' | 'compact' | 'pill' | 'pagination';

export interface SelectProps<T extends string = string> {
  id?: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  ariaLabel?: string;
  ariaLabelledBy?: string;
  disabled?: boolean;
  placeholder?: string;
  variant?: SelectVariant;
  className?: string;
  menuClassName?: string;
}

interface MenuPosition {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

const VARIANT_CLASSES: Record<SelectVariant, string> = {
  field:
    'w-full px-3.5 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink',
  compact:
    'w-full px-3 py-2 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink',
  pill:
    'px-3.5 py-2 rounded-full bg-surface text-xs font-medium text-ink rk-pill-shadow',
  pagination:
    'px-2.5 py-1 rounded-full bg-surface-subtle border border-border-strong text-xs font-semibold text-ink',
};

const OPTION_ROW_ESTIMATE = 36;
const MENU_MAX_HEIGHT = 260;
const VIEWPORT_MARGIN = 8;
const MENU_OFFSET = 6;

function findNextEnabled<T extends string>(
  options: readonly SelectOption<T>[],
  startIndex: number,
  step: 1 | -1,
): number {
  if (options.length === 0) return -1;
  for (let offset = 0; offset < options.length; offset += 1) {
    const idx = (startIndex + step * offset + options.length) % options.length;
    if (!options[idx]?.disabled) return idx;
  }
  return -1;
}

export function Select<T extends string = string>({
  id,
  value,
  onChange,
  options,
  ariaLabel,
  ariaLabelledBy,
  disabled = false,
  placeholder = 'Select...',
  variant = 'field',
  className = '',
  menuClassName = '',
}: SelectProps<T>): React.ReactElement {
  const generatedId = useId();
  const triggerId = id ?? `rk-select-${generatedId}`;
  const listboxId = `${triggerId}-listbox`;

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const typeaheadRef = useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | null }>({
    buffer: '',
    timer: null,
  });

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);

  const selectedIndex = useMemo(
    () => options.findIndex((option) => option.value === value),
    [options, value],
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.max(rect.width, variant === 'pagination' ? 96 : 160);
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.left), maxLeft);
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - VIEWPORT_MARGIN - MENU_OFFSET);
    const spaceAbove = Math.max(0, rect.top - VIEWPORT_MARGIN - MENU_OFFSET);
    const desiredHeight = Math.min(MENU_MAX_HEIGHT, Math.max(1, options.length) * OPTION_ROW_ESTIMATE + 12);
    const openAbove = spaceBelow < desiredHeight && spaceAbove > spaceBelow;
    const available = openAbove ? spaceAbove : spaceBelow;
    const maxHeight = Math.min(MENU_MAX_HEIGHT, Math.max(96, available));

    if (openAbove) {
      setMenuPos({
        left,
        width,
        maxHeight,
        bottom: window.innerHeight - rect.top + MENU_OFFSET,
      });
    } else {
      setMenuPos({
        left,
        width,
        maxHeight,
        top: rect.bottom + MENU_OFFSET,
      });
    }
  }, [options.length, variant]);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const initial =
      selectedIndex >= 0 && !options[selectedIndex]?.disabled
        ? selectedIndex
        : findNextEnabled(options, 0, 1);
    setActiveIndex(initial);
    updatePosition();
    setOpen(true);
  }, [disabled, options, selectedIndex, updatePosition]);

  const selectIndex = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option || option.disabled) return;
      if (option.value !== value) {
        onChange(option.value);
      }
      closeMenu(true);
    },
    [closeMenu, onChange, options, value],
  );

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const activeEl = optionRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        closeMenu(false);
      }
    };
    const handleScrollOrResize = (event: Event) => {
      if (event.type === 'scroll' && event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return;
      }
      updatePosition();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [closeMenu, open, updatePosition]);

  useEffect(() => {
    const typeahead = typeaheadRef.current;
    return () => {
      if (typeahead.timer) clearTimeout(typeahead.timer);
    };
  }, []);

  const handleTypeahead = (key: string) => {
    const state = typeaheadRef.current;
    if (state.timer) clearTimeout(state.timer);
    state.buffer += key.toLowerCase();
    state.timer = setTimeout(() => {
      state.buffer = '';
    }, 500);

    const start = open && activeIndex >= 0 ? activeIndex + 1 : selectedIndex + 1;
    for (let offset = 0; offset < options.length; offset += 1) {
      const idx = (start + offset) % options.length;
      const option = options[idx];
      if (!option?.disabled && option?.label.toLowerCase().startsWith(state.buffer)) {
        if (open) {
          setActiveIndex(idx);
        } else {
          onChange(option.value);
        }
        return;
      }
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        if (!open) {
          openMenu();
        } else {
          setActiveIndex((prev) => findNextEnabled(options, prev + 1, 1));
        }
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (!open) {
          openMenu();
        } else {
          setActiveIndex((prev) => findNextEnabled(options, prev <= 0 ? options.length - 1 : prev - 1, -1));
        }
        break;
      }
      case 'Home': {
        if (!open) return;
        event.preventDefault();
        setActiveIndex(findNextEnabled(options, 0, 1));
        break;
      }
      case 'End': {
        if (!open) return;
        event.preventDefault();
        setActiveIndex(findNextEnabled(options, options.length - 1, -1));
        break;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        if (!open) {
          openMenu();
        } else if (activeIndex >= 0) {
          selectIndex(activeIndex);
        }
        break;
      }
      case 'Escape': {
        if (!open) return;
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        break;
      }
      case 'Tab': {
        if (open) closeMenu(false);
        break;
      }
      default: {
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          handleTypeahead(event.key);
        }
      }
    }
  };

  const menu =
    open && menuPos && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            style={{
              position: 'fixed',
              left: `${menuPos.left}px`,
              width: `${menuPos.width}px`,
              maxHeight: `${menuPos.maxHeight}px`,
              top: menuPos.top !== undefined ? `${menuPos.top}px` : undefined,
              bottom: menuPos.bottom !== undefined ? `${menuPos.bottom}px` : undefined,
            }}
            className={`z-[70] overflow-y-auto rounded-2xl border border-border-strong bg-surface p-1.5 text-ink shadow-[var(--shadow-popover)] ${menuClassName}`}
          >
            {options.length === 0 ? (
              <div className="px-3 py-2 text-xs text-ink-muted">No options</div>
            ) : (
              options.map((option, index) => {
                const isSelected = option.value === value;
                const isActive = index === activeIndex;
                return (
                  <button
                    key={option.value}
                    ref={(el) => {
                      optionRefs.current[index] = el;
                    }}
                    id={`${listboxId}-opt-${index}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={option.disabled}
                    onMouseEnter={() => {
                      if (!option.disabled) setActiveIndex(index);
                    }}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => selectIndex(index)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                      option.disabled
                        ? 'cursor-not-allowed opacity-45 text-ink-subtle'
                        : isSelected
                          ? 'bg-selected text-ink font-semibold'
                          : isActive
                            ? 'bg-surface-subtle text-ink'
                            : 'text-ink hover:bg-surface-subtle'
                    }`}
                  >
                    <span className="truncate">{option.label}</span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-ink" aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleKeyDown}
        className={`inline-flex items-center justify-between gap-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT_CLASSES[variant]} ${className}`}
      >
        <span className={`truncate ${selectedOption ? 'text-ink' : 'text-ink-subtle'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {menu}
    </>
  );
}
