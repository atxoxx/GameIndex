/**
 * Achievements cache + achievement-links persistence.
 *
 * Port of `src-tauri/src/db/achievements.rs` and
 * `src-tauri/src/db/achievement_links.rs` onto the shared SQLite store. The
 * Rust build kept one row per game in SQLite; this port does the same:
 *
 *   achievements.db   achievements_cache      `{ version, games: { <gameId>: GameAchievementData } }`
 *   achievements.db   achievement_links       `{ version, links: { <gameId>: { <source>: AchievementLink } } }`
 *
 * Write rules are the Rust ones, because the renderer depends on them:
 *
 *  • a re-sync can never relock an achievement already cached for the same
 *    source (unlocks are unioned, earliest unlock time wins);
 *  • an empty re-sync over a non-empty row of the same source is skipped, so a
 *    transient Steam hiccup cannot wipe a good list;
 *  • switching a game's source (e.g. steam → manual) replaces the row instead
 *    of inheriting another provider's unlock flags.
 *
 * Links are separate from the cache: a game may hold several source identities
 * at once, and the `manual` link also carries the persisted manual-unlock map.
 */
import type {
  Achievement,
  AchievementLink,
  AchievementSource,
  GameAchievementData,
} from "../../../../src/types/game";
import { achievementLinksCodec, achievementsCacheCodec } from "../../state/db/codecs";
import {
  deleteAchievementCachePayload,
  deleteAchievementCachePayloads,
  getAchievementCachePayload,
  listAchievementCacheRowSizes,
  upsertAchievementCachePayloads,
  type AchievementCacheWrite,
} from "../../state/db/achievements";
import { createSqliteStore } from "../../state/sqliteStore";
import { apiNameKey, clampPercent, normalizeLastSynced, nowSeconds } from "./util";

const SOURCES: readonly AchievementSource[] = ["steam", "retro", "manual", "gog", "epic"];

function isSource(value: unknown): value is AchievementSource {
  return typeof value === "string" && (SOURCES as readonly string[]).includes(value);
}

function num(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function optionalStr(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// ── Payload normalization ─────────────────────────────────────────────

function normalizeAchievement(raw: unknown): Achievement | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const apiName = str(row.apiName).trim();
  if (!apiName) return null;
  return {
    apiName,
    displayName: str(row.displayName),
    description: str(row.description),
    icon: str(row.icon),
    iconGray: str(row.iconGray),
    achieved: row.achieved === true,
    unlockTime: Math.max(0, Math.trunc(num(row.unlockTime))),
    percent: clampPercent(num(row.percent)),
  };
}

/** Recompute the counters from the row list (the renders trust these). */
function withCounts(data: GameAchievementData): GameAchievementData {
  const total = data.achievements.length;
  const unlocked = data.achievements.reduce((count, a) => count + (a.achieved ? 1 : 0), 0);
  return { ...data, total, unlocked, locked: total - unlocked };
}

export function normalizeGameData(
  raw: unknown,
  fallbackSource: AchievementSource = "steam",
): GameAchievementData | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const achievements: Achievement[] = [];
  if (Array.isArray(row.achievements)) {
    for (const entry of row.achievements) {
      const normalized = normalizeAchievement(entry);
      if (normalized) achievements.push(normalized);
    }
  }
  const lastSynced = normalizeLastSynced(num(row.lastSynced));
  return withCounts({
    steamAppId: Math.max(0, Math.trunc(num(row.steamAppId))),
    achievements,
    total: 0,
    unlocked: 0,
    locked: 0,
    lastSynced: lastSynced > 0 ? lastSynced : undefined,
    source: isSource(row.source) ? row.source : fallbackSource,
    providerId: optionalStr(row.providerId),
  });
}

function normalizeDocument(raw: unknown): AchievementsDocument {
  const doc = (raw ?? {}) as Record<string, unknown>;
  const games: Record<string, GameAchievementData> = {};
  const source = doc.games;
  if (source && typeof source === "object" && !Array.isArray(source)) {
    for (const [gameId, value] of Object.entries(source as Record<string, unknown>)) {
      const normalized = normalizeGameData(value);
      if (normalized) games[gameId] = normalized;
    }
  }
  return { version: 1, games };
}

export interface AchievementsDocument {
  version: number;
  games: Record<string, GameAchievementData>;
}

const cacheStore = createSqliteStore<AchievementsDocument>({
  domain: "achievements",
  document: "achievements",
  createDefault: () => ({ version: 1, games: {} }),
  normalize: normalizeDocument,
  codec: achievementsCacheCodec,
});

// ── Cache reads ───────────────────────────────────────────────────────

export function listCachedGames(): Record<string, GameAchievementData> {
  return cacheStore.read().games;
}

/**
 * Parse the whole cache into memory once, off the click path. The first
 * read otherwise pays the SELECT + per-game JSON.parse synchronously inside
 * whichever command lands first (boot-idle overview, or a rushed game-page
 * achievements read), stalling every other IPC behind it.
 */
export function warmAchievementsCache(): void {
  cacheStore.read();
}

export function getCachedGame(gameId: string): GameAchievementData | null {
  return cacheStore.read().games[gameId] ?? null;
}

/**
 * Find the cached payload for a Steam appid (Steam rows only — retrospective
 * and manual payloads use the provider id, not `steamAppId`).
 */
export function findCachedBySteamAppId(
  steamAppId: number,
): { gameId: string; data: GameAchievementData } | null {
  if (!steamAppId || steamAppId <= 0) return null;
  for (const [gameId, data] of Object.entries(cacheStore.read().games)) {
    if (data.source === "steam" && data.steamAppId === steamAppId) {
      return { gameId, data };
    }
  }
  return null;
}

// ── Cache writes ──────────────────────────────────────────────────────

export interface UpsertOptions {
  /** Defaults to the payload's own `source`, else "steam". */
  source?: AchievementSource;
  providerId?: string | null;
  steamAppId?: number;
  /** Unix ms; defaults to the payload's `lastSynced`. */
  lastSynced?: number;
}

/** Previously-achieved lookup: uppercased api name → unlock seconds. */
function achievedMap(data: GameAchievementData | null): Map<string, number> {
  const map = new Map<string, number>();
  for (const a of data?.achievements ?? []) {
    if (a.achieved) map.set(apiNameKey(a.apiName), a.unlockTime);
  }
  return map;
}

/**
 * Apply the never-relock union to `incoming` (mutating its rows) and return the
 * merged payload. Returns `null` when the write must be skipped.
 */
function mergePayload(
  existing: GameAchievementData | null,
  incoming: GameAchievementData,
  source: AchievementSource,
): GameAchievementData | null {
  if (!existing || existing.source !== source) {
    return withCounts({ ...incoming, source });
  }

  if (incoming.achievements.length === 0 && existing.achievements.length > 0) {
    return null;
  }

  const previous = achievedMap(existing);
  if (previous.size === 0) return withCounts({ ...incoming, source });

  for (const achievement of incoming.achievements) {
    const previousTime = previous.get(apiNameKey(achievement.apiName));
    if (previousTime === undefined) continue;
    achievement.achieved = true;
    // Preserve the earliest known unlock time.
    if (achievement.unlockTime === 0) achievement.unlockTime = previousTime;
    else if (previousTime > 0) achievement.unlockTime = Math.min(achievement.unlockTime, previousTime);
  }
  return withCounts({ ...incoming, source });
}

export interface AchievementGameUpsert {
  gameId: string;
  payload: GameAchievementData;
  options?: UpsertOptions;
}

function upsertGamesWithCount(
  entries: readonly AchievementGameUpsert[],
): { results: Record<string, GameAchievementData>; written: number } {
  const results = new Map<string, GameAchievementData>();
  const writes = new Map<string, AchievementCacheWrite>();

  for (const entry of entries) {
    const { gameId, payload } = entry;
    const options = entry.options ?? {};
    const existing =
      results.get(gameId) ?? normalizeGameData(getAchievementCachePayload(gameId));
    const source = options.source ?? payload.source ?? existing?.source ?? "steam";
    const steamAppId =
      options.steamAppId !== undefined ? options.steamAppId : payload.steamAppId;
    const providerId =
      options.providerId !== undefined ? options.providerId : payload.providerId ?? null;
    const lastSyncedValue =
      options.lastSynced !== undefined ? options.lastSynced : payload.lastSynced ?? 0;
    const lastSynced = normalizeLastSynced(lastSyncedValue);

    const incoming = withCounts({
      ...payload,
      achievements: payload.achievements.map((achievement) => ({ ...achievement })),
      steamAppId: Math.max(0, Math.trunc(steamAppId || 0)),
      source,
      providerId: providerId ?? undefined,
      lastSynced: lastSynced > 0 ? lastSynced : payload.lastSynced,
    });

    const merged = mergePayload(existing ?? null, incoming, source);
    if (!merged) {
      if (existing) results.set(gameId, existing);
      continue;
    }
    results.set(gameId, merged);
    writes.set(gameId, { gameId, data: merged as unknown as Record<string, unknown> });
  }

  let written = 0;
  if (writes.size > 0) {
    written = upsertAchievementCachePayloads([...writes.values()]);
    cacheStore.mutateCache((doc) => {
      doc.version = 1;
      for (const [gameId, data] of results) doc.games[gameId] = data;
      return doc;
    });
  }
  return { results: Object.fromEntries(results), written };
}

/**
 * Persist a provider batch with one transaction. Merge rules are evaluated
 * against the targeted stored rows, then only changed game rows are written.
 */
export function upsertGames(
  entries: readonly AchievementGameUpsert[],
): Record<string, GameAchievementData> {
  return upsertGamesWithCount(entries).results;
}

/** Persist one game's payload, applying the shared write rules. */
export function upsertGame(
  gameId: string,
  payload: GameAchievementData,
  options: UpsertOptions = {},
): GameAchievementData {
  const result = upsertGames([{ gameId, payload, options }])[gameId];
  if (!result) throw new Error(`Could not persist achievements for "${gameId}".`);
  return result;
}

function parseGamePayload(gameId: string, json: string): GameAchievementData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new Error(
      `Could not parse the achievement payload for "${gameId}": ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const data = normalizeGameData(parsed);
  if (!data) throw new Error(`The achievement payload for "${gameId}" is not an object.`);
  return data;
}

/** `save_achievement`: the renderer ships the payload as a JSON string. */
export function saveGamePayload(gameId: string, json: string): void {
  const data = parseGamePayload(gameId, json);
  upsertGame(gameId, data, {
    source: data.source ?? "steam",
    providerId: data.providerId ?? null,
    steamAppId: data.steamAppId,
    lastSynced: data.lastSynced ?? 0,
  });
}

export interface AchievementGamePayload {
  gameId: string;
  /** The same JSON string accepted by `save_achievement`. */
  data: string;
}

/**
 * Validate every renderer payload before touching SQLite, then merge and write
 * the whole batch through the row repository's single transaction.
 */
export function saveGamePayloads(entries: readonly AchievementGamePayload[]): number {
  const updates: AchievementGameUpsert[] = entries.map(({ gameId, data }) => {
    const id = gameId.trim();
    if (!id) throw new Error("Achievement batch entries need a non-empty `gameId`.");
    const payload = parseGamePayload(id, data);
    return {
      gameId: id,
      payload,
      options: {
        source: payload.source ?? "steam",
        providerId: payload.providerId ?? null,
        steamAppId: payload.steamAppId,
        lastSynced: payload.lastSynced ?? 0,
      },
    };
  });
  return upsertGamesWithCount(updates).written;
}

/**
 * `save_achievements_cache`: replace the whole `{ games: { … } }` blob.
 * Every valid payload is authoritative, including non-empty maps: games absent
 * from the payload are removed. The frontend's `clearCache()` ships `{"games":{}}`.
 */
export function replaceCacheFromPayload(json: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new Error(
      `Could not parse the achievements cache: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const games = (parsed as { games?: unknown } | null)?.games;
  if (!games || typeof games !== "object" || Array.isArray(games)) {
    throw new Error('The achievements cache payload needs a "games" object.');
  }

  const replacement: Record<string, GameAchievementData> = {};
  for (const [gameId, value] of Object.entries(games as Record<string, unknown>)) {
    const incoming = normalizeGameData(value);
    if (incoming) replacement[gameId] = incoming;
  }
  // The codec's full save replaces every row in one repository transaction.
  cacheStore.write({ version: 1, games: replacement });
}

/** `load_achievements_cache`: the same shape the renderer expects. */
export function cachePayload(): { games: Record<string, GameAchievementData> } {
  const doc = cacheStore.read();
  const games: Record<string, GameAchievementData> = {};
  for (const [gameId, data] of Object.entries(doc.games)) games[gameId] = data;
  return { games };
}

export function deleteCachedGame(gameId: string): void {
  if (deleteAchievementCachePayload(gameId) === 0) return;
  cacheStore.mutateCache((doc) => {
    delete doc.games[gameId];
    return doc;
  });
}

export function clearCache(): void {
  cacheStore.write({ version: 1, games: {} });
}

export interface AchievementCachePruneResult {
  count: number;
  bytes: number;
}

function orphanedCacheRows(knownGameIds: ReadonlySet<string>): {
  ids: string[];
  bytes: number;
} {
  const ids: string[] = [];
  let bytes = 0;
  for (const row of listAchievementCacheRowSizes()) {
    if (!row.gameId || knownGameIds.has(row.gameId)) continue;
    ids.push(row.gameId);
    bytes += row.bytes;
  }
  return { ids, bytes };
}

/** Read-only preview of achievement payloads whose game row is gone. */
export function previewOrphanedAchievementCache(
  knownGameIds: ReadonlySet<string>,
): AchievementCachePruneResult {
  const rows = orphanedCacheRows(knownGameIds);
  return { count: rows.ids.length, bytes: rows.bytes };
}

/**
 * Delete achievement payloads for games that no longer exist in the library.
 * Live games keep their cached achievements, so opening them stays instant.
 */
export function pruneOrphanedAchievementCache(
  knownGameIds: ReadonlySet<string>,
): AchievementCachePruneResult {
  const rows = orphanedCacheRows(knownGameIds);
  if (rows.ids.length === 0) return { count: 0, bytes: 0 };
  deleteAchievementCachePayloads(rows.ids);
  cacheStore.mutateCache((doc) => {
    for (const gameId of rows.ids) delete doc.games[gameId];
    return doc;
  });
  return { count: rows.ids.length, bytes: rows.bytes };
}

// ── Achievement links ─────────────────────────────────────────────────

interface LinksDocument {
  version: number;
  links: Record<string, Record<string, AchievementLink>>;
}

function normalizeManualUnlocks(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const time = Math.trunc(num(value));
    if (key && time > 0) out[key] = time;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeLink(raw: unknown): AchievementLink | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const gameId = str(row.gameId);
  const source = isSource(row.source) ? row.source : null;
  if (!gameId || !source) return null;
  return {
    gameId,
    source,
    providerId: optionalStr(row.providerId) ?? null,
    displayName: optionalStr(row.displayName) ?? null,
    sourceUrl: optionalStr(row.sourceUrl) ?? null,
    manualUnlocks: normalizeManualUnlocks(row.manualUnlocks) ?? null,
    createdAt: Math.max(0, Math.trunc(num(row.createdAt))),
    updatedAt: Math.max(0, Math.trunc(num(row.updatedAt))),
  };
}

function normalizeLinksDocument(raw: unknown): LinksDocument {
  const doc = (raw ?? {}) as Record<string, unknown>;
  const links: Record<string, Record<string, AchievementLink>> = {};
  const source = doc.links;
  if (source && typeof source === "object" && !Array.isArray(source)) {
    for (const [gameId, value] of Object.entries(source as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const bySource: Record<string, AchievementLink> = {};
      for (const link of Object.values(value as Record<string, unknown>)) {
        const normalized = normalizeLink(link);
        if (normalized && normalized.gameId === gameId) bySource[normalized.source] = normalized;
      }
      if (Object.keys(bySource).length > 0) links[gameId] = bySource;
    }
  }
  return { version: 1, links };
}

const linksStore = createSqliteStore<LinksDocument>({
  domain: "achievements",
  document: "achievement-links",
  createDefault: () => ({ version: 1, links: {} }),
  normalize: normalizeLinksDocument,
  codec: achievementLinksCodec,
});

/** `achievement_links_list`: `{ <gameId>: AchievementLink[] }`. */
export function listAllLinks(): Record<string, AchievementLink[]> {
  const out: Record<string, AchievementLink[]> = {};
  for (const [gameId, bySource] of Object.entries(linksStore.read().links)) {
    out[gameId] = Object.values(bySource).sort((a, b) => a.source.localeCompare(b.source));
  }
  return out;
}

export function getLinksForGame(gameId: string): AchievementLink[] {
  return Object.values(linksStore.read().links[gameId] ?? {}).sort((a, b) =>
    a.source.localeCompare(b.source),
  );
}

export function getLink(gameId: string, source: AchievementSource): AchievementLink | null {
  return linksStore.read().links[gameId]?.[source] ?? null;
}

/**
 * Upsert one link. `createdAt` is only set on insert (preserved on conflict);
 * `updatedAt` is always refreshed, mirroring the SQL `ON CONFLICT` clause.
 */
export function upsertLink(input: AchievementLink): AchievementLink {
  const existing = getLink(input.gameId, input.source);
  const now = nowSeconds();
  const link: AchievementLink = {
    gameId: input.gameId,
    source: input.source,
    providerId: input.providerId ?? null,
    displayName: input.displayName ?? null,
    sourceUrl: input.sourceUrl ?? null,
    manualUnlocks: input.manualUnlocks ?? null,
    createdAt: existing?.createdAt && existing.createdAt > 0 ? existing.createdAt : now,
    updatedAt: now,
  };
  linksStore.update((doc) => {
    doc.version = 1;
    const bySource = doc.links[link.gameId] ?? {};
    bySource[link.source] = link;
    doc.links[link.gameId] = bySource;
    return doc;
  });
  return link;
}

export function deleteLink(gameId: string, source: AchievementSource): void {
  const doc = linksStore.read();
  if (!doc.links[gameId]?.[source]) return;
  linksStore.update((current) => {
    const bySource = current.links[gameId];
    if (bySource) {
      delete bySource[source];
      if (Object.keys(bySource).length === 0) delete current.links[gameId];
    }
    return current;
  });
}

export function readManualUnlocks(
  gameId: string,
  source: AchievementSource,
): Record<string, number> {
  return getLink(gameId, source)?.manualUnlocks ?? {};
}

/**
 * Merge a fresh manual-unlock map into the persisted one. The union never
 * removes an already-unlocked achievement; a later save's value for an
 * existing key wins.
 */
export function updateManualUnlocks(
  gameId: string,
  source: AchievementSource,
  unlocks: Record<string, number>,
): Record<string, number> {
  const existing = getLink(gameId, source);
  const merged: Record<string, number> = { ...(existing?.manualUnlocks ?? {}) };
  for (const [apiName, unlockTime] of Object.entries(unlocks)) {
    const time = Math.trunc(unlockTime);
    if (apiName && time > 0) merged[apiName] = time;
  }
  if (existing) {
    upsertLink({ ...existing, manualUnlocks: merged });
  }
  return merged;
}
