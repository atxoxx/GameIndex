/**
 * Barrel + one-time bootstrap for the SQLite library domains.
 *
 * `bootstrapStorage(domain)` is the explicit entry point: it opens both the
 * domain and the kv database (propagating a typed `DatabaseOpenError`) and only
 * after both opens succeed does it park legacy JSON and run the one-time import.
 * `openDb`/`prepare` invoke the same bootstrap through a registered hook, so the
 * many call sites that still call `ensureStorage()` need no changes — that
 * function is now a harmless, guarded no-op.
 */
import { importDomainIfNeeded } from "./importLegacy";
import { openDb, setBootstrap, triggerBootstrap } from "./sqlite";
import type { DbDomain } from "./schema";
import { parkLegacyJsonDocuments } from "../legacyJson";

/**
 * Explicit, reliable one-time bootstrap for `domain`.
 *
 * Throws `DatabaseOpenError` if either connection cannot be opened; no legacy
 * document is touched on that path. Parking/import are memoized, so repeated
 * calls are cheap.
 */
export function bootstrapStorage(domain: DbDomain): void {
  // Open first — with propagated typed errors — before touching legacy bytes.
  openDb(domain);
  openDb("kv");

  // This build starts from SQLite; old JSON is moved to `json-backup-*`.
  parkLegacyJsonDocuments();
  importDomainIfNeeded(domain);
  // The generic kv domain has no owning store, so its import rides along with
  // whichever domain is used first (memoized, so this is free).
  if (domain !== "kv") importDomainIfNeeded("kv");
}

/** Implicit path: a successful connection must never be undone by an import. */
function implicitBootstrap(domain: DbDomain): void {
  try {
    bootstrapStorage(domain);
  } catch (error) {
    // The explicit `bootstrapStorage` still propagates the typed error; this
    // best-effort path only logs so a read does not fail because kv is down.
    console.error(`[db] bootstrap for ${domain} failed:`, error);
  }
}

setBootstrap(implicitBootstrap);

/**
 * @deprecated Bootstrap now runs inside `openDb`/`prepare`. Kept as a harmless
 * guarded shim for the existing per-call sites; it can never fail a read.
 */
export function ensureStorage(domain: DbDomain): void {
  triggerBootstrap(domain);
}

export {
  checkpointAllDbs,
  closeAllDatabases,
  DatabaseOpenError,
  databasePath,
  getDatabaseRecoveries,
  getDbHealth,
  listQuarantinedDatabaseFiles,
  hasTable,
  kvDelete,
  kvGet,
  kvGetJson,
  kvSet,
  kvSetJson,
  migrate,
  openDb,
  prepare,
  tableColumns,
  withTransaction,
} from "./sqlite";
export type { DatabaseRecovery, DbHealth, SqlRow, SqliteDatabase, SqliteStatement } from "./sqlite";

export {
  deleteAchievementCachePayload,
  deleteAchievementCachePayloads,
  getAchievementCachePayload,
  listAchievementCacheRowSizes,
  replaceAchievementCachePayloads,
  upsertAchievementCachePayloads,
  vacuumAchievements,
} from "./achievements";
export type { AchievementCacheWrite, AchievementCacheRowSize } from "./achievements";

export {
  deleteStoreCacheEntries,
  deleteStoreCacheOlderThan,
  replaceStoreCacheEntries,
  storeCacheOlderThanStats,
  upsertStoreCacheCategory,
  upsertStoreCacheDetail,
  vacuumStoreCache,
} from "./storeCache";
export type {
  StoreCacheEntryWrite,
  StoreCacheEvictions,
  StoreCachePruneStats,
  StoreCacheReplacement,
} from "./storeCache";

export {
  DB_FILES,
  MIGRATIONS,
  latestVersion,
  pendingMigrations,
  validateMigrationRegistry,
} from "./schema";
export type { DbDomain, Migration } from "./schema";

export {
  HEAVY_GAME_FIELDS,
  GAME_COLUMNS,
  decodeGame,
  encodeGame,
  encodeGamePatch,
  mergeGameRecords,
  toSummaryGame,
} from "./gameRows";

export {
  countGames,
  deleteGameRows,
  getGameRow,
  insertMissingGames,
  listGameIds,
  listGameRows,
  listGameSummaries,
  listStoreWatcherGameRows,
  patchGameRow,
  patchGameRows,
  replaceLibraryRows,
  setGameLastPlayed,
  upsertGameRows,
} from "./games";
export type { GamePatch, StoreWatcherGameRow } from "./games";

export {
  appendSessionSample,
  appendSessionSamples,
  countSessions,
  deleteSessionRow,
  deleteSessionRowsForGame,
  finishSessionRow,
  getSessionSamples,
  insertSessionRecords,
  listFinishedSessionRows,
  listSessionRows,
  mergeSessionRecords,
  relinkSessionRows,
  startSessionRow,
} from "./sessions";
export type { SessionRecord, SessionStart } from "./sessions";

export {
  deleteNoteRow,
  deleteNoteRowsForGame,
  insertMissingNotes,
  listNotesForGame,
  searchNotes,
  upsertNote,
} from "./notes";
export type { GameNote } from "./notes";

export {
  clearArticleRows,
  deleteNewsOlderThan,
  newsOlderThanStats,
  vacuumNews,
} from "./news";
export type { NewsPruneStats } from "./news";

export {
  MAX_SHELVES,
  clearCompletion,
  countShelves,
  deleteShelfRow,
  insertMissingCompletions,
  insertMissingShelves,
  listCompletions,
  listShelves,
  nextShelfPosition,
  reorderShelves,
  setCompletion,
  upsertShelf,
} from "./shelves";
export type { Shelf } from "./shelves";

export {
  insertMissingWishlist,
  insertMissingWishlistRows,
  listWishlistEntries,
  replaceWishlistEntries,
} from "./wishlist";
export type { WishlistEntries } from "./wishlist";

export {
  deleteSaveLocation,
  getSavesSettings,
  insertMissingSaveBackups,
  insertMissingSaveLocations,
  listSaveBackups,
  listSaveLocations,
  setSavesSettings,
  upsertSaveLocation,
} from "./saves";
export type { SaveBackup, SaveLocation, SavesSettingsBlob } from "./saves";

export {
  importDomainIfNeeded,
  isImportAttempted,
  migrationKey,
  resetImportAttempts,
} from "./importLegacy";

export {
  deleteDocument,
  readDocumentJson,
  readDocumentRow,
  readDocumentText,
  writeDocumentJson,
  writeDocumentText,
} from "./documents";

export {
  achievementLinksCodec,
  achievementsCacheCodec,
  clipsCodec,
  compatibilityCodec,
  downloadHistoryCodec,
  emulatorsCodec,
  mergePluginConfigValues,
  modsCodec,
  newsCodec,
  newsSnapshotCodec,
  pluginsCodec,
  readPluginConfigValues,
  sourcesCodec,
  storeCacheCodec,
  writePluginConfigValues,
} from "./codecs";
