import { useCallback, useState } from 'react';

export type DashboardCardId =
  | 'hero'
  | 'power_load'
  | 'power_consumption'
  | 'indoor_climate'
  | 'air_moisture'
  | 'active_nodes'
  | 'grid_voltage'
  | 'telemetry_trend'
  | 'air_co2';

export interface DashboardCardMeta {
  id: DashboardCardId;
  label: string;
}

export const DEFAULT_HERO_IMAGE = '/src/assets/images/living_room_cam_1797130440409.jpg';
export const MAX_HERO_IMAGE_BYTES = 2 * 1024 * 1024;

const CARDS_STORAGE_KEY = 'ruangkit.dashboard.cards.v1';
const HERO_IMAGE_STORAGE_KEY = 'ruangkit.dashboard.heroImage.v1';

export const DASHBOARD_CARDS: readonly DashboardCardMeta[] = [
  { id: 'hero', label: 'Home Climate Hero' },
  { id: 'power_load', label: 'Power Load' },
  { id: 'power_consumption', label: 'Power Consumption' },
  { id: 'indoor_climate', label: 'Indoor Climate' },
  { id: 'air_moisture', label: 'Air Moisture' },
  { id: 'active_nodes', label: 'Active Nodes' },
  { id: 'grid_voltage', label: 'Grid Voltage' },
  { id: 'telemetry_trend', label: 'Telemetry Trend' },
  { id: 'air_co2', label: 'Air CO₂' },
] as const;

const ALL_CARD_IDS = new Set<string>(DASHBOARD_CARDS.map((card) => card.id));
export const DEFAULT_VISIBLE_CARDS: DashboardCardId[] = DASHBOARD_CARDS.map((card) => card.id);

export function isAllowedHeroImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  if (trimmed.startsWith('data:image/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function readStoredCards(): DashboardCardId[] {
  try {
    const raw = globalThis.localStorage?.getItem(CARDS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_VISIBLE_CARDS];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [...DEFAULT_VISIBLE_CARDS];
    const valid = parsed.filter(
      (value): value is DashboardCardId => typeof value === 'string' && ALL_CARD_IDS.has(value)
    );
    return Array.from(new Set(valid));
  } catch {
    return [...DEFAULT_VISIBLE_CARDS];
  }
}

function readStoredHeroImage(): string {
  try {
    const raw = globalThis.localStorage?.getItem(HERO_IMAGE_STORAGE_KEY);
    if (raw && isAllowedHeroImageUrl(raw)) return raw;
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_HERO_IMAGE;
}

function persist(key: string, value: string | null): void {
  try {
    if (value === null) {
      globalThis.localStorage?.removeItem(key);
    } else {
      globalThis.localStorage?.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function useDashboardLayout() {
  const [visibleCards, setVisibleCards] = useState<DashboardCardId[]>(() => readStoredCards());
  const [heroImage, setHeroImageState] = useState<string>(() => readStoredHeroImage());

  const isVisible = useCallback(
    (cardId: DashboardCardId) => visibleCards.includes(cardId),
    [visibleCards]
  );

  const hideCard = useCallback((cardId: DashboardCardId) => {
    setVisibleCards((prev) => {
      const next = prev.filter((id) => id !== cardId);
      persist(CARDS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const showCard = useCallback((cardId: DashboardCardId) => {
    setVisibleCards((prev) => {
      if (prev.includes(cardId)) return prev;
      const next = [...prev, cardId];
      persist(CARDS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const resetCards = useCallback(() => {
    const next = [...DEFAULT_VISIBLE_CARDS];
    setVisibleCards(next);
    persist(CARDS_STORAGE_KEY, null);
  }, []);

  const setHeroImage = useCallback((rawUrl: string): { ok: true } | { ok: false; error: string } => {
    const trimmed = rawUrl.trim();
    if (!isAllowedHeroImageUrl(trimmed)) {
      return { ok: false, error: 'Use an https://, http://, local path (/...), or image file.' };
    }
    setHeroImageState(trimmed);
    persist(HERO_IMAGE_STORAGE_KEY, trimmed);
    return { ok: true };
  }, []);

  const resetHeroImage = useCallback(() => {
    setHeroImageState(DEFAULT_HERO_IMAGE);
    persist(HERO_IMAGE_STORAGE_KEY, null);
  }, []);

  const hiddenCards = DASHBOARD_CARDS.filter((card) => !visibleCards.includes(card.id));

  return {
    visibleCards,
    hiddenCards,
    isVisible,
    hideCard,
    showCard,
    resetCards,
    heroImage,
    isCustomHeroImage: heroImage !== DEFAULT_HERO_IMAGE,
    setHeroImage,
    resetHeroImage,
  };
}
