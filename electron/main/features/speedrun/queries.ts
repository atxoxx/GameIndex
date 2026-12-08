/**
 * Cached speedrun.com queries for the game-detail card and modal.
 *
 * Everything goes through the metadata cache under the `speedrun` namespace.
 * Read-through caching keeps the keyless, rate-limited API usable: a card
 * re-render is a memory hit, and a provider outage serves the last good value
 * instead of blanking the section.
 */
import type {
  SpeedrunCategory,
  SpeedrunGameBundle,
  SpeedrunGameSearchResult,
  SpeedrunHistory,
  SpeedrunHistoryPoint,
  SpeedrunLeaderboard,
  SpeedrunMatchKind,
  SpeedrunPersonalBest,
  SpeedrunPlatform,
  SpeedrunRun,
  SpeedrunRunEntry,
  SpeedrunSummary,
} from "../../../../src/types/speedrun";
import { cacheDelete, cacheGet, cached } from "../metadata/cache";
import { cleanGameName, normalizeTitle, titleSimilarity } from "../metadata/text";
import { apiGet, SpeedrunNotFoundError } from "./client";
import {
  parseGameBundle,
  parseGameSearchResult,
  parseLeaderboard,
  parsePersonalBests,
  parseRecordGroups,
  parseRuns,
  type SpeedrunRecordGroup,
} from "./parse";
import { resolveSpeedrunGame } from "./resolve";

const SPEEDRUN_NAMESPACE = "speedrun";
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

export const SPEEDRUN_TTL = {
  /** Title → game id match (auto). */
  lookup: 7 * DAY_MS,
  /** Game bundle: game + categories + levels + platforms/regions/moderators. */
  game: DAY_MS,
  /** Per-game records, leaderboards and verified run history. */
  records: 6 * HOUR_MS,
  /** A user's personal bests for one game. */
  personalBests: HOUR_MS,
  /** Game search results. */
  search: HOUR_MS,
} as const;

export interface SpeedrunSummaryOptions {
  gameName: string;
  steamAppId?: number | null;
  speedrunGameId?: string | null;
  username?: string | null;
  refresh?: boolean;
}

export interface SpeedrunLeaderboardOptions {
  gameId: string;
  categoryId: string;
  levelId?: string | null;
  top?: number | null;
  platform?: string | null;
  emulators?: boolean | null;
  timing?: string | null;
  videoOnly?: boolean | null;
  refresh?: boolean;
}

export interface SpeedrunHistoryOptions {
  gameId: string;
  categoryId: string;
  levelId?: string | null;
  max?: number | null;
  refresh?: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function cleanId(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Fresh cache hit → loader; on loader failure, the newest value in the same
 * key (ignoring TTL) so an outage never blanks a card that already had data.
 */
async function readWithStale<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const fresh = cacheGet<T>(SPEEDRUN_NAMESPACE, key, ttlMs);
  if (fresh !== undefined) return fresh;
  try {
    return await cached<T>(SPEEDRUN_NAMESPACE, key, ttlMs, loader);
  } catch (error) {
    const stale = cacheGet<T>(SPEEDRUN_NAMESPACE, key, Number.MAX_SAFE_INTEGER);
    if (stale !== undefined) {
      console.warn(`[speedrun] serving stale cache for ${key}`);
      return stale;
    }
    throw error;
  }
}

function platformMapOf(bundle: SpeedrunGameBundle): Map<string, SpeedrunPlatform> {
  return new Map(
    bundle.game.platforms.map(
      (platform): [string, SpeedrunPlatform] => [platform.id, platform],
    ),
  );
}

/** Platform names are not embedded in leaderboards/runs; reuse the bundle. */
function cachedPlatformMap(
  gameId: string,
): Map<string, SpeedrunPlatform> | undefined {
  const bundle = cacheGet<SpeedrunGameBundle>(
    SPEEDRUN_NAMESPACE,
    `bundle:${gameId}`,
    SPEEDRUN_TTL.game,
  );
  return bundle ? platformMapOf(bundle) : undefined;
}

/**
 * A modal opens the bundle and its first leaderboard together. Wait for the
 * bundle when the map is not cached yet so run platforms are named instead of
 * showing blank on the first open.
 */
async function platformsForRuns(
  gameId: string,
): Promise<Map<string, SpeedrunPlatform> | undefined> {
  const cached =
    cachedPlatformMap(gameId) ??
    (() => {
      const stale = cacheGet<SpeedrunGameBundle>(
        SPEEDRUN_NAMESPACE,
        `bundle:${gameId}`,
        Number.MAX_SAFE_INTEGER,
      );
      return stale ? platformMapOf(stale) : undefined;
    })();
  if (cached) return cached;
  try {
    return platformMapOf(await getSpeedrunBundle(gameId));
  } catch {
    return undefined;
  }
}

export async function getSpeedrunBundle(
  gameId: string,
  refresh = false,
): Promise<SpeedrunGameBundle> {
  const id = cleanId(gameId);
  if (!id) throw new Error("Speedrun game id is required — link a game first");

  const key = `bundle:${id}`;
  if (refresh) cacheDelete(SPEEDRUN_NAMESPACE, key);
  try {
    return await readWithStale(key, SPEEDRUN_TTL.game, async () => {
      const raw = await apiGet<unknown>(`/games/${encode(id)}`, {
        embed: "categories,levels,platforms,regions,moderators,variables",
      });
      const bundle = parseGameBundle(raw);
      if (!bundle) {
        throw new Error(
          `speedrun.com returned an unreadable game payload for ${id} — try again later`,
        );
      }
      return bundle;
    });
  } catch (error) {
    if (error instanceof SpeedrunNotFoundError) {
      throw new SpeedrunNotFoundError(
        `speedrun.com has no game with id ${id} — clear the manual link or pick another game`,
      );
    }
    throw error;
  }
}

async function getRecords(
  gameId: string,
  refresh: boolean,
  platforms?: Map<string, SpeedrunPlatform>,
): Promise<SpeedrunRecordGroup[]> {
  const key = `records:${gameId}`;
  if (refresh) cacheDelete(SPEEDRUN_NAMESPACE, key);
  return readWithStale(key, SPEEDRUN_TTL.records, async () => {
    const raw = await apiGet<unknown>(`/games/${encode(gameId)}/records`, {
      top: 3,
      max: 200,
      scope: "full-game",
      miscellaneous: "no",
      embed: "players",
    });
    return parseRecordGroups(raw, platforms);
  });
}

export async function getSpeedrunLeaderboard(
  options: SpeedrunLeaderboardOptions,
): Promise<SpeedrunLeaderboard> {
  const gameId = cleanId(options.gameId);
  const categoryId = cleanId(options.categoryId);
  if (!gameId) throw new Error("Speedrun game id is required — link a game first");
  if (!categoryId) throw new Error("Speedrun category id is required — pick a category");

  const levelId = cleanId(options.levelId);
  // `top` counts leaderboard places, and the modal grows it as the user
  // scrolls. 500 is a safety cap, not an API limit.
  const top = clamp(options.top ?? 10, 1, 500);
  const platform = cleanId(options.platform);
  const timing = cleanId(options.timing);
  const emulators = options.emulators ?? null;
  const videoOnly = Boolean(options.videoOnly);

  const key = [
    "leaderboard",
    gameId,
    categoryId,
    levelId || "-",
    top,
    platform || "-",
    emulators === null ? "-" : emulators ? "1" : "0",
    timing || "-",
    videoOnly ? "1" : "0",
  ].join(":");

  if (options.refresh) cacheDelete(SPEEDRUN_NAMESPACE, key);

  const path = levelId
    ? `/leaderboards/${encode(gameId)}/level/${encode(levelId)}/${encode(categoryId)}`
    : `/leaderboards/${encode(gameId)}/category/${encode(categoryId)}`;

  const platforms = await platformsForRuns(gameId);
  try {
    return await readWithStale(key, SPEEDRUN_TTL.records, async () => {
      const raw = await apiGet<unknown>(path, {
        top,
        embed: "players",
        platform: platform || undefined,
        emulators: emulators === null ? undefined : emulators ? "true" : "false",
        timing: timing || undefined,
        "video-only": videoOnly ? "true" : undefined,
      });
      const leaderboard = parseLeaderboard(raw, {
        timing: timing || null,
        videoOnly,
        platforms,
      });
      if (!leaderboard) {
        throw new Error(
          "speedrun.com returned an unreadable leaderboard — try another category or refresh",
        );
      }
      return leaderboard;
    });
  } catch (error) {
    if (error instanceof SpeedrunNotFoundError) {
      throw new Error(
        "speedrun.com leaderboard not found — pick another category or clear the filters",
      );
    }
    throw error;
  }
}

function playerKey(run: SpeedrunRun): string {
  const players = run.players
    .map((player) => player.id ?? `guest:${player.name}`)
    .sort();
  return players.length > 0 ? players.join("|") : run.id;
}

/** A later verified run by the same player/team that is faster obsoletes this one. */
function markObsolete(runs: SpeedrunRun[]): void {
  const bestLater = new Map<string, number>();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (!run) continue;
    const time = run.times.primary;
    if (!Number.isFinite(time) || time <= 0) continue;
    const key = playerKey(run);
    const later = bestLater.get(key);
    if (later !== undefined && time > later) run.obsolete = true;
    if (later === undefined || time < later) bestLater.set(key, time);
  }
}

function progressionOf(runs: SpeedrunRun[]): SpeedrunHistoryPoint[] {
  const progression: SpeedrunHistoryPoint[] = [];
  let best = Number.POSITIVE_INFINITY;
  for (const run of runs) {
    const time = run.times.primary;
    if (!Number.isFinite(time) || time <= 0 || time >= best) continue;
    const date = run.date ?? run.submitted;
    if (!date) continue;
    const at = Date.parse(date);
    if (Number.isNaN(at)) continue;
    best = time;
    progression.push({ at, time, run });
  }
  return progression;
}

export async function getSpeedrunHistory(
  options: SpeedrunHistoryOptions,
): Promise<SpeedrunHistory> {
  const gameId = cleanId(options.gameId);
  const categoryId = cleanId(options.categoryId);
  if (!gameId) throw new Error("Speedrun game id is required — link a game first");
  if (!categoryId) throw new Error("Speedrun category id is required — pick a category");

  const levelId = cleanId(options.levelId);
  const max = clamp(options.max ?? 200, 1, 200);
  const key = `history:${gameId}:${categoryId}:${levelId || "-"}:${max}`;

  if (options.refresh) cacheDelete(SPEEDRUN_NAMESPACE, key);

  const platforms = await platformsForRuns(gameId);
  try {
    return await readWithStale(key, SPEEDRUN_TTL.records, async () => {
      const raw = await apiGet<unknown>("/runs", {
        game: gameId,
        category: categoryId,
        level: levelId || undefined,
        status: "verified",
        orderby: "date",
        direction: "asc",
        max,
        embed: "players,platform",
      });
      const runs = parseRuns(raw, platforms);
      markObsolete(runs);
      return {
        runs,
        progression: progressionOf(runs),
        fetched: runs.length,
        // speedrun.com caps the page, so a full page may hide older runs.
        truncated: runs.length >= max,
      } satisfies SpeedrunHistory;
    });
  } catch (error) {
    if (error instanceof SpeedrunNotFoundError) {
      throw new Error(
        "speedrun.com has no run history for that category — pick another category or level",
      );
    }
    throw error;
  }
}

export async function getSpeedrunPersonalBests(
  username: string,
  gameId: string,
  refresh = false,
): Promise<SpeedrunPersonalBest[]> {
  const user = username.trim();
  const id = cleanId(gameId);
  if (!user) throw new Error("A speedrun.com username is required — add one in settings");
  if (!id) throw new Error("Speedrun game id is required — link a game first");

  const key = `personal-bests:${user.toLowerCase()}:${id}`;
  if (refresh) cacheDelete(SPEEDRUN_NAMESPACE, key);

  const platforms = await platformsForRuns(id);
  try {
    return await readWithStale(key, SPEEDRUN_TTL.personalBests, async () => {
      const raw = await apiGet<unknown>(`/users/${encode(user)}/personal-bests`, {
        game: id,
        embed: "category,players",
      });
      return parsePersonalBests(raw, platforms);
    });
  } catch (error) {
    if (error instanceof SpeedrunNotFoundError) {
      throw new Error(
        `speedrun.com has no user named "${user}" — check the username in settings`,
      );
    }
    throw error;
  }
}

/** Search speedrun.com games by title; `max` is clamped to the API's useful range. */
export async function searchSpeedrunGames(
  query: string,
  max = 20,
  refresh = false,
): Promise<SpeedrunGameSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const limit = clamp(max, 1, 100);
  const searchTerm = cleanGameName(trimmed).trim() || trimmed;
  const key = `search:${normalizeTitle(trimmed) || trimmed.toLowerCase()}:${limit}`;
  if (refresh) cacheDelete(SPEEDRUN_NAMESPACE, key);

  const raw = await readWithStale(key, SPEEDRUN_TTL.search, () =>
    apiGet<unknown>("/games", { name: searchTerm, max: limit }),
  );

  const cleaned = cleanGameName(trimmed);
  const results: SpeedrunGameSearchResult[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    // Similarity is computed locally so the renderer can rank/filter hits.
    const parsed = parseGameSearchResult(entry, 0);
    if (!parsed) continue;
    const similarity = Math.max(
      titleSimilarity(trimmed, parsed.name),
      cleaned ? titleSimilarity(cleaned, parsed.name) : 0,
    );
    results.push({ ...parsed, similarity });
  }

  results.sort(
    (a, b) =>
      b.similarity - a.similarity ||
      (b.released ?? 0) - (a.released ?? 0) ||
      a.name.localeCompare(b.name),
  );
  return results;
}

/** Featured category: Any% first, otherwise the first non-miscellaneous full-game category. */
export function pickFeaturedCategory(
  categories: SpeedrunCategory[],
): SpeedrunCategory | null {
  const perGame = categories.filter((category) => category.type === "per-game");
  const anyPercent = perGame.find((category) => {
    const name = category.name.trim().toLowerCase();
    return name === "any%" || name === "any" || normalizeTitle(category.name) === "any";
  });
  return (
    anyPercent ??
    perGame.find((category) => !category.miscellaneous) ??
    perGame[0] ??
    categories.find((category) => !category.miscellaneous) ??
    categories[0] ??
    null
  );
}

function entriesForCategory(
  groups: SpeedrunRecordGroup[],
  categoryId: string,
): SpeedrunRunEntry[] {
  return groups
    .filter((group) => group.categoryId === categoryId)
    .flatMap((group) => group.runs)
    .sort(
      (a, b) => a.place - b.place || a.run.times.primary - b.run.times.primary,
    );
}

function lastRecordDate(groups: SpeedrunRecordGroup[]): string | null {
  let latest: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const group of groups) {
    for (const entry of group.runs) {
      const date = entry.run.date ?? entry.run.submitted;
      if (!date) continue;
      const ms = Date.parse(date);
      if (Number.isNaN(ms)) {
        if (!latest) latest = date;
        continue;
      }
      if (ms > latestMs) {
        latestMs = ms;
        latest = date;
      }
    }
  }
  return latest;
}

function latestRunDate(entries: SpeedrunRunEntry[]): string | null {
  let latest: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const entry of entries) {
    const date = entry.run.date ?? entry.run.submitted;
    if (!date) continue;
    const ms = Date.parse(date);
    if (Number.isNaN(ms)) {
      if (!latest) latest = date;
      continue;
    }
    if (ms > latestMs) {
      latestMs = ms;
      latest = date;
    }
  }
  return latest;
}

function emptySummary(
  status: SpeedrunSummary["status"],
  match: SpeedrunMatchKind,
  fetchedAt: number,
  error: string | null,
): SpeedrunSummary {
  return {
    status,
    game: null,
    featuredCategory: null,
    worldRecord: null,
    personalBest: null,
    topRuns: [],
    categoryCount: 0,
    recordCount: 0,
    lastRecordDate: null,
    match,
    error,
    fetchedAt,
  };
}

export async function getSpeedrunSummary(
  options: SpeedrunSummaryOptions,
): Promise<SpeedrunSummary> {
  const fetchedAt = Date.now();
  const gameName = options.gameName.trim();
  if (!gameName) {
    return emptySummary(
      "error",
      "none",
      fetchedAt,
      "Speedrun lookup needs a game name — open this card from a library game",
    );
  }

  let match: SpeedrunMatchKind = "none";
  try {
    const resolved = await resolveSpeedrunGame(
      {
        gameName,
        steamAppId: options.steamAppId ?? null,
        speedrunGameId: options.speedrunGameId ?? null,
        refresh: options.refresh,
      },
      searchSpeedrunGames,
      SPEEDRUN_TTL.lookup,
    );
    match = resolved.match;
    if (!resolved.gameId) return emptySummary("not_found", match, fetchedAt, null);

    const bundle = await getSpeedrunBundle(resolved.gameId, options.refresh);
    const fullGameCategories = bundle.categories.filter(
      (category) => category.type === "per-game",
    );
    if (fullGameCategories.length === 0) {
      return emptySummary("not_found", match, fetchedAt, null);
    }
    const platforms = platformMapOf(bundle);
    const featured = pickFeaturedCategory(fullGameCategories);

    let records: SpeedrunRecordGroup[] = [];
    try {
      records = await getRecords(resolved.gameId, Boolean(options.refresh), platforms);
    } catch {
      // The bundle still makes a useful card without records.
      records = [];
    }

    let topRuns = featured ? entriesForCategory(records, featured.id).slice(0, 3) : [];
    if (featured && topRuns.length === 0) {
      try {
        const leaderboard = await getSpeedrunLeaderboard({
          gameId: resolved.gameId,
          categoryId: featured.id,
          top: 3,
          refresh: options.refresh,
        });
        topRuns = leaderboard.runs.slice(0, 3);
      } catch {
        topRuns = [];
      }
    }

    let personalBest: SpeedrunPersonalBest | null = null;
    if (options.username?.trim()) {
      try {
        const bests = await getSpeedrunPersonalBests(
          options.username.trim(),
          resolved.gameId,
          options.refresh,
        );
        personalBest =
          (featured
            ? bests.find(
                (best) =>
                  best.run.categoryId === featured.id && !best.run.levelId,
              )
            : undefined) ?? null;
      } catch {
        // A bad/unknown username must not hide the rest of the card.
        personalBest = null;
      }
    }

    // The records endpoint returns one record (top run) per category, so the
    // count is categories that actually have a verified full-game record.
    const recordCount =
      records.length > 0
        ? records.filter((group) => group.runs.length > 0).length
        : topRuns.length > 0
          ? 1
          : 0;

    return {
      status: "ok",
      game: {
        id: bundle.game.id,
        name: bundle.game.name,
        abbreviation: bundle.game.abbreviation,
        weblink: bundle.game.weblink,
        released: bundle.game.released,
        releaseDate: bundle.game.releaseDate,
        coverUrl: bundle.game.coverUrl,
        platforms: bundle.game.platforms,
        ruleset: bundle.game.ruleset,
      },
      featuredCategory: featured,
      worldRecord: topRuns[0]?.run ?? null,
      personalBest,
      topRuns,
      categoryCount: fullGameCategories.length,
      recordCount,
      lastRecordDate: lastRecordDate(records) ?? latestRunDate(topRuns),
      match,
      error: null,
      fetchedAt,
    };
  } catch (error) {
    if (error instanceof SpeedrunNotFoundError) {
      return emptySummary("not_found", match, fetchedAt, null);
    }
    return emptySummary("error", match, fetchedAt, errorText(error));
  }
}
