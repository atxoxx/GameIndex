/**
 * Row-sized persistence for `achievements_cache`.
 *
 * The codec's full save remains the import/replacement path. Interactive syncs
 * use these writers so updating one game (or a provider batch) never rewrites
 * every other achievement payload in the database.
 */
import { boundParamsEqual, openDb, prepare, withTransaction } from "./sqlite";

type Row = Record<string, unknown>;

export interface AchievementCacheWrite {
  gameId: string;
  data: Row;
}

function finiteNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function bindAchievement(gameId: string, data: Row, payload: unknown = data): unknown[] {
  return [
    gameId,
    Math.trunc(finiteNumber(data.steamAppId)),
    JSON.stringify(payload),
    typeof data.lastSynced === "number" ? Math.trunc(data.lastSynced) : null,
    typeof data.source === "string" ? data.source : "steam",
    optionalText(data.providerId),
  ];
}

const INSERT_ACHIEVEMENT = `INSERT INTO achievements_cache(
  game_id, steam_app_id, payload_json, last_synced, source, provider_id
) VALUES (?, ?, ?, ?, ?, ?)`;

const UPSERT_ACHIEVEMENT = `${INSERT_ACHIEVEMENT}
  ON CONFLICT(game_id) DO UPDATE SET
    steam_app_id = excluded.steam_app_id,
    payload_json = excluded.payload_json,
    last_synced = excluded.last_synced,
    source = excluded.source,
    provider_id = excluded.provider_id`;

/** Read one payload without decoding the rest of the cache. */
export function getAchievementCachePayload(gameId: string): Row | null {
  const row = prepare(
    "achievements",
    "SELECT payload_json FROM achievements_cache WHERE game_id = ?",
  ).get(gameId) as { payload_json?: unknown } | undefined;
  if (!row || typeof row.payload_json !== "string") return null;
  try {
    const parsed = JSON.parse(row.payload_json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Row)
      : null;
  } catch {
    return null;
  }
}

/** Upsert only the supplied game rows, atomically. */
export function upsertAchievementCachePayloads(entries: readonly AchievementCacheWrite[]): number {
  if (entries.length === 0) return 0;
  const db = openDb("achievements");
  return withTransaction(db, () => {
    const insert = prepare("achievements", UPSERT_ACHIEVEMENT);
    let written = 0;
    for (const entry of entries) {
      written += insert.run(...bindAchievement(entry.gameId, entry.data)).changes;
    }
    return written;
  });
}

/** Delete one game row without replacing the rest of the cache. */
export function deleteAchievementCachePayload(gameId: string): number {
  return prepare("achievements", "DELETE FROM achievements_cache WHERE game_id = ?").run(gameId)
    .changes;
}

export interface AchievementCacheRowSize {
  gameId: string;
  bytes: number;
}

/** Explicit `game_id` + payload size for the cleanup preview. */
export function listAchievementCacheRowSizes(): AchievementCacheRowSize[] {
  const rows = prepare(
    "achievements",
    "SELECT game_id, LENGTH(payload_json) AS bytes FROM achievements_cache",
  ).all() as { game_id?: unknown; bytes?: unknown }[];
  return rows.map((row) => ({
    gameId: typeof row.game_id === "string" ? row.game_id : "",
    bytes: Math.max(0, Math.trunc(Number(row.bytes) || 0)),
  }));
}

/** Delete the supplied game ids in one transaction; returns rows removed. */
export function deleteAchievementCachePayloads(gameIds: readonly string[]): number {
  if (gameIds.length === 0) return 0;
  const db = openDb("achievements");
  return withTransaction(db, () => {
    const remove = prepare("achievements", "DELETE FROM achievements_cache WHERE game_id = ?");
    let removed = 0;
    for (const gameId of gameIds) {
      if (gameId) removed += remove.run(gameId).changes;
    }
    return removed;
  });
}

/** Reclaim the file pages left behind by deleted cache rows. */
export function vacuumAchievements(): void {
  const db = openDb("achievements");
  db.exec("VACUUM");
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    /* checkpoint is best-effort; the quit path checkpoints anyway */
  }
}

/**
 * Full codec save: replace every row in one transaction — diff-based, so
 * unchanged payloads are not rewritten (only new/changed rows upsert and
 * vanished game ids are deleted).
 */
export function replaceAchievementCachePayloads(games: Record<string, unknown>): void {
  const db = openDb("achievements");
  withTransaction(db, () => {
    const existing = new Map<string, unknown[]>();
    const cols = ["game_id", "steam_app_id", "payload_json", "last_synced", "source", "provider_id"];
    for (const row of prepare(
      "achievements",
      `SELECT ${cols.join(", ")} FROM achievements_cache`,
    ).all() as Row[]) {
      const gameId = typeof row.game_id === "string" ? row.game_id : "";
      if (!gameId) continue;
      existing.set(gameId, cols.map((col) => row[col] ?? null));
    }
    const upsert = prepare("achievements", UPSERT_ACHIEVEMENT);
    const seen = new Set<string>();
    for (const [gameId, raw] of Object.entries(games)) {
      const data = (raw ?? {}) as Row;
      const params = bindAchievement(gameId, data, raw);
      seen.add(gameId);
      const stored = existing.get(gameId);
      if (!stored || !boundParamsEqual(stored, params)) upsert.run(...params);
    }
    const remove = prepare("achievements", "DELETE FROM achievements_cache WHERE game_id = ?");
    for (const gameId of existing.keys()) {
      if (!seen.has(gameId)) remove.run(gameId);
    }
  });
}
