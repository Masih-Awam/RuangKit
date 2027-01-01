import React, { useMemo, useState } from 'react';
import { Cpu, Lightbulb } from 'lucide-react';
import type { AppState } from '@ruangkit/contracts';
import { listUiSources, type UiSource } from './automationCatalog.ts';
import { Select } from '../../shared/ui/Select.tsx';

interface UnifiedSourcePickerProps {
  state: AppState;
  selected?: UiSource;
  onSelect: (source: UiSource) => void;
  idPrefix: string;
}

const PAGE_STEP = 8;

/** One searchable source picker across device properties, observed metrics and MCU pins. */
export const UnifiedSourcePicker: React.FC<UnifiedSourcePickerProps> = ({
  state, selected, onSelect, idPrefix,
}) => {
  const [query, setQuery] = useState('');
  const [roomFilter, setRoomFilter] = useState('all');
  const [expandedTarget, setExpandedTarget] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);

  const sources = useMemo(() => listUiSources(state), [state]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sources.filter((s) =>
      (roomFilter === 'all' || s.roomId === roomFilter) &&
      (!q || [s.targetLabel, s.propertyLabel, s.roomLabel, s.secondaryLabel]
        .some((part) => part.toLowerCase().includes(q)))
    );
  }, [sources, query, roomFilter]);

  const grouped = useMemo(() => {
    const map = new Map<string, { key: string; label: string; roomLabel: string; secondaryLabel: string; kind: string; items: UiSource[] }>();
    for (const s of filtered) {
      const key = `${s.targetType}:${s.targetId}`;
      let group = map.get(key);
      if (!group) {
        group = { key, label: s.targetLabel, roomLabel: s.roomLabel, secondaryLabel: s.secondaryLabel, kind: s.targetType, items: [] };
        map.set(key, group);
      }
      group.items.push(s);
    }
    return Array.from(map.values());
  }, [filtered]);

  // Keep the saved selection visible even while search/room filters or paging change.
  const selectedGroupKey = selected ? `${selected.targetType}:${selected.targetId}` : '';
  const orderedGroups = selectedGroupKey && !grouped.some((g) => g.key === selectedGroupKey)
    ? [{
        key: selectedGroupKey,
        label: selected!.targetLabel,
        roomLabel: selected!.roomLabel,
        secondaryLabel: selected!.secondaryLabel,
        kind: selected!.targetType,
        items: [selected!],
      }, ...grouped]
    : grouped;
  const visibleGroups = orderedGroups.slice(0, visibleCount);

  const pickGroup = (group: (typeof orderedGroups)[number]) => {
    if (group.items.length === 1) {
      onSelect(group.items[0]!);
      setExpandedTarget(null);
      return;
    }
    setExpandedTarget((prev) => prev === group.key ? null : group.key);
  };

  return (
    <div className="space-y-2" data-picker="unified-source">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setVisibleCount(PAGE_STEP); }}
          placeholder="Search sources..."
          aria-label="Search sources"
          className="flex-1 min-w-[140px] px-3 py-1.5 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink"
        />
        <Select
          ariaLabel="Filter sources by room"
          variant="compact"
          value={roomFilter}
          onChange={(next) => {
            setRoomFilter(next);
            setVisibleCount(PAGE_STEP);
          }}
          options={[
            { value: 'all', label: 'All rooms' },
            ...state.rooms.map((room) => ({ value: room.id, label: room.name })),
          ]}
          className="w-auto min-w-[130px] py-1.5"
        />
      </div>

      {visibleGroups.length === 0 ? (
        <p className="text-xs text-ink-muted">No readable sources match.</p>
      ) : (
        <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
          {visibleGroups.map((group) => {
            const isSelectedGroup = selectedGroupKey === group.key;
            const isExpanded = expandedTarget === group.key ||
              (isSelectedGroup && group.items.length > 1);
            return (
              <div key={group.key} className="rounded-xl border border-border-strong bg-surface-subtle/60">
                <button
                  type="button"
                  onClick={() => pickGroup(group)}
                  aria-label={`${group.label} — ${group.roomLabel}`}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs rounded-xl ${
                    isSelectedGroup ? 'bg-selected text-ink' : 'text-ink hover:bg-surface'
                  }`}
                >
                  {group.kind === 'virtualPin'
                    ? <Cpu className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    : <Lightbulb className="w-3.5 h-3.5 text-ink-muted shrink-0" />}
                  <span className="font-medium truncate flex-1">{group.label}</span>
                  <span className="text-[11px] text-ink-muted truncate">{group.roomLabel} · {group.secondaryLabel}</span>
                  {group.items.length > 1 && <span className="text-[10px] text-ink-muted">{group.items.length}</span>}
                </button>
                {isExpanded && (
                  <div className="flex flex-wrap gap-1 px-2 pb-2 pt-0.5">
                    {group.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelect(item)}
                        aria-label={`${item.targetLabel} — ${item.propertyLabel}${item.unit ? ` (${item.unit})` : ''} — ${item.roomLabel}`}
                        className={`px-2 py-1 rounded-full text-[11px] font-medium border ${
                          selected?.id === item.id
                            ? 'border-selected-border bg-selected text-ink'
                            : 'border-border-strong bg-surface text-ink-muted hover:text-ink'
                        }`}
                      >
                        {item.propertyLabel}{item.unit ? ` (${item.unit})` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {orderedGroups.length > visibleCount && (
        <button
          type="button"
          onClick={() => setVisibleCount((n) => n + PAGE_STEP)}
          className="text-[11px] font-semibold text-accent"
        >
          Show more ({orderedGroups.length - visibleCount})
        </button>
      )}
      {selected && (
        <p className="text-[11px] text-ink-muted" data-selected-source={selected.id}>
          Selected: {selected.targetLabel} — {selected.roomLabel} — {selected.propertyLabel}
        </p>
      )}
    </div>
  );
};
