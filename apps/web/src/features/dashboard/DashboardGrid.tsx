import React, { useEffect, useMemo } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Minus, Plus, Settings, X } from 'lucide-react';
import {
  GridLayout,
  useContainerWidth,
  verticalCompactor,
  type Layout,
  type LayoutItem,
} from 'react-grid-layout';
import {
  breakpointForWidth,
  canMoveCardInLayout,
  canResizeCardInLayout,
  colsForBreakpoint,
  DASHBOARD_GRID_MARGIN,
  DASHBOARD_MAX_CARD_HEIGHT,
  DASHBOARD_MAX_ROWS,
  DASHBOARD_ROW_HEIGHT,
  getCardMeta,
  isCardId,
  type DashboardBreakpoint,
  type DashboardCardId,
  type DashboardCardLabels,
  type DashboardLayout,
  type DashboardLayouts,
  type DashboardMoveDirection,
  type DashboardSizeDirection,
} from './dashboardLayoutModel.ts';

const FALLBACK_CONTAINER_WIDTH = 1200;

interface DashboardGridProps {
  visibleCards: readonly DashboardCardId[];
  layouts: DashboardLayouts;
  editing: boolean;
  cardLabels?: DashboardCardLabels;
  renderCard: (cardId: DashboardCardId, breakpoint: DashboardBreakpoint) => React.ReactNode;
  onLayoutChange: (breakpoint: DashboardBreakpoint, layout: DashboardLayout) => void;
  onHideCard: (cardId: DashboardCardId) => void;
  onBreakpointChange?: (breakpoint: DashboardBreakpoint) => void;
  onOpenCardSettings?: (cardId: DashboardCardId) => void;
  isCardConfigurable?: (cardId: DashboardCardId) => boolean;
  onMoveCard?: (
    cardId: DashboardCardId,
    direction: DashboardMoveDirection,
    breakpoint: DashboardBreakpoint
  ) => void;
  onResizeCard?: (
    cardId: DashboardCardId,
    direction: DashboardSizeDirection,
    breakpoint: DashboardBreakpoint
  ) => void;
}

function toDashboardLayout(layout: Layout): DashboardLayout {
  return layout.flatMap((item) => {
    if (!isCardId(item.i)) return [];
    return [{ i: item.i, x: item.x, y: item.y, w: item.w, h: item.h }];
  });
}

function toRglLayout(
  layout: DashboardLayout,
  breakpoint: DashboardBreakpoint,
  cols: number,
  cardLabels?: DashboardCardLabels
): LayoutItem[] {
  return layout.map((item) => {
    const meta = getCardMeta(item.i, cardLabels);
    return {
      ...item,
      minW: Math.min(meta.minW[breakpoint], cols),
      minH: meta.minH,
      maxW: cols,
      maxH: DASHBOARD_MAX_CARD_HEIGHT,
    };
  });
}

export const DashboardGrid: React.FC<DashboardGridProps> = ({
  visibleCards,
  layouts,
  editing,
  cardLabels,
  renderCard,
  onLayoutChange,
  onHideCard,
  onBreakpointChange,
  onOpenCardSettings,
  isCardConfigurable,
  onMoveCard,
  onResizeCard,
}) => {
  const { width, containerRef, mounted } = useContainerWidth({
    measureBeforeMount: true,
    initialWidth: FALLBACK_CONTAINER_WIDTH,
  });
  const measuredWidth = width > 0 ? width : FALLBACK_CONTAINER_WIDTH;
  const breakpoint = breakpointForWidth(measuredWidth);
  const cols = colsForBreakpoint(breakpoint);
  const canDrag = editing && breakpoint !== 'sm';

  const visibleSet = useMemo(() => new Set(visibleCards), [visibleCards]);
  const visibleLayout = useMemo(
    () => layouts[breakpoint].filter((item) => visibleSet.has(item.i)),
    [breakpoint, layouts, visibleSet]
  );
  const gridLayout = useMemo(
    () => toRglLayout(visibleLayout, breakpoint, cols, cardLabels),
    [breakpoint, cardLabels, cols, visibleLayout]
  );
  useEffect(() => {
    onBreakpointChange?.(breakpoint);
  }, [breakpoint, onBreakpointChange]);

  return (
    <div ref={containerRef} className="dashboard-grid-shell min-w-0 w-full">
      {mounted && (
        <GridLayout
          width={measuredWidth}
          layout={gridLayout}
          gridConfig={{
            cols,
            rowHeight: DASHBOARD_ROW_HEIGHT,
            margin: [...DASHBOARD_GRID_MARGIN],
            containerPadding: [0, 0],
            maxRows: DASHBOARD_MAX_ROWS,
          }}
          dragConfig={{
            enabled: canDrag,
            handle: canDrag ? '.dashboard-drag-handle' : undefined,
            cancel: 'button, a, input, textarea, select, [data-no-drag]',
            bounded: false,
            threshold: 3,
            allowMobileScroll: false,
            enableUserSelectHack: false,
          }}
          resizeConfig={{
            enabled: canDrag,
            handles: canDrag ? ['se'] : [],
            enableUserSelectHack: false,
          }}
          compactor={verticalCompactor}
          onLayoutChange={(next) => {
            if (!editing) return;
            onLayoutChange(breakpoint, toDashboardLayout(next));
          }}
          className={`dashboard-grid ${editing ? 'dashboard-grid--editing' : ''}`}
        >
          {visibleCards.map((cardId) => {
            const meta = getCardMeta(cardId, cardLabels);
            const hasSettings = Boolean(
              onOpenCardSettings && isCardConfigurable?.(cardId)
            );
            const canMoveUp = editing && !canDrag && canMoveCardInLayout(visibleLayout, cardId, 'up', breakpoint);
            const canMoveDown = editing && !canDrag && canMoveCardInLayout(visibleLayout, cardId, 'down', breakpoint);
            const canShrink = editing && !canDrag && canResizeCardInLayout(visibleLayout, cardId, 'smaller', breakpoint);
            const canGrow = editing && !canDrag && canResizeCardInLayout(visibleLayout, cardId, 'larger', breakpoint);
            const mobileControlClass =
              'w-6 h-6 rounded-full bg-white/95 dark:bg-[#161E1A]/95 border border-[#DDE3DE] dark:border-[#2C3831] rk-pill-shadow flex items-center justify-center text-[#556358] dark:text-[#A8B8AC] disabled:opacity-35 disabled:cursor-not-allowed';

            return (
              <div key={cardId} data-dashboard-card={cardId} className="dashboard-grid-item h-full min-h-0">
                <div className="relative h-full w-full">
                  <div
                    className={`h-full w-full ${
                      editing ? 'pointer-events-none select-none' : ''
                    }`}
                    inert={editing ? true : undefined}
                  >
                    {renderCard(cardId, breakpoint)}
                  </div>

                  {editing && (
                    <>
                      {!canDrag && (onMoveCard || onResizeCard) && (
                        <div className="absolute top-2.5 left-2.5 z-30 flex items-center gap-1">
                          {onMoveCard && (
                            <>
                              <button
                                type="button"
                                onClick={() => onMoveCard(cardId, 'up', breakpoint)}
                                disabled={!canMoveUp}
                                aria-label={`Move ${meta.label} up`}
                                title={`Move ${meta.label} up`}
                                className={mobileControlClass}
                              >
                                <ArrowUp className="w-3 h-3" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onMoveCard(cardId, 'down', breakpoint)}
                                disabled={!canMoveDown}
                                aria-label={`Move ${meta.label} down`}
                                title={`Move ${meta.label} down`}
                                className={mobileControlClass}
                              >
                                <ArrowDown className="w-3 h-3" aria-hidden="true" />
                              </button>
                            </>
                          )}
                          {onResizeCard && (
                            <>
                              <button
                                type="button"
                                onClick={() => onResizeCard(cardId, 'smaller', breakpoint)}
                                disabled={!canShrink}
                                aria-label={`Decrease ${meta.label} size`}
                                title={`Decrease ${meta.label} size`}
                                className={mobileControlClass}
                              >
                                <Minus className="w-3 h-3" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onResizeCard(cardId, 'larger', breakpoint)}
                                disabled={!canGrow}
                                aria-label={`Increase ${meta.label} size`}
                                title={`Increase ${meta.label} size`}
                                className={mobileControlClass}
                              >
                                <Plus className="w-3 h-3" aria-hidden="true" />
                              </button>
                            </>
                          )}
                        </div>
                      )}

                      {hasSettings && (
                        <button
                          type="button"
                          onClick={() => onOpenCardSettings?.(cardId)}
                          aria-label={`${meta.label} settings`}
                          title={`${meta.label} settings`}
                          className={`absolute top-2.5 ${canDrag ? 'right-[4.15rem]' : 'right-9'} z-30 w-6 h-6 rounded-full bg-white/95 dark:bg-[#161E1A]/95 border border-[#DDE3DE] dark:border-[#2C3831] rk-pill-shadow flex items-center justify-center text-[#556358] dark:text-[#A8B8AC] hover:text-[#142217] dark:hover:text-white transition-colors`}
                        >
                          <Settings className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}

                      {canDrag && (
                        <div
                          className="dashboard-drag-handle absolute top-2.5 right-9 z-30 w-6 h-6 rounded-full bg-white/95 dark:bg-[#161E1A]/95 border border-[#DDE3DE] dark:border-[#2C3831] rk-pill-shadow flex items-center justify-center text-[#556358] dark:text-[#A8B8AC] cursor-grab active:cursor-grabbing touch-none"
                          title={`Drag ${meta.label} to move`}
                        >
                          <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => onHideCard(cardId)}
                        aria-label={`Remove ${meta.label} card`}
                        title={`Remove ${meta.label}`}
                        className="absolute top-2.5 right-2.5 z-30 w-6 h-6 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] hover:bg-[#FAD2CB] text-[#C94127] dark:text-[#FCA5A5] flex items-center justify-center shrink-0 transition-colors border border-white/70 dark:border-white/10"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </GridLayout>
      )}
    </div>
  );
};
