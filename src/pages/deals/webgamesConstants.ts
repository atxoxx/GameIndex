/**
 * Web-game group primitives: per-source facets, filter state and defaults.
 *
 * Each portal exposes a different set of sorts and facets, so the toolbar is
 * generated from this table instead of branching in the component. Sorts use
 * i18n keys; the shared genre vocabulary is localised through
 * `webGameGenreKey` and portal-specific labels are plain text fallbacks.
 */
import type { WebGameSource } from "../../types/webgames";

export interface WebGamesFiltersState {
  sort: string;
  category: string;
  query: string;
  platform: string;
  interval: string;
  multiplayer: boolean;
  phone: boolean;
  /** Client-side only: keep games in the web-game favourites set. */
  favouritesOnly: boolean;
  /** Client-side only (merged + single): drop `playMode === "external"` games. */
  hideExternalOnly: boolean;
  /**
   * Merged-view genre slug forwarded (mapped per portal) to each fetch.
   * Single-portal views use `category` instead; this only drives the
   * All-portals pills/search-all jump.
   */
  genre: string;
}

export const WEBGAMES_FILTER_KEY = "gamelib.deals.filters.webgames_v1";

/** The merged "All portals" view keeps its own filter document. */
export const WEBGAMES_ALL_FILTER_KEY = `${WEBGAMES_FILTER_KEY}.all`;

export function webGamesFilterKey(source: WebGameSource): string {
  return `${WEBGAMES_FILTER_KEY}.${source}`;
}

/** Sorts the merged view can compute locally (it has no server ordering). */
export const WEBGAMES_ALL_SORTS: { value: string; label: string }[] = [
  { value: "topRated", label: "webgames.sort.topRated" },
  { value: "mostPlayed", label: "webgames.sort.mostPlayed" },
  { value: "newest", label: "webgames.sort.newest" },
  { value: "az", label: "webgames.sort.az" },
];

/**
 * Common portal genre vocabulary.
 *
 * Every portal names the same handful of genres differently ("Puzzles" vs
 * "puzzle", "role-playing-rpg" vs "rpg", a numeric Newgrounds id). Genres the
 * table knows are shown through `webgames.genre.*`; everything else keeps the
 * portal's own label so nothing is silently renamed.
 */
const WEBGAME_GENRE_KEYS: Record<string, string> = {
  action: "webgames.genre.action",
  adventure: "webgames.genre.adventure",
  arcade: "webgames.genre.arcade",
  puzzle: "webgames.genre.puzzle",
  puzzles: "webgames.genre.puzzle",
  racing: "webgames.genre.racing",
  rpg: "webgames.genre.rpg",
  "role-playing": "webgames.genre.rpg",
  "role-playing-rpg": "webgames.genre.rpg",
  shooter: "webgames.genre.shooter",
  simulation: "webgames.genre.simulation",
  simulator: "webgames.genre.simulation",
  sports: "webgames.genre.sports",
  sport: "webgames.genre.sports",
  strategy: "webgames.genre.strategy",
  "real-time-strategy": "webgames.genre.strategy",
  "real-time-strategy-rts": "webgames.genre.strategy",
  "turn-based-strategy": "webgames.genre.strategy",
  "turn-based-strategy-tbs": "webgames.genre.strategy",
  platformer: "webgames.genre.platformer",
  platform: "webgames.genre.platformer",
  horror: "webgames.genre.horror",
};

function genreSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^genre\//, "")
    .replace(/[_\s]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Resolve a portal category to a shared i18n key.
 *
 * Called with both the facet value and its label: Newgrounds identifies genres
 * by numeric id, so the value alone is not enough there.
 */
export function webGameGenreKey(...values: (string | null | undefined)[]): string | null {
  for (const value of values) {
    if (!value) continue;
    const key = WEBGAME_GENRE_KEYS[genreSlug(value)];
    if (key) return key;
  }
  return null;
}

/**
 * Display label for a genre slug: the shared key when one matches, otherwise a
 * title-cased version of the portal's own slug.
 */
export function webGameGenreLabel(
  value: string,
  t: (key: string) => string,
): string {
  const key = webGameGenreKey(value);
  return key ? t(key) : capitalize(value);
}

export interface WebGamesFacetConfig {
  /** Sort ids in toolbar order; the first is the default. */
  sorts: { value: string; label: string }[];
  categories: { value: string; label: string }[];
  supportsSearch: boolean;
  /** Extra platform select (gx.games). */
  platform?: { value: string; label: string }[];
  /** Time window select (Newgrounds). */
  interval?: { value: string; label: string }[];
  multiplayer?: boolean;
  phone?: boolean;
  /** True when the source has no page 2 (FoundPlay is top-N). */
  topOnly?: boolean;
}

const GX_GENRES = [
  "action",
  "adventure",
  "arcade",
  "deckbuilder-card-game",
  "family",
  "fighting",
  "idle",
  "platformer",
  "puzzle",
  "racing",
  "rhythm",
  "roguelike",
  "rpg",
  "shooter",
  "simulation",
  "sports",
  "strategy",
  "survival",
  "tower-defense",
  "turn-based",
  "word",
];

const NEWGROUNDS_GENRES: [string, string][] = [
  ["40", "Action"],
  ["13", "Adventure"],
  ["16", "Gadgets"],
  ["76", "Idle"],
  ["74", "Puzzles"],
  ["5", "Rhythm"],
  ["67", "Simulation"],
  ["24", "Skill"],
  ["29", "Sports"],
  ["65", "Strategy"],
  ["77", "Visual Novel"],
  ["57", "Tutorial"],
];

const BROWSERCRAFT_GENRES: [string, string][] = [
  ["adventure", "Adventure"],
  ["arcade", "Arcade"],
  ["card-and-board-game", "Card & Board"],
  ["fighting", "Fighting"],
  ["hack-and-slash-beat-em-up", "Hack & Slash"],
  ["indie", "Indie"],
  ["moba", "MOBA"],
  ["music", "Music"],
  ["pinball", "Pinball"],
  ["platform", "Platformer"],
  ["point-and-click", "Point & Click"],
  ["puzzle", "Puzzle"],
  ["quiz-trivia", "Quiz & Trivia"],
  ["racing", "Racing"],
  ["real-time-strategy-rts", "RTS"],
  ["role-playing-rpg", "RPG"],
  ["shooter", "Shooter"],
  ["simulator", "Simulator"],
  ["sport", "Sport"],
  ["strategy", "Strategy"],
  ["tactical", "Tactical"],
  ["turn-based-strategy-tbs", "Turn-based"],
  ["visual-novel", "Visual Novel"],
];

const FOUNDPLAY_GENRES = [
  "action",
  "adventure",
  "arcade",
  "cozy",
  "horror",
  "platformer",
  "puzzle",
  "racing",
  "rpg",
  "shooter",
  "simulation",
  "sports",
  "strategy",
  "survival",
];

/**
 * Spawn's 35 public genre slugs, in the order the portal presents them.
 *
 * Spawn names its genres as single slugs (`arena-brawler`, `city-builder`)
 * rather than the labels other portals use, so the pills are generated from
 * this list. The shared `webgames.genre.*` keys cover the handful that match;
 * the rest fall back to a title-cased slug instead of adding 35 locale keys.
 */
export const SPAWN_GENRES = [
  "action",
  "adventure",
  "arena-brawler",
  "automation",
  "bullet-heaven",
  "city-builder",
  "colony-sim",
  "cozy",
  "deckbuilder",
  "driving",
  "extraction",
  "farming",
  "gacha",
  "horror",
  "idle",
  "mmo",
  "moba",
  "party-game",
  "platformer",
  "puzzle",
  "racer",
  "rhythm",
  "roguelite",
  "rpg",
  "sandbox",
  "shooter",
  "sim",
  "social",
  "sports",
  "stealth",
  "strategy",
  "survivors",
  "tactics",
  "tools",
  "tower-defense",
] as const;

function capitalize(value: string): string {
  return value
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export const WEBGAMES_FACETS: Record<WebGameSource, WebGamesFacetConfig> = {
  gx: {
    sorts: [
      { value: "top", label: "webgames.sort.top" },
      { value: "played", label: "webgames.sort.played" },
      { value: "new", label: "webgames.sort.new" },
      { value: "updated", label: "webgames.sort.updated" },
      { value: "engaging", label: "webgames.sort.engaging" },
    ],
    categories: GX_GENRES.map((value) => ({ value, label: capitalize(value) })),
    supportsSearch: true,
    platform: [
      { value: "all", label: "webgames.platform.all" },
      { value: "desktop", label: "webgames.platform.desktop" },
      { value: "mobile", label: "webgames.platform.mobile" },
    ],
    multiplayer: true,
  },
  newgrounds: {
    sorts: [
      { value: "top", label: "webgames.sort.topRated" },
      { value: "new", label: "webgames.sort.newest" },
      { value: "played", label: "webgames.sort.mostPlayed" },
    ],
    categories: NEWGROUNDS_GENRES.map(([value, label]) => ({ value, label })),
    supportsSearch: true,
    interval: [
      { value: "today", label: "webgames.interval.today" },
      { value: "week", label: "webgames.interval.week" },
      { value: "month", label: "webgames.interval.month" },
      { value: "year", label: "webgames.interval.year" },
      { value: "all", label: "webgames.interval.all" },
    ],
  },
  browsercraft: {
    sorts: [
      { value: "new", label: "webgames.sort.newest" },
      { value: "rating", label: "webgames.sort.topRated" },
      { value: "az", label: "webgames.sort.az" },
    ],
    categories: BROWSERCRAFT_GENRES.map(([value, label]) => ({
      value: `genre/${value}`,
      label,
    })),
    supportsSearch: true,
  },
  foundplay: {
    sorts: [
      { value: "popular", label: "webgames.sort.popular" },
      { value: "trending", label: "webgames.sort.trending" },
      { value: "best", label: "webgames.sort.best" },
      { value: "new", label: "webgames.sort.newest" },
    ],
    categories: FOUNDPLAY_GENRES.map((value) => ({ value, label: capitalize(value) })),
    supportsSearch: true,
    multiplayer: true,
    phone: true,
    topOnly: true,
  },
  spawn: {
    // The adapter maps these to the portal's `hot`, `top` and `recent` sorts.
    // `hot` is the home feed, which is the right landing view.
    sorts: [
      { value: "hot", label: "webgames.sort.hot" },
      { value: "top", label: "webgames.sort.top" },
      { value: "recent", label: "webgames.sort.newest" },
    ],
    categories: SPAWN_GENRES.map((value) => ({ value, label: capitalize(value) })),
    supportsSearch: true,
  },
};

export function defaultWebGamesFilters(source: WebGameSource): WebGamesFiltersState {
  const facets = WEBGAMES_FACETS[source];
  return {
    sort: facets.sorts[0]?.value ?? "new",
    category: "all",
    query: "",
    platform: "all",
    // Newgrounds defaults to its full catalogue ("all time"), not the weekly
    // window. Other portals have no interval facet and keep the week neutral.
    interval: facets.interval?.find((option) => option.value === "all")?.value ??
      facets.interval?.[1]?.value ??
      "week",
    multiplayer: false,
    phone: false,
    favouritesOnly: false,
    hideExternalOnly: false,
    genre: "all",
  };
}

/** Defaults for the merged view: client-side sort, portal filter, favourites. */
export function defaultAllWebGamesFilters(): WebGamesFiltersState {
  return {
    sort: WEBGAMES_ALL_SORTS[0]?.value ?? "topRated",
    category: "all",
    query: "",
    platform: "all",
    interval: "week",
    multiplayer: false,
    phone: false,
    favouritesOnly: false,
    hideExternalOnly: false,
    genre: "all",
  };
}

/* ── Play mode / technology (backend summary fields) ──────────────────── */

/**
 * Play-mode/technology fields the backend adds to summaries. Read through a
 * loose shape so the browsing code compiles and behaves against summaries
 * that predate the fields (treated as unknown, never external-only).
 */
export interface WebGamePlayFields {
  playMode?: string | null;
  technology?: string | null;
  updatedAt?: string | null;
  releaseDate?: string | null;
}

export function webGamePlayMode(game: WebGamePlayFields): string | null {
  return typeof game.playMode === "string" && game.playMode ? game.playMode : null;
}

export function isExternalOnlyGame(game: WebGamePlayFields): boolean {
  return webGamePlayMode(game) === "external";
}

export function webGameTechnology(game: WebGamePlayFields): string | null {
  return typeof game.technology === "string" && game.technology.trim()
    ? game.technology.trim()
    : null;
}

/** Card badge text for a technology value; brand names stay untranslated. */
export function webGameTechnologyLabel(
  game: WebGamePlayFields,
): string | null {
  const technology = webGameTechnology(game)?.toLowerCase();
  if (technology) {
    if (technology.includes("flash")) return "Flash via Ruffle";
    if (technology.includes("html")) return "HTML5";
    if (technology.includes("unity")) return "Unity";
    if (technology.includes("external")) return "External";
    return capitalize(technology.replace(/[_\s]+/g, "-"));
  }
  return webGamePlayMode(game) === "external" ? "External" : null;
}

/** Updated date when the portal exposes one (`updatedAt`, else `releaseDate`). */
export function webGameUpdatedAt(game: WebGamePlayFields): string | null {
  if (typeof game.updatedAt === "string" && game.updatedAt) return game.updatedAt;
  if (typeof game.releaseDate === "string" && game.releaseDate) return game.releaseDate;
  return null;
}

/* ── Merged-view forwarding ───────────────────────────────────────────── */

/** Genre slugs the All-portals pills offer (the localised shared vocabulary). */
export const WEBGAME_SHARED_GENRES = [
  "action",
  "adventure",
  "arcade",
  "puzzle",
  "racing",
  "rpg",
  "shooter",
  "simulation",
  "sports",
  "strategy",
  "platformer",
  "horror",
] as const;

const MERGED_SORT_CANDIDATES: Record<string, string[]> = {
  topRated: ["topRated", "top", "rating", "best"],
  mostPlayed: ["mostPlayed", "played", "popular"],
  newest: ["newest", "new", "recent"],
  az: ["az"],
};

/** Map a merged-view sort onto the closest sort one portal understands. */
export function portalSortForMergedSort(source: WebGameSource, mergedSort: string): string {
  const facets = WEBGAMES_FACETS[source];
  const candidates = MERGED_SORT_CANDIDATES[mergedSort] ?? [];
  for (const candidate of candidates) {
    if (facets.sorts.some((sort) => sort.value === candidate)) return candidate;
  }
  return facets.sorts[0]?.value ?? mergedSort;
}

/** Map one portal's sort back onto a merged-view sort (Search-all jump). */
export function mergedSortForPortalSort(portalSort: string): string {
  switch (portalSort) {
    case "played":
    case "mostPlayed":
    case "popular":
    case "trending":
      return "mostPlayed";
    case "new":
    case "newest":
    case "recent":
    case "updated":
      return "newest";
    case "az":
      return "az";
    default:
      return "topRated";
  }
}

/**
 * Map a shared genre slug onto one portal's category value (its own ids,
 * BrowserCraft `genre/…` slugs, …) by slug or shared genre key; "all" when
 * the portal has no matching genre.
 */
export function portalCategoryForSharedGenre(source: WebGameSource, genre: string): string {
  const slug = genreSlug(genre ?? "all");
  if (!slug || slug === "all") return "all";
  const sharedKey = webGameGenreKey(genre);
  for (const category of WEBGAMES_FACETS[source].categories) {
    if (genreSlug(category.value) === slug || genreSlug(category.label) === slug) {
      return category.value;
    }
    if (sharedKey && webGameGenreKey(category.value, category.label) === sharedKey) {
      return category.value;
    }
  }
  return "all";
}

export function buildWebGamesQuery(filters: WebGamesFiltersState) {
  return {
    sort: filters.sort,
    category: filters.category,
    query: filters.query.trim(),
    platform: filters.platform,
    interval: filters.interval,
    multiplayer: filters.multiplayer,
    phone: filters.phone,
  };
}
