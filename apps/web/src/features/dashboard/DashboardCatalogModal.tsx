import React, { useEffect } from 'react';
import { Plus, X } from 'lucide-react';
import type { DashboardCardId, DashboardCardMeta } from './dashboardLayoutModel.ts';

interface DashboardCatalogModalProps {
  open: boolean;
  hiddenCards: readonly DashboardCardMeta[];
  onShowCard: (cardId: DashboardCardId) => void;
  onClose: () => void;
}

export const DashboardCatalogModal: React.FC<DashboardCatalogModalProps> = ({
  open,
  hiddenCards,
  onShowCard,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Add Card"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#161E1A] rounded-[24px] shadow-[0_24px_64px_rgba(16,28,18,0.28)] w-full max-w-md max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden border border-[#E3EAE4] dark:border-[#2A362F]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3.5 border-b border-[#E3EAE4] dark:border-[#2A362F]">
          <div>
            <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
              Add Card {hiddenCards.length > 0 ? `(${hiddenCards.length} hidden)` : ''}
            </h2>
            <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B] mt-0.5">
              Restore hidden cards, widgets, scenes, or device shortcuts. Hiding never deletes
              your data.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Add Card"
            className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto px-5 py-4">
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

        <div className="px-5 py-3.5 border-t border-[#E3EAE4] dark:border-[#2A362F] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
