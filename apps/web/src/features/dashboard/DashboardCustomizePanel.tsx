import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Plus, RotateCcw, Save, X } from 'lucide-react';
import {
  ALLOWED_HERO_IMAGE_TYPES,
  MAX_HERO_IMAGE_BYTES,
  type DashboardCardId,
  type DashboardCardMeta,
} from './dashboardLayoutModel.ts';

interface DashboardCustomizePanelProps {
  hiddenCards: readonly DashboardCardMeta[];
  onShowCard: (cardId: DashboardCardId) => void;
  onResetLayout: () => void;
  onSave: () => void;
  onCancel: () => void;
  isDirty: boolean;
  saveError: string | null;
  heroImage?: string;
  isCustomHeroImage: boolean;
  onSetHeroImage: (url: string) => { ok: true } | { ok: false; error: string };
  onResetHeroImage: () => void;
  layoutControls?: React.ReactNode;
  legacyImportAvailable?: boolean;
  onImportLegacy?: () => void;
  onDismissLegacy?: () => void;
}

const ALLOWED_TYPE_SET = new Set<string>(ALLOWED_HERO_IMAGE_TYPES);

export const DashboardCustomizePanel: React.FC<DashboardCustomizePanelProps> = ({
  hiddenCards,
  onShowCard,
  onResetLayout,
  onSave,
  onCancel,
  isDirty,
  saveError,
  heroImage,
  isCustomHeroImage,
  onSetHeroImage,
  onResetHeroImage,
  layoutControls,
  legacyImportAvailable = false,
  onImportLegacy,
  onDismissLegacy,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const readGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const [urlDraft, setUrlDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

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

  const isExternalHttpUrl = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('data:image/')) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      return typeof window !== 'undefined' && parsed.origin !== window.location.origin;
    } catch {
      return false;
    }
  };

  const handleApplyUrl = (event: React.FormEvent) => {
    event.preventDefault();
    if (isExternalHttpUrl(urlDraft)) {
      setError(
        'External image URLs are blocked by Content Security Policy. Upload a JPG, PNG, or WebP file, or use a local path (/...).'
      );
      return;
    }
    const res = onSetHeroImage(urlDraft);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    cancelPendingRead();
    setError(null);
    setUrlDraft('');
  };

  const processSelectedFile = (file: File | undefined) => {
    if (!file) return;
    const generation = readGenerationRef.current + 1;
    readGenerationRef.current = generation;
    setIsReading(false);
    if (!ALLOWED_TYPE_SET.has(file.type)) {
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
        const res = onSetHeroImage(dataUrl);
        setError(res.ok ? null : res.error);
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

  return (
    <section
      aria-label="Edit dashboard"
      className="rk-card p-4 sm:p-5 space-y-4 border border-[#559129]/25 dark:border-[#8CE63C]/25"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
              Edit Dashboard
            </h2>
            {isDirty && (
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[#8E5400] dark:text-[#FCD34D]">
                Unsaved changes
              </span>
            )}
          </div>
          <p className="text-xs text-[#6C796F] dark:text-[#98A69B] mt-0.5">
            Drag cards by their handle, resize from the corner, or use the card controls. Changes
            are kept as a draft until you press Save.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onResetLayout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Layout
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#A8B8AC] text-xs font-semibold rk-pill-shadow hover:text-[#142217] dark:hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
            Cancel
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={isReading}
            title={isReading ? 'Reading the selected image…' : undefined}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-xs font-semibold hover:bg-[#487A23] dark:hover:bg-[#74B93E] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Save className="w-3.5 h-3.5" />
            Save
          </button>
        </div>
      </div>

      {saveError && (
        <p
          role="alert"
          className="rounded-2xl bg-[#FDE8E4] dark:bg-[#3B1B16] px-3.5 py-2.5 text-xs font-medium text-[#C94127] dark:text-[#FCA5A5]"
        >
          {saveError}
        </p>
      )}

      {legacyImportAvailable && (
        <div className="rounded-2xl bg-[#FFF6E8] dark:bg-[#261E12] border border-[#F6DFB7] dark:border-[#4D3B1E] p-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#8E5400] dark:text-[#FCD34D]">
              Legacy card layout found
            </p>
            <p className="text-[11px] text-[#8E5400] dark:text-[#FCD34D]/85">
              This browser has older card visibility settings that are not linked to an account.
              Import them for this account? Any legacy hero photo is left untouched.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onDismissLegacy}
              className="px-3 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#556358] dark:text-[#A8B8AC] text-xs font-semibold rk-pill-shadow"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={onImportLegacy}
              className="px-3 py-1.5 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-xs font-semibold"
            >
              Import legacy settings
            </button>
          </div>
        </div>
      )}

      {/* Custom Hero Photo Controls */}
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!isDraggingFile) setIsDraggingFile(true);
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={(event) => {
          event.preventDefault();
          setIsDraggingFile(false);
          processSelectedFile(event.dataTransfer.files?.[0]);
        }}
        className={`rounded-2xl p-3.5 space-y-2.5 border border-dashed transition-colors ${
          isDraggingFile
            ? 'bg-[#E9F3E6] dark:bg-[#1E3317] border-[#559129] dark:border-[#8CE63C]'
            : 'bg-[#F4F7F4] dark:bg-[#1E2822] border-transparent'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {heroImage && (
              <img
                src={heroImage}
                alt="Hero photo preview"
                className="w-12 h-10 rounded-xl object-cover shrink-0 border border-[#DDE3DE] dark:border-[#2C3831]"
              />
            )}
            <div className="min-w-0">
              <span className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
                Hero Background Image
              </span>
              <span className="block text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                Drop or upload JPG, PNG, or WebP (max 2 MB)
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white dark:bg-[#161E1A] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold rk-pill-shadow"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              Upload Photo
            </button>
            {isCustomHeroImage && (
              <button
                type="button"
                onClick={() => {
                  cancelPendingRead();
                  setError(null);
                  onResetHeroImage();
                }}
                className="px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B] text-xs font-semibold"
              >
                Reset Photo
              </button>
            )}
          </div>
        </div>
        <details className="group">
          <summary className="cursor-pointer text-[11px] font-medium text-[#556358] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-[#EEF4EF] select-none">
            Use image URL instead
          </summary>
          <form onSubmit={handleApplyUrl} className="mt-2 flex flex-wrap sm:flex-nowrap items-center gap-2">
            <input
              type="text"
              value={urlDraft}
              onChange={(event) => {
                setUrlDraft(event.target.value);
                if (error) setError(null);
              }}
              placeholder="Paste image URL (https://... or /...)"
              aria-label="Custom hero image URL"
              className="min-w-0 flex-1 rounded-full bg-white dark:bg-[#161E1A] px-3.5 py-1.5 text-xs text-[#142217] dark:text-[#EEF4EF] border border-[#DDE3DE] dark:border-[#2C3831] focus:outline-none focus:ring-2 focus:ring-[#559129]/40"
            />
            <button
              type="submit"
              disabled={!urlDraft.trim()}
              className="px-3.5 py-1.5 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-xs font-semibold disabled:opacity-40"
            >
              Apply URL
            </button>
          </form>
        </details>
        {isReading && (
          <p role="status" className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B]">
            Reading the selected image…
          </p>
        )}
        {error && (
          <p role="alert" className="text-[11px] font-medium text-[#C94127] dark:text-[#FCA5A5]">
            {error}
          </p>
        )}
      </div>

      {layoutControls}

      {/* Restore Hidden Cards */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
            Add Card ({hiddenCards.length} hidden)
          </span>
          <span className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
            Hiding never deletes your widgets, scenes, or devices.
          </span>
        </div>
        {hiddenCards.length === 0 ? (
          <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
            All cards are currently visible. Use the remove button on a card to hide it.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {hiddenCards.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => onShowCard(card.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#DDE6DF] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold transition-colors"
              >
                <Plus className="w-3.5 h-3.5 text-[#559129] dark:text-[#8CE63C]" />
                {card.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
