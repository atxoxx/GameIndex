/**
 * `saves` domain repository (mirrors `src-tauri/src/db/saves.rs`).
 *
 * Two tables (`save_locations`, `save_backups`) plus the user settings, which
 * the Rust build kept in `kv_store` under `saves.settings`. Only the metadata
 * the UI lists is here — a snapshot's files live in the configured backup
 * folder.
 */
import { kvGetJson, kvSetJson, prepare } from "./sqlite";
import { asCount, asNullableCount, asText } from "./rowDecode";

export interface SaveLocation {
  id: string;
  gameId: string;
  path: string;
  label: string;
  kind: string;
  source: string;
  include: boolean;
  createdAt: number;
  updatedAt: number;
  lastBackupAt?: number | null;
  lastRestoreAt?: number | null;
}

export interface SaveBackup {
  id: string;
  gameId: string;
  gameName: string;
  createdAt: number;
  kind: string;
  note: string;
  locationCount: number;
  fileCount: number;
  totalBytes: number;
  status: string;
  error?: string | null;
  rootPath: string;
  manifestPath: string;
}

/** Stored settings blob; the command layer normalizes it into `SavesSettings`. */
export type SavesSettingsBlob = Record<string, unknown>;

const LOCATION_SELECT =
  "SELECT id, game_id, path, label, kind, source, include, created_at, updated_at, " +
  "last_backup_at, last_restore_at FROM save_locations";

const BACKUP_SELECT =
  "SELECT id, game_id, game_name, created_at, kind, note, location_count, file_count, " +
  "total_bytes, status, error, root_path, manifest_path FROM save_backups";

const KV_SETTINGS_KEY = "saves.settings";

function decodeLocation(row: Record<string, unknown>): SaveLocation {
  return {
    id: asText(row.id),
    gameId: asText(row.game_id),
    path: asText(row.path),
    label: asText(row.label),
    kind: asText(row.kind, "dir"),
    source: asText(row.source, "manual"),
    include: asCount(row.include, 1) !== 0,
    createdAt: asCount(row.created_at),
    updatedAt: asCount(row.updated_at),
    lastBackupAt: asNullableCount(row.last_backup_at),
    lastRestoreAt: asNullableCount(row.last_restore_at),
  };
}

function decodeBackup(row: Record<string, unknown>): SaveBackup {
  const backup: SaveBackup = {
    id: asText(row.id),
    gameId: asText(row.game_id),
    gameName: asText(row.game_name),
    createdAt: asCount(row.created_at),
    kind: asText(row.kind, "manual"),
    note: asText(row.note),
    locationCount: asCount(row.location_count),
    fileCount: asCount(row.file_count),
    totalBytes: asCount(row.total_bytes),
    status: asText(row.status, "complete"),
    rootPath: asText(row.root_path),
    manifestPath: asText(row.manifest_path),
  };
  if (typeof row.error === "string" && row.error.length > 0) backup.error = row.error;
  return backup;
}

/** Settings blob (`null` on first run, mirroring the empty JSON document). */
export function getSavesSettings(): SavesSettingsBlob | null {
  return kvGetJson<SavesSettingsBlob>(KV_SETTINGS_KEY);
}

export function setSavesSettings(settings: SavesSettingsBlob): void {
  kvSetJson(KV_SETTINGS_KEY, settings);
}

export function listSaveLocations(): SaveLocation[] {
  const rows = prepare(
    "saves",
    `${LOCATION_SELECT} ORDER BY rowid ASC`,
  ).all() as Record<string, unknown>[];
  return rows.map(decodeLocation);
}

export function listSaveBackups(): SaveBackup[] {
  const rows = prepare(
    "saves",
    `${BACKUP_SELECT} ORDER BY rowid ASC`,
  ).all() as Record<string, unknown>[];
  return rows.map(decodeBackup);
}

export function upsertSaveLocation(location: SaveLocation): void {
  prepare(
    "saves",
    `INSERT INTO save_locations(id, game_id, path, label, kind, source, include, created_at, updated_at, last_backup_at, last_restore_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
         game_id        = excluded.game_id,
         path           = excluded.path,
         label          = excluded.label,
         kind           = excluded.kind,
         source         = excluded.source,
         include        = excluded.include,
         updated_at     = excluded.updated_at,
         last_backup_at = excluded.last_backup_at,
         last_restore_at= excluded.last_restore_at`,
  ).run(
    location.id,
    location.gameId,
    location.path,
    location.label,
    location.kind,
    location.source,
    location.include ? 1 : 0,
    location.createdAt,
    location.updatedAt,
    location.lastBackupAt ?? null,
    location.lastRestoreAt ?? null,
  );
}

export function deleteSaveLocation(id: string): number {
  return prepare("saves", "DELETE FROM save_locations WHERE id = ?").run(id).changes;
}

/** Import helpers: keep rows that already exist (by id). */
export function insertMissingSaveLocations(locations: SaveLocation[]): number {
  const insert = prepare(
    "saves",
    `INSERT OR IGNORE INTO save_locations(id, game_id, path, label, kind, source, include, created_at, updated_at, last_backup_at, last_restore_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let written = 0;
  for (const location of locations) {
    written += insert.run(
      location.id,
      location.gameId,
      location.path,
      location.label,
      location.kind,
      location.source,
      location.include ? 1 : 0,
      location.createdAt,
      location.updatedAt,
      location.lastBackupAt ?? null,
      location.lastRestoreAt ?? null,
    ).changes;
  }
  return written;
}

export function insertMissingSaveBackups(backups: SaveBackup[]): number {
  const insert = prepare(
    "saves",
    `INSERT OR IGNORE INTO save_backups(id, game_id, game_name, created_at, kind, note, location_count, file_count, total_bytes, status, error, root_path, manifest_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let written = 0;
  for (const backup of backups) {
    written += insert.run(
      backup.id,
      backup.gameId,
      backup.gameName,
      backup.createdAt,
      backup.kind,
      backup.note,
      backup.locationCount,
      backup.fileCount,
      backup.totalBytes,
      backup.status,
      backup.error ?? null,
      backup.rootPath,
      backup.manifestPath,
    ).changes;
  }
  return written;
}

// ── Engine operations ───────────────────────────────────────────────────────
//
// These used to live in `features/savesEngine/store.ts` as raw SQL against the
// tables this module owns. Keeping them here makes `saves.ts` the single
// repository for the saves domain; the engine adapter only supplies ids and
// ordering.

/** Delete every tracked location of a game. */
export function deleteSaveLocationsForGame(gameId: string): number {
  return prepare("saves", "DELETE FROM save_locations WHERE game_id = ?").run(gameId).changes;
}

/** Insert (or replace) one snapshot index row. */
export function insertSaveBackup(backup: SaveBackup): void {
  prepare(
    "saves",
    `INSERT OR REPLACE INTO save_backups(id, game_id, game_name, created_at, kind, note,
       location_count, file_count, total_bytes, status, error, root_path, manifest_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    backup.id,
    backup.gameId,
    backup.gameName,
    backup.createdAt,
    backup.kind,
    backup.note,
    backup.locationCount,
    backup.fileCount,
    backup.totalBytes,
    backup.status,
    backup.error ?? null,
    backup.rootPath,
    backup.manifestPath,
  );
}

/** Delete one snapshot index row (the files on disk are left alone). */
export function deleteSaveBackup(id: string): number {
  return prepare("saves", "DELETE FROM save_backups WHERE id = ?").run(id).changes;
}

/** Delete every snapshot index row of a game. */
export function deleteSaveBackupsForGame(gameId: string): number {
  return prepare("saves", "DELETE FROM save_backups WHERE game_id = ?").run(gameId).changes;
}

/** Stamp a location as just backed up. */
export function touchSaveLocationBackup(id: string, atMs: number): void {
  prepare(
    "saves",
    "UPDATE save_locations SET last_backup_at = ?, updated_at = ? WHERE id = ?",
  ).run(atMs, atMs, id);
}

/** Stamp a location as just restored. */
export function touchSaveLocationRestore(id: string, atMs: number): void {
  prepare(
    "saves",
    "UPDATE save_locations SET last_restore_at = ?, updated_at = ? WHERE id = ?",
  ).run(atMs, atMs, id);
}
