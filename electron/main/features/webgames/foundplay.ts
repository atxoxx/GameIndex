/**
 * FoundPlay — discovery catalogue with an official API.
 *
 * `GET /api/games` is sanctioned (their terms explicitly allow the API, and
 * forbid bulk listing scraping) but caps at 25 rows with no paging, so this is
 * a top-results feed rather than an endless grid. FoundPlay hosts nothing: the
 * Play button points at the publisher, and the publisher URL is resolved from
 * the `/go/<slug>` mirror (canonical link, og:url, then JSON-LD).
 */
import type {
  WebGameDetail,
  WebGameSummary,
  WebGamesFeed,
  WebGamesQuery,
} from "../../../../src/types/webgames";
import {
  WEB_GAME_TTL,
  absoluteUrl,
  cachedPortal,
  cachedPortalFeed,
  ensureOk,
  fetchPortalJson,
  fetchPortalText,
  parseDate,
  stripTags,
} from "./shared";

const ORIGIN = "https://foundplay.io";
const LIMIT = 25;

const SORT_PARAM: Record<string, string> = {
  popular: "popular",
  trending: "trending",
  new: "new",
  best: "best",
};

export const FOUNDPLAY_GENRES: { value: string; label: string }[] = [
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
].map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));

interface FoundplayRow {
  title?: unknown;
  pitch?: unknown;
  url?: unknown;
  canonicalUrl?: unknown;
  listedAt?: unknown;
  genres?: unknown;
  plays?: unknown;
  creatorX?: unknown;
}

function slugFromUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const parts = new URL(value).pathname.split("/").filter(Boolean);
    const index = parts.indexOf("games");
    return index >= 0 ? parts[index + 1] ?? null : parts[parts.length - 1] ?? null;
  } catch {
    return null;
  }
}

/** One request per page of results resolves the cover ids in bulk. */
async function coversFor(slugs: string[]): Promise<Record<string, string>> {
  if (slugs.length === 0) return {};
  const key = `webgames:foundplay:covers:${slugs.join(",")}`;
  return cachedPortal(key, WEB_GAME_TTL.list, async () => {
    try {
      const payload = await fetchPortalJson<{
        games?: { slug?: unknown; coverId?: unknown }[];
      }>(`${ORIGIN}/api/played?slugs=${encodeURIComponent(slugs.join(","))}`);
      const map: Record<string, string> = {};
      for (const entry of payload.games ?? []) {
        const slug = typeof entry.slug === "string" ? entry.slug : "";
        const coverId = typeof entry.coverId === "string" ? entry.coverId : "";
        if (slug && coverId) map[slug] = `${ORIGIN}/media/${coverId}`;
      }
      return map;
    } catch {
      return {};
    }
  });
}

function toSummary(row: FoundplayRow, cover: string | null): WebGameSummary | null {
  const title = typeof row.title === "string" ? row.title : "";
  const slug = slugFromUrl(row.canonicalUrl ?? row.url);
  if (!title || !slug) return null;
  return {
    source: "foundplay",
    id: slug,
    slug,
    title,
    author: typeof row.creatorX === "string" ? `@${row.creatorX.replace(/^@/, "")}` : null,
    url: `${ORIGIN}/games/${slug}`,
    coverUrl: cover,
    blurb: typeof row.pitch === "string" ? stripTags(row.pitch) : null,
    genres: Array.isArray(row.genres)
      ? row.genres.filter((value): value is string => typeof value === "string")
      : [],
    rating: null,
    ratingCount: null,
    plays: Number.isFinite(Number(row.plays)) ? Number(row.plays) : null,
    releasedAt: parseDate(row.listedAt),
    playable: true,
  };
}

export async function fetchFoundplayGames(rawQuery: unknown): Promise<WebGamesFeed> {
  const query = (rawQuery ?? {}) as WebGamesQuery;
  const params = new URLSearchParams({
    limit: String(LIMIT),
    sort: SORT_PARAM[query.sort ?? "popular"] ?? "popular",
  });
  if (query.query?.trim()) params.set("q", query.query.trim());
  if (query.category && query.category !== "all") params.set("genre", query.category);
  if (query.phone) params.set("phone", "true");
  if (query.multiplayer) params.set("multiplayer", "true");
  const url = `${ORIGIN}/api/games?${params.toString()}`;

  return cachedPortalFeed(`webgames:foundplay:list:${url}`, WEB_GAME_TTL.list, async () => {
    const payload = await fetchPortalJson<{ total?: unknown; games?: FoundplayRow[] }>(url);
    const rows = Array.isArray(payload.games) ? payload.games : [];
    const slugs = rows
      .map((row) => slugFromUrl(row.canonicalUrl ?? row.url))
      .filter((slug): slug is string => Boolean(slug));
    const covers = await coversFor(slugs);
    const games = rows
      .map((row) => toSummary(row, covers[slugFromUrl(row.canonicalUrl ?? row.url) ?? ""] ?? null))
      .filter((game): game is WebGameSummary => Boolean(game));

    return {
      games,
      total: Number.isFinite(Number(payload.total)) ? Number(payload.total) : null,
      // The API is top-N: there is no page 2 to ask for.
      hasMore: false,
      nextPage: null,
    } satisfies WebGamesFeed;
  });
}

function jsonLdBlocks(html: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  const pattern = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as unknown;
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (entry && typeof entry === "object") blocks.push(entry as Record<string, unknown>);
        }
      } else if (parsed && typeof parsed === "object") {
        blocks.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore malformed blocks.
    }
  }
  return blocks;
}

function metaContent(html: string, property: string): string | null {
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`,
    "i",
  );
  const alt = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${property}["']`,
    "i",
  );
  return pattern.exec(html)?.[1] ?? alt.exec(html)?.[1] ?? null;
}

/** Resolve the publisher URL from FoundPlay's `/go/<slug>` mirror. */
async function resolvePublisherUrl(slug: string): Promise<string | null> {
  const response = await fetchPortalText(`${ORIGIN}/go/${slug}`, {
    headers: { accept: "text/html,application/xhtml+xml" },
    retries: 1,
  });
  if (response.status < 200 || response.status >= 300) return null;
  const html = response.text;

  const candidates = [
    metaContent(html, "og:url"),
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i.exec(html)?.[1] ?? null,
  ];
  for (const block of jsonLdBlocks(html)) {
    if (typeof block.url === "string") candidates.push(block.url);
  }
  for (const candidate of candidates) {
    const url = absoluteUrl(ORIGIN, candidate);
    if (!url) continue;
    try {
      const host = new URL(url).hostname;
      if (host !== "foundplay.io" && !host.endsWith(".foundplay.io")) return url;
    } catch {
      // Skip malformed candidates.
    }
  }
  return null;
}

export async function fetchFoundplayDetail(rawSlug: unknown): Promise<WebGameDetail> {
  const slug = String(rawSlug ?? "").trim();
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error("FoundPlay: a game slug is required.");

  return cachedPortal(`webgames:foundplay:detail:${slug}`, WEB_GAME_TTL.detail, async () => {
    const url = `${ORIGIN}/games/${slug}`;
    const response = await fetchPortalText(url);
    ensureOk(response, "game page");
    const html = response.text;
    const blocks = jsonLdBlocks(html);
    const product = blocks.find((block) => block["@type"] === "VideoGame") ?? blocks[0] ?? {};

    const title =
      (typeof product.name === "string" ? product.name : null) ??
      /<h1[^>]*>([^<]+)<\/h1>/i.exec(html)?.[1]?.trim() ??
      null;
    if (!title) throw new Error("FoundPlay: could not read this game.");

    const cover = metaContent(html, "og:image");
    const description =
      typeof product.description === "string"
        ? product.description
        : metaContent(html, "og:description");
    const genres = Array.isArray(product.genre)
      ? product.genre.filter((value): value is string => typeof value === "string")
      : typeof product.genre === "string"
        ? [product.genre]
        : [];
    const tags = Array.from(
      new Set(
        Array.from(html.matchAll(/\/tags\/([a-z0-9-]+)/gi)).map((match) => match[1]),
      ),
    ).slice(0, 24);
    const stats = product.interactionStatistic as
      | { userInteractionCount?: unknown }
      | undefined;
    const author = product.author as { name?: unknown } | undefined;
    const screenshots = Array.from(
      new Set(
        Array.from(html.matchAll(/https:\/\/foundplay\.io\/media\/[A-Za-z0-9_-]+/g)).map(
          (match) => match[0],
        ),
      ),
    ).slice(0, 8);

    let playUrl: string | null = null;
    try {
      playUrl = await resolvePublisherUrl(slug);
    } catch {
      // The mirror can 403/429 for Cloudflare-protected publishers.
    }

    return {
      source: "foundplay",
      id: slug,
      slug,
      title: stripTags(title) ?? title,
      author: typeof author?.name === "string" ? author.name : null,
      url,
      coverUrl: cover ? absoluteUrl(ORIGIN, cover) : null,
      blurb: stripTags(description),
      genres,
      rating: null,
      ratingCount: null,
      plays: Number.isFinite(Number(stats?.userInteractionCount))
        ? Number(stats?.userInteractionCount)
        : null,
      releasedAt: parseDate(product.datePublished),
      playable: Boolean(playUrl),
      descriptionHtml: description ? `<p>${stripTags(description)}</p>` : null,
      screenshots,
      tags,
      playUrl,
      embeddable: Boolean(playUrl),
    } satisfies WebGameDetail;
  });
}

export async function resolveFoundplayPlay(rawSlug: unknown): Promise<string> {
  const slug = String(rawSlug ?? "").trim();
  if (!slug) throw new Error("FoundPlay: a game slug is required.");
  const url = await resolvePublisherUrl(slug);
  if (!url) {
    throw new Error("FoundPlay could not resolve this game's publisher page.");
  }
  return url;
}
