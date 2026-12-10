/**
 * Web-game portal registry.
 *
 * One entry per source, so the commands and the renderer never branch on a
 * portal name more than once. Game Jolt is deliberately absent: its terms
 * prohibit scraping, and the app only ships sources whose catalogue access is
 * sanctioned (official API, or the portal's own pages).
 */
import type {
  WebGameDetail,
  WebGameSource,
  WebGamesFeed,
  WebGamesQuery,
} from "../../../../src/types/webgames";
import { fetchGxGameDetail, fetchGxGames, fetchGxGenres, resolveGxPlayUrl } from "./gx";
import { fetchNewgroundsDetail, fetchNewgroundsGames, resolveNewgroundsPlay } from "./newgrounds";
import {
  BROWSERCRAFT_GENRES,
  fetchBrowsercraftDetail,
  fetchBrowsercraftGames,
  resolveBrowsercraftPlay,
} from "./browsercraft";
import {
  FOUNDPLAY_GENRES,
  fetchFoundplayDetail,
  fetchFoundplayGames,
  resolveFoundplayPlay,
} from "./foundplay";
import { fetchSpawnDetail, fetchSpawnGames, resolveSpawnPlay } from "./spawn";

const SOURCES: Record<
  WebGameSource,
  {
    list: (query: unknown) => Promise<WebGamesFeed>;
    detail: (id: unknown, pageUrl?: unknown, refresh?: boolean) => Promise<WebGameDetail>;
    play: (id: unknown) => Promise<string>;
  }
> = {
  gx: { list: fetchGxGames, detail: fetchGxGameDetail, play: resolveGxPlayUrl },
  newgrounds: {
    list: fetchNewgroundsGames,
    detail: fetchNewgroundsDetail,
    play: resolveNewgroundsPlay,
  },
  browsercraft: {
    list: fetchBrowsercraftGames,
    detail: fetchBrowsercraftDetail,
    play: resolveBrowsercraftPlay,
  },
  foundplay: {
    list: fetchFoundplayGames,
    detail: fetchFoundplayDetail,
    play: resolveFoundplayPlay,
  },
  spawn: {
    list: fetchSpawnGames,
    detail: fetchSpawnDetail,
    play: resolveSpawnPlay,
  },
};

export function isWebGameSource(value: unknown): value is WebGameSource {
  return typeof value === "string" && value in SOURCES;
}

function adapter(source: unknown) {
  if (!isWebGameSource(source)) throw new Error(`Unknown web-game source: ${String(source)}`);
  return SOURCES[source];
}

/**
 * Normalise the list query at this single choke point: an explicit `force`
 * becomes the adapters' `refresh` (both are honoured), and a top-level
 * `genre` fills `category` when the caller set no category. The genre value
 * itself is preserved as-is — never renamed or rewritten.
 */
function normaliseListQuery(query: unknown, options?: { force?: boolean }): WebGamesQuery {
  const base: WebGamesQuery =
    query && typeof query === "object" && !Array.isArray(query)
      ? { ...(query as WebGamesQuery) }
      : {};
  if (options?.force === true) base.force = true;
  if (base.force === true && base.refresh === undefined) base.refresh = true;
  if (!base.category && base.genre) base.category = base.genre;
  return base;
}

export function fetchWebGames(
  source: unknown,
  query: unknown,
  options?: { force?: boolean },
): Promise<WebGamesFeed> {
  return adapter(source).list(normaliseListQuery(query, options));
}

export function fetchWebGameDetail(
  source: unknown,
  id: unknown,
  pageUrl?: unknown,
  refresh?: boolean,
): Promise<WebGameDetail> {
  return adapter(source).detail(id, pageUrl, refresh === true);
}

export function resolveWebGamePlay(source: unknown, id: unknown): Promise<string> {
  return adapter(source).play(id);
}

/**
 * Genre labels for a source's toolbar: live (taxonomy-cached) for gx, the
 * static built-in lists for browsercraft/foundplay, and none for the
 * portals without a genre taxonomy here. Returns display labels; the same
 * strings work as category values for browsercraft's local genre filter.
 */
export async function getWebGameGenres(source: unknown): Promise<string[]> {
  if (!isWebGameSource(source)) {
    throw new Error(`Unknown web-game source: ${String(source)}`);
  }
  switch (source) {
    case "gx":
      return (await fetchGxGenres()).map((genre) => genre.label);
    case "browsercraft":
      return BROWSERCRAFT_GENRES.map((genre) => genre.label);
    case "foundplay":
      return FOUNDPLAY_GENRES.map((genre) => genre.label);
    default:
      return [];
  }
}
