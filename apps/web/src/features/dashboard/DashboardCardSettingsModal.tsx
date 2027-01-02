import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, RotateCcw, Settings, X } from 'lucide-react';
import { ModalDialog } from '../../shared/ui/ModalDialog.tsx';
import { Select } from '../../shared/ui/Select.tsx';
import {
  WIDGET_ACCENTS,
  type AppState,
  type DashboardWidget,
  type WidgetAccent,
} from '@ruangkit/contracts';
import {
  ALLOWED_HERO_IMAGE_TYPES,
  DEFAULT_CLIMATE_CONFIG,
  DEFAULT_HERO_IMAGE,
  MAX_HERO_IMAGE_BYTES,
  isAllowedHeroImageUrl,
  parseDynamicCardId,
  type ClimateCardConfig,
  type DashboardCardId,
} from './dashboardLayoutModel.ts';
import { ClimateBindingFields } from './ClimateBindingFields.tsx';
import {
  validateClimateConfig,
  type IrRemoteValidationState,
} from './climateBindingHelpers.ts';
import type { UpdateWidgetPatch } from './DashboardDynamicCards.tsx';

interface DashboardCardSettingsModalProps {
  cardId: DashboardCardId | null;
  state: AppState;
  token?: string | null;
  heroImage: string;
  isCustomHeroImage: boolean;
  climateConfig?: ClimateCardConfig;
  onSetHeroImage: (url: string) => { ok: true } | { ok: false; error: string };
  onResetHeroImage: () => void;
  onSetClimateConfig?: (config: ClimateCardConfig) => void;
  onUpdateWidget?: (widgetId: string, patch: UpdateWidgetPatch) => void;
  onOpenDevices?: () => void;
  onClose: () => void;
}

const HERO_IMAGE_TYPES = new Set<string>(ALLOWED_HERO_IMAGE_TYPES);

function isExternalHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('data:image/')) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return typeof window !== 'undefined' && parsed.origin !== window.location.origin;
  } catch {
    return false;
  }
}

const HeroSettingsForm: React.FC<{
  state: AppState;
  token?: string | null;
  heroImage: string;
  isCustomHeroImage: boolean;
  climateConfig: ClimateCardConfig;
  onSetHeroImage: (url: string) => { ok: true } | { ok: false; error: string };
  onResetHeroImage: () => void;
  onSetClimateConfig?: (config: ClimateCardConfig) => void;
  onOpenDevices?: () => void;
  onClose: () => void;
}> = ({
  state,
  token = null,
  heroImage,
  isCustomHeroImage,
  climateConfig,
  onSetHeroImage,
  onResetHeroImage,
  onSetClimateConfig,
  onOpenDevices,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const readGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const [imageDraft, setImageDraft] = useState(heroImage);
  const [climateDraft, setClimateDraft] = useState<ClimateCardConfig>(climateConfig);
  const [remoteValidation, setRemoteValidation] = useState<IrRemoteValidationState>({
    loading: false,
    error: null,
    validRemoteIds: [],
  });
  const [urlDraft, setUrlDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readGenerationRef.current += 1;
    };
  }, []);

  const cancelPendingRead = () => {
    readGenerationRef.current += 1;
    setIsReading(false);
  };

  const handleApplyUrl = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = urlDraft.trim();
    if (isExternalHttpUrl(trimmed)) {
      setError(
        'External image URLs are blocked by Content Security Policy. Upload a JPG, PNG, or WebP file, or use a local path (/...).'
      );
      return;
    }
    if (!isAllowedHeroImageUrl(trimmed)) {
      setError('Use an https://, http://, local path (/...), or image file.');
      return;
    }
    cancelPendingRead();
    setImageDraft(trimmed);
    setUrlDraft('');
    setError(null);
  };

  const processSelectedFile = (file: File | undefined) => {
    if (!file) return;
    const generation = readGenerationRef.current + 1;
    readGenerationRef.current = generation;
    setIsReading(false);
    if (!HERO_IMAGE_TYPES.has(file.type)) {
      setError('Please select a JPG, PNG, or WebP image file.');
      return;
    }
    if (file.size > MAX_HERO_IMAGE_BYTES) {
      setError('Image must be 2 MB or smaller.');
      return;
    }
    setIsReading(true);
    const reader = new FileReader();
    reader.onload = () => {
      if (!mountedRef.current || generation !== readGenerationRef.current) return;
      if (typeof reader.result !== 'string') {
        setIsReading(false);
        setError('Could not read the selected image.');
        return;
      }
      const dataUrl = reader.result;
      const img = new Image();
      img.onload = () => {
        if (!mountedRef.current || generation !== readGenerationRef.current) return;
        setIsReading(false);
        setImageDraft(dataUrl);
        setError(null);
      };
      img.onerror = () => {
        if (!mountedRef.current || generation !== readGenerationRef.current) return;
        setIsReading(false);
        setError('Could not decode the selected image. Your previous photo was kept.');
      };
      img.src = dataUrl;
    };
    reader.onerror = () => {
      if (!mountedRef.current || generation !== readGenerationRef.current) return;
      setIsReading(false);
      setError('Could not read the selected image.');
    };
    reader.readAsDataURL(file);
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    processSelectedFile(file);
  };

  const handleResetPhoto = () => {
    cancelPendingRead();
    setImageDraft(DEFAULT_HERO_IMAGE);
    setError(null);
  };

  const handleApplySettings = () => {
    const validationError = validateClimateConfig(
      climateDraft,
      state,
      climateDraft.sourceKind === 'ir' ? remoteValidation : undefined
    );
    if (validationError) {
      setError(validationError);
      return;
    }
    const result =
      imageDraft === DEFAULT_HERO_IMAGE && isCustomHeroImage
        ? (onResetHeroImage(), { ok: true as const })
        : onSetHeroImage(imageDraft);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSetClimateConfig?.(climateDraft);
    onClose();
  };

  return (
    <>
      <div className="flex-auto min-h-0 overflow-y-auto px-5 py-4 space-y-3">
        <ClimateBindingFields
          state={state}
          token={token}
          draft={climateDraft}
          setDraft={setClimateDraft}
          onRemoteValidationChange={setRemoteValidation}
          onOpenDevices={onOpenDevices}
        />
        <div className="rounded-2xl bg-surface-subtle p-3.5 space-y-3">
          <div className="flex items-center gap-3 min-w-0">
            {imageDraft && (
              <img
                src={imageDraft}
                alt="Hero photo preview"
                width={64}
                height={48}
                loading="lazy"
                decoding="async"
                className="w-16 h-12 rounded-xl object-cover shrink-0 border border-border-strong"
              />
            )}
            <div className="min-w-0">
              <span className="block text-xs font-semibold text-ink">
                Hero Background Image
              </span>
              <span className="block text-[11px] text-ink-muted">
                Drop or upload JPG, PNG, or WebP (max 2 MB)
              </span>
            </div>
          </div>

          <div
            onDragOver={(event) => {
              event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              processSelectedFile(event.dataTransfer.files?.[0]);
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept={ALLOWED_HERO_IMAGE_TYPES.join(',')}
              onChange={handleFileChange}
              className="sr-only"
              aria-label="Upload hero image"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface text-ink text-xs font-semibold rk-pill-shadow"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              Upload Photo
            </button>
            {(imageDraft !== DEFAULT_HERO_IMAGE || isCustomHeroImage) && (
              <button
                type="button"
                onClick={handleResetPhoto}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink-muted text-xs font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Photo
              </button>
            )}
          </div>

          <details className="group">
            <summary className="cursor-pointer text-[11px] font-medium text-ink-muted hover:text-ink select-none">
              Use image URL instead
            </summary>
            <form onSubmit={handleApplyUrl} className="mt-2 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={urlDraft}
                onChange={(event) => {
                  setUrlDraft(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="Paste image URL (/... or https://...)"
                aria-label="Custom hero image URL"
                className="min-w-0 flex-1 rounded-full bg-surface px-3.5 py-1.5 text-xs text-ink border border-border-strong focus:outline-none focus:ring-2 focus:ring-focus"
              />
              <button
                type="submit"
                disabled={!urlDraft.trim()}
                className="px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-40"
              >
                Use URL
              </button>
            </form>
          </details>

          {isReading && (
            <p role="status" className="text-[11px] font-medium text-ink-muted">
              Reading the selected image…
            </p>
          )}
          {error && (
            <p role="alert" className="text-[11px] font-medium text-error">
              {error}
            </p>
          )}
          <p className="text-[10px] text-ink-muted">
            Photo changes stay in the layout draft until Save. Cancel discards them.
          </p>
        </div>
      </div>
      <div className="px-5 py-3.5 border-t border-border flex items-center justify-end gap-2 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-full bg-secondary hover:bg-secondary-hover text-ink-muted text-xs font-semibold"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleApplySettings}
          disabled={isReading}
          className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Apply Settings
        </button>
      </div>
    </>
  );
};

const WidgetSettingsForm: React.FC<{
  widget: DashboardWidget;
  state: AppState;
  onUpdateWidget?: (widgetId: string, patch: UpdateWidgetPatch) => void;
  onClose: () => void;
}> = ({ widget, state, onUpdateWidget, onClose }) => {
  const [titleDraft, setTitleDraft] = useState(widget.title);
  const [accentDraft, setAccentDraft] = useState<WidgetAccent>(widget.accent);
  const [minDraft, setMinDraft] = useState(widget.min !== undefined ? String(widget.min) : '');
  const [maxDraft, setMaxDraft] = useState(widget.max !== undefined ? String(widget.max) : '');
  const [formError, setFormError] = useState<string | null>(null);

  const mcu = state.microcontrollers.find((item) => item.id === widget.mcuId);
  const pin = mcu?.pins.find((item) => item.pin === widget.virtualPin);
  const showRangeFields = widget.type === 'slider' || widget.type === 'gauge';

  const handleSaveWidget = (event: React.FormEvent) => {
    event.preventDefault();
    if (!onUpdateWidget) {
      setFormError('Widget updates are unavailable.');
      return;
    }
    const trimmedTitle = titleDraft.trim();
    if (!trimmedTitle) {
      setFormError('Title is required.');
      return;
    }
    const patch: UpdateWidgetPatch = {
      title: trimmedTitle,
      accent: accentDraft,
    };
    if (showRangeFields && (minDraft.trim() !== '' || maxDraft.trim() !== '')) {
      const nextMin = minDraft.trim() !== '' ? Number(minDraft) : widget.min ?? pin?.min ?? 0;
      const nextMax = maxDraft.trim() !== '' ? Number(maxDraft) : widget.max ?? pin?.max ?? 100;
      if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax) || nextMax <= nextMin) {
        setFormError('Max must be greater than Min using finite numbers.');
        return;
      }
      patch.min = nextMin;
      patch.max = nextMax;
    }
    setFormError(null);
    onUpdateWidget(widget.id, patch);
    onClose();
  };

  return (
    <form onSubmit={handleSaveWidget} data-no-drag className="contents">
      <div className="flex-auto min-h-0 overflow-y-auto px-5 py-4 space-y-3">
        <div className="rounded-2xl bg-warning-bg px-3.5 py-2.5 text-[11px] font-medium text-warning">
          Saves immediately to server. Layout Cancel does not undo widget updates.
        </div>
        <div>
          <label
            htmlFor="widget-settings-title"
            className="block text-xs font-semibold text-ink mb-1"
          >
            Widget title
          </label>
          <input
            id="widget-settings-title"
            type="text"
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            aria-label="Widget title"
            placeholder="Widget title"
            className="w-full min-w-0 rounded-2xl bg-surface-subtle px-3.5 py-2.5 text-xs text-ink border border-border-strong"
          />
        </div>
        <div>
          <label
            htmlFor="widget-settings-accent"
            className="block text-xs font-semibold text-ink mb-1"
          >
            Accent
          </label>
          <Select
            id="widget-settings-accent"
            ariaLabel="Widget accent"
            value={accentDraft}
            onChange={(next) => setAccentDraft(next as WidgetAccent)}
            options={WIDGET_ACCENTS.map((accent) => ({ value: accent, label: accent }))}
          />
        </div>
        {showRangeFields && (
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="widget-settings-min"
                className="block text-xs font-semibold text-ink mb-1"
              >
                Min
              </label>
              <input
                id="widget-settings-min"
                type="number"
                step="any"
                value={minDraft}
                onChange={(event) => setMinDraft(event.target.value)}
                aria-label="Widget min"
                placeholder="Min"
                className="w-full min-w-0 rounded-2xl bg-surface-subtle px-3.5 py-2.5 text-xs text-ink border border-border-strong"
              />
            </div>
            <div>
              <label
                htmlFor="widget-settings-max"
                className="block text-xs font-semibold text-ink mb-1"
              >
                Max
              </label>
              <input
                id="widget-settings-max"
                type="number"
                step="any"
                value={maxDraft}
                onChange={(event) => setMaxDraft(event.target.value)}
                aria-label="Widget max"
                placeholder="Max"
                className="w-full min-w-0 rounded-2xl bg-surface-subtle px-3.5 py-2.5 text-xs text-ink border border-border-strong"
              />
            </div>
          </div>
        )}
        {formError && (
          <p role="alert" className="text-[11px] font-medium text-error">
            {formError}
          </p>
        )}
      </div>
      <div className="px-5 py-3.5 border-t border-border flex items-center justify-end gap-2 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-full bg-secondary hover:bg-secondary-hover text-ink-muted text-xs font-semibold"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
        >
          Save widget
        </button>
      </div>
    </form>
  );
};

export const DashboardCardSettingsModal: React.FC<DashboardCardSettingsModalProps> = ({
  cardId,
  state,
  token = null,
  heroImage,
  isCustomHeroImage,
  climateConfig = DEFAULT_CLIMATE_CONFIG,
  onSetHeroImage,
  onResetHeroImage,
  onSetClimateConfig,
  onUpdateWidget,
  onOpenDevices,
  onClose,
}) => {
  const parsed = cardId ? parseDynamicCardId(cardId) : null;
  const widget =
    parsed?.kind === 'widget' ? state.widgets.find((item) => item.id === parsed.entityId) : undefined;
  const isHero = cardId === 'hero';
  const visible = Boolean(cardId && (isHero || widget));

  if (!visible || !cardId) return null;

  const heading = isHero ? climateConfig.name || 'Home Climate' : widget?.title || 'Widget';

  return (
    <ModalDialog open={visible} onClose={onClose} ariaLabel={`${heading} settings`}>
      <div
        data-no-drag
        className="bg-surface rounded-[24px] shadow-modal w-full max-w-md max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden border border-border"
      >
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3.5 border-b border-border shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-full bg-success-bg text-success flex items-center justify-center shrink-0">
              <Settings className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-ink truncate">
                {heading}
              </h2>
              <p className="text-[11px] text-ink-muted truncate">
                {isHero ? 'Climate binding & background' : 'Widget settings'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card settings"
            className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isHero ? (
          <HeroSettingsForm
            state={state}
            token={token}
            heroImage={heroImage}
            isCustomHeroImage={isCustomHeroImage}
            climateConfig={climateConfig}
            onSetHeroImage={onSetHeroImage}
            onResetHeroImage={onResetHeroImage}
            onSetClimateConfig={onSetClimateConfig}
            onOpenDevices={onOpenDevices}
            onClose={onClose}
          />
        ) : widget ? (
          <WidgetSettingsForm
            widget={widget}
            state={state}
            onUpdateWidget={onUpdateWidget}
            onClose={onClose}
          />
        ) : null}
      </div>
    </ModalDialog>
  );
};
