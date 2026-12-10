/**
 * Cover art for unofficial-port cards.
 *
 * Resolution order:
 *   1. SteamGridDB by title (works for console games, portrait grids, already
 *      rate-limited and cached by the metadata module).
 *   2. Steam store search -> library capsule, then header capsule as the
 *      renderer-side fallback.
 *
 * The wiki table has no images, so art is resolved lazily per visible card in
 * the renderer and cached for a month (a negative result is cached for a week
 * only - most console titles simply are not on Steam).
 *
 * Catalog sources that already expose artwork (`PortSourceProject.imageUrl`)
 * never reach this module: the renderer uses that URL directly and the card
 * skips the lookup, so the provider chain below only covers unnamed titles.
 */
import { cacheGet, cacheDelete, cacheSet } from "../metadata/cache";
import { sgdbGetAssets, sgdbSearchGames } from "../metadata/steamgriddb";
import { httpJson } from "../../lib/http";
import type { PortCover } from "../../../../src/types/port";

const COVER_TTL = 30 * 24 * 60 * 60_000;
const NEGATIVE_COVER_TTL = 7 * 24 * 60 * 60_000;

const EMPTY: PortCover = {
  url: null,
  thumbUrl: null,
  fallbackUrl: null,
  source: null,
};

/** Strip disambiguation suffixes and trademark noise before searching. */
export function coverQuery(name: string): string {
  return name
    .replace(/\((?:[^()]*)\)/g, " ")
    .replace(/[™®©]/g, "")
    .replace(/\s*[-–—]\s*(?:recompiled|recomp|decompiled|decomp|remake|port)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cacheKey(name: string): string {
  return `cover:${coverQuery(name).toLowerCase()}`;
}

const TITLE_STOPWORDS = new Set(["the", "and", "of", "a", "an", "into", "vs", "for", "to", "with"]);

function titleTokens(value: string): string[] {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

/**
 * Distinctive words of a title: long enough to identify a game and not
 * filler. Short titles ("Axiom", "Doom") fall back to any non-filler word.
 */
function distinctiveTokens(value: string): string[] {
  const tokens = titleTokens(value);
  const distinctive = tokens.filter((token) => token.length >= 4 && !TITLE_STOPWORDS.has(token));
  if (distinctive.length) return distinctive;
  return tokens.filter((token) => token.length >= 2 && !TITLE_STOPWORDS.has(token));
}

/**
 * True when a provider's first-hit title shares a distinctive token with the
 * query. Search providers happily answer "Mario" for "Super Mario 64" or a
 * sequel for its prequel; without this gate the wrong game's art is cached
 * under the queried title for weeks.
 */
export function sharesDistinctiveToken(query: string, candidate: string): boolean {
  if (!candidate.trim()) return false;
  const candidateTokenList = titleTokens(candidate);
  if (candidateTokenList.join(" ") === titleTokens(query).join(" ") && candidateTokenList.length) {
    return true;
  }
  const candidateTokens = new Set(candidateTokenList);
  return distinctiveTokens(query).some((token) => candidateTokens.has(token));
}

interface SteamStoreSearchResponse {
  items?: { id?: number; name?: string }[];
}

async function steamCover(name: string): Promise<PortCover | null> {
  const query = coverQuery(name);
  if (!query) return null;
  try {
    const payload = await httpJson<SteamStoreSearchResponse>(
      `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&l=english&cc=US`,
      { timeoutMs: 8_000, retries: 0 },
    );
    const firstHit = payload.items?.[0];
    const appId = firstHit?.id;
    if (!appId) return null;
    // Only the first hit is ever accepted, and only when it actually looks
    // like this game; otherwise the caller shows no cover instead of a
    // stranger's box art.
    if (!sharesDistinctiveToken(query, firstHit.name ?? "")) return null;
    const base = `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}`;
    return {
      url: `${base}/library_600x900.jpg`,
      thumbUrl: `${base}/library_600x900.jpg`,
      fallbackUrl: `${base}/header.jpg`,
      source: "steam",
    };
  } catch {
    return null;
  }
}

async function resolveCover(name: string): Promise<PortCover> {
  const query = coverQuery(name);
  try {
    // `sgdbGetAssets` hides which game it matched, so gate it on the search
    // suggestions: any suggestion sharing a distinctive token with the query
    // means the first hit is plausibly this game. A miss (or an unconfigured
    // key) falls through to the keyless Steam search below.
    let sgdbMatches = false;
    try {
      const suggestions = await sgdbSearchGames(query);
      sgdbMatches = suggestions.some((suggestion) =>
        sharesDistinctiveToken(query, suggestion.name),
      );
    } catch {
      sgdbMatches = false;
    }
    if (sgdbMatches) {
      const assets = await sgdbGetAssets(null, query);
      if (assets?.gridUrl) {
        return {
          url: assets.gridUrl,
          thumbUrl: assets.gridThumbUrl || assets.gridUrl,
          fallbackUrl: assets.heroUrl || null,
          source: "steamgriddb",
        };
      }
    }
  } catch {
    // Missing key or provider outage - try the keyless Steam search.
  }
  return (await steamCover(name)) ?? EMPTY;
}

/**
 * Cached cover honoring two lifetimes: positives live for `COVER_TTL`, a
 * negative (no art anywhere) only for `NEGATIVE_COVER_TTL`, after which the
 * title is resolved again in case art was uploaded meanwhile.
 */
function readCoverCache(key: string): PortCover | undefined {
  const fresh = cacheGet<PortCover>("ports", key, NEGATIVE_COVER_TTL);
  if (fresh !== undefined) return fresh;
  const hit = cacheGet<PortCover>("ports", key, COVER_TTL);
  return hit?.url ? hit : undefined;
}

/** In-flight resolutions, so concurrent cards for one title share one call. */
const coverInflight = new Map<string, Promise<PortCover>>();

/** Cached cover for one title. `force` re-resolves a previously missed one. */
export async function getPortCover(name: string, force = false): Promise<PortCover> {
  const title = coverQuery(name).slice(0, 160);
  if (!title) return EMPTY;
  const key = cacheKey(title);
  if (force) cacheDelete("ports", key);
  else {
    const hit = readCoverCache(key);
    if (hit !== undefined) return hit;
  }
  const pending = coverInflight.get(key);
  if (pending) return pending;
  const request = resolveCover(title)
    .then((cover) => {
      cacheSet("ports", key, cover);
      return cover;
    })
    .finally(() => {
      if (coverInflight.get(key) === request) coverInflight.delete(key);
    });
  coverInflight.set(key, request);
  return request;
}

/** Batch variant used when a group of cards scrolls into view. */
export async function getPortCovers(names: string[]): Promise<Record<string, PortCover>> {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))].slice(0, 48);
  const result: Record<string, PortCover> = {};
  const cold: string[] = [];

  // Answer every cache hit synchronously (memory, then disk) so a prefetch for
  // an already-seen page never touches a provider.
  for (const name of unique) {
    const title = coverQuery(name).slice(0, 160);
    if (!title) {
      result[name] = EMPTY;
      continue;
    }
    const hit = readCoverCache(cacheKey(title));
    if (hit !== undefined) result[name] = hit;
    else cold.push(name);
  }

  // Cold names resolve concurrently; a provider failure yields an empty cover
  // for that name instead of rejecting the whole batch.
  const resolved = await Promise.all(
    cold.map(async (name) => {
      try {
        return [name, await getPortCover(name)] as const;
      } catch {
        return [name, EMPTY] as const;
      }
    }),
  );
  for (const [name, cover] of resolved) result[name] = cover;
  return result;
}
