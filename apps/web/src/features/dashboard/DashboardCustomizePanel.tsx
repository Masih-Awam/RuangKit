import React, { useRef, useState } from 'react';
import { ImagePlus, Plus, RotateCcw, X } from 'lucide-react';
import {
  MAX_HERO_IMAGE_BYTES,
  type DashboardCardId,
  type DashboardCardMeta,
} from './useDashboardLayout.ts';

interface RemoveCardButtonProps {
  label: string;
  onRemove: () => void;
  className?: string;
}

export const RemoveCardButton: React.FC<RemoveCardButtonProps> = ({
  label,
  onRemove,
  className = '',
}) => (
  <button
    type="button"
    onClick={(event) => {
      event.stopPropagation();
      onRemove();
    }}
    aria-label={`Remove ${label} card`}
    title={`Remove ${label}`}
    className={`w-7 h-7 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] hover:bg-[#FAD2CB] text-[#C94127] dark:text-[#FCA5A5] flex items-center justify-center shrink-0 transition-colors z-20 ${className}`}
  >
    <X className="w-3.5 h-3.5" />
  </button>
);

interface DashboardCustomizePanelProps {
  hiddenCards: readonly DashboardCardMeta[];
  onShowCard: (cardId: DashboardCardId) => void;
  onResetCards: () => void;
  heroImage: string;
  isCustomHeroImage: boolean;
  onSetHeroImage: (url: string) => { ok: true } | { ok: false; error: string };
  onResetHeroImage: () => void;
  onDone: () => void;
}

export const DashboardCustomizePanel: React.FC<DashboardCustomizePanelProps> = ({
  hiddenCards,
  onShowCard,
  onResetCards,
  isCustomHeroImage,
  onSetHeroImage,
  onResetHeroImage,
  onDone,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleApplyUrl = (event: React.FormEvent) => {
    event.preventDefault();
    const res = onSetHeroImage(urlDraft);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setUrlDraft('');
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select a valid image file (PNG, JPG, or WebP).');
      return;
    }
    if (file.size > MAX_HERO_IMAGE_BYTES) {
      setError('Image must be 2 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        setError('Could not read the selected image.');
        return;
      }
      const res = onSetHeroImage(reader.result);
      setError(res.ok ? null : res.error);
    };
    reader.onerror = () => setError('Could not read the selected image.');
    reader.readAsDataURL(file);
  };

  return (
    <section
      aria-label="Customize dashboard layout"
      className="rk-card p-4 sm:p-5 space-y-4 border border-[#559129]/25 dark:border-[#8CE63C]/25"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
            Customize Dashboard
          </h2>
          <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
            Attach or remove cards and set a custom living space photo.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onResetCards}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Layout
          </button>
          <button
            type="button"
            onClick={onDone}
            className="px-3.5 py-1.5 rounded-full bg-[#559129] dark:bg-[#66AA35] text-white text-xs font-semibold"
          >
            Finish
          </button>
        </div>
      </div>

      {/* Custom Hero Photo Controls */}
      <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
            Hero Background Image
          </span>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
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
        <form onSubmit={handleApplyUrl} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
          <input
            type="text"
            value={urlDraft}
            onChange={(event) => {
              setUrlDraft(event.target.value);
              if (error) setError(null);
            }}
            placeholder="Or paste image URL (https://...)"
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
        {error && (
          <p role="alert" className="text-[11px] font-medium text-[#C94127] dark:text-[#FCA5A5]">
            {error}
          </p>
        )}
      </div>

      {/* Add Back Hidden Cards */}
      <div className="space-y-2">
        <span className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]">
          Hidden Cards ({hiddenCards.length})
        </span>
        {hiddenCards.length === 0 ? (
          <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
            All cards are currently visible. Click the × button on any card to detach it.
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
