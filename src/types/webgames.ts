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
  /** False when the portal knows the game cannot be launched any more. */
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
  /** True when the player window has something to load. */
  embeddable: boolean;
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
  query?: string;
  page?: number;
  platform?: string;
  interval?: string;
  multiplayer?: boolean;
  phone?: boolean;
  /** Bypass the list cache for an explicit user refresh. */
  refresh?: boolean;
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
