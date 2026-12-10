/**
 * Newgrounds — server-rendered HTML adapter.
 *
 * Browse and search are plain pages; the cards carry everything the grid needs.
 * The play URL is the game's own uploads host, extracted from the portal page
 * (see `newgroundsParse.ts` for the escaping quirk).
 */
import type { CheerioAPI } from "cheerio";
import { loadCheerio } from "../../lib/lazyDeps";
import type {
  WebGameDetail,
  WebGamesFeed,
  WebGamesQuery,
} from "../../../../src/types/webgames";
import {
  WEB_GAME_TTL,
  cachedPortalDetail,
  cachedPortalFeed,
  ensureOk,
  fetchPortalText,
  pageNumber,
  parseDate,
  ratingOutOfFive,
  stripTags,
} from "./shared";
import { decodeEntities, parseNewgroundsCards, playUrlFromPage } from "./newgroundsParse";

const ORIGIN = "https://www.newgrounds.com";
const PAGE_SIZE = 20;

const SORT_PARAM: Record<string, string> = {
  new: "date",
  top: "score",
  played: "views",
};

const INTERVAL_PARAM: Record<string, string> = {
  today: "today",
  week: "week",
  month: "month",
  year: "year",
  all: "all",
};

function buildBrowseUrl(query: WebGamesQuery): string {
  const page = pageNumber(query.page);
  const params = new URLSearchParams({
    sort: SORT_PARAM[query.sort ?? "top"] ?? "score",
    interval: INTERVAL_PARAM[query.interval ?? "week"] ?? "week",
    offset: String((page - 1) * PAGE_SIZE),
  });
  const category = query.category ?? query.genre;
  if (category && category !== "all") params.set("genre", category);
  return `${ORIGIN}/games/browse?${params.toString()}`;
}

export async function fetchNewgroundsGames(rawQuery: unknown): Promise<WebGamesFeed> {
  const query = (rawQuery ?? {}) as WebGamesQuery;
  const page = pageNumber(query.page);
  const term = query.query?.trim();

  const category = query.category ?? query.genre;
  let url: string;
  if (term) {
    const params = new URLSearchParams({
      terms: term,
      page: String(page),
      ...(category && category !== "all" ? { genre: category } : {}),
    });
    // The browse endpoint's sort/interval param names are evident in
    // buildBrowseUrl, so search reuses them — but only when the caller
    // actually asked for them, keeping default search URLs unchanged.
    if (query.sort && SORT_PARAM[query.sort]) params.set("sort", SORT_PARAM[query.sort]);
    if (query.interval && INTERVAL_PARAM[query.interval]) {
      params.set("interval", INTERVAL_PARAM[query.interval]);
    }
    url = `${ORIGIN}/search/conduct/games?${params.toString()}`;
  } else {
    url = buildBrowseUrl(query);
  }

  return cachedPortalFeed(
    `webgames:newgrounds:list:${url}`,
    WEB_GAME_TTL.list,
    async () => {
      const response = await fetchPortalText(url);
      ensureOk(response, "browse");
      const games = parseNewgroundsCards(response.text);
      // A long browse page with zero cards means the markup changed (parser
      // drift), not an empty portal — fail loudly (stale cache may answer)
      // instead of caching an empty success.
      if (!term && games.length === 0 && response.text.length > 10_000) {
        throw new Error("Newgrounds: could not read the browse page (no games found).");
      }
      return {
        games: games.slice(0, PAGE_SIZE),
        total: null,
        hasMore: games.length >= PAGE_SIZE,
        nextPage: games.length >= PAGE_SIZE ? page + 1 : null,
      } satisfies WebGamesFeed;
    },
    { force: query.refresh === true || query.force === true },
  );
}

function valueAfter($: CheerioAPI, label: string): string | null {
  let value: string | null = null;
  $("#sidestats dt").each((_, node) => {
    if ($(node).text().trim().toLowerCase() !== label.toLowerCase()) return;
    value = $(node).next("dd").text().replace(/\s+/g, " ").trim() || null;
  });
  return value;
}

export async function fetchNewgroundsDetail(
  rawId: unknown,
  _rawPageUrl?: unknown,
  refresh?: boolean,
): Promise<WebGameDetail> {
  const id = String(rawId ?? "").trim();
  if (!/^\d+$/.test(id)) throw new Error("Newgrounds: a numeric game id is required.");

  return cachedPortalDetail(
    `webgames:newgrounds:detail:${id}`,
    WEB_GAME_TTL.detail,
    async () => {
    const url = `${ORIGIN}/portal/view/${id}`;
    const response = await fetchPortalText(url);
    ensureOk(response, "game page");
    const html = response.text;
    const $ = (await loadCheerio()).load(html);

    const title = $('h2[itemprop="name"]').first().text().trim();
    if (!title) throw new Error("Newgrounds: could not read this game.");

    const rating = ratingOutOfFive($('meta[itemprop="ratingValue"]').attr("content"), 10);
    const ratingCountRaw = Number($('meta[itemprop="ratingCount"]').attr("content"));
    const views = valueAfter($, "Views");
    const playUrl = playUrlFromPage(html);

    const genreText = $("#sidestats dt")
      .filter((_, node) => $(node).text().trim().toLowerCase() === "genre")
      .first()
      .next("dd")
      .text()
      .trim();
    const genres = genreText
      ? genreText.split(/\s*-\s*/).map((part) => part.trim()).filter(Boolean)
      : [];

    const author =
      $(".authorlinks .item-user .item-details h4 a").first().text().trim() ||
      $(".authorlinks a[href*='.newgrounds.com']").first().text().trim() ||
      null;
    const tags = $("dd.tags a")
      .map((_, node) => $(node).text().trim())
      .get()
      .filter(Boolean);

    // Flash builds come back as the Ruffle wrapper (whose URL names it) or a
    // direct .swf; everything else with an embed iframe is HTML5.
    const isFlash = Boolean(
      playUrl && (/ruffle_wrapper/i.test(playUrl) || /\.swf(?:[?#]|$)/i.test(playUrl)),
    );

    return {
      source: "newgrounds",
      id,
      slug: id,
      title: decodeEntities(title),
      author: author ? decodeEntities(author) : null,
      url,
      coverUrl: $('meta[itemprop="thumbnailUrl"]').attr("content") ?? null,
      blurb: stripTags($("#author_comments").text()),
      genres,
      rating,
      ratingCount: Number.isFinite(ratingCountRaw) && ratingCountRaw > 0 ? ratingCountRaw : null,
      plays: views ? Number(views.replace(/[^\d]/g, "")) || null : null,
      releasedAt: parseDate($('meta[itemprop="datePublished"]').attr("content")),
      playMode: playUrl ? "framed" : "none",
      technology: playUrl ? (isFlash ? "flash" : "html5") : null,
      playable: Boolean(playUrl),
      descriptionHtml: $("#author_comments").html(),
      screenshots: [],
      tags,
      playUrl,
      embeddable: Boolean(playUrl),
    } satisfies WebGameDetail;
    },
    { refresh: refresh === true },
  );
}

export async function resolveNewgroundsPlay(rawId: unknown): Promise<string> {
  const detail = await fetchNewgroundsDetail(rawId);
  if (!detail.playUrl) throw new Error("Newgrounds has no playable build for this game.");
  return detail.playUrl;
}
