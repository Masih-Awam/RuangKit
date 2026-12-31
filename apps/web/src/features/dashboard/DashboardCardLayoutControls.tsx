import React from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus } from 'lucide-react';
import {
  canMoveCardInLayout,
  canResizeCardInLayout,
  getCardMeta,
  type DashboardBreakpoint,
  type DashboardCardId,
  type DashboardCardLabels,
  type DashboardLayout,
  type DashboardMoveDirection,
  type DashboardSizeDirection,
} from './dashboardLayoutModel.ts';

interface DashboardCardLayoutControlsProps {
  visibleCards: readonly DashboardCardId[];
  selectedCardId: DashboardCardId | null;
  onSelectCard: (cardId: DashboardCardId) => void;
  breakpoint: DashboardBreakpoint;
  layout: DashboardLayout;
  cardLabels?: DashboardCardLabels;
  onMoveCard: (
    cardId: DashboardCardId,
    direction: DashboardMoveDirection,
    breakpoint: DashboardBreakpoint
  ) => void;
  onResizeCard: (
    cardId: DashboardCardId,
    direction: DashboardSizeDirection,
    breakpoint: DashboardBreakpoint
  ) => void;
}

const controlButtonClass =
  'w-7 h-7 rounded-full bg-white dark:bg-[#161E1A] border border-[#DDE3DE] dark:border-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] disabled:opacity-35 disabled:cursor-not-allowed transition-colors';

export const DashboardCardLayoutControls: React.FC<DashboardCardLayoutControlsProps> = ({
  visibleCards,
  selectedCardId,
  onSelectCard,
  breakpoint,
  layout,
  cardLabels,
  onMoveCard,
  onResizeCard,
}) => {
  if (visibleCards.length === 0) return null;
  const activeId =
    selectedCardId && visibleCards.includes(selectedCardId)
      ? selectedCardId
      : visibleCards[0];
  const meta = getCardMeta(activeId, cardLabels);
  const visibleLayout = layout.filter((entry) => visibleCards.includes(entry.i));
  const item = visibleLayout.find((entry) => entry.i === activeId);

  const canMoveUp =
    Boolean(item) && canMoveCardInLayout(visibleLayout, activeId, 'up', breakpoint);
  const canMoveDown =
    Boolean(item) && canMoveCardInLayout(visibleLayout, activeId, 'down', breakpoint);
  const canMoveLeft =
    breakpoint !== 'sm' &&
    Boolean(item) &&
    canMoveCardInLayout(visibleLayout, activeId, 'left', breakpoint);
  const canMoveRight =
    breakpoint !== 'sm' &&
    Boolean(item) &&
    canMoveCardInLayout(visibleLayout, activeId, 'right', breakpoint);
  const canShrink =
    Boolean(item) && canResizeCardInLayout(visibleLayout, activeId, 'smaller', breakpoint);
  const canGrow =
    Boolean(item) && canResizeCardInLayout(visibleLayout, activeId, 'larger', breakpoint);

  return (
    <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor="dashboard-card-layout-select"
          className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF]"
        >
          Card Layout
        </label>
        <select
          id="dashboard-card-layout-select"
          aria-label="Card to adjust"
          value={activeId}
          onChange={(event) => onSelectCard(event.target.value as DashboardCardId)}
          className="min-w-0 max-w-full rounded-full bg-white dark:bg-[#161E1A] px-3 py-1.5 text-xs font-medium text-[#142217] dark:text-[#EEF4EF] border border-[#DDE3DE] dark:border-[#2C3831] focus:outline-none focus:ring-2 focus:ring-[#559129]/40"
        >
          {visibleCards.map((cardId) => (
            <option key={cardId} value={cardId}>
              {getCardMeta(cardId, cardLabels).label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1.5" role="group" aria-label={`Move ${meta.label}`}>
          <span className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B]">Move</span>
          {(
            [
              ['up', ArrowUp, canMoveUp],
              ['down', ArrowDown, canMoveDown],
              ['left', ArrowLeft, canMoveLeft],
              ['right', ArrowRight, canMoveRight],
            ] as const
          )
            .filter(
              ([direction]) =>
                breakpoint !== 'sm' || direction === 'up' || direction === 'down'
            )
            .map(([direction, Icon, enabled]) => (
              <button
                key={direction}
                type="button"
                disabled={!enabled}
                onClick={() => onMoveCard(activeId, direction, breakpoint)}
                aria-label={`Move ${meta.label} ${direction}`}
                title={`Move ${meta.label} ${direction}`}
                className={controlButtonClass}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            ))}
        </div>

        <div className="flex items-center gap-1.5" role="group" aria-label={`Resize ${meta.label}`}>
          <span className="text-[11px] font-medium text-[#6C796F] dark:text-[#98A69B]">Size</span>
          <button
            type="button"
            disabled={!canShrink}
            onClick={() => onResizeCard(activeId, 'smaller', breakpoint)}
            aria-label={`Decrease ${meta.label} size`}
            title={`Decrease ${meta.label} size`}
            className={controlButtonClass}
          >
            <Minus className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canGrow}
            onClick={() => onResizeCard(activeId, 'larger', breakpoint)}
            aria-label={`Increase ${meta.label} size`}
            title={`Increase ${meta.label} size`}
            className={controlButtonClass}
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
        Move and resize without dragging. On tablet and desktop you can also drag a card by its
        handle and resize it from the corner.
      </p>
    </div>
  );
};
