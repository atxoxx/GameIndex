/**
 * Pure parsing for Spawn.
 *
 * Two sources feed this module: the documented public feed
 * (`/api/feed` returns `{ ok, games, creators }`) and a game page's
 * server-rendered HTML. The page ships its data as a Next.js RSC payload
 * (`self.__next_f.push([1, "…"])`), and the game record inside it is plain
 * JSON once the flight chunks are joined, so this stays string based — no
 * Cheerio, no DOM.
 *
 * Kept apart from the fetch/cache layer so it can be tested without Electron.
 */
import type { WebGameSummary } from "../../../../src/types/webgames";

export const SPAWN_ORIGIN = "https://www.spawn.co";

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function integer(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null;
}

function textList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => text(entry))
    .filter((entry): entry is string => Boolean(entry));
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) =>
      String.fromCodePoint(parseInt(code, 16)),
    );
}

/** `https://www.spawn.co/@user/adventure` — the page without `/play`. */
export function spawnPageUrl(username: string, adventureName: string): string {
  const user = encodeURIComponent(username.replace(/^@/, ""));
  return `${SPAWN_ORIGIN}/@${user}/${encodeURIComponent(adventureName)}`;
}

export function spawnPlayUrl(username: string, adventureName: string): string {
  return `${spawnPageUrl(username, adventureName)}/play`;
}

/** Append `/play` to a canonical page URL, dropping any query or fragment. */
export function playUrlForPage(pageUrl: string): string {
  const withPlay = (value: string): string => {
    const path = value.replace(/\/+$/, "");
    return /\/play$/i.test(path) ? path : `${path}/play`;
  };
  try {
    const url = new URL(pageUrl);
    url.pathname = withPlay(url.pathname);
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return withPlay(pageUrl);
  }
}

/**
 * One feed row → a normalised summary.
 *
 * Spawn keys the game row by `app_id` (the row's own `id` is the app version),
 * nests the game under `games` and the creator under `profiles`, and only
 * carries box art on the row. Rows without the pieces needed to build the
 * `/@user/adventure` page are dropped.
 */
export function toSpawnSummary(row: unknown): WebGameSummary | null {
  const entry = record(row);
  if (!entry) return null;

  const id = text(entry.app_id);
  const games = record(entry.games);
  const profiles = record(entry.profiles);
  const box = record(entry.box_copy);

  const title = text(games?.name) ?? text(box?.headline);
  const adventureName = text(games?.adventure_name);
  const username = text(profiles?.username);
  if (!id || !title || !adventureName || !username) return null;

  const genreTags = textList(entry.genre_tags);
  const genres = genreTags.length > 0 ? genreTags : textList(entry.ai_genre_tags);
  const likes = integer(entry.like_count);
  const plays = integer(entry.play_count);
  const minAge = integer(games?.min_age);
  const desktop = entry.works_on_desktop;
  const mobile = entry.mobile_playable;

  return {
    source: "spawn",
    id,
    slug: adventureName,
    title,
    author: username,
    url: spawnPageUrl(username, adventureName),
    coverUrl: text(entry.custom_thumbnail_url) ?? text(entry.og_image_url),
    blurb: text(box?.blurb) ?? text(box?.headline),
    genres,
    rating: null,
    ratingCount: null,
    plays,
    ...(likes !== null ? { likes } : {}),
    ...(minAge !== null ? { minAge } : {}),
    releasedAt: text(entry.posted_at) ?? text(entry.last_published_at),
    // Only an explicit "no" on both platforms is a known non-starter; the
    // flags are frequently null while the game still launches.
    playable: !(desktop === false && mobile === false),
    // Spawn pages refuse framing, so the player loads them top-level.
    playMode: !(desktop === false && mobile === false) ? "top-level" : "none",
    technology: !(desktop === false && mobile === false) ? "html5" : null,
  };
}

/** Normalise a feed payload, deduplicating by `app_id` (hot hangs repeat). */
export function parseSpawnFeed(payload: unknown): WebGameSummary[] {
  const root = record(payload);
  const rows = Array.isArray(root?.games) ? root.games : [];
  const games: WebGameSummary[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const game = toSpawnSummary(row);
    if (!game || seen.has(game.id)) continue;
    seen.add(game.id);
    games.push(game);
  }
  return games;
}

/** Join the `self.__next_f.push([1, "…"])` chunks into one flight string. */
export function rscFlightPayload(html: string): string {
  const pattern = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  const chunks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    try {
      const value = JSON.parse(match[1]) as unknown;
      if (typeof value === "string") chunks.push(value);
    } catch {
      // A malformed chunk is skipped; the rest of the payload still helps.
    }
  }
  return chunks.join("\n");
}

/** End index (inclusive) of the JSON object starting at `start`. */
function balancedJson(textValue: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < textValue.length; index += 1) {
    const char = textValue[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return textValue.slice(start, index + 1);
    }
  }
  return null;
}

function parseObject(raw: string | null): JsonRecord | null {
  if (!raw) return null;
  try {
    return record(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Find the game record containing `app_id`.
 *
 * Flight chunks repeat the record for nested render trees, and recommended
 * games may carry their own record, so the row is matched on `app_id` when
 * known. A bounded walk back over `{` handles fields nested before `app_id`.
 */
function findGameRecord(flight: string, appId: string | undefined): JsonRecord | null {
  if (!flight) return null;
  const marker = appId ? `"app_id":"${appId}"` : `"app_id":"`;
  let found: JsonRecord | null = null;
  let index = flight.indexOf(marker);
  let guard = 0;

  while (index !== -1 && guard < 40) {
    guard += 1;
    let start = index;
    let braces = 0;
    while ((start = flight.lastIndexOf("{", start - 1)) >= 0 && braces < 60) {
      braces += 1;
      const parsed = parseObject(balancedJson(flight, start));
      if (!parsed || !record(parsed.games)) continue;
      if (!appId || text(parsed.app_id) === appId) return parsed;
      found ??= parsed;
      break;
    }
    if (found && !appId) return found;
    index = flight.indexOf(marker, index + marker.length);
  }

  // Never return another game's record when the page names one explicitly.
  return appId ? null : found;
}

/** Parse the first balanced object value for a top-level key. */
function nestedObject(flight: string, key: string): JsonRecord | null {
  const needle = `"${key}":{`;
  const index = flight.indexOf(needle);
  if (index === -1) return null;
  return parseObject(balancedJson(flight, index + needle.length - 1));
}

function nestedString(flight: string, key: string): string | null {
  const pattern = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const match = pattern.exec(flight);
  if (!match) return null;
  try {
    const value = JSON.parse(`"${match[1]}"`) as unknown;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

function nestedNumber(flight: string, key: string): number | null {
  const match = new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(flight);
  return match ? integer(match[1]) : null;
}

function metaContent(html: string, property: string): string | null {
  const before = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']*)["']`,
    "i",
  );
  const after = new RegExp(
    `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${property}["']`,
    "i",
  );
  const value = before.exec(html)?.[1] ?? after.exec(html)?.[1] ?? null;
  return value ? decodeEntities(value) : null;
}

function titleFromHtml(html: string): string | null {
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  if (!raw) return null;
  const title = decodeEntities(raw)
    .replace(/\s*\|\s*Spawn\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return title || null;
}

function canonicalPageUrl(html: string): string | null {
  const href =
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i.exec(html)?.[1] ??
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i.exec(html)?.[1];
  if (!href) return null;
  try {
    const url = new URL(decodeEntities(href), SPAWN_ORIGIN);
    if (url.hostname !== "spawn.co" && url.hostname !== "www.spawn.co") return null;
    const path = url.pathname.replace(/\/+$/, "").replace(/\/play$/i, "");
    return path.startsWith("/@") ? `${SPAWN_ORIGIN}${path}` : null;
  } catch {
    return null;
  }
}

function pageParts(pageUrl: string | null): { username: string; adventureName: string } | null {
  if (!pageUrl) return null;
  try {
    const path = new URL(pageUrl).pathname;
    const match = /^\/@([^/]+)\/([^/]+)/.exec(path);
    if (!match) return null;
    return {
      username: decodeURIComponent(match[1]),
      adventureName: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

export interface SpawnBoxCopy {
  headline: string | null;
  blurb: string | null;
  features: string[];
}

/** Everything the detail view can take from a game page. */
export interface SpawnPageData {
  name: string | null;
  username: string | null;
  adventureName: string | null;
  description: string | null;
  minAge: number | null;
  boxCopy: SpawnBoxCopy | null;
  genres: string[];
  coverUrl: string | null;
  backArtUrl: string | null;
  insideSpreadUrl: string | null;
  likeCount: number | null;
  playCount: number | null;
  postedAt: string | null;
  lastPublishedAt: string | null;
  pageUrl: string | null;
  /** `<title>` without the `| Spawn` suffix. */
  title: string | null;
  /** True when the game record itself (not just meta tags) was found. */
  hasRscRecord: boolean;
}

/**
 * Parse a Spawn game page.
 *
 * The RSC record is preferred because it carries the long description, age
 * rating and the extra box art. When the payload is missing or changed, the
 * page's own meta tags still provide a title, description, cover and canonical
 * URL; the caller merges whatever it already knows from the feed.
 */
export function parseSpawnPage(html: string, appId?: string): SpawnPageData {
  const flight = rscFlightPayload(html);
  const recordValue = findGameRecord(flight, appId);
  const games = record(recordValue?.games) ?? nestedObject(flight, "games");
  const profiles = record(recordValue?.profiles) ?? nestedObject(flight, "profiles");
  const box = record(recordValue?.box_copy) ?? nestedObject(flight, "box_copy");

  const canonical = canonicalPageUrl(html);
  const parts = pageParts(canonical);
  const title = titleFromHtml(html);

  const genreTags = textList(recordValue?.genre_tags);
  const genres = genreTags.length > 0 ? genreTags : textList(recordValue?.ai_genre_tags);
  const description = text(games?.description) ?? metaContent(html, "og:description") ??
    metaContent(html, "description");

  const username = text(profiles?.username) ?? parts?.username ?? null;
  const adventureName = text(games?.adventure_name) ?? parts?.adventureName ?? null;
  const pageUrl = canonical ??
    (username && adventureName ? spawnPageUrl(username, adventureName) : null);

  return {
    name: text(games?.name) ?? text(box?.headline) ?? title,
    username,
    adventureName,
    description,
    minAge: integer(games?.min_age),
    boxCopy: box
      ? {
          headline: text(box.headline),
          blurb: text(box.blurb),
          features: textList(box.features),
        }
      : null,
    genres,
    coverUrl:
      text(recordValue?.custom_thumbnail_url) ??
      text(recordValue?.og_image_url) ??
      metaContent(html, "og:image"),
    backArtUrl:
      text(recordValue?.back_art_url) ?? nestedString(flight, "back_art_url"),
    insideSpreadUrl:
      text(recordValue?.inside_spread_url) ?? nestedString(flight, "inside_spread_url"),
    likeCount: integer(recordValue?.like_count) ?? nestedNumber(flight, "like_count"),
    playCount: integer(recordValue?.play_count) ?? nestedNumber(flight, "play_count"),
    postedAt: text(recordValue?.posted_at) ?? nestedString(flight, "posted_at"),
    lastPublishedAt:
      text(recordValue?.last_published_at) ?? nestedString(flight, "last_published_at"),
    pageUrl,
    title,
    hasRscRecord: Boolean(recordValue),
  };
}
