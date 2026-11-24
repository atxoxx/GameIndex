/**
 * Community audience signals for games Steam cannot describe.
 *
 * Two independent, deliberately separated providers:
 *
 *  - **Twitch (Helix)** — a live attention proxy. Viewers are not players and
 *    players are not viewers, so the UI labels it "Twitch viewers" and never
 *    merges it into a player count. The app token is the same client-credentials
 *    token IGDB already obtains, so no extra setup is required; without IGDB
 *    credentials the provider simply reports "unavailable".
 *
 *  - **MMO Stats** — a modelled *daily* player estimate with a ~50% interval
 *    and a confidence band. Not concurrent players, and the site abstains for
 *    titles it cannot support (Star Citizen, Tibia). We surface the range and
 *    the confidence instead of inventing a point value.
 *
 * Licensing note: MMO Stats' terms permit temporary personal, non-commercial
 * viewing only. We therefore fetch one CSV per game on the user's machine,
 * cache it locally for a few hours, and always show the source link — no
 * bundled dataset, no shared cache, no redistribution. A written permission
 * request is still advisable before shipping commercially.
 */
import { httpJson, httpText } from "../../lib/http";
import { cacheGet, cacheSet, TTL } from "./cache";
import { getTwitchAppToken, igdbCredentials } from "./igdb";
import type {
  MmoEstimateConfidence,
  MmoPlayerEstimate,
  TwitchViewerCount,
} from "../../../../src/types/game";

const MMO_STATS_BASE = "https://mmostats.com";
const TWITCH_HELIX = "https://api.twitch.tv/helix";
const TWITCH_MAX_PAGES = 20;
const TWITCH_PAGE_SIZE = 100;
/** A weekly cadence means a row older than this is no longer "current". */
const MMO_FRESH_DAYS = 7;
/** The site expires estimates after 30 days; older rows are not shown at all. */
const MMO_MAX_AGE_DAYS = 30;

/**
 * Verified MMO Stats slugs, keyed by the normalized title.
 *
 * Built from the site's own sitemap: slugs are case-sensitive and there is no
 * search API, so guessing a slug from a title would 404 or, worse, land on a
 * different game. Unknown titles therefore report "no estimate".
 */
const MMO_SLUGS: Record<string, string> = {
  "world of warcraft": "world-of-warcraft",
  wow: "world-of-warcraft",
  "world of warcraft classic": "world-of-warcraft-classic",
  "wow classic": "world-of-warcraft-classic",
  "world of warcraft the burning crusade classic": "world-of-warcraft-classic",
  "world of warcraft wrath of the lich king classic": "world-of-warcraft-classic",
  "world of warcraft cataclysm classic": "world-of-warcraft-classic",
  "world of warcraft mists of pandaria classic": "world-of-warcraft-classic",
  "world of warcraft forever": "world-of-warcraft-forever",
  "final fantasy xiv": "final-fantasy-xiv-online",
  "final fantasy xiv online": "final-fantasy-xiv-online",
  ffxiv: "final-fantasy-xiv-online",
  "final fantasy xi": "final-fantasy-xi-online",
  "final fantasy xi online": "final-fantasy-xi-online",
  "star citizen": "star-citizen",
  "old school runescape": "old-school-runescape",
  osrs: "old-school-runescape",
  runescape: "runescape",
  "runescape 3": "runescape",
  rs3: "runescape",
  "runescape classic": "runescape-classic",
  "eve online": "eve-online",
  eve: "eve-online",
  "guild wars 2": "guild-wars-2",
  gw2: "guild-wars-2",
  "the elder scrolls online": "the-elder-scrolls-online",
  eso: "the-elder-scrolls-online",
  "albion online": "albion-online",
  "black desert online": "black-desert-online",
  "path of exile": "path-of-exile",
  poe: "path-of-exile",
  "path of exile 2": "path-of-exile-2",
  "destiny 2": "destiny-2",
  "diablo iv": "diablo-iv",
  "diablo 4": "diablo-iv",
  "lost ark": "lost-ark",
  warframe: "warframe",
  "new world": "new-world-aeternum",
  "new world aeternum": "new-world-aeternum",
  minecraft: "minecraft",
  roblox: "roblox",
  tibia: "tibia",
};

/** Lowercase, strip accents/punctuation so titles compare safely. */
export function normalizeGameTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[™®©]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** MMO Stats page slug for a title, or `null` when the site has no page. */
export function mmoStatsSlug(gameName: string): string | null {
  return MMO_SLUGS[normalizeGameTitle(gameName)] ?? null;
}

let slugIndexMemo: Map<string, string> | null = null;

/**
 * Full slug index built from MMO Stats' sitemap.
 *
 * The curated table above covers aliases ("OSRS", "wow") but would otherwise
 * miss every new or minor title — Aion 2 has a page and a real estimate, yet
 * no hand-written entry. The sitemap lists all ~5k slugs, so normalizing the
 * slug back into a title gives a safe exact-match lookup. Colliding
 * normalizations are dropped rather than guessed. Cached for a day; a failed
 * fetch simply falls back to the curated table.
 */
async function loadMmoSlugIndex(): Promise<Map<string, string>> {
  if (slugIndexMemo) return slugIndexMemo;
  const cached = cacheGet<Record<string, string>>("mmostats", "slug-index", TTL.mmoSlugIndex);
  if (cached) {
    slugIndexMemo = new Map(Object.entries(cached));
    return slugIndexMemo;
  }

  const response = await httpText(MMO_SITEMAP, {
    timeoutMs: 20_000,
    retries: 1,
    maxBytes: 4 * 1024 * 1024,
  });
  if (!response.ok) {
    throw new Error(`MMO Stats sitemap returned HTTP ${response.status}`);
  }

  const byTitle = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const match of response.text.matchAll(
    /<loc>\s*https:\/\/mmostats\.com\/game\/([^<\s]+)\s*<\/loc>/g,
  )) {
    let slug: string;
    try {
      slug = decodeURIComponent(match[1]);
    } catch {
      continue;
    }
    const key = normalizeGameTitle(slug.replace(/-/g, " "));
    if (!key) continue;
    if (byTitle.has(key)) ambiguous.add(key);
    else byTitle.set(key, slug);
  }
  for (const key of ambiguous) byTitle.delete(key);

  cacheSet("mmostats", "slug-index", Object.fromEntries(byTitle));
  slugIndexMemo = byTitle;
  return byTitle;
}

/** Curated alias first, then the sitemap index, then nothing. */
export async function resolveMmoStatsSlug(gameName: string): Promise<string | null> {
  const normalized = normalizeGameTitle(gameName);
  if (!normalized) return null;
  const curated = MMO_SLUGS[normalized];
  if (curated) return curated;
  try {
    return (await loadMmoSlugIndex()).get(normalized) ?? null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[community] MMO Stats slug index unavailable: ${message}`);
    return null;
  }
}

/** MMO Stats exposes every game slug through its sitemap. */
const MMO_SITEMAP = `${MMO_STATS_BASE}/sitemap/games.xml`;

interface MmoCsvRow {
  day: string;
  players: number;
  low: number | null;
  high: number | null;
  confidence: MmoEstimateConfidence | null;
}

function parseConfidence(value: string | undefined): MmoEstimateConfidence | null {
  const level = value?.trim().toUpperCase();
  return level === "LOW" || level === "MEDIUM" || level === "HIGH" ? level : null;
}

function parsePositive(value: string | undefined): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

/**
 * Parse the last usable row of `day,daily_players_mid,min,max,confidence`.
 * Header-only responses are the site's way of saying "no reliable estimate",
 * and malformed rows are skipped rather than guessed at.
 */
export function parseMmoStatsCsv(csv: string): MmoCsvRow | null {
  const lines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  let latest: MmoCsvRow | null = null;
  for (const line of lines.slice(1)) {
    const [day, mid, min, max, confidence] = line.split(",");
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const players = parsePositive(mid);
    if (players === null) continue;
    if (latest && day <= latest.day) continue;
    const low = parsePositive(min);
    const high = parsePositive(max);
    latest = {
      day,
      players,
      low: low !== null && low <= players ? low : null,
      high: high !== null && high >= players ? high : null,
      confidence: parseConfidence(confidence),
    };
  }
  return latest;
}

/** Whole days between an ISO date and now; `Infinity` for an invalid date. */
function ageInDays(isoDay: string, now = Date.now()): number {
  const then = Date.parse(`${isoDay}T00:00:00Z`);
  if (!Number.isFinite(then)) return Number.POSITIVE_INFINITY;
  return (now - then) / 86_400_000;
}

/**
 * Modelled daily-player estimate for one game, or `null` when MMO Stats has
 * no page, abstains, or the last row is older than its 30-day expiry.
 */
export async function getMmoEstimate(gameName: string): Promise<MmoPlayerEstimate | null> {
  const slug = await resolveMmoStatsSlug(gameName);
  if (!slug) return null;

  const cached = cacheGet<MmoPlayerEstimate | null>("mmostats", slug, TTL.mmoEstimate);
  if (cached !== undefined) return cached;
  if (cacheGet<true>("mmostats", `${slug}:error`, TTL.mmoEstimateMiss) === true) {
    return null;
  }

  try {
    const response = await httpText(`${MMO_STATS_BASE}/game/${slug}/data.csv`, {
      timeoutMs: 10_000,
      retries: 1,
      headers: { accept: "text/csv" },
      maxBytes: 512 * 1024,
    });
    if (response.status === 404) {
      // No page for this title: deterministic, so abstain for the full TTL.
      cacheSet("mmostats", slug, null);
      return null;
    }
    if (!response.ok) {
      throw new Error(`MMO Stats returned HTTP ${response.status} for ${slug}`);
    }
    const row = parseMmoStatsCsv(response.text);
    if (!row) {
      cacheSet("mmostats", slug, null);
      return null;
    }
    const age = ageInDays(row.day);
    if (age > MMO_MAX_AGE_DAYS) {
      cacheSet("mmostats", slug, null);
      return null;
    }
    const estimate: MmoPlayerEstimate = {
      slug,
      asOf: row.day,
      players: row.players,
      low: row.low,
      high: row.high,
      confidence: row.confidence,
      stale: age > MMO_FRESH_DAYS,
      sourceUrl: `${MMO_STATS_BASE}/game/${slug}`,
    };
    cacheSet("mmostats", slug, estimate);
    return estimate;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[community] MMO Stats unavailable for ${slug}: ${message}`);
    cacheSet("mmostats", `${slug}:error`, true);
    return null;
  }
}

interface TwitchGame {
  id: string;
  name: string;
  box_art_url?: string;
}

interface TwitchStream {
  user_id?: string;
  viewer_count?: number;
}

interface TwitchStreamsPage {
  data?: TwitchStream[];
  pagination?: { cursor?: string };
}

async function twitchHelix<T>(path: string): Promise<T> {
  const credentials = igdbCredentials();
  if (!credentials) {
    throw new Error(
      "Twitch is not configured — add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.",
    );
  }
  const token = await getTwitchAppToken();
  return httpJson<T>(`${TWITCH_HELIX}${path}`, {
    timeoutMs: 10_000,
    retries: 1,
    headers: {
      "Client-Id": credentials.clientId,
      Authorization: `Bearer ${token}`,
    },
  });
}

/**
 * Suffixes that mark a different product rather than a subtitle. Matching
 * "World of Warcraft" to "World of Warcraft Classic" would show retail's
 * audience for a separate game, so those tails are rejected.
 */
const EDITION_TAIL =
  /^(classic|remastered?|definitive|complete|ultimate|deluxe|gold|enhanced|legendary|anniversary|goty|game of the year|\d+|ii|iii|iv|v|vi|vii|viii|ix|x)(\b|$)/i;

function isEditionTail(rest: string): boolean {
  return EDITION_TAIL.test(rest.trim());
}

/**
 * Twitch's own category names are not always our titles ("The Witcher 3" is
 * filed as "The Witcher 3: Wild Hunt", CS2 as "Counter-Strike"), so accept an
 * exact normalized match plus a prefix/suffix match on a whole-word boundary.
 * A short or unrelated overlap is rejected rather than mapped to a wrong game,
 * and a known edition suffix on the longer side ("Classic", "2") is refused.
 */
function twitchCategoryMatches(candidate: string, wanted: string): boolean {
  const left = normalizeGameTitle(candidate);
  const right = normalizeGameTitle(wanted);
  if (!left || !right) return false;
  if (left === right) return true;
  if (
    left.length >= 5 &&
    right.startsWith(`${left} `) &&
    !isEditionTail(right.slice(left.length))
  ) {
    return true;
  }
  if (
    right.length >= 5 &&
    left.startsWith(`${right} `) &&
    !isEditionTail(left.slice(right.length))
  ) {
    return true;
  }
  if (left.length >= 5 && right.endsWith(` ${left}`)) return true;
  if (right.length >= 5 && left.endsWith(` ${right}`)) return true;
  return false;
}

/**
 * Titles whose live streams sit in a differently named Twitch category.
 * Counter-Strike 2 has no category of its own — Twitch kept "Counter-Strike"
 * (id 32399), so the name lookup and search both miss without this.
 */
const TWITCH_CATEGORY_ALIASES: Record<string, string> = {
  "counter strike 2": "Counter-Strike",
  "counter strike global offensive": "Counter-Strike",
  cs2: "Counter-Strike",
  csgo: "Counter-Strike",
};

/**
 * Resolve a Twitch category. `igdb_id` is exact when available (Twitch owns
 * IGDB); otherwise name lookup, a known alias, then category search must pass
 * the match test, so a similar title can never inherit the wrong game's
 * viewers.
 */
async function resolveTwitchGame(
  igdbId: number | null,
  gameName: string | null,
): Promise<TwitchGame | null> {
  if (igdbId && igdbId > 0) {
    const byId = await twitchHelix<{ data?: TwitchGame[] }>(
      `/games?igdb_id=${encodeURIComponent(String(igdbId))}`,
    );
    const match = byId.data?.[0];
    if (match?.id) return match;
  }
  if (!gameName) return null;
  const wanted = normalizeGameTitle(gameName);
  if (!wanted) return null;

  const byName = await twitchHelix<{ data?: TwitchGame[] }>(
    `/games?name=${encodeURIComponent(gameName)}`,
  );
  const named = byName.data?.find((candidate) =>
    twitchCategoryMatches(candidate.name, gameName),
  );
  if (named?.id) return named;

  const alias = TWITCH_CATEGORY_ALIASES[wanted];
  if (alias) {
    const byAlias = await twitchHelix<{ data?: TwitchGame[] }>(
      `/games?name=${encodeURIComponent(alias)}`,
    );
    const aliased = byAlias.data?.find(
      (candidate) => normalizeGameTitle(candidate.name) === normalizeGameTitle(alias),
    );
    if (aliased?.id) return aliased;
  }

  const search = await twitchHelix<{ data?: TwitchGame[] }>(
    `/search/categories?query=${encodeURIComponent(gameName)}`,
  );
  const found = search.data?.find((candidate) =>
    twitchCategoryMatches(candidate.name, gameName),
  );
  return found?.id ? found : null;
}

/**
 * Live Twitch viewers for a game's category, or `null` when the category
 * cannot be resolved or Twitch is not configured.
 *
 * Helix returns at most 100 streams per page and no aggregate viewer total, so
 * the sum pages through up to `TWITCH_MAX_PAGES` pages (largest streams first).
 * Streams are deduped by `user_id` because the list is live and 6-8% of rows
 * repeat across pages; without that the sum overcounts. When the page cap is
 * hit before the last page, `exact` is false and the value is a lower bound —
 * never a fabricated estimate.
 */
export async function getTwitchViewers(
  igdbId: number | null,
  gameName: string | null,
): Promise<TwitchViewerCount | null> {
  const cacheKey = igdbId && igdbId > 0 ? `igdb:${igdbId}` : `name:${normalizeGameTitle(gameName ?? "")}`;
  const cached = cacheGet<TwitchViewerCount | null>("twitch", cacheKey, TTL.twitchViewers);
  if (cached !== undefined) return cached;

  try {
    const game = await resolveTwitchGame(igdbId, gameName);
    if (!game) {
      cacheSet("twitch", cacheKey, null);
      return null;
    }

    // A live stream list shifts between pages, so the same user can appear
    // twice. Keep their highest reading and sum each user once.
    const peakByUser = new Map<string, number>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const params = new URLSearchParams({
        game_id: game.id,
        first: String(TWITCH_PAGE_SIZE),
      });
      if (cursor) params.set("after", cursor);
      const page = await twitchHelix<TwitchStreamsPage>(`/streams?${params.toString()}`);
      for (const stream of page.data ?? []) {
        const userId = stream.user_id;
        if (!userId) continue;
        if (typeof stream.viewer_count !== "number" || stream.viewer_count <= 0) continue;
        const current = peakByUser.get(userId) ?? 0;
        if (stream.viewer_count > current) peakByUser.set(userId, stream.viewer_count);
      }
      cursor = page.pagination?.cursor || undefined;
      pages += 1;
    } while (cursor && pages < TWITCH_MAX_PAGES);

    let viewers = 0;
    for (const count of peakByUser.values()) viewers += count;
    const streams = peakByUser.size;

    const result: TwitchViewerCount = {
      gameId: game.id,
      gameName: game.name,
      viewers,
      streams,
      exact: !cursor,
      asOf: Date.now(),
      directoryUrl: `https://www.twitch.tv/directory/category/${encodeURIComponent(
        game.name.toLowerCase().replace(/\s+/g, "-"),
      )}`,
    };
    cacheSet("twitch", cacheKey, result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[community] Twitch viewers unavailable for ${gameName ?? igdbId}: ${message}`);
    cacheSet("twitch", cacheKey, null);
    return null;
  }
}
