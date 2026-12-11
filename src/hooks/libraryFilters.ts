import type { Game, LibrarySource, PlayStatus } from "../types/game";
import { gameDisplayName, gameIsRecomp, gameIsVr, parsePlayTime } from "../types/game";
import { compareText } from "../utils/textCompare";

/** Status facets for the library filter sidebar. */
export type LibraryStatus = "all" | "installed" | "not_installed";

/** Sort order for the library grid. */
export type LibrarySort =
  | "alphabetical"
  | "date_added"
  | "most_played"
  | "recently_played"
  | "rating"
  | "shortest"
  | "longest"
  | "recently_completed"
  | "release_year"
  | "size"
  | "developer"
  | "platform"
  | "completion"
  | "never_played";

/** Translation key for each sort option (resolve with `t()` at the call site). */
export const SORT_LABEL_KEYS: Record<LibrarySort, string> = {
  alphabetical: "library.sort.alphabetical",
  date_added: "library.sort.dateAdded",
  most_played: "library.sort.mostPlayed",
  recently_played: "library.sort.recentlyPlayed",
  rating: "library.sort.rating",
  shortest: "library.sort.shortest",
  longest: "library.sort.longest",
  recently_completed: "library.sort.recentlyCompleted",
  // No i18n entries yet (parallel i18n worker owns those files); callers that
  // care about the label use English literals for these new sorts.
  release_year: "library.sort.releaseYear",
  size: "library.sort.size",
  developer: "library.sort.developer",
  platform: "library.sort.platform",
  completion: "library.sort.completion",
  never_played: "library.sort.neverPlayed",
};

/** Every source facet value, so persistence can validate the full set. */
export const LIBRARY_SOURCES: readonly LibrarySource[] = [
  "all",
  "steam",
  "local",
  "gog",
  "epic",
  "humble",
  "rockstar",
  "ubisoft",
  "battlenet",
  "ea",
  "xbox",
  "itch",
];

/** Type guard for a stored source facet. */
export function isLibrarySource(value: unknown): value is LibrarySource {
  return (LIBRARY_SOURCES as readonly string[]).includes(value as string);
}

/** All sort options in dropdown order. */
export const SORT_OPTIONS: readonly LibrarySort[] = [
  "alphabetical",
  "date_added",
  "most_played",
  "recently_played",
  "rating",
  "shortest",
  "longest",
  "recently_completed",
  "release_year",
  "size",
  "developer",
  "platform",
  "completion",
  "never_played",
];

/**
 * Active filter set for the Library page. All fields are optional; an empty
 * value on a facet means "no constraint from this facet". Mirrors the shape
 * of `useStoreGames.StoreGamesFilters` (Store uses an async backend; Library
 * is local and filters in memory).
 */
export interface LibraryFilters {
  /** Free-text search across name + metadata; case-insensitive tokenized match. */
  search: string;
  /** Genre names; the game must include at least one of these (OR). */
  genres: string[];
  /** Platform names (matches `Game.platform` exactly). */
  platforms: string[];
  /** Lower bound on the release year (parsed from `Game.releaseDate`). */
  yearMin: number | null;
  /** Upper bound on the release year. */
  yearMax: number | null;
  /** Minimum IGDB / critic rating (0–100 inclusive). */
  ratingMin: number | null;
  /** Installation status filter. */
  status: LibraryStatus;
  /** Source platform filter (all | steam | local | gog). */
  source: LibrarySource;
  /** Play gameplay status filter (all | backlog | playing | completed | abandoned | on_hold). */
  playStatus: PlayStatus | "all";
  /** When true, only virtual-reality games are shown. */
  vrOnly: boolean;
  /** When true, only recompilation/decompilation port games are shown. */
  recompOnly: boolean;
  /**
   * When true, hidden games are mixed back into normal library views. The
   * dedicated Hidden view (`hiddenOnly`) still shows only hidden games.
   */
  showHidden: boolean;
  /**
   * Dedicated Hidden view. When false (the default) hidden games are excluded
   * from every library surface; when true only hidden games are shown.
   */
  hiddenOnly: boolean;
  /** Sort order for the filtered list. */
  sort: LibrarySort;
  /**
   * Shared sort direction for Library + Sidebar (single source of truth in
   * LibraryFilterContext). Optional so older stored/test filter literals
   * without it still parse; consumers treat `undefined` as "asc" (the
   * natural order `sortGames` produces — "desc" reverses it).
   */
  sortDirection?: "asc" | "desc";
  /** When true, only favourite games are shown. Optional for old literals. */
  favoriteOnly?: boolean;
}

/** Validate an arbitrary value as a `LibrarySort`, falling back when unknown. */
export function parseLibrarySort(value: unknown, fallback: LibrarySort = "alphabetical"): LibrarySort {
  return (SORT_OPTIONS as readonly string[]).includes(value as string)
    ? (value as LibrarySort)
    : fallback;
}

/** Sentinel for "no filter selected from any facet". */
export const EMPTY_LIBRARY_FILTERS: LibraryFilters = {
  search: "",
  genres: [],
  platforms: [],
  yearMin: null,
  yearMax: null,
  ratingMin: null,
  status: "all",
  source: "all",
  playStatus: "all",
  vrOnly: false,
  recompOnly: false,
  showHidden: false,
  hiddenOnly: false,
  sort: "alphabetical",
  sortDirection: "asc",
  favoriteOnly: false,
};

/**
 * Extract the 4-digit release year from a free-form date string.
 * Handles "2023-05-15", "May 15, 2023", "2023", and ISO timestamps.
 * Returns `null` for missing or malformed values.
 */
export function parseReleaseYear(releaseDate: string | undefined | null): number | null {
  if (!releaseDate) return null;
  // The year is not always first ("May 15, 2023", "15 May 2023"), so scan
  // for the first standalone 4-digit year instead of only the head.
  const match = releaseDate.match(/\b(\d{4})\b/);
  if (!match) return null;
  const year = parseInt(match[1], 10);
  if (!Number.isFinite(year) || year < 1970 || year > 2100) return null;
  return year;
}

// ─── Search 2.0: tokenized + multi-field + FTS ranking ─────────────────────

/**
 * Split a free-text query into normalized tokens.
 * Lower-cases, trims, splits on whitespace. Empty query → [].
 * Exported for testing.
 */
export function tokenizeSearchQuery(query: string): string[] {
  if (!query) return [];
  return query.toLowerCase().trim().split(/\s+/).filter(Boolean);
}

/**
 * Collect all searchable text fields from a game, lower-cased.
 * Includes name, developer, publisher, genres, tags (if present),
 * description, alternativeNames, collection, franchise, themes, storyline.
 * Exported for testing.
 *
 * Cached per game object: the library filter and the search ranking both walk
 * every game, often on every keystroke, and lowercasing a long description
 * twice per game is pure waste. Game objects are replaced (never mutated) on
 * update, so object identity is a safe cache key.
 */
const searchIndexCache = new WeakMap<Game, GameSearchIndex>();

interface GameSearchIndex {
  /** Every searchable field, lower-cased (token matching). */
  fields: string[];
  /** Display name, lower-cased and trimmed (relevance tiers). */
  nameLower: string;
  /** Developer / publisher / genres / tags / themes / collection / franchise. */
  highFields: string[];
}

export function getGameSearchFields(game: Game): string[] {
  return getGameSearchIndex(game).fields;
}

function getGameSearchIndex(game: Game): GameSearchIndex {
  const cached = searchIndexCache.get(game);
  if (cached) return cached;
  const index = buildGameSearchIndex(game);
  searchIndexCache.set(game, index);
  return index;
}

function buildGameSearchIndex(game: Game): GameSearchIndex {
  const fields: string[] = [];
  const highFields: string[] = [];

  const nameLower = gameDisplayName(game).toLowerCase().trim();
  if (game.name) fields.push(game.name.toLowerCase());
  if (nameLower && nameLower !== game.name?.toLowerCase()) fields.push(nameLower);
  if (game.developer) {
    fields.push(game.developer.toLowerCase());
    highFields.push(game.developer.toLowerCase());
  }
  if (game.publisher) {
    fields.push(game.publisher.toLowerCase());
    highFields.push(game.publisher.toLowerCase());
  }
  if (game.description) {
    fields.push(game.description.toLowerCase());
  }
  if (game.storyline) {
    fields.push(game.storyline.toLowerCase());
  }
  if (game.collection) {
    fields.push(game.collection.toLowerCase());
    highFields.push(game.collection.toLowerCase());
  }
  if (game.franchise) {
    fields.push(game.franchise.toLowerCase());
    highFields.push(game.franchise.toLowerCase());
  }
  if (game.genres) {
    for (const g of game.genres) {
      if (!g) continue;
      fields.push(g.toLowerCase());
      highFields.push(g.toLowerCase());
    }
  }
  // Optional tags field (future-proof; not on current Game type but may exist on raw data)
  const tags = (game as unknown as { tags?: string[] }).tags;
  if (Array.isArray(tags)) {
    for (const t of tags) {
      if (typeof t !== "string" || !t) continue;
      fields.push(t.toLowerCase());
      highFields.push(t.toLowerCase());
    }
  }
  if (game.themes) {
    for (const t of game.themes) {
      if (!t) continue;
      fields.push(t.toLowerCase());
      highFields.push(t.toLowerCase());
    }
  }
  if (game.alternativeNames) {
    for (const n of game.alternativeNames) {
      if (!n) continue;
      fields.push(n.toLowerCase());
    }
  }
  // Also include gameModes / perspectives as low-weight searchable noise
  if (game.gameModes) {
    for (const m of game.gameModes) if (m) fields.push(m.toLowerCase());
  }
  if (game.playerPerspectives) {
    for (const p of game.playerPerspectives) if (p) fields.push(p.toLowerCase());
  }

  return { fields, nameLower, highFields };
}

/**
 * True if every token appears as a substring in at least one searchable field.
 * Tokenized AND — e.g. "rpg ubisoft" requires both tokens to match somewhere.
 * Exported for testing.
 */
export function gameMatchesSearchTokens(game: Game, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const fields = getGameSearchFields(game);
  // Also include name already in fields; but we need to ensure fields not empty
  // Every token must match some field
  return tokens.every((tok) => fields.some((f) => f.includes(tok)));
}

/**
 * Simple FTS relevance score for a game given a normalized query + tokens.
 * Tiers (higher = more relevant):
 *   100 — exact name match (name === query)
 *    80 — prefix match (name startsWith query)
 *    60 — name contains contiguous query substring
 *    50 — every token found in name (non-contiguous, e.g. multi-token)
 *    30 — high-value metadata match (developer/publisher/genres/tags/themes/collection/franchise)
 *    20 — low-value metadata match (description/storyline/alternativeNames)
 *     0 — no match (should not happen for filtered set)
 * Exported for testing / ranking.
 */
export function getSearchRelevanceScore(game: Game, normalizedQuery: string, tokens: string[]): number {
  if (!normalizedQuery || tokens.length === 0) return 0;
  const q = normalizedQuery.toLowerCase().trim();
  const { nameLower, highFields } = getGameSearchIndex(game);

  if (nameLower === q) return 100;
  if (q && nameLower.startsWith(q)) return 80;
  if (q && nameLower.includes(q)) return 60;
  if (tokens.length > 0 && tokens.every((t) => nameLower.includes(t))) return 50;

  // Determine if all tokens are satisfied by high-value fields
  const allInHigh = tokens.every((tok) => highFields.some((f) => f.includes(tok)));
  if (allInHigh && highFields.length > 0) return 30;
  // Otherwise it's a low metadata match (still filtered, so must be somewhere)
  return 20;
}

/**
 * One-entry token cache: the same query string is tokenized once per game
 * otherwise, and the filter runs from both the sidebar and the library page.
 */
let lastQueryText = "";
let lastQueryTokens: string[] = [];

function tokensForQuery(query: string): string[] {
  if (query === lastQueryText) return lastQueryTokens;
  lastQueryText = query;
  lastQueryTokens = tokenizeSearchQuery(query);
  return lastQueryTokens;
}

/** Platform name each source facet narrows to (all other sources: no check). */
const SOURCE_PLATFORMS: Partial<Record<LibrarySource, string>> = {
  steam: "Steam",
  local: "Local",
  gog: "GOG",
  epic: "Epic",
  humble: "Humble",
  rockstar: "Rockstar",
  ubisoft: "Ubisoft",
  battlenet: "Battle.net",
  ea: "EA",
  xbox: "Xbox",
  itch: "itch.io",
};

/**
 * Lower-cased genre names per game object. `Game` objects are replaced (never
 * mutated) on update, so identity is a safe cache key; the library filter runs
 * this per game on every keystroke when a genre facet is active.
 */
const loweredGenresCache = new WeakMap<Game, string[]>();

function loweredGenres(game: Game): string[] {
  const cached = loweredGenresCache.get(game);
  if (cached) return cached;
  // Non-string entries can arrive via `genre.name` mappings / JSON rows;
  // the search index and facet pass both guard falsy genres, so do the same
  // here instead of throwing on `.toLowerCase()`.
  const lowered = (game.genres ?? []).map((g) =>
    typeof g === "string" ? g.toLowerCase() : ""
  );
  loweredGenresCache.set(game, lowered);
  return lowered;
}

/**
 * Lower-cased selected genres per filter array identity. The facet check ran
 * `g.toLowerCase()` for every selected genre on every game on every keystroke;
 * filter objects are spread-copied per change but keep the same `genres`
 * array reference until the facet itself changes, so identity is a safe key.
 */
const loweredFilterGenresCache = new WeakMap<string[], string[]>();

function loweredFilterGenres(genres: string[]): string[] {
  const cached = loweredFilterGenresCache.get(genres);
  if (cached) return cached;
  const lowered = genres.map((g) => (typeof g === "string" ? g.toLowerCase() : ""));
  loweredFilterGenresCache.set(genres, lowered);
  return lowered;
}

/** True if `game` passes every active facet in `filters`. */
export function gameMatchesFilters(game: Game, filters: LibraryFilters): boolean {
  // Hidden entries never mix with the normal library unless the user ticks
  // "Show hidden"; the dedicated Hidden view shows nothing else.
  if (filters.hiddenOnly) {
    if (!game.hidden) return false;
  } else if (!filters.showHidden && game.hidden) {
    return false;
  }

  // Search: tokenized multi-field (name + developer + publisher + genres + tags + description)
  if (filters.search) {
    const tokens = tokensForQuery(filters.search);
    if (tokens.length > 0 && !gameMatchesSearchTokens(game, tokens)) return false;
  }

  // Status
  if (filters.status === "installed" && !game.installed) return false;
  if (filters.status === "not_installed" && game.installed) return false;

  // Play Status
  if (filters.playStatus !== "all") {
    const currentPlayStatus = game.playStatus || "backlog";
    if (currentPlayStatus !== filters.playStatus) return false;
  }

  // Source filter
  if (filters.source !== "all") {
    const expectedPlatform = SOURCE_PLATFORMS[filters.source];
    if (expectedPlatform && game.platform !== expectedPlatform) return false;
  }

  // Genres (OR — game must have at least one selected genre)
  if (filters.genres.length > 0) {
    const gameGenres = loweredGenres(game);
    if (gameGenres.length === 0) return false;
    const hasMatch = loweredFilterGenres(filters.genres).some((g) =>
      gameGenres.includes(g)
    );
    if (!hasMatch) return false;
  }

  // Platforms (exact match against `game.platform`)
  if (filters.platforms.length > 0) {
    if (!filters.platforms.includes(game.platform)) return false;
  }

  // Year range
  if (filters.yearMin != null || filters.yearMax != null) {
    const year = parseReleaseYear(game.releaseDate);
    if (year == null) return false;
    if (filters.yearMin != null && year < filters.yearMin) return false;
    if (filters.yearMax != null && year > filters.yearMax) return false;
  }

  // Rating (prefer IGDB community rating, fall back to critic rating)
  if (filters.ratingMin != null) {
    const rating = game.igdbRating ?? game.criticRating;
    if (rating == null || rating < filters.ratingMin) return false;
  }

  // VR games only
  if (filters.vrOnly && !gameIsVr(game)) return false;

  // Recompilation/decompilation ports only
  if (filters.recompOnly && !gameIsRecomp(game)) return false;

  // Favourites only
  if (filters.favoriteOnly && !game.favorite) return false;

  return true;
}

/** True when any facet (besides sort) constrains the list. */
export function hasActiveFilters(filters: LibraryFilters): boolean {
  return (
    filters.search.length > 0 ||
    filters.genres.length > 0 ||
    filters.platforms.length > 0 ||
    filters.yearMin != null ||
    filters.yearMax != null ||
    filters.ratingMin != null ||
    filters.status !== "all" ||
    filters.source !== "all" ||
    filters.playStatus !== "all" ||
    filters.vrOnly ||
    filters.recompOnly ||
    filters.showHidden ||
    filters.hiddenOnly ||
    !!filters.favoriteOnly
  );
}

/**
 * Parse and sanitize a LibraryFilters object from localStorage JSON.
 * Validates each field individually and falls back to EMPTY_LIBRARY_FILTERS
 * defaults for any invalid/missing fields, so corrupted stored data can't
 * crash the app.
 */
export function parseStoredFilters(raw: unknown): LibraryFilters {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return EMPTY_LIBRARY_FILTERS;
  }
  const obj = raw as Record<string, unknown>;
  return {
    search: typeof obj.search === "string" ? obj.search : "",
    genres: Array.isArray(obj.genres) ? obj.genres.filter((g): g is string => typeof g === "string") : [],
    platforms: Array.isArray(obj.platforms) ? obj.platforms.filter((p): p is string => typeof p === "string") : [],
    yearMin: typeof obj.yearMin === "number" && Number.isFinite(obj.yearMin) ? obj.yearMin : null,
    yearMax: typeof obj.yearMax === "number" && Number.isFinite(obj.yearMax) ? obj.yearMax : null,
    ratingMin: typeof obj.ratingMin === "number" && Number.isFinite(obj.ratingMin) ? obj.ratingMin : null,
    status: obj.status === "installed" || obj.status === "not_installed" ? obj.status : "all",
    source: isLibrarySource(obj.source) ? obj.source : "all",
    playStatus:
      obj.playStatus === "backlog" ||
      obj.playStatus === "playing" ||
      obj.playStatus === "completed" ||
      obj.playStatus === "abandoned" ||
      obj.playStatus === "on_hold"
        ? (obj.playStatus as PlayStatus)
        : "all",
    vrOnly: obj.vrOnly === true,
    recompOnly: obj.recompOnly === true,
    showHidden: obj.showHidden === true,
    // The Hidden view is a transient browsing mode: always reopen on the
    // normal library after a restart rather than trapping the user there.
    hiddenOnly: false,
    sort: parseLibrarySort(obj.sort),
    sortDirection: obj.sortDirection === "desc" ? "desc" : "asc",
    favoriteOnly: obj.favoriteOnly === true,
  };
}

/** Narrow `games` by `filters` (skipping the sort facet). */
export function filterGames(games: Game[], filters: LibraryFilters): Game[] {
  // The hidden exclusion is on by default and therefore has to run even when
  // no facet is active; otherwise the fast path would return hidden games.
  const needsPass = hasActiveFilters(filters) || games.some((game) => game.hidden);
  return needsPass ? games.filter((g) => gameMatchesFilters(g, filters)) : games;
}

/** Apply the sort facet to a (possibly narrowed) game list. */
export function sortGames(
  games: Game[],
  sort: LibrarySort,
  opts?: {
    completedAtOf?: (gameId: string) => number | undefined;
    /** "desc" reverses the natural order produced below (shared with sidebar). */
    direction?: "asc" | "desc";
  }
): Game[] {
  const sorted = [...games];
  switch (sort) {
    case "alphabetical": {
      // `gameDisplayName` trims on every call; the comparator would run it
      // twice per comparison (n log n), so resolve each name once up front.
      const displayNames = new Map<string, string>();
      for (const g of sorted) displayNames.set(g.id, gameDisplayName(g));
      sorted.sort((a, b) =>
        compareText(displayNames.get(a.id) ?? "", displayNames.get(b.id) ?? "")
      );
      break;
    }
    case "date_added":
      sorted.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
      break;
    case "most_played": {
      const playtimes = new Map<string, number>();
      for (const g of sorted) {
        playtimes.set(g.id, parsePlayTime(g.playTime));
      }
      sorted.sort((a, b) => (playtimes.get(b.id) ?? 0) - (playtimes.get(a.id) ?? 0));
      break;
    }
    case "recently_played":
      // Never-played games (no lastPlayed) sink to the bottom.
      sorted.sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
      break;
    case "rating":
      sorted.sort((a, b) => {
        const ra = a.igdbRating ?? a.criticRating ?? 0;
        const rb = b.igdbRating ?? b.criticRating ?? 0;
        return rb - ra;
      });
      break;
    case "shortest":
    case "longest": {
      const storyHours = (g: Game): number | null =>
        g.timeToBeat?.normally != null ? g.timeToBeat.normally / 3600 : null;
      const dir = sort === "shortest" ? 1 : -1;
      sorted.sort((a, b) => {
        const sa = storyHours(a);
        const sb = storyHours(b);
        // Games without a known length always sink to the bottom.
        if (sa == null && sb == null) return 0;
        if (sa == null) return 1;
        if (sb == null) return -1;
        return (sa - sb) * dir;
      });
      break;
    }
    case "recently_completed": {
      const completedAtOf = opts?.completedAtOf;
      sorted.sort(
        (a, b) => (completedAtOf?.(b.id) ?? 0) - (completedAtOf?.(a.id) ?? 0)
      );
      break;
    }
    case "release_year": {
      // Newest release first; games without a parseable year sink to the bottom.
      // Parse each year once instead of twice per comparison.
      const years = new Map<string, number | null>();
      for (const g of sorted) years.set(g.id, parseReleaseYear(g.releaseDate));
      sorted.sort((a, b) => {
        const ya = years.get(a.id) ?? null;
        const yb = years.get(b.id) ?? null;
        if (ya == null && yb == null) return 0;
        if (ya == null) return 1;
        if (yb == null) return -1;
        return yb - ya;
      });
      break;
    }
    case "size": {
      // Largest first (`sizeBytes` exists on Game); unknown sizes sink.
      sorted.sort((a, b) => {
        const sa = a.sizeBytes ?? null;
        const sb = b.sizeBytes ?? null;
        if (sa == null && sb == null) return 0;
        if (sa == null) return 1;
        if (sb == null) return -1;
        return sb - sa;
      });
      break;
    }
    case "developer":
      sorted.sort((a, b) =>
        compareText(a.developer ?? "", b.developer ?? "")
      );
      break;
    case "platform":
      sorted.sort((a, b) => compareText(a.platform ?? "", b.platform ?? ""));
      break;
    case "completion": {
      // Completed games first, then by HLTB completionist length (desc).
      // There is no single completion-% field on Game, so completed status
      // is the primary signal and `timeToBeat` completionist the tiebreak.
      const completionistHours = (g: Game): number =>
        g.timeToBeat?.completely ?? g.timeToBeat?.hltb?.completionist?.average ?? 0;
      sorted.sort((a, b) => {
        const ca = a.playStatus === "completed" ? 1 : 0;
        const cb = b.playStatus === "completed" ? 1 : 0;
        if (cb !== ca) return cb - ca;
        return completionistHours(b) - completionistHours(a);
      });
      break;
    }
    case "never_played": {
      // `parsePlayTime` runs two regex matches; evaluating it in the
      // comparator re-parsed every game O(log n) times.
      const neverPlayedIds = new Set<string>();
      for (const g of sorted) {
        if (g.lastPlayed == null && parsePlayTime(g.playTime) === 0) {
          neverPlayedIds.add(g.id);
        }
      }
      sorted.sort((a, b) => {
        const na = neverPlayedIds.has(a.id) ? 1 : 0;
        const nb = neverPlayedIds.has(b.id) ? 1 : 0;
        if (nb !== na) return nb - na;
        return (b.addedAt ?? 0) - (a.addedAt ?? 0);
      });
      break;
    }
  }
  if (opts?.direction === "desc") sorted.reverse();
  return sorted;
}

// ─── Recently played (one shared definition) ───────────────────────────────

/** Window for "recently played" everywhere (Home rail, Library resume, sidebar). */
export const RECENTLY_PLAYED_WINDOW_DAYS = 14;
/** Default cap for "recently played" rails. */
export const RECENTLY_PLAYED_LIMIT = 12;

/**
 * The one recently-played definition: games with `lastPlayed` inside the
 * last 14 days, newest first, capped. Callers pass their own `limit`
 * (the sidebar keeps 5) but share the window/order. Does not mutate input.
 */
export function getRecentlyPlayedGames(
  games: Game[],
  opts?: {
    limit?: number;
    windowDays?: number;
    now?: number;
    excludeIds?: ReadonlySet<string>;
  }
): Game[] {
  const limit = opts?.limit ?? RECENTLY_PLAYED_LIMIT;
  const windowDays = opts?.windowDays ?? RECENTLY_PLAYED_WINDOW_DAYS;
  const now = opts?.now ?? Date.now();
  if (limit <= 0) return [];
  const cutoff = now - windowDays * 24 * 60 * 60 * 1000;
  return games
    .filter(
      (g) =>
        (g.lastPlayed ?? 0) >= cutoff &&
        !(opts?.excludeIds?.has(g.id) ?? false)
    )
    .sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0))
    .slice(0, limit);
}

// ─── Saved Presets (localStorage) ───────────────────────────────────────────

export const FILTER_PRESETS_STORAGE_KEY = "gameindex:filter-presets";
export const FILTER_PRESETS_MAX = 10;

/** A saved filter preset — filters without free-text search + explicit sort. */
export interface FilterPreset {
  id: string;
  name: string;
  /** Filter facets without `search`; includes all other facets and excludes the transient query. */
  filters: Omit<LibraryFilters, "search">;
  sort: LibrarySort;
}

/**
 * Sanitize a single preset from raw JSON. Returns null if invalid.
 */
export function parseStoredPreset(raw: unknown): FilterPreset | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id) return null;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;
  if (!obj.filters || typeof obj.filters !== "object" || Array.isArray(obj.filters)) return null;
  const f = obj.filters as Record<string, unknown>;
  // Validate sort
  const sort: LibrarySort = parseLibrarySort(obj.sort);
  // Filters sort fallback is alphabetical; prefer f.sort if present else top-level sort
  const filtersSort: LibrarySort = parseLibrarySort(f.sort, sort);

  const filters: Omit<LibraryFilters, "search"> = {
    genres: Array.isArray(f.genres) ? f.genres.filter((g): g is string => typeof g === "string") : [],
    platforms: Array.isArray(f.platforms) ? f.platforms.filter((p): p is string => typeof p === "string") : [],
    yearMin: typeof f.yearMin === "number" && Number.isFinite(f.yearMin) ? f.yearMin : null,
    yearMax: typeof f.yearMax === "number" && Number.isFinite(f.yearMax) ? f.yearMax : null,
    ratingMin: typeof f.ratingMin === "number" && Number.isFinite(f.ratingMin) ? f.ratingMin : null,
    status: f.status === "installed" || f.status === "not_installed" ? f.status : "all",
    source: isLibrarySource(f.source) ? (f.source as LibrarySource) : "all",
    playStatus:
      f.playStatus === "backlog" ||
      f.playStatus === "playing" ||
      f.playStatus === "completed" ||
      f.playStatus === "abandoned" ||
      f.playStatus === "on_hold"
        ? (f.playStatus as PlayStatus)
        : "all",
    vrOnly: f.vrOnly === true,
    recompOnly: f.recompOnly === true,
    showHidden: f.showHidden === true,
    // Presets describe library content, never the dedicated Hidden view.
    hiddenOnly: false,
    sort: filtersSort,
    sortDirection: f.sortDirection === "desc" ? "desc" : "asc",
    favoriteOnly: f.favoriteOnly === true,
  };

  return {
    id: obj.id,
    name: obj.name.trim(),
    filters,
    sort: filtersSort,
  };
}

/** Parse and sanitize an array of presets from localStorage JSON. */
export function parseStoredPresets(raw: unknown): FilterPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: FilterPreset[] = [];
  for (const item of raw) {
    const p = parseStoredPreset(item);
    if (p) out.push(p);
  }
  return out.slice(0, FILTER_PRESETS_MAX);
}

/** Load presets from localStorage (safe, returns [] on failure). */
export function loadFilterPresets(): FilterPreset[] {
  try {
    const raw = localStorage.getItem(FILTER_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    return parseStoredPresets(JSON.parse(raw));
  } catch {
    return [];
  }
}
