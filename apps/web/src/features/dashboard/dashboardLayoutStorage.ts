import {
  createDefaultPreferences,
  normalizePreferences,
  normalizeVisibleCards,
  type DashboardCardId,
  type DashboardPreferences,
} from './dashboardLayoutModel.ts';

export interface DashboardScope {
  accountId: string;
  homeId: string;
}

export interface DashboardStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LegacyDashboardPreferences {
  visibleCards: DashboardCardId[] | null;
}

export interface SaveDashboardPreferencesOptions {
  consumeLegacy?: boolean;
}

export const DASHBOARD_PREFERENCES_VERSION = 2;
export const LEGACY_CARDS_STORAGE_KEY = 'ruangkit.dashboard.cards.v1';
export const LEGACY_HERO_IMAGE_STORAGE_KEY = 'ruangkit.dashboard.heroImage.v1';
export const LEGACY_CLAIM_STORAGE_KEY = 'ruangkit.dashboard.legacy.v1.claim';

export const DASHBOARD_SAVE_ERROR =
  'Could not save dashboard changes. Browser storage may be full or blocked. Your draft is still open — free some storage or use a smaller photo, then try Save again.';
export const LEGACY_IMPORT_ERROR =
  'Could not import legacy dashboard settings. Browser storage may be blocked, or these settings belong to another account.';

export function dashboardPreferencesStorageKey(scope: DashboardScope): string {
  return `ruangkit.dashboard.layout.v${DASHBOARD_PREFERENCES_VERSION}:${encodeURIComponent(
    scope.accountId
  )}:${encodeURIComponent(scope.homeId)}`;
}

function scopeClaimToken(scope: DashboardScope): string {
  return `${encodeURIComponent(scope.accountId)}:${encodeURIComponent(scope.homeId)}`;
}

function resolveStorage(storage?: DashboardStorage | null): DashboardStorage | null {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function safeGet(storage: DashboardStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: DashboardStorage, key: string, value: string): boolean {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemove(storage: DashboardStorage, key: string): boolean {
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Only legacy card visibility is read. Unscoped legacy hero photos
 * (`LEGACY_HERO_IMAGE_STORAGE_KEY`) have unknown ownership and must not be
 * imported or deleted automatically by explicit card-layout opt-in.
 */
function parseLegacyValues(storage: DashboardStorage): LegacyDashboardPreferences | null {
  const rawCards = safeGet(storage, LEGACY_CARDS_STORAGE_KEY);
  if (rawCards === null) return null;

  try {
    const parsed = JSON.parse(rawCards) as unknown;
    if (!Array.isArray(parsed)) return null;
    return { visibleCards: normalizeVisibleCards(parsed) };
  } catch {
    // Malformed legacy JSON is ignored rather than treated as empty visibility.
    return null;
  }
}

function cleanupOwnedLegacyKeys(scope: DashboardScope, storage: DashboardStorage): void {
  if (safeGet(storage, LEGACY_CLAIM_STORAGE_KEY) !== scopeClaimToken(scope)) return;
  if (safeRemove(storage, LEGACY_CARDS_STORAGE_KEY)) {
    safeRemove(storage, LEGACY_CLAIM_STORAGE_KEY);
  }
}

function consumeLegacyCardsKey(scope: DashboardScope, storage: DashboardStorage): void {
  const token = scopeClaimToken(scope);
  const existingClaim = safeGet(storage, LEGACY_CLAIM_STORAGE_KEY);
  if (existingClaim !== null && existingClaim !== token) return;
  if (safeRemove(storage, LEGACY_CARDS_STORAGE_KEY)) {
    if (existingClaim === token) safeRemove(storage, LEGACY_CLAIM_STORAGE_KEY);
    return;
  }
  // Defer cleanup retry to this account's next load without blocking others before Save.
  safeSet(storage, LEGACY_CLAIM_STORAGE_KEY, token);
}

/**
 * Legacy v1 keys are intentionally never migrated automatically: they have no
 * owner, so importing them on load could hand one account's preferences to
 * whichever account signs in first on a shared browser.
 * Callers may surface an explicit opt-in import while editing instead.
 */
export function getLegacyDashboardPreferences(
  scope: DashboardScope,
  storageOverride?: DashboardStorage | null
): LegacyDashboardPreferences | null {
  const storage = resolveStorage(storageOverride);
  if (!storage) return null;
  if (safeGet(storage, dashboardPreferencesStorageKey(scope)) !== null) return null;
  const claim = safeGet(storage, LEGACY_CLAIM_STORAGE_KEY);
  if (claim !== null && claim !== scopeClaimToken(scope)) return null;
  return parseLegacyValues(storage);
}

export type LegacyImportResult =
  | { ok: true; preferences: LegacyDashboardPreferences }
  | { ok: false; error: string };

/**
 * Reads legacy card visibility without writing a durable claim or deleting keys.
 * Claim/cleanup is deferred until `saveDashboardPreferences` succeeds with
 * `{ consumeLegacy: true }`, so cancelling an edit leaves no side effects.
 */
export function importLegacyDashboardPreferences(
  scope: DashboardScope,
  storageOverride?: DashboardStorage | null
): LegacyImportResult {
  const storage = resolveStorage(storageOverride);
  if (!storage) return { ok: false, error: LEGACY_IMPORT_ERROR };
  if (safeGet(storage, dashboardPreferencesStorageKey(scope)) !== null) {
    return { ok: false, error: LEGACY_IMPORT_ERROR };
  }

  const token = scopeClaimToken(scope);
  const existingClaim = safeGet(storage, LEGACY_CLAIM_STORAGE_KEY);
  if (existingClaim !== null && existingClaim !== token) {
    return { ok: false, error: LEGACY_IMPORT_ERROR };
  }

  const preferences = parseLegacyValues(storage);
  if (!preferences) {
    return { ok: false, error: LEGACY_IMPORT_ERROR };
  }
  return { ok: true, preferences };
}

export function loadDashboardPreferences(
  scope: DashboardScope,
  storageOverride?: DashboardStorage | null
): DashboardPreferences {
  const storage = resolveStorage(storageOverride);
  if (!storage) return createDefaultPreferences();

  const scopedRaw = safeGet(storage, dashboardPreferencesStorageKey(scope));
  if (scopedRaw !== null) {
    try {
      const preferences = normalizePreferences(JSON.parse(scopedRaw));
      cleanupOwnedLegacyKeys(scope, storage);
      return preferences;
    } catch {
      return createDefaultPreferences();
    }
  }

  return createDefaultPreferences();
}

export type SaveDashboardPreferencesResult =
  | { ok: true; preferences: DashboardPreferences }
  | { ok: false; error: string };

export function saveDashboardPreferences(
  scope: DashboardScope,
  preferences: DashboardPreferences,
  storageOverride?: DashboardStorage | null,
  options?: SaveDashboardPreferencesOptions
): SaveDashboardPreferencesResult {
  const storage = resolveStorage(storageOverride);
  if (!storage) return { ok: false, error: DASHBOARD_SAVE_ERROR };

  let normalized: DashboardPreferences;
  try {
    normalized = normalizePreferences({
      ...preferences,
      version: DASHBOARD_PREFERENCES_VERSION,
    });
  } catch {
    return { ok: false, error: DASHBOARD_SAVE_ERROR };
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(normalized);
  } catch {
    return { ok: false, error: DASHBOARD_SAVE_ERROR };
  }

  if (!safeSet(storage, dashboardPreferencesStorageKey(scope), serialized)) {
    return { ok: false, error: DASHBOARD_SAVE_ERROR };
  }
  if (options?.consumeLegacy) {
    consumeLegacyCardsKey(scope, storage);
  } else {
    cleanupOwnedLegacyKeys(scope, storage);
  }
  return { ok: true, preferences: normalized };
}
