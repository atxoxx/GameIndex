/**
 * Row-sized persistence for `achievements_cache`.
 *
 * The codec's full save remains the import/replacement path. Interactive syncs
 * use these writers so updating one game (or a provider batch) never rewrites
 * every other achievement payload in the database.
 */
import { openDb, prepare, withTransaction } from "./sqlite";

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

/** Full codec save: replace every row in one transaction. */
export function replaceAchievementCachePayloads(games: Record<string, unknown>): void {
  const db = openDb("achievements");
  withTransaction(db, () => {
    prepare("achievements", "DELETE FROM achievements_cache").run();
    const insert = prepare("achievements", INSERT_ACHIEVEMENT);
    for (const [gameId, raw] of Object.entries(games)) {
      const data = (raw ?? {}) as Row;
      insert.run(...bindAchievement(gameId, data, raw));
    }
  });
}
