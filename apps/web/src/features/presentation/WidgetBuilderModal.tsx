import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Cpu,
  Gauge,
  LayoutGrid,
  Power,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AppState,
  DashboardWidget,
  WIDGET_ACCENTS,
  WidgetAccent,
  WidgetType,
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

interface WidgetBuilderModalProps {
  open: boolean;
  state: AppState;
  onClose: () => void;
  onAddWidget: (widget: Omit<DashboardWidget, 'id'>) => void;
  onNotifyError: (title: string, message?: string) => void;
  onNavigate?: (tab: NavTab) => void;
}

const ACCENT_DOTS: Record<WidgetAccent, string> = {
  emerald: 'bg-[#559129]',
  blue: 'bg-[#3E764D]',
  amber: 'bg-[#EAB308]',
  purple: 'bg-[#7C5CDB]',
  coral: 'bg-[#D9482B]',
};

const TYPE_ICONS: Record<WidgetType, typeof Cpu> = {
  toggle: Cpu,
  slider: SlidersHorizontal,
  button: Power,
  gauge: Gauge,
  value: Sparkles,
};

const INPUT_CLS =
  'w-full px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF] focus:outline-none focus:ring-2 focus:ring-[#559129]/40';

export const WidgetBuilderModal: React.FC<WidgetBuilderModalProps> = ({
  open,
  state,
  onClose,
  onAddWidget,
  onNotifyError,
  onNavigate,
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

  const showOverview = category === 'all' || category === 'overview';
  const showControls = category === 'all' || category === 'controls';
  const showReadouts = category === 'all' || category === 'readouts';
  const showScenes = category === 'all' || category === 'scenes';

  const matchingOverview = showOverview
    ? OVERVIEW_CARD_CATALOG.filter((card) => matchesCatalogSearch(query, card.label, 'overview built-in'))
    : [];
  const matchingControls = showControls
    ? WIDGET_TYPE_CATALOG.filter(
        (entry) =>
          entry.category === 'controls' &&
          matchesCatalogSearch(query, entry.label, entry.description, entry.capabilityHint)
      )
    : [];
  const matchingReadouts = showReadouts
    ? WIDGET_TYPE_CATALOG.filter(
        (entry) =>
          entry.category === 'readouts' &&
          matchesCatalogSearch(query, entry.label, entry.description, entry.capabilityHint)
      )
    : [];
  const matchingScenes = showScenes
    ? state.scenes.filter((scene) => matchesCatalogSearch(query, scene.name, 'scene shortcut'))
    : [];

  const noSearchMatches =
    query.trim() !== '' &&
    matchingOverview.length === 0 &&
    matchingControls.length === 0 &&
    matchingReadouts.length === 0 &&
    matchingScenes.length === 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="widget-builder-title"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="bg-white dark:bg-[#161E1A] rounded-[24px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(16,28,18,0.28)] w-full max-w-lg max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain border border-[#E3EAE4] dark:border-[#2A362F]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-[#E3EAE4] dark:border-[#2A362F]">
          <div className="min-w-0">
            <h2
              id="widget-builder-title"
              className="text-base sm:text-lg font-semibold text-[#142217] dark:text-[#EEF4EF] truncate"
            >
              {step === 'catalog' ? 'Add Widget' : `Configure ${selectedMeta.label}`}
            </h2>
            <p className="text-xs text-[#6C796F] dark:text-[#98A69B] mt-0.5">
              {step === 'catalog'
                ? 'Browse overview cards, live controls, data readouts, and scenes.'
                : 'Adds immediately to your account as a pinned dashboard widget.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close widget builder"
            className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 'catalog' ? (
          <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-4">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6C796F] dark:text-[#98A69B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search widgets, controls, or scenes..."
                aria-label="Search widget catalog"
                className="w-full pl-9 pr-3.5 py-2 rounded-full bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF] focus:outline-none focus:ring-2 focus:ring-[#559129]/40"
              />
            </div>

            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Widget categories">
              {WIDGET_CATALOG_CATEGORIES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={category === item.id}
                  onClick={() => setCategory(item.id)}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                    category === item.id
                      ? 'bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D]'
                      : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {noSearchMatches && (
              <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-4 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
                No widgets matched “{query.trim()}”.
              </div>
            )}

            {matchingControls.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[#6C796F] dark:text-[#98A69B]">
                  Controls
                </h3>
                <div className="grid grid-cols-1 gap-2">
                  {matchingControls.map((entry) => {
                    const Icon = TYPE_ICONS[entry.type];
                    const count = getCompatibleWidgetSources(state, entry.type).length;
                    return (
                      <button
                        key={entry.type}
                        type="button"
                        onClick={() => openConfigureForType(entry.type)}
                        className="w-full text-left rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] hover:bg-[#E6EFE7] dark:hover:bg-[#26322B] p-3 flex items-center justify-between gap-3 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-9 h-9 rounded-full bg-white dark:bg-[#161E1A] text-[#559129] dark:text-[#8CE63C] flex items-center justify-center shrink-0">
                            <Icon className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
                              {entry.label}
                            </div>
                            <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                              {entry.description}
                            </div>
                            <div className="text-[10px] font-medium text-[#559129] dark:text-[#8CE63C] mt-0.5">
                              {count > 0 ? `${count} compatible source${count === 1 ? '' : 's'}` : entry.capabilityHint}
                            </div>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#6C796F] dark:text-[#98A69B] shrink-0" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {matchingReadouts.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[#6C796F] dark:text-[#98A69B]">
                  Data Readouts
                </h3>
                <div className="grid grid-cols-1 gap-2">
                  {matchingReadouts.map((entry) => {
                    const Icon = TYPE_ICONS[entry.type];
                    const count = getCompatibleWidgetSources(state, entry.type).length;
                    return (
                      <button
                        key={entry.type}
                        type="button"
                        onClick={() => openConfigureForType(entry.type)}
                        className="w-full text-left rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] hover:bg-[#E6EFE7] dark:hover:bg-[#26322B] p-3 flex items-center justify-between gap-3 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-9 h-9 rounded-full bg-white dark:bg-[#161E1A] text-[#559129] dark:text-[#8CE63C] flex items-center justify-center shrink-0">
                            <Icon className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
                              {entry.label}
                            </div>
                            <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                              {entry.description}
                            </div>
                            <div className="text-[10px] font-medium text-[#559129] dark:text-[#8CE63C] mt-0.5">
                              {count > 0 ? `${count} compatible source${count === 1 ? '' : 's'}` : entry.capabilityHint}
                            </div>
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#6C796F] dark:text-[#98A69B] shrink-0" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {matchingOverview.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[#6C796F] dark:text-[#98A69B]">
                    Overview Cards (built-in)
                  </h3>
                  <span className="text-[10px] text-[#6C796F] dark:text-[#98A69B]">
                    Hide or restore in Edit Dashboard
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {matchingOverview.map((card) => (
                    <span
                      key={card.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#A8B8AC] text-[11px] font-medium"
                    >
                      <LayoutGrid className="w-3 h-3 shrink-0" />
                      {card.label}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {showScenes && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[#6C796F] dark:text-[#98A69B]">
                    Scenes
                  </h3>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => goToTab('automations')}
                      className="text-[11px] font-semibold text-[#559129] dark:text-[#8CE63C] hover:underline"
                    >
                      Manage scenes
                    </button>
                  )}
                </div>
                {matchingScenes.length === 0 ? (
                  <p className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3.5 py-3 text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                    No scenes available yet. Create scenes in Automations to trigger them from the
                    dashboard.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {matchingScenes.map((scene) => (
                      <span
                        key={scene.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-[11px] font-medium"
                      >
                        {scene.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-4">
            <button
              type="button"
              onClick={() => {
                setStep('catalog');
                setError('');
              }}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#559129] dark:text-[#8CE63C] hover:underline"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to catalog
            </button>

            {compatibleSources.length === 0 ? (
              <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] p-3.5 space-y-2 text-xs text-[#8E5400] dark:text-[#FCD34D]">
                <p className="font-semibold">No compatible source available</p>
                <p className="text-[11px] text-[#8E5400] dark:text-[#FCD34D]/85">
                  {selectedMeta.label} requires: {selectedMeta.capabilityHint}. Connect a
                  RuangKitCore or sync a hub node with a compatible capability first.
                </p>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => goToTab('hardware')}
                    className="px-3 py-1.5 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-[11px] font-semibold"
                  >
                    Open Hardware Hub
                  </button>
                )}
              </div>
            ) : (
              <div>
                <label
                  htmlFor="wgt-source"
                  className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1"
                >
                  Source
                </label>
                <select
                  id="wgt-source"
                  value={sourceKey}
                  onChange={(e) => setSourceKey(e.target.value)}
                  className={INPUT_CLS}
                >
                  {compatibleSources.map((source) => {
                    const key = encodeSourceKey(source.mcuId, source.pin);
                    const statusSuffix = source.online ? '' : ' (Offline)';
                    return (
                      <option key={key} value={key}>
                        {source.mcuName} — {source.label} ({source.capabilityLabel}){statusSuffix}
                      </option>
                    );
                  })}
                </select>
                {selectedSource && (
                  <p className="text-[10px] text-[#6C796F] dark:text-[#98A69B] mt-1 font-mono">
                    Technical binding: {selectedSource.pin} · {selectedSource.mcuName}
                    {!selectedSource.online ? ' · currently offline' : ''}
                  </p>
                )}
              </div>
            )}

            <div>
              <label
                htmlFor="wgt-title"
                className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1"
              >
                Control Name
              </label>
              <input
                id="wgt-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={selectedSource ? `e.g., ${selectedSource.label}` : 'e.g., Living Room Sensor'}
                className={INPUT_CLS}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="wgt-room"
                  className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1"
                >
                  Room Visibility
                </label>
                <select
                  id="wgt-room"
                  value={roomId}
                  onChange={(e) => setRoomId(e.target.value)}
                  className={INPUT_CLS}
                >
                  <option value="all">All Rooms</option>
                  {state.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              {selectedMeta.supportsUnit && (
                <div>
                  <label
                    htmlFor="wgt-unit"
                    className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1"
                  >
                    Unit (optional)
                  </label>
                  <input
                    id="wgt-unit"
                    type="text"
                    value={unitDraft}
                    onChange={(e) => setUnitDraft(e.target.value)}
                    placeholder={selectedSource?.unit || 'e.g., °C, %, W'}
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
                    className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1"
                  >
                    Min (optional)
                  </label>
                  <input
                    id="wgt-min"
                    type="number"
                    step="any"
                    value={minDraft}
                    onChange={(e) => setMinDraft(e.target.value)}
                    placeholder={selectedSource?.min !== undefined ? String(selectedSource.min) : '0'}
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label
                    htmlFor="wgt-max"
                    className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1"
                  >
                    Max (optional)
                  </label>
                  <input
                    id="wgt-max"
                    type="number"
                    step="any"
                    value={maxDraft}
                    onChange={(e) => setMaxDraft(e.target.value)}
                    placeholder={selectedSource?.max !== undefined ? String(selectedSource.max) : '100'}
                    className={INPUT_CLS}
                  />
                </div>
              </div>
            )}

            <div>
              <span className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-2">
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
                        ? 'ring-2 ring-offset-2 ring-[#559129] dark:ring-[#A3E635] scale-110'
                        : 'opacity-75 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>

            {error && (
              <p role="alert" className="text-xs text-[#D9482B]">
                {error}
              </p>
            )}
          </div>
        )}

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-[#E3EAE4] dark:border-[#2A362F] bg-white dark:bg-[#161E1A] flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-full text-xs font-semibold text-[#6C796F] dark:text-[#98A69B] hover:bg-[#EFF4F0] dark:hover:bg-[#1E2822]"
          >
            Cancel
          </button>
          {step === 'configure' && (
            <button
              type="submit"
              disabled={!selectedSource}
              className="px-5 py-2.5 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs font-semibold disabled:opacity-40"
            >
              Add to Dashboard
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
