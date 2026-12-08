/**
 * Resolve a library title to a speedrun.com game.
 *
 * A manual link always wins. Automatic matching searches by the cleaned title
 * and prefers an exact normalized name, then release-year proximity, and
 * refuses weak matches. Successful matches — including "no match" — are cached
 * for a week, so a card re-render never re-runs the search.
 */
import type { Game } from "../../../../src/types/game";
import type {
  SpeedrunGameSearchResult,
  SpeedrunMatchKind,
} from "../../../../src/types/speedrun";
import { cacheDelete, cacheGet, cached } from "../metadata/cache";
import {
  cleanGameName,
  extractYear,
  MIN_TITLE_SIMILARITY,
  normalizeTitle,
  stripYearMarker,
  titleSimilarity,
} from "../metadata/text";
import { listGamesSummary } from "../../state/libraryStore";

const MATCH_NAMESPACE = "speedrun";

/** Search function injected by `queries.ts` to avoid an import cycle. */
export type SpeedrunGameSearch = (
  query: string,
  max: number,
  refresh?: boolean,
) => Promise<SpeedrunGameSearchResult[]>;

export interface ResolveSpeedrunGameOptions {
  gameName: string;
  steamAppId?: number | null;
  speedrunGameId?: string | null;
  refresh?: boolean;
}

export interface ResolvedSpeedrunGame {
  gameId: string | null;
  match: SpeedrunMatchKind;
}

function numericYear(value: string | null): number | null {
  if (!value) return null;
  const year = Number.parseInt(value, 10);
  return Number.isFinite(year) ? year : null;
}

/** Release year for the same library row, preferring an exact Steam appid. */
function libraryYear(gameName: string, steamAppId?: number | null): number | null {
  try {
    const games = listGamesSummary();
    const normalized = normalizeTitle(stripYearMarker(gameName));

    let match: Game | null = null;
    if (steamAppId != null && Number.isFinite(steamAppId)) {
      match =
        games.find(
          (game) => typeof game.steamAppId === "number" && game.steamAppId === steamAppId,
        ) ?? null;
    }
    if (!match && normalized) {
      match = games.find((game) => normalizeTitle(game.name) === normalized) ?? null;
    }
    return match ? numericYear(extractYear(match.releaseDate ?? "")) : null;
  } catch {
    // The library store is best-effort context, never a reason to fail a card.
    return null;
  }
}

/**
 * Pick the best search hit. Exact normalized titles pass regardless of year;
 * every other hit must clear `MIN_TITLE_SIMILARITY` after a year penalty.
 */
export function pickBestMatch(
  results: SpeedrunGameSearchResult[],
  gameName: string,
  targetYear: number | null,
): SpeedrunGameSearchResult | null {
  const normalized = normalizeTitle(stripYearMarker(gameName));
  const cleaned = normalizeTitle(stripYearMarker(cleanGameName(gameName)));
  if (!normalized && !cleaned) return null;

  let best: { result: SpeedrunGameSearchResult; score: number; exact: boolean } | null =
    null;

  for (const result of results) {
    const candidate = normalizeTitle(result.name);
    const exact =
      candidate === normalized || (cleaned !== "" && candidate === cleaned);
    const similarity = Math.max(
      result.similarity,
      titleSimilarity(gameName, result.name),
      cleaned ? titleSimilarity(cleaned, result.name) : 0,
    );
    const releaseYear =
      result.released ?? numericYear(extractYear(result.releaseDate ?? ""));

    let score = similarity;
    if (targetYear !== null && releaseYear !== null) {
      const difference = Math.abs(targetYear - releaseYear);
      if (difference === 0) score += 0.1;
      else score -= Math.min(0.5, difference * 0.2);
    } else if (targetYear !== null) {
      // A candidate with no release date is a weaker match when we know ours.
      score -= 0.05;
    }

    if (!exact && score < MIN_TITLE_SIMILARITY) continue;
    if (
      !best ||
      score > best.score ||
      (score === best.score && exact && !best.exact) ||
      (score === best.score &&
        exact === best.exact &&
        result.similarity > best.result.similarity)
    ) {
      best = { result, score, exact };
    }
  }

  return best?.result ?? null;
}

function readWithStale<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const fresh = cacheGet<T>(MATCH_NAMESPACE, key, ttlMs);
  if (fresh !== undefined) return Promise.resolve(fresh);
  return cached<T>(MATCH_NAMESPACE, key, ttlMs, loader).catch((error: unknown) => {
    // A provider failure must not discard a usable previous match.
    const stale = cacheGet<T>(MATCH_NAMESPACE, key, Number.MAX_SAFE_INTEGER);
    if (stale !== undefined) return stale;
    throw error;
  });
}

/**
 * Resolve the game id to use for a summary card. Cached auto matches expire
 * after `lookupTtlMs`; a stale one is served when the search request fails.
 */
export async function resolveSpeedrunGame(
  options: ResolveSpeedrunGameOptions,
  search: SpeedrunGameSearch,
  lookupTtlMs: number,
): Promise<ResolvedSpeedrunGame> {
  const manual = options.speedrunGameId?.trim();
  if (manual) return { gameId: manual, match: "manual" };

  const gameName = options.gameName.trim();
  const query = cleanGameName(gameName).trim() || gameName;
  if (!query) return { gameId: null, match: "none" };

  // The cache key only needs the year written in the title; the library release
  // year is a scoring hint and is read inside the loader (cache-miss only), so
  // a cached match never scans the library.
  const titleYear = numericYear(extractYear(gameName));
  const key = `match:${normalizeTitle(stripYearMarker(gameName))}:${titleYear ?? ""}`;
  if (options.refresh) cacheDelete(MATCH_NAMESPACE, key);

  const id = await readWithStale<string | null>(key, lookupTtlMs, async () => {
    const year = libraryYear(gameName, options.steamAppId) ?? titleYear;
    const results = await search(query, 20, options.refresh);
    return pickBestMatch(results, gameName, year)?.id ?? null;
  });

  return id ? { gameId: id, match: "auto" } : { gameId: null, match: "none" };
}
