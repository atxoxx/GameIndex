/**
 * Web-game portal types shared by the Deals "Web games" group and the
 * `/webgames/:source/:id` route.
 *
 * Each portal exposes a different shape (gx.games JSON, Newgrounds HTML,
 * BrowserCraft IGDB rows, FoundPlay's recommender API, Spawn's feed JSON), so
 * the backend normalises everything into these rows before it reaches the
 * renderer.
 */

export type WebGameSource = "gx" | "newgrounds" | "browsercraft" | "foundplay" | "spawn";

export const WEB_GAME_SOURCES: WebGameSource[] = [
  "gx",
  "newgrounds",
  "browsercraft",
  "foundplay",
  "spawn",
];

/**
 * How a game is played: inside the framed player (`framed`), top-level in the
 * player window (`top-level`, Spawn), on the publisher/portal page
 * (`external`), or not at all (`none`). `playable`/`embeddable` are derived
 * from this: playable = framed|top-level, embeddable = framed.
 */
export type WebGamePlayMode = "framed" | "top-level" | "external" | "none";

/** Runtime the playable build needs, when the portal reveals it. */
export type WebGameTechnology = "flash" | "html5" | "unity" | "external";

/** Player-window preferences persisted by the backend (kv document). */
export interface WebGamePlayerPrefs {
  /** Initial player volume, 0..1. */
  defaultVolume?: number;
  fullscreenOnOpen?: boolean;
  pauseWhenMinimised?: boolean;
  blockTrackers?: boolean;
}

export interface WebGameSummary {
  source: WebGameSource;
  /** Stable id within the source (uuid, numeric id or slug). */
  id: string;
  /** Source-specific path segment used by the detail route. */
  slug: string;
  title: string;
  author: string | null;
  /** The portal page for the game. */
  url: string;
  coverUrl: string | null;
  blurb: string | null;
  genres: string[];
  /** Normalised to a 0–5 scale; null when the portal has no rating. */
  rating: number | null;
  ratingCount: number | null;
  plays: number | null;
  /** Community likes, when the portal exposes them (Spawn). */
  likes?: number;
  /** Minimum age the portal marks the game for; 18 drives the adult badge. */
  minAge?: number;
  releasedAt: string | null;
  /** How the player opens this game; see {@link WebGamePlayMode}. */
  playMode: WebGamePlayMode;
  /** Playable-build runtime (flash/html5/unity/external); null when none/unknown. */
  technology?: WebGameTechnology | null;
  /**
   * False when the portal knows the game cannot be launched any more.
   * Derived from `playMode`: true only for `framed`/`top-level`.
   */
  playable: boolean;
  /**
   * Other portals that list the same game. Set by the merged "All portals"
   * view; a single-portal feed leaves it undefined.
   */
  alsoOn?: WebGameSource[];
}

export interface WebGameDetail extends WebGameSummary {
  descriptionHtml: string | null;
  screenshots: string[];
  tags: string[];
  /** Bare game URL the player window should load, when it can be resolved. */
  playUrl: string | null;
  /** True when the player window has something to load. Derived: `playMode === "framed"`. */
  embeddable: boolean;
  /**
   * True when this detail came from the disk cache because a refresh failed
   * (stale-on-error) or, for Spawn cold starts, from an expired cache entry.
   */
  stale?: boolean;
}

export interface WebGamesFeed {
  games: WebGameSummary[];
  total: number | null;
  hasMore: boolean;
  /** Page number to request next; null when the source has no pagination. */
  nextPage: number | null;
  /**
   * True when the adapter served its last cached payload because the portal
   * failed (stale-on-error). The UI can then say "showing cached results".
   */
  stale?: boolean;
  /** Epoch ms of the served payload, fresh or cached, when known. */
  fetchedAt?: number;
}

/** Per-portal state for the merged view and the portal status strip. */
export interface WebGamesPortalStatus {
  source: WebGameSource;
  loading: boolean;
  error: string | null;
  /** Games this portal contributed to the current merged page. */
  count: number;
  total: number | null;
  fetchedAt: number | null;
  stale: boolean;
}

/**
 * Query the renderer sends. Adapters read only the fields their portal
 * supports, so one command signature serves all of them.
 */
export interface WebGamesQuery {
  sort?: string;
  /** Source facet: genre, tag id, or a composite the adapter understands. */
  category?: string;
  /**
   * Genre facet passed through as-is; adapters treat it like `category` when
   * no category is set. Kept verbatim (no renaming) for the command layer.
   */
  genre?: string;
  query?: string;
  page?: number;
  platform?: string;
  interval?: string;
  multiplayer?: boolean;
  phone?: boolean;
  /** Bypass the list cache for an explicit user refresh. */
  refresh?: boolean;
  /** Alias of `refresh` at the command layer: force a fresh fetch. */
  force?: boolean;
}

/** Per-source sort/facet option lists used by the toolbar. */
export interface WebGamesFacets {
  sorts: { value: string; labelKey: string }[];
  categories: { value: string; labelKey: string }[];
  /** Extra filters the toolbar renders (id + option list). */
  showsPlatform?: boolean;
  showsInterval?: boolean;
  showsMultiplayer?: boolean;
  showsPhone?: boolean;
}
