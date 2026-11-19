/**
 * Web-game group primitives: per-source facets, filter state and defaults.
 *
 * Each portal exposes a different set of sorts and facets, so the toolbar is
 * generated from this table instead of branching in the component. Labels for
 * portal-specific genres are plain text; generic controls use i18n keys.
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
}

export const WEBGAMES_FILTER_KEY = "gamelib.deals.filters.webgames_v1";

export function webGamesFilterKey(source: WebGameSource): string {
  return `${WEBGAMES_FILTER_KEY}.${source}`;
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
};

export function defaultWebGamesFilters(source: WebGameSource): WebGamesFiltersState {
  const facets = WEBGAMES_FACETS[source];
  return {
    sort: facets.sorts[0]?.value ?? "new",
    category: "all",
    query: "",
    platform: "all",
    interval: facets.interval?.[1]?.value ?? "week",
    multiplayer: false,
    phone: false,
  };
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
