/**
 * Spawn (spawn.co) — public JSON feed adapter.
 *
 * Browsing uses the documented `/api/feed` endpoint:
 *
 *   GET /api/feed?sort=hot|top|recent&limit=48&offset=N[&genre=slug][&q=text]
 *
 * Genre facets require `sort=top` (or `recent`), and text search returns a
 * single page plus a `creators` list this adapter ignores. There is no public
 * per-game JSON endpoint, so the detail view reads the game page's embedded
 * Next.js RSC payload (see `spawnParse.ts`); the feed row is the fallback.
 *
 * Spawn's game page cannot be framed, so the player loads the `/play` URL
 * top-level (see `playerPolicy.ts`) — this adapter only resolves that URL.
 */
import type {
  WebGameDetail,
  WebGameSummary,
  WebGamesFeed,
  WebGamesQuery,
} from "../../../../src/types/webgames";
import {
  SPAWN_ORIGIN,
  parseSpawnFeed,
  parseSpawnPage,
  playUrlForPage,
  type SpawnPageData,
} from "./spawnParse";
import {
  WEB_GAME_TTL,
  absoluteUrl,
  cachedPortal,
  cachedPortalFeed,
  ensureOk,
  fetchPortalJson,
  fetchPortalText,
  pageNumber,
  parseDate,
  stripTags,
} from "./shared";

const FEED_URL = `${SPAWN_ORIGIN}/api/feed`;
const PAGE_SIZE = 48;

/** Toolbar sort ids → the API's three keys. */
const SORT_PARAM: Record<string, string> = {
  hot: "hot",
  popular: "hot",
  trending: "hot",
  top: "top",
  best: "top",
  rated: "top",
  recent: "recent",
  new: "recent",
  newest: "recent",
};

/** Enough history for a browse session; old ids fall out of the window. */
const MAX_REMEMBERED = 1_000;

/**
 * `app_id → page URL` and the feed row, filled by list/detail. Detail and play
 * arrive with only an id, and Spawn has no id-addressable public endpoint, so
 * the URL learned while listing is what makes a same-session Play possible.
 */
const pageUrls = new Map<string, string>();
const knownGames = new Map<string, WebGameSummary>();

function remember(game: WebGameSummary): void {
  if (!pageUrls.has(game.id) && pageUrls.size >= MAX_REMEMBERED) {
    const oldest = pageUrls.keys().next().value;
    if (oldest) {
      pageUrls.delete(oldest);
      knownGames.delete(oldest);
    }
  }
  pageUrls.set(game.id, game.url);
  knownGames.set(game.id, game);
}

function rememberPage(id: string, pageUrl: string): void {
  if (!pageUrls.has(id) && pageUrls.size >= MAX_REMEMBERED) {
    const oldest = pageUrls.keys().next().value;
    if (oldest) {
      pageUrls.delete(oldest);
      knownGames.delete(oldest);
    }
  }
  pageUrls.set(id, pageUrl);
}

/** Accept only a Spawn page URL; strip `/play`, query and fragment. */
function normalisePageUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.hostname !== "spawn.co" && url.hostname !== "www.spawn.co") return null;
    const path = url.pathname.replace(/\/+$/, "").replace(/\/play$/i, "");
    return path.startsWith("/@") ? `${SPAWN_ORIGIN}${path}` : null;
  } catch {
    return null;
  }
}

function genreSlug(category: string | undefined): string | null {
  if (!category || category === "all") return null;
  const slug = category.replace(/^genre\//i, "").trim();
  return slug && slug !== "all" ? slug : null;
}

function listSort(query: WebGamesQuery, genre: string | null): string {
  const requested = SORT_PARAM[query.sort ?? "hot"] ?? "hot";
  // The API rejects a genre outside top/recent; keep an explicit "newest"
  // request instead of silently turning it into "top".
  if (genre) return requested === "recent" ? "recent" : "top";
  return requested;
}

interface SpawnListRequest {
  url: string;
  page: number;
  offset: number;
  searching: boolean;
}

function buildListRequest(query: WebGamesQuery): SpawnListRequest {
  const page = pageNumber(query.page);
  const offset = (page - 1) * PAGE_SIZE;
  const term = query.query?.trim() ?? "";
  const genre = genreSlug(query.category);
  const params = new URLSearchParams({
    sort: listSort(query, genre),
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  if (genre) params.set("genre", genre);
  if (term) params.set("q", term);
  return { url: `${FEED_URL}?${params.toString()}`, page, offset, searching: Boolean(term) };
}

export async function fetchSpawnGames(rawQuery: unknown): Promise<WebGamesFeed> {
  const query = (rawQuery ?? {}) as WebGamesQuery;
  const request = buildListRequest(query);

  const feed = await cachedPortalFeed(
    `webgames:spawn:list:${request.url}`,
    WEB_GAME_TTL.list,
    async () => {
      const payload = await fetchPortalJson<{ ok?: unknown; games?: unknown }>(request.url);
      if (!payload || payload.ok === false || !Array.isArray(payload.games)) {
        throw new Error("Spawn returned an unexpected catalogue.");
      }

      const games = parseSpawnFeed(payload);
      for (const game of games) remember(game);

      // `q` is a single page; offset paging is only meaningful for the feed.
      const hasMore = !request.searching && games.length === PAGE_SIZE;
      return {
        games,
        // No total is published: the best available lower bound is the offset
        // reached plus what this page returned.
        total: request.offset + games.length,
        hasMore,
        nextPage: hasMore ? request.page + 1 : null,
      } satisfies WebGamesFeed;
    },
    { force: query.refresh === true },
  );

  // A fresh cache hit skips the loader, so re-seed the session map either way.
  for (const game of feed.games) remember(game);
  return feed;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function descriptionHtml(value: string): string {
  return value
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** Build a full detail row when the game was never in this session's feed. */
function summaryFromPage(
  page: SpawnPageData,
  id: string,
  pageUrl: string,
): WebGameSummary | null {
  const title = page.name ?? page.title;
  if (!title) return null;

  const blurb = stripTags(page.boxCopy?.blurb ?? page.description);
  const likes = page.likeCount;
  const minAge = page.minAge;

  return {
    source: "spawn",
    id,
    slug: page.adventureName ?? id,
    title,
    author: page.username,
    url: page.pageUrl ?? pageUrl,
    coverUrl: page.coverUrl,
    blurb,
    genres: page.genres,
    rating: null,
    ratingCount: null,
    plays: page.playCount,
    ...(likes !== null ? { likes } : {}),
    ...(minAge !== null ? { minAge } : {}),
    releasedAt: parseDate(page.postedAt ?? page.lastPublishedAt),
    playable: true,
  };
}

export async function fetchSpawnDetail(
  rawId: unknown,
  rawPageUrl?: unknown,
): Promise<WebGameDetail> {
  const id = String(rawId ?? "").trim();
  if (!id) throw new Error("Spawn: a game id is required.");

  const pageUrl = normalisePageUrl(rawPageUrl) ?? pageUrls.get(id) ?? null;
  if (!pageUrl) {
    throw new Error(
      "Spawn: no page URL is known for this game yet. Open it from the Spawn list first.",
    );
  }

  const known = knownGames.get(id) ?? null;
  // Recorded before the cache lookup so a detail hit still enables Play.
  rememberPage(id, pageUrl);

  return cachedPortal(`webgames:spawn:detail:${id}`, WEB_GAME_TTL.detail, async () => {
    const response = await fetchPortalText(pageUrl);
    ensureOk(response, "game page");
    const page = parseSpawnPage(response.text, id);
    const base = known ?? summaryFromPage(page, id, pageUrl);
    if (!base) throw new Error("Spawn: could not read this game.");

    const resolvedPageUrl = base.url || page.pageUrl || pageUrl;
    // A parsed record has the long description; otherwise the feed's box copy
    // is curated and wins over the page's generic meta description.
    const description = page.hasRscRecord
      ? page.description ?? base.blurb
      : base.blurb ?? page.description;
    const genres = base.genres.length > 0 ? base.genres : page.genres;
    const likes = base.likes ?? page.likeCount;
    const minAge = page.minAge ?? base.minAge;
    const screenshots = Array.from(
      new Set(
        [page.backArtUrl, page.insideSpreadUrl]
          .map((value) => absoluteUrl(SPAWN_ORIGIN, value))
          .filter((value): value is string => Boolean(value)),
      ),
    );

    const detail: WebGameDetail = {
      ...base,
      title: base.title || page.name || page.title || pageUrl,
      url: resolvedPageUrl,
      coverUrl:
        absoluteUrl(SPAWN_ORIGIN, base.coverUrl) ??
        absoluteUrl(SPAWN_ORIGIN, page.coverUrl),
      blurb: stripTags(description) ?? base.blurb,
      genres,
      plays: base.plays ?? page.playCount,
      ...(likes !== null && likes !== undefined ? { likes } : {}),
      ...(minAge !== null && minAge !== undefined ? { minAge } : {}),
      releasedAt: base.releasedAt ?? parseDate(page.postedAt ?? page.lastPublishedAt),
      descriptionHtml: description ? descriptionHtml(description) : null,
      screenshots,
      tags: genres,
      playUrl: playUrlForPage(resolvedPageUrl),
      embeddable: false,
    };

    // A detail-first visit should also make a later Play resolvable.
    if (!knownGames.has(id)) {
      remember({ ...base, url: resolvedPageUrl, coverUrl: detail.coverUrl });
    }
    return detail;
  });
}

export async function resolveSpawnPlay(rawId: unknown): Promise<string> {
  const id = String(rawId ?? "").trim();
  if (!id) throw new Error("Spawn: a game id is required.");

  const pageUrl = pageUrls.get(id);
  if (!pageUrl) {
    throw new Error(
      "Spawn: no page URL is known for this game yet. Open it from the Spawn list first.",
    );
  }

  return cachedPortal(`webgames:spawn:play:${id}`, WEB_GAME_TTL.play, async () =>
    playUrlForPage(pageUrl),
  );
}

