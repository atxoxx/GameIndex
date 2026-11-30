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
} from "../../../../src/types/webgames";
import { fetchGxGameDetail, fetchGxGames, resolveGxPlayUrl } from "./gx";
import { fetchNewgroundsDetail, fetchNewgroundsGames, resolveNewgroundsPlay } from "./newgrounds";
import {
  fetchBrowsercraftDetail,
  fetchBrowsercraftGames,
  resolveBrowsercraftPlay,
} from "./browsercraft";
import { fetchFoundplayDetail, fetchFoundplayGames, resolveFoundplayPlay } from "./foundplay";
import { fetchSpawnDetail, fetchSpawnGames, resolveSpawnPlay } from "./spawn";

const SOURCES: Record<
  WebGameSource,
  {
    list: (query: unknown) => Promise<WebGamesFeed>;
    detail: (id: unknown, pageUrl?: unknown) => Promise<WebGameDetail>;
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

export function fetchWebGames(source: unknown, query: unknown): Promise<WebGamesFeed> {
  return adapter(source).list(query);
}

export function fetchWebGameDetail(
  source: unknown,
  id: unknown,
  pageUrl?: unknown,
): Promise<WebGameDetail> {
  return adapter(source).detail(id, pageUrl);
}

export function resolveWebGamePlay(source: unknown, id: unknown): Promise<string> {
  return adapter(source).play(id);
}
