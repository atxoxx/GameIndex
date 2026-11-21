// Persisted last-sync status for the three first-party stores.
//
// Settings used to lose every sync count, warning and error as soon as the
// user navigated away. Keeping a compact summary in localStorage means the
// tile can still show "last synced 3 minutes ago · 2 warnings" after a reload,
// and the background scheduler can avoid re-running a store that has just
// synced.
import { readJson, writeJson } from "../../utils/persistedJson";
import type {
  StoreSyncStatusMap,
  StoreSyncStore,
  StoredStoreSyncStatus,
} from "../../types/storeSync";

const STATUS_KEY = "gamelib-store-sync-status";

function isStore(value: unknown): value is StoreSyncStore {
  return value === "steam" || value === "epic" || value === "gog";
}

function sanitizeStatus(value: unknown): StoredStoreSyncStatus | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<StoredStoreSyncStatus>;
  if (typeof record.lastSync !== "number" || !Number.isFinite(record.lastSync)) {
    return null;
  }
  return {
    lastSync: record.lastSync,
    success: record.success === true,
    cancelled: record.cancelled === true || undefined,
    games: typeof record.games === "number" ? record.games : undefined,
    newGames: typeof record.newGames === "number" ? record.newGames : undefined,
    playtime: typeof record.playtime === "number" ? record.playtime : undefined,
    achievements:
      typeof record.achievements === "number" ? record.achievements : undefined,
    skipped: typeof record.skipped === "number" ? record.skipped : undefined,
    warnings: Array.isArray(record.warnings)
      ? record.warnings.filter((entry): entry is string => typeof entry === "string")
      : [],
    error: typeof record.error === "string" ? record.error : undefined,
  };
}

export function loadStoreSyncStatuses(): StoreSyncStatusMap {
  const raw = readJson<StoreSyncStatusMap>(STATUS_KEY, {});
  const out: StoreSyncStatusMap = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (!isStore(key)) continue;
    const status = sanitizeStatus(value);
    if (status) out[key] = status;
  }
  return out;
}

export function loadStoreSyncStatus(
  store: StoreSyncStore,
): StoredStoreSyncStatus | null {
  return loadStoreSyncStatuses()[store] ?? null;
}

export function saveStoreSyncStatus(
  store: StoreSyncStore,
  status: StoredStoreSyncStatus,
): void {
  const next = { ...loadStoreSyncStatuses(), [store]: status };
  writeJson(STATUS_KEY, next);
}

export function clearStoreSyncStatus(store: StoreSyncStore): void {
  const next = loadStoreSyncStatuses();
  delete next[store];
  writeJson(STATUS_KEY, next);
}
