/**
 * BrowserCraft — IGDB-derived directory.
 *
 * The catalogue is served by the site's own `/api/listing` endpoint (40 rows a
 * page, requires `sort` + `order`). It has no CORS headers, so it is fetched
 * here in the main process. Search is not a server feature: when a query is
 * present the cached full listing (~2 MB, twelve hours) is filtered locally.
 *
 * Detail pages are Next.js SSG and embed the whole game record in
 * `__NEXT_DATA__`, including the `play` object that says whether a game embeds,
 * opens on its publisher, or is gone.
 */
import type {
  WebGameDetail,
  WebGamePlayMode,
  WebGameSummary,
  WebGameTechnology,
  WebGamesFeed,
  WebGamesQuery,
} from "../../../../src/types/webgames";
import {
  WEB_GAME_TTL,
  cachedPortal,
  cachedPortalDetail,
  cachedPortalFeed,
  ensureOk,
  escapeHtml,
  fetchPortalJson,
  fetchPortalText,
  pageNumber,
  parseDate,
  ratingOutOfFive,
  stripTags,
} from "./shared";

const ORIGIN = "https://browsercraft.com";
const PAGE_SIZE = 40;

const SORT_PARAM: Record<string, { sort: string; order: string }> = {
  new: { sort: "releaseDate", order: "desc" },
  rating: { sort: "rating", order: "desc" },
  az: { sort: "title", order: "asc" },
};

export const BROWSERCRAFT_GENRES: { value: string; label: string }[] = [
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
  ["turn-based-strategy-tbs", "Turn-based Strategy"],
  ["visual-novel", "Visual Novel"],
].map(([value, label]) => ({ value: `genre/${value}`, label }));

interface BcRow {
  slug: string;
  title: string;
  playable?: boolean;
  /** Play mode when the listing row carries it (`iframe`/`newtab`/...). */
  mode?: string | null;
  releaseDate?: string | null;
  rating?: number | null;
  status?: string | null;
  hasImageCover?: boolean;
  tagTitle?: string | null;
}

interface BcGame extends BcRow {
  summary?: string | null;
  storyline?: string | null;
  screenshots?: number | null;
  companies?: { name?: string }[];
  links?: { url?: string; kind?: string }[];
}

interface BcPlay {
  mode?: string;
  url?: string | null;
  host?: string | null;
}

function coverUrl(slug: string, hasImageCover: boolean | undefined): string | null {
  return hasImageCover ? `${ORIGIN}/images/games/covers/${slug}.jpg` : null;
}

interface BcPlayShape {
  playMode: WebGamePlayMode;
  technology: WebGameTechnology | null | undefined;
  playable: boolean;
}

/**
 * BrowserCraft play modes: `iframe` embeds framed (HTML5), `newtab` opens the
 * publisher externally, anything else named is not playable here. Listing
 * rows usually carry no mode, so a playable row defaults to framed with the
 * technology left for the detail row to name.
 */
function playShapeFor(mode: string | null | undefined, rowPlayable: boolean): BcPlayShape {
  if (mode === "iframe") return { playMode: "framed", technology: "html5", playable: true };
  if (mode === "newtab") return { playMode: "external", technology: "external", playable: false };
  if (mode) return { playMode: "none", technology: null, playable: false };
  if (!rowPlayable) return { playMode: "none", technology: null, playable: false };
  return { playMode: "framed", technology: undefined, playable: true };
}

function toSummary(row: BcRow): WebGameSummary {
  const rowPlayable = row.playable !== false && row.status !== "offline";
  const shape = playShapeFor(row.mode, rowPlayable);
  return {
    source: "browsercraft",
    id: row.slug,
    slug: row.slug,
    title: row.title,
    author: null,
    url: `${ORIGIN}/game/${row.slug}`,
    coverUrl: coverUrl(row.slug, row.hasImageCover),
    blurb: null,
    genres: row.tagTitle ? [row.tagTitle] : [],
    rating: ratingOutOfFive(row.rating, 100),
    ratingCount: null,
    plays: null,
    releasedAt: parseDate(row.releaseDate),
    playMode: shape.playMode,
    ...(shape.technology !== undefined ? { technology: shape.technology } : {}),
    playable: shape.playable,
  };
}

interface ListingResponse {
  games?: BcRow[];
}

/** Full catalogue, cached; only touched when a text query needs local filtering. */
async function fetchCatalog(): Promise<BcRow[]> {
  return cachedPortal("webgames:browsercraft:catalog", 12 * 60 * 60_000, async () => {
    const response = await fetchPortalJson<ListingResponse>(`${ORIGIN}/api/listing?key=games`);
    if (!Array.isArray(response.games)) throw new Error("BrowserCraft returned no catalogue.");
    return response.games;
  });
}

export async function fetchBrowsercraftGames(rawQuery: unknown): Promise<WebGamesFeed> {
  const query = (rawQuery ?? {}) as WebGamesQuery;
  const page = pageNumber(query.page);
  const sort = SORT_PARAM[query.sort ?? "new"] ?? SORT_PARAM.new;
  const category =
    query.category && query.category !== "all"
      ? query.category
      : query.genre && query.genre !== "all"
        ? query.genre
        : undefined;
  const force = query.refresh === true || query.force === true;

  if (query.query?.trim()) {
    const term = query.query.trim().toLowerCase();
    // Search has no server genre facet, so a genre category is applied
    // locally against each row's tagTitle (labels match case-insensitively;
    // "genre/platform" values are unwrapped to their slug text).
    const genreTerm = category
      ? category.replace(/^(genre|tag)\//i, "").replace(/-/g, " ").trim().toLowerCase()
      : "";
    const matchesGenre = (row: BcRow): boolean => {
      if (!genreTerm) return true;
      const tag = (row.tagTitle ?? "").trim().toLowerCase();
      if (!tag) return false;
      return tag === genreTerm || tag.includes(genreTerm) || genreTerm.includes(tag);
    };
    return cachedPortalFeed(
      `webgames:browsercraft:search:${sort.sort}:${sort.order}:${page}:${term}:${category ?? ""}`,
      WEB_GAME_TTL.list,
      async () => {
        const games = (await fetchCatalog())
          .filter((row) => row.title.toLowerCase().includes(term) && matchesGenre(row))
          .sort((a, b) => {
            if (sort.sort === "title") {
              return a.title.localeCompare(b.title) * (sort.order === "asc" ? 1 : -1);
            }
            if (sort.sort === "rating") return Number(b.rating ?? 0) - Number(a.rating ?? 0);
            return (Date.parse(b.releaseDate ?? "") || 0) - (Date.parse(a.releaseDate ?? "") || 0);
          });
        const start = (page - 1) * PAGE_SIZE;
        const slice = games.slice(start, start + PAGE_SIZE);
        return {
          games: slice.map(toSummary),
          total: games.length,
          hasMore: start + slice.length < games.length,
          nextPage: start + slice.length < games.length ? page + 1 : null,
        };
      },
      { force },
    );
  }

  const key =
    category && /^(genre|tag)\/[a-z0-9-]+$/.test(category) ? category : "games";
  const url = `${ORIGIN}/api/listing?key=${encodeURIComponent(key)}&page=${page}&sort=${sort.sort}&order=${sort.order}`;

  return cachedPortalFeed(
    `webgames:browsercraft:list:${url}`,
    WEB_GAME_TTL.list,
    async () => {
      const response = await fetchPortalJson<ListingResponse>(url);
      const rows = Array.isArray(response.games) ? response.games : [];
      return {
        games: rows.map(toSummary),
        total: null,
        hasMore: rows.length >= PAGE_SIZE,
        nextPage: rows.length >= PAGE_SIZE ? page + 1 : null,
      } satisfies WebGamesFeed;
    },
    { force },
  );
}

export async function fetchBrowsercraftDetail(
  rawSlug: unknown,
  _rawPageUrl?: unknown,
  refresh?: boolean,
): Promise<WebGameDetail> {
  const slug = String(rawSlug ?? "").trim();
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error("BrowserCraft: a game slug is required.");

  return cachedPortalDetail(
    `webgames:browsercraft:detail:${slug}`,
    WEB_GAME_TTL.detail,
    async () => {
    const response = await fetchPortalText(`${ORIGIN}/game/${slug}`);
    ensureOk(response, "game page");
    const match = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/i.exec(
      response.text,
    );
    if (!match) throw new Error("BrowserCraft: could not read this game page.");

    let parsed: {
      props?: { pageProps?: { game?: BcGame; play?: BcPlay } };
    };
    try {
      parsed = JSON.parse(match[1]) as typeof parsed;
    } catch {
      throw new Error("BrowserCraft: the game data was not readable.");
    }

    const game = parsed.props?.pageProps?.game;
    const play = parsed.props?.pageProps?.play;
    if (!game?.slug || !game.title) throw new Error("BrowserCraft: could not read this game.");

    const mode = play?.mode ?? "none";
    const playUrl =
      (mode === "iframe" || mode === "newtab") && play?.url
        ? play.url.replace(/^http:/i, "https:")
        : null;

    const screenshotCount = Math.max(0, Math.min(12, Number(game.screenshots) || 0));
    const screenshots = Array.from(
      { length: screenshotCount },
      (_, index) => `${ORIGIN}/images/games/screenshots/${slug}/${slug}-screenshot-${index + 1}.jpg`,
    );

    const summary = toSummary(game);
    // The detail page's own play object is authoritative over the row shape;
    // a named mode without a URL is not playable anywhere.
    const shape = playShapeFor(playUrl ? mode : "none", Boolean(playUrl));
    const descriptionText = stripTags(
      game.summary && game.summary.trim() ? game.summary : game.storyline,
    );
    return {
      ...summary,
      playable: shape.playable,
      playMode: shape.playMode,
      technology: shape.technology ?? null,
      author: game.companies?.map((company) => company.name).filter(Boolean).join(", ") || null,
      blurb: descriptionText,
      descriptionHtml: descriptionText ? `<p>${escapeHtml(descriptionText)}</p>` : null,
      screenshots,
      tags: summary.genres,
      playUrl,
      embeddable: shape.playMode === "framed",
    } satisfies WebGameDetail;
    },
    { refresh: refresh === true },
  );
}

export async function resolveBrowsercraftPlay(rawSlug: unknown): Promise<string> {
  const detail = await fetchBrowsercraftDetail(rawSlug);
  if (!detail.playUrl) {
    throw new Error("BrowserCraft has no playable link for this game — open its page instead.");
  }
  return detail.playUrl;
}
