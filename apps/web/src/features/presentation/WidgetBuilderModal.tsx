import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Select } from '../../shared/ui/Select';
import {
  Activity,
  ArrowLeft,
  Cpu,
  Droplets,
  Gauge,
  Lightbulb,
  Power,
  Search,
  SlidersHorizontal,
  Sparkles,
  Thermometer,
  TrendingUp,
  Wind,
  X,
  Zap,
} from 'lucide-react';
import {
  type AppState,
  type DashboardWidget,
  WIDGET_ACCENTS,
  type WidgetAccent,
  type WidgetType,
} from '@ruangkit/contracts';
import type { NavTab } from '../../shared/navigation.ts';
import {
  OVERVIEW_CARD_CATALOG,
  WIDGET_CATALOG_CATEGORIES,
  WIDGET_TYPE_CATALOG,
  encodeSourceKey,
  getCompatibleWidgetSources,
  getWidgetTypeMeta,
  matchesCatalogSearch,
  parseRangeOverrides,
  type WidgetCatalogCategory,
} from './widgetCatalog.ts';

export interface CatalogCardOption {
  id: string;
  label: string;
}

interface WidgetBuilderModalProps {
  open: boolean;
  state: AppState;
  onClose: () => void;
  onAddWidget: (widget: Omit<DashboardWidget, 'id'>) => void;
  onNotifyError: (title: string, message?: string) => void;
  onNavigate?: (tab: NavTab) => void;
  availableCards?: readonly CatalogCardOption[];
  onAddCard?: (cardId: string) => void;
}

type CatalogCategory = Exclude<WidgetCatalogCategory, 'all'>;

interface PickerCardItem {
  kind: 'card';
  id: string;
  label: string;
  category: CatalogCategory;
  icon: typeof Cpu;
  searchTerms: string;
}

interface PickerWidgetItem {
  kind: 'widgetType';
  type: WidgetType;
  label: string;
  category: 'controls' | 'sensors';
  icon: typeof Cpu;
  description: string;
  capabilityHint: string;
}

type PickerItem = PickerCardItem | PickerWidgetItem;

// theme-allow-start: user-selected widget accent palette paired with dashboard/helpers
const ACCENT_DOTS: Record<WidgetAccent, string> = {
  emerald: 'bg-[#559129]',
  blue: 'bg-[#3E764D]',
  amber: 'bg-[#EAB308]',
  purple: 'bg-[#7C5CDB]',
  coral: 'bg-[#D9482B]',
};
// theme-allow-end

const TYPE_ICONS: Record<WidgetType, typeof Cpu> = {
  toggle: Cpu,
  slider: SlidersHorizontal,
  button: Power,
  gauge: Gauge,
  value: Sparkles,
};

const OVERVIEW_ICONS: Record<string, typeof Cpu> = {
  hero: Sparkles,
  power_load: Zap,
  power_consumption: Gauge,
  indoor_climate: Thermometer,
  air_moisture: Droplets,
  active_nodes: Lightbulb,
  grid_voltage: Activity,
  telemetry_trend: TrendingUp,
  air_co2: Wind,
};

const OVERVIEW_IDS = new Set(OVERVIEW_CARD_CATALOG.map((card) => card.id));
const MAX_CATALOG_ITEMS = 48;

const INPUT_CLS =
  'w-full px-3.5 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink focus:outline-none focus:ring-2 focus:ring-focus';

function classifyAvailableCard(
  card: CatalogCardOption,
  state: AppState
): PickerCardItem {
  if (OVERVIEW_IDS.has(card.id)) {
    return {
      kind: 'card',
      id: card.id,
      label: card.label,
      category: 'overview',
      icon: OVERVIEW_ICONS[card.id] ?? Sparkles,
      searchTerms: `${card.label} overview`,
    };
  }
  if (card.id.startsWith('widget:')) {
    const widgetId = card.id.slice('widget:'.length);
    const widget = state.widgets.find((item) => item.id === widgetId);
    const widgetType = widget?.type ?? 'value';
    const category: CatalogCategory =
      widgetType === 'toggle' || widgetType === 'slider' || widgetType === 'button'
        ? 'controls'
        : 'sensors';
    return {
      kind: 'card',
      id: card.id,
      label: card.label,
      category,
      icon: TYPE_ICONS[widgetType],
      searchTerms: `${card.label} ${widgetType} widget`,
    };
  }
  if (card.id.startsWith('scene:')) {
    return {
      kind: 'card',
      id: card.id,
      label: card.label,
      category: 'shortcuts',
      icon: Sparkles,
      searchTerms: `${card.label} scene shortcut`,
    };
  }
  return {
    kind: 'card',
    id: card.id,
    label: card.label,
    category: 'shortcuts',
    icon: Lightbulb,
    searchTerms: `${card.label} device shortcut`,
  };
}

export const WidgetBuilderModal: React.FC<WidgetBuilderModalProps> = ({
  open,
  state,
  onClose,
  onAddWidget,
  onNotifyError,
  onNavigate,
  availableCards = [],
  onAddCard,
}) => {
  const [step, setStep] = useState<'catalog' | 'configure'>('catalog');
  const [category, setCategory] = useState<WidgetCatalogCategory>('all');
  const [query, setQuery] = useState('');
  const [type, setType] = useState<WidgetType>('gauge');
  const [sourceKey, setSourceKey] = useState('');
  const [title, setTitle] = useState('');
  const [unitDraft, setUnitDraft] = useState('');
  const [minDraft, setMinDraft] = useState('');
  const [maxDraft, setMaxDraft] = useState('');
  const [accent, setAccent] = useState<WidgetAccent>('emerald');
  const [roomId, setRoomId] = useState<string | 'all'>('all');
  const [error, setError] = useState('');
  const wasOpenRef = useRef(false);

  const compatibleSources = useMemo(
    () => getCompatibleWidgetSources(state, type),
    [state.microcontrollers, type]
  );

  const pickerItems = useMemo<PickerItem[]>(() => {
    const existingCards = availableCards.map((card) => classifyAvailableCard(card, state));
    const widgetTypes: PickerWidgetItem[] = WIDGET_TYPE_CATALOG.map((entry) => ({
      kind: 'widgetType' as const,
      type: entry.type,
      label: entry.label,
      category: entry.category,
      icon: TYPE_ICONS[entry.type],
      description: entry.description,
      capabilityHint: entry.capabilityHint,
    }));
    return [...existingCards, ...widgetTypes];
  }, [availableCards, state]);

  const matchingItems = useMemo(
    () =>
      pickerItems.filter((item) => {
        if (category !== 'all' && item.category !== category) return false;
        if (item.kind === 'widgetType') {
          return matchesCatalogSearch(
            query,
            item.label,
            item.description,
            item.capabilityHint
          );
        }
        return matchesCatalogSearch(query, item.label, item.searchTerms);
      }),
    [category, pickerItems, query]
  );

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setStep('catalog');
      setCategory('all');
      setQuery('');
      setType('gauge');
      setSourceKey('');
      setTitle('');
      setUnitDraft('');
      setMinDraft('');
      setMaxDraft('');
      setAccent('emerald');
      setRoomId('all');
      setError('');
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || step !== 'configure') return;
    const stillValid = compatibleSources.some(
      (source) => encodeSourceKey(source.mcuId, source.pin) === sourceKey
    );
    if (!stillValid) {
      const first = compatibleSources[0];
      setSourceKey(first ? encodeSourceKey(first.mcuId, first.pin) : '');
    }
  }, [open, step, compatibleSources, sourceKey]);

  if (!open) return null;

  const selectedMeta = getWidgetTypeMeta(type);
  const selectedSource = compatibleSources.find(
    (source) => encodeSourceKey(source.mcuId, source.pin) === sourceKey
  );

  const openConfigureForType = (nextType: WidgetType) => {
    const sources = getCompatibleWidgetSources(state, nextType);
    const first = sources[0];
    setType(nextType);
    setSourceKey(first ? encodeSourceKey(first.mcuId, first.pin) : '');
    setTitle('');
    setUnitDraft('');
    setMinDraft('');
    setMaxDraft('');
    setError('');
    setStep('configure');
  };

  const handleCatalogItem = (item: PickerItem) => {
    if (item.kind === 'widgetType') {
      openConfigureForType(item.type);
      return;
    }
    onAddCard?.(item.id);
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      const msg = 'Enter a widget title.';
      setError(msg);
      onNotifyError('Invalid widget', msg);
      return;
    }
    if (!selectedSource) {
      const msg = 'Select a compatible hub control or sensor.';
      setError(msg);
      onNotifyError('Invalid widget', msg);
      return;
    }

    let min = selectedSource.min;
    let max = selectedSource.max;
    if (selectedMeta.supportsRange) {
      const parsed = parseRangeOverrides(minDraft, maxDraft);
      if (!parsed.ok) {
        setError(parsed.error);
        onNotifyError('Invalid range', parsed.error);
        return;
      }
      if (parsed.min !== undefined) min = parsed.min;
      if (parsed.max !== undefined) max = parsed.max;
      if (min !== undefined && max !== undefined && max <= min) {
        const msg = 'Maximum value must be greater than minimum.';
        setError(msg);
        onNotifyError('Invalid range', msg);
        return;
      }
    }

    const resolvedUnit = selectedMeta.supportsUnit
      ? unitDraft.trim() || selectedSource.unit
      : selectedSource.unit;

    onAddWidget({
      title: title.trim(),
      type,
      mcuId: selectedSource.mcuId,
      virtualPin: selectedSource.pin,
      roomId,
      accent,
      unit: resolvedUnit,
      min,
      max,
    });

    setError('');
    onClose();
  };

  const goToTab = (tab: NavTab) => {
    onClose();
    onNavigate?.(tab);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-overlay backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="widget-builder-title"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="bg-surface rounded-[24px] sm:rounded-[26px] shadow-modal w-full max-w-lg max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain border border-border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-border">
          <h2
            id="widget-builder-title"
            className="text-base sm:text-lg font-semibold text-ink truncate"
          >
            {step === 'catalog' ? 'Add Card' : `Configure ${selectedMeta.label}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card picker"
            className="w-8 h-8 rounded-full bg-secondary text-ink flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 'catalog' ? (
          <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search cards..."
                aria-label="Search card catalog"
                className="w-full pl-9 pr-3.5 py-2 rounded-full bg-surface-subtle border border-border-strong text-xs text-ink focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </div>

            <div
              className="flex flex-wrap gap-1.5"
              role="tablist"
              aria-label="Card categories"
              onKeyDown={(e) => {
                const idx = WIDGET_CATALOG_CATEGORIES.findIndex((c) => c.id === category);
                let nextIdx = -1;
                if (e.key === 'ArrowRight') nextIdx = (idx + 1) % WIDGET_CATALOG_CATEGORIES.length;
                else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + WIDGET_CATALOG_CATEGORIES.length) % WIDGET_CATALOG_CATEGORIES.length;
                else if (e.key === 'Home') nextIdx = 0;
                else if (e.key === 'End') nextIdx = WIDGET_CATALOG_CATEGORIES.length - 1;
                if (nextIdx >= 0) {
                  e.preventDefault();
                  setCategory(WIDGET_CATALOG_CATEGORIES[nextIdx]!.id);
                }
              }}
            >
              {WIDGET_CATALOG_CATEGORIES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={category === item.id}
                  tabIndex={category === item.id ? 0 : -1}
                  onClick={() => setCategory(item.id)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                    category === item.id
                      ? 'bg-selected text-ink ring-1 ring-selected-border'
                      : 'bg-secondary text-ink-muted hover:text-ink'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {matchingItems.length === 0 ? (
              <div className="rounded-2xl bg-surface-subtle p-4 text-center text-xs text-ink-muted">
                {query.trim() ? `No cards matched “${query.trim()}”.` : 'No cards in this category.'}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {matchingItems.slice(0, MAX_CATALOG_ITEMS).map((item) => {
                    const Icon = item.icon;
                    const key = item.kind === 'card' ? item.id : `new:${item.type}`;
                    return (
                      <button
                        key={key}
                        type="button"
                        title={item.kind === 'widgetType' ? item.description : item.label}
                        onClick={() => handleCatalogItem(item)}
                        className="text-left rounded-2xl bg-surface-subtle hover:bg-secondary-hover p-3 flex flex-col gap-2 transition-colors"
                      >
                        <span className="w-9 h-9 rounded-full bg-surface text-accent flex items-center justify-center shrink-0">
                          <Icon className="w-4 h-4" />
                        </span>
                        <span className="text-xs font-semibold text-ink line-clamp-2">
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {matchingItems.length > MAX_CATALOG_ITEMS && (
                  <p className="text-[11px] text-ink-muted">
                    Showing first {MAX_CATALOG_ITEMS} of {matchingItems.length} matching items. Search or pick a category to narrow.
                  </p>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3.5">
            <button
              type="button"
              onClick={() => {
                setStep('catalog');
                setError('');
              }}
              className="inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>

            {compatibleSources.length === 0 ? (
              <div className="rounded-2xl bg-warning-bg border border-warning-border p-3.5 space-y-2 text-xs text-warning">
                <p className="font-semibold">No compatible source available</p>
                <p className="text-[11px] text-warning/85">
                  Requires: {selectedMeta.capabilityHint}.
                </p>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => goToTab('hardware')}
                    className="px-3 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold"
                  >
                    Open Hubs
                  </button>
                )}
              </div>
            ) : (
              <div>
                <label
                  htmlFor="wgt-source"
                  className="block text-xs font-semibold text-ink mb-1"
                >
                  Source
                </label>
                <Select
                  id="wgt-source"
                  ariaLabel="Source"
                  value={sourceKey}
                  onChange={setSourceKey}
                  options={compatibleSources.map((source) => {
                    const key = encodeSourceKey(source.mcuId, source.pin);
                    const statusSuffix = source.online ? '' : ' (Offline)';
                    return {
                      value: key,
                      label: `${source.mcuName} — ${source.label} (${source.capabilityLabel})${statusSuffix}`,
                    };
                  })}
                />
              </div>
            )}

            <div>
              <label
                htmlFor="wgt-title"
                className="block text-xs font-semibold text-ink mb-1"
              >
                Control Name
              </label>
              <input
                id="wgt-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  selectedSource ? `e.g., ${selectedSource.label}` : 'e.g., Living Room Sensor'
                }
                className={INPUT_CLS}
              />
            </div>

            <details className="rounded-2xl bg-surface-subtle p-3.5">
              <summary className="cursor-pointer text-xs font-semibold text-ink-muted select-none">
                More options
              </summary>
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="wgt-room"
                      className="block text-xs font-semibold text-ink mb-1"
                    >
                      Room Visibility
                    </label>
                    <Select
                      id="wgt-room"
                      ariaLabel="Room Visibility"
                      value={roomId}
                      onChange={setRoomId}
                      options={[
                        { value: 'all', label: 'All Rooms' },
                        ...state.rooms.map((r) => ({ value: r.id, label: r.name })),
                      ]}
                    />
                  </div>
                  {selectedMeta.supportsUnit && (
                    <div>
                      <label
                        htmlFor="wgt-unit"
                        className="block text-xs font-semibold text-ink mb-1"
                      >
                        Unit (optional)
                      </label>
                      <input
                        id="wgt-unit"
                        type="text"
                        value={unitDraft}
                        onChange={(e) => setUnitDraft(e.target.value)}
                        placeholder={selectedSource?.unit || 'e.g., °C'}
                        className={INPUT_CLS}
                      />
                    </div>
                  )}
                </div>

                {selectedMeta.supportsRange && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="wgt-min"
                        className="block text-xs font-semibold text-ink mb-1"
                      >
                        Min (optional)
                      </label>
                      <input
                        id="wgt-min"
                        type="number"
                        step="any"
                        value={minDraft}
                        onChange={(e) => setMinDraft(e.target.value)}
                        placeholder={
                          selectedSource?.min !== undefined ? String(selectedSource.min) : '0'
                        }
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="wgt-max"
                        className="block text-xs font-semibold text-ink mb-1"
                      >
                        Max (optional)
                      </label>
                      <input
                        id="wgt-max"
                        type="number"
                        step="any"
                        value={maxDraft}
                        onChange={(e) => setMaxDraft(e.target.value)}
                        placeholder={
                          selectedSource?.max !== undefined ? String(selectedSource.max) : '100'
                        }
                        className={INPUT_CLS}
                      />
                    </div>
                  </div>
                )}

                <div>
                  <span className="block text-xs font-semibold text-ink mb-2">
                    Accent Color
                  </span>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {WIDGET_ACCENTS.map((accentId) => (
                      <button
                        key={accentId}
                        type="button"
                        onClick={() => setAccent(accentId)}
                        aria-label={`Select ${accentId} accent`}
                        className={`w-8 h-8 rounded-full ${ACCENT_DOTS[accentId]} transition-transform ${
                          accent === accentId
                            ? 'ring-2 ring-offset-2 ring-offset-surface ring-focus scale-110'
                            : 'opacity-75 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </details>

            {error && (
              <p role="alert" className="text-xs text-error">
                {error}
              </p>
            )}
          </div>
        )}

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-border bg-surface flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-full text-xs font-semibold text-ink-muted hover:bg-secondary-hover"
          >
            Cancel
          </button>
          {step === 'configure' && (
            <button
              type="submit"
              disabled={!selectedSource}
              className="px-5 py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-40"
            >
              Add to Dashboard
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
