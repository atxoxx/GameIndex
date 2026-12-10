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
  cachedPortalDetail,
  cachedPortalFeed,
  ensureOk,
  fetchPortalJson,
  fetchPortalText,
  pageNumber,
  parseDate,
  stripTags,
} from "./shared";
import { cacheLookup } from "../extras/cache";
import { createSqliteStore } from "../../state/sqliteStore";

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
 * the URL learned while listing is what makes Play possible.
 *
 * The page-URL map used to be memory-only: a restart broke both Play and
 * cached detail (the memory gate ran before the disk cache). It is now
 * persisted in a kv sqliteStore document (`webgame-spawn-pages`:
 * `{order, urls}`, oldest-first LRU order, capped at {@link MAX_REMEMBERED})
 * and lazily loaded on first use; the in-memory map is its cache. Hits and
 * writes touch the entry (true LRU), and persistence is a coalesced
 * fire-and-forget write — a store failure (e.g. no Electron app in tests)
 * silently degrades to memory-only.
 */
interface SpawnPageIndexDoc {
  order: string[];
  urls: Record<string, string>;
}

const pageUrls = new Map<string, string>();
const knownGames = new Map<string, WebGameSummary>();

const spawnPageStore = createSqliteStore<SpawnPageIndexDoc>({
  domain: "kv",
  document: "webgame-spawn-pages",
  createDefault: () => ({ order: [], urls: {} }),
  normalize: (value) => {
    const urls: Record<string, string> = {};
    const rawUrls =
      value.urls && typeof value.urls === "object" && !Array.isArray(value.urls)
        ? value.urls
        : {};
    for (const [id, url] of Object.entries(rawUrls)) {
      if (typeof url !== "string") continue;
      const normalised = normalisePageUrl(url);
      if (normalised) urls[id] = normalised;
    }
    const order = (Array.isArray(value.order) ? value.order : []).filter(
      (id): id is string => typeof id === "string" && id in urls,
    );
    for (const id of Object.keys(urls)) {
      if (!order.includes(id)) order.push(id);
    }
    return { order: order.slice(-MAX_REMEMBERED), urls };
  },
});

let persistedLoaded = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function ensurePersistedLoaded(): void {
  if (persistedLoaded) return;
  persistedLoaded = true;
  try {
    const doc = spawnPageStore.read();
    for (const id of doc.order) {
      const url = doc.urls[id];
      if (url) {
        pageUrls.delete(id);
        pageUrls.set(id, url);
      }
    }
    while (pageUrls.size > MAX_REMEMBERED) {
      const oldest = pageUrls.keys().next().value;
      if (oldest === undefined) break;
      pageUrls.delete(oldest);
    }
  } catch {
    // No usable store (tests/headless): memory-only, as before.
  }
}

function flushSpawnPersist(): void {
  try {
    spawnPageStore.write({
      order: [...pageUrls.keys()],
      urls: Object.fromEntries(pageUrls),
    });
  } catch {
    // Fire-and-forget: the in-memory map stays authoritative for this session.
  }
}

function persistSoon(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushSpawnPersist();
  }, 100);
  (persistTimer as unknown as { unref?: () => void }).unref?.();
}

/** Insert/touch the newest end of the LRU, evicting the oldest past the cap. */
function touchPage(id: string, pageUrl: string): void {
  pageUrls.delete(id);
  pageUrls.set(id, pageUrl);
  while (pageUrls.size > MAX_REMEMBERED) {
    const oldest = pageUrls.keys().next().value;
    if (oldest === undefined) break;
    pageUrls.delete(oldest);
    knownGames.delete(oldest);
  }
}

function remember(game: WebGameSummary): void {
  ensurePersistedLoaded();
  touchPage(game.id, game.url);
  knownGames.set(game.id, game);
  persistSoon();
}

function rememberPage(id: string, pageUrl: string): void {
  ensurePersistedLoaded();
  touchPage(id, pageUrl);
  persistSoon();
}

/** Memory (seeded from disk) lookup; a hit touches the LRU entry. */
function lookupPageUrl(id: string): string | null {
  ensurePersistedLoaded();
  const url = pageUrls.get(id);
  if (!url) return null;
  touchPage(id, url);
  persistSoon();
  return url;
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
    { force: query.refresh === true || query.force === true },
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
    playMode: "top-level",
    technology: "html5",
    playable: true,
  };
}

export async function fetchSpawnDetail(
  rawId: unknown,
  rawPageUrl?: unknown,
  refresh?: boolean,
): Promise<WebGameDetail> {
  const id = String(rawId ?? "").trim();
  if (!id) throw new Error("Spawn: a game id is required.");

  ensurePersistedLoaded();
  const pageUrl = normalisePageUrl(rawPageUrl) ?? lookupPageUrl(id);
  if (!pageUrl) {
    // Cold start: the persisted index missed, so check the disk detail cache
    // before giving up — it carries the page URL needed for Play.
    const hit = cacheLookup<WebGameDetail>(`webgames:spawn:detail:${id}`);
    if (hit) {
      const cachedPage =
        normalisePageUrl(hit.value.url) ?? normalisePageUrl(hit.value.playUrl);
      if (cachedPage) rememberPage(id, cachedPage);
      return {
        ...hit.value,
        stale: refresh === true || Date.now() - hit.at >= WEB_GAME_TTL.detail,
      };
    }
    throw new Error(
      "Spawn: no page URL is known for this game yet. Open it from the Spawn list first.",
    );
  }

  const known = knownGames.get(id) ?? null;
  // Recorded before the cache lookup so a detail hit still enables Play.
  rememberPage(id, pageUrl);

  return cachedPortalDetail(
    `webgames:spawn:detail:${id}`,
    WEB_GAME_TTL.detail,
    async () => {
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
      playMode: base.playable ? "top-level" : "none",
      technology: base.playable ? "html5" : null,
      playable: base.playable,
      playUrl: playUrlForPage(resolvedPageUrl),
      embeddable: false,
    };

    // A detail-first visit should also make a later Play resolvable.
    if (!knownGames.has(id)) {
      remember({
        ...base,
        url: resolvedPageUrl,
        coverUrl: detail.coverUrl,
        playMode: detail.playMode,
        technology: detail.technology,
        playable: detail.playable,
      });
    }
    return detail;
    },
    { refresh: refresh === true },
  );
}

export async function resolveSpawnPlay(rawId: unknown): Promise<string> {
  const id = String(rawId ?? "").trim();
  if (!id) throw new Error("Spawn: a game id is required.");

  ensurePersistedLoaded();
  let pageUrl = lookupPageUrl(id);
  if (!pageUrl) {
    // Restart-cold: recover the page URL from the disk detail cache.
    const hit = cacheLookup<WebGameDetail>(`webgames:spawn:detail:${id}`);
    if (hit) {
      const cachedPage =
        normalisePageUrl(hit.value.url) ?? normalisePageUrl(hit.value.playUrl);
      if (cachedPage) {
        rememberPage(id, cachedPage);
        pageUrl = cachedPage;
      }
    }
  }
  if (!pageUrl) {
    throw new Error(
      "Spawn: no page URL is known for this game yet. Open it from the Spawn list first.",
    );
  }
  const resolvedPageUrl = pageUrl;

  return cachedPortal(`webgames:spawn:play:${id}`, WEB_GAME_TTL.play, async () =>
    playUrlForPage(resolvedPageUrl),
  );
}

