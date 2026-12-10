/**
 * gx.games (Opera GX) — JSON API adapter.
 *
 * The portal's own web client talks to `api.gx.games/gxc/...`; those endpoints
 * are unauthenticated and stable enough to browse with, but undocumented, so
 * every field is read defensively. The API's CORS policy only allows the
 * gx.games origin, which is why this runs in the main process.
 */
import type {
  WebGameDetail,
  WebGameSummary,
  WebGamesFeed,
  WebGamesQuery,
} from "../../../../src/types/webgames";
import {
  WEB_GAME_TTL,
  cachedPortal,
  cachedPortalDetail,
  cachedPortalFeed,
  ensureOk,
  fetchPortalJson,
  fetchPortalText,
  pageNumber,
  parseDate,
  ratingOutOfFive,
  stripTags,
} from "./shared";

const BASE = "https://api.gx.games";
const PAGE_SIZE = 50;

/** Sort keys the API accepts, mapped to the toolbar ids. */
const SORT_PARAM: Record<string, { sort: string; timeFrame?: string }> = {
  top: { sort: "total-time-played-desc", timeFrame: "last-week" },
  played: { sort: "total-plays-desc" },
  new: { sort: "creation-date-desc" },
  updated: { sort: "last-modified-desc" },
  engaging: { sort: "total-median-playtime-desc", timeFrame: "last-week" },
};

interface GxTag {
  alias?: unknown;
  tagAlias?: unknown;
  parentTagAlias?: unknown;
  title?: unknown;
  name?: unknown;
  numberOfGames?: unknown;
}

interface GxGame {
  gameId?: unknown;
  gameShortId?: unknown;
  mangledTitle?: unknown;
  title?: unknown;
  shortDescription?: unknown;
  longDescription?: unknown;
  studio?: { name?: unknown };
  tags?: GxTag[];
  averageGameRating?: unknown;
  gameRatings?: unknown[];
  gamePlayStatistics?: { totalPlays?: unknown };
  releaseDate?: unknown;
  creationDate?: unknown;
  imageCover16by9?: unknown;
  covers?: unknown;
  gallery?: unknown;
  ageRating?: unknown;
  platforms?: unknown;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Walk the image field shapes the API has used (`{url}`, `{original:{url}}`). */
function imageUrl(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const direct =
    text(record.url) ?? text(record.coverUrl) ?? text(record.src) ?? text(record.href);
  if (direct) return direct;
  for (const key of ["original", "webp640x360", "webp1280x720", "webp480x360", "image"]) {
    const nested = imageUrl(record[key]);
    if (nested) return nested;
  }
  return null;
}

function coverOf(game: GxGame): string | null {
  const direct = imageUrl(game.imageCover16by9);
  if (direct) return direct;
  if (Array.isArray(game.covers)) {
    for (const cover of game.covers) {
      const url = imageUrl(cover);
      if (url) return url;
    }
  }
  return null;
}

function genresOf(game: GxGame): string[] {
  if (!Array.isArray(game.tags)) return [];
  return game.tags
    .filter((tag) => tag && tag.parentTagAlias === "genre")
    .map((tag) => text(tag.title) ?? text(tag.name) ?? text(tag.tagAlias))
    .filter((value): value is string => Boolean(value));
}

function ratingCountOf(game: GxGame): number | null {
  if (!Array.isArray(game.gameRatings)) return null;
  const total = game.gameRatings.reduce<number>(
    (sum, value) => sum + Number(value ?? 0),
    0,
  );
  return Number.isFinite(total) && total > 0 ? total : null;
}

function gameUrl(game: GxGame): string {
  const shortId = text(game.gameShortId);
  const slug = text(game.mangledTitle);
  if (shortId && slug) return `https://gx.games/games/${shortId}/${slug}/`;
  const id = text(game.gameId);
  return id ? `https://gx.games/games/${id}/` : "https://gx.games/discover/";
}

/**
 * Cheap age-rating read: the API's `ageRating` shape is not documented, so
 * only a plain number or a numeric string ("12", "PEGI 12") is trusted. The
 * portal has no platform field in the summary type, so platforms are not
 * mapped (there is nowhere honest to put them).
 */
function minAgeOf(game: GxGame): number | null {
  const value = game.ageRating;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 21) {
    return Math.floor(value);
  }
  if (typeof value === "string") {
    const match = /(\d+)/.exec(value);
    if (match) {
      const parsed = Number(match[1]);
      if (parsed >= 0 && parsed <= 21) return parsed;
    }
  }
  return null;
}

function toSummary(game: GxGame): WebGameSummary | null {
  const id = text(game.gameId) ?? text(game.gameShortId);
  const title = text(game.title);
  if (!id || !title) return null;
  const minAge = minAgeOf(game);
  return {
    source: "gx",
    id,
    slug: text(game.mangledTitle) ?? id,
    title,
    author: text(game.studio?.name),
    url: gameUrl(game),
    coverUrl: coverOf(game),
    blurb: stripTags(text(game.shortDescription)),
    genres: genresOf(game),
    rating: ratingOutOfFive(game.averageGameRating, 5),
    ratingCount: ratingCountOf(game),
    plays: Number.isFinite(Number(game.gamePlayStatistics?.totalPlays))
      ? Number(game.gamePlayStatistics?.totalPlays)
      : null,
    ...(minAge !== null ? { minAge } : {}),
    releasedAt: parseDate(game.releaseDate ?? game.creationDate),
    // gx games are HTML5 and launch framed via a minted launchUrl (minted
    // only on Play, see resolveGxPlayUrl); the summary assumes that launch.
    playMode: "framed",
    technology: "html5",
    playable: true,
  };
}

function buildListUrl(query: WebGamesQuery): string {
  const page = pageNumber(query.page) - 1;
  const params = new URLSearchParams({
    pageSize: String(PAGE_SIZE),
    page: String(page),
  });
  const mapping = SORT_PARAM[query.sort ?? "top"] ?? SORT_PARAM.top;
  params.set("sort", mapping.sort);
  if (mapping.timeFrame) params.set("timeFrame", mapping.timeFrame);
  if (query.query?.trim()) params.set("search", query.query.trim());
  if (query.category && query.category !== "all") params.set("tagAlias", query.category);
  if (query.platform === "desktop" || query.platform === "mobile") {
    params.set("platform", query.platform.toUpperCase());
  }
  if (query.multiplayer) params.set("multiplayer", "true");
  return `${BASE}/gxc/v3/games?${params.toString()}`;
}

export async function fetchGxGames(rawQuery: unknown): Promise<WebGamesFeed> {
  const query = (rawQuery ?? {}) as WebGamesQuery;
  const url = buildListUrl(query);

  return cachedPortalFeed(
    `webgames:gx:list:${url}`,
    WEB_GAME_TTL.list,
    async () => {
      const payload = await fetchPortalJson<{
        data?: { games?: GxGame[]; pagination?: { totalItems?: unknown; totalPages?: unknown; currPage?: unknown } };
      }>(url);
      const rows = payload.data?.games;
      if (!Array.isArray(rows)) throw new Error("gx.games returned an unexpected catalogue.");

      const games = rows
        .map(toSummary)
        .filter((game): game is WebGameSummary => Boolean(game));
      const pagination = payload.data?.pagination;
      const total = Number(pagination?.totalItems);
      const totalPages = Number(pagination?.totalPages);
      const current = Number(pagination?.currPage ?? pageNumber(query.page) - 1);
      const hasMore = Number.isFinite(totalPages)
        ? current + 1 < totalPages
        : games.length >= PAGE_SIZE;

      return {
        games,
        total: Number.isFinite(total) ? total : null,
        hasMore,
        nextPage: hasMore ? current + 2 : null,
      } satisfies WebGamesFeed;
    },
    { force: query.refresh === true || query.force === true },
  );
}

export async function fetchGxGameDetail(
  rawId: unknown,
  _rawPageUrl?: unknown,
  refresh?: boolean,
): Promise<WebGameDetail> {
  const id = String(rawId ?? "").trim();
  if (!id) throw new Error("gx.games: a game id is required.");

  return cachedPortalDetail(
    `webgames:gx:detail:${id}`,
    WEB_GAME_TTL.detail,
    async () => {
    const payload = await fetchPortalJson<{ data?: GxGame }>(
      `${BASE}/gxc/v2/games/${encodeURIComponent(id)}`,
    );
    const game = payload.data;
    if (!game) throw new Error("gx.games: could not read this game.");

    const summary = toSummary(game);
    if (!summary) throw new Error("gx.games: could not read this game.");

    const screenshots = Array.isArray(game.gallery)
      ? game.gallery.map((entry) => imageUrl(entry)).filter((url): url is string => Boolean(url))
      : [];

    const longDescription = text(game.longDescription);

    return {
      ...summary,
      // gx descriptions are Markdown; without a renderer, keep the readable
      // text in the blurb rather than injecting raw markup.
      blurb: stripTags(longDescription) ?? summary.blurb,
      descriptionHtml: null,
      screenshots,
      tags: Array.isArray(game.tags)
        ? game.tags
            .map((tag) => text(tag.title) ?? text(tag.name) ?? text(tag.tagAlias))
            .filter((value): value is string => Boolean(value))
        : [],
      playMode: "framed",
      technology: "html5",
      playable: true,
      playUrl: null,
      embeddable: true,
    } satisfies WebGameDetail;
    },
    { refresh: refresh === true },
  );
}

/**
 * Mint the playable launch URL. The POST creates a play session, so it must
 * only run when the user presses Play - never while listing cards.
 */
export async function resolveGxPlayUrl(rawId: unknown): Promise<string> {
  const id = String(rawId ?? "").trim();
  // Widened guard: alpha-numeric ids (short ids included) are mintable; the
  // old 16+ hex/dash rule rejected legitimate short-id games.
  if (!/^[0-9a-zA-Z-]+$/.test(id)) throw new Error("gx.games: a valid game id is required.");

  return cachedPortal(`webgames:gx:play:${id}`, WEB_GAME_TTL.play, async () => {
    const response = await fetchPortalText(`${BASE}/gxc/v2/games/${encodeURIComponent(id)}/play`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: "{}",
      retries: 0,
      maxBytes: 256 * 1024,
    });
    ensureOk(response, "play launch");
    let payload: { data?: { launchUrl?: unknown } } = {};
    try {
      payload = JSON.parse(response.text) as typeof payload;
    } catch {
      throw new Error("gx.games: the play response was not JSON.");
    }
    const url = text(payload.data?.launchUrl);
    if (!url || !/^https?:\/\//i.test(url)) {
      throw new Error("gx.games could not start this game.");
    }
    return url;
  });
}

/** Genre tags for the toolbar; failures fall back to the built-in list. */
export async function fetchGxGenres(): Promise<{ value: string; label: string }[]> {
  return cachedPortal("webgames:gx:genres", WEB_GAME_TTL.taxonomy, async () => {
    const payload = await fetchPortalJson<{ data?: GxTag[] }>(
      `${BASE}/gxc/tags?pageSize=200`,
    );
    const tags = Array.isArray(payload.data) ? payload.data : [];
    return tags
      .filter((tag) => tag.parentTagAlias === "genre")
      .map((tag) => ({
        value: text(tag.alias) ?? text(tag.tagAlias) ?? "",
        label: text(tag.title) ?? text(tag.name) ?? text(tag.alias) ?? "",
      }))
      .filter((tag) => tag.value && tag.label);
  });
}
