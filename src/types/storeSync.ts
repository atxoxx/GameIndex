// Shared contracts for Steam / Epic / GOG library syncs.
//
// The renderer needs one vocabulary for progress and for the compact status
// that survives navigation, while each store's command keeps its own result
// type for the fields only it produces.

/** Stores that can run a library sync. */
export type StoreSyncStore = "steam" | "epic" | "gog";

/** Coarse steps a sync reports so the UI can say what is happening. */
export type StoreSyncPhase =
  | "library"
  | "metadata"
  | "playtime"
  | "installs"
  | "achievements"
  | "finishing";

/** One `store-sync-progress` event. */
export interface StoreSyncProgress {
  store: StoreSyncStore;
  phase: StoreSyncPhase;
  completed: number;
  total: number;
  /** Item currently being processed (game title, page, …). */
  current?: string;
}

/**
 * Compact, JSON-safe record of the last sync. Deliberately does not carry the
 * full synced-game list: this is persisted per store and painted in Settings
 * long after the sync finished.
 */
export interface StoredStoreSyncStatus {
  lastSync: number;
  success: boolean;
  cancelled?: boolean;
  games?: number;
  newGames?: number;
  playtime?: number;
  achievements?: number;
  skipped?: number;
  warnings: string[];
  error?: string;
}

export type StoreSyncStatusMap = Partial<
  Record<StoreSyncStore, StoredStoreSyncStatus>
>;
