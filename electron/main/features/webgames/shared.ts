/**
 * Shared plumbing for the web-game portals.
 *
 * Every source is a scrape or an undocumented endpoint, so they all get the
 * same treatment: one request at a time per host with a polite gap, a disk
 * cache with a TTL and stale-on-error, and a normalised error message.
 */
import { DEFAULT_USER_AGENT, httpText } from "../../lib/http";
import type { WebGameDetail, WebGamesFeed } from "../../../../src/types/webgames";
import { cacheLookup, cacheStore, cached } from "../extras/cache";

export const WEB_GAME_UA = DEFAULT_USER_AGENT;

/** Published TTLs so a tab switch never becomes a scrape storm. */
export const WEB_GAME_TTL = {
  list: 10 * 60_000,
  detail: 30 * 60_000,
  taxonomy: 6 * 60 * 60_000,
  play: 5 * 60_000,
};

const REQUEST_GAP_MS = 320;

const chains = new Map<string, Promise<unknown>>();

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "invalid";
  }
}

/** Serialise requests per host so a page of callers stays polite. */
function schedule<T>(url: string, work: () => Promise<T>): Promise<T> {
  const host = hostOf(url);
  const chain = chains.get(host) ?? Promise.resolve();
  const run = chain.then(work, work);
  chains.set(
    host,
    run.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, REQUEST_GAP_MS))),
  );
  return run;
}

export interface WebGameResponse {
  status: number;
  url: string;
  text: string;
  headers: Headers;
}

export interface WebGameRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  /** Rewrites the URL before fetching (used by FoundPlay play links). */
  timeoutMs?: number;
  maxBytes?: number;
  retries?: number;
  redirect?: RequestRedirect;
}

/** Fetch text from a portal, serialised per host and with the shared UA. */
export async function fetchPortalText(
  url: string,
  options: WebGameRequestOptions = {},
): Promise<WebGameResponse> {
  return schedule(url, async () => {
    const response = await httpText(url, {
      method: options.method ?? "GET",
      headers: {
        "user-agent": WEB_GAME_UA,
        "accept-language": "en-US,en;q=0.9",
        ...(options.headers ?? {}),
      },
      body: options.body,
      timeoutMs: options.timeoutMs ?? 20_000,
      maxBytes: options.maxBytes ?? 4 * 1024 * 1024,
      retries: options.retries ?? 1,
      redirect: options.redirect ?? "follow",
    });
    return {
      status: response.status,
      url: response.url || url,
      text: response.text,
      headers: response.headers,
    };
  });
}

export async function fetchPortalJson<T>(
  url: string,
  options: WebGameRequestOptions = {},
): Promise<T> {
  const response = await fetchPortalText(url, {
    ...options,
    headers: { accept: "application/json, text/plain, */*", ...(options.headers ?? {}) },
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${hostOf(url)} returned HTTP ${response.status}.`);
  }
  try {
    return JSON.parse(response.text) as T;
  } catch {
    throw new Error(`${hostOf(url)} returned an unexpected response.`);
  }
}

/** `cached` with the portal TTLs applied. */
export function cachedPortal<T>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
): Promise<T> {
  return cached(key, ttl, load, { staleOnError: true });
}

/**
 * Cached portal feed with provenance.
 *
 * The list feeds carry `stale`/`fetchedAt` so the UI can say "showing cached
 * results" and date them. That needs to know *which* path produced the value,
 * which `cached()` hides, so the two cache primitives are used directly:
 *
 *  • fresh cache hit — serve it untouched (`stale: false`, `fetchedAt: at`),
 *  • fresh fetch — store and date the payload now,
 *  • loader failure with a cached hit — serve it marked `stale: true`.
 *
 * Without a cached hit the loader error propagates, exactly like `cached`.
 */
/**
 * Options for {@link cachedPortalFeed}. `force` is set by an explicit refresh:
 * the fresh-cache fast path is skipped, but the stale fallback still applies.
 */
export interface CachedPortalFeedOptions {
  force?: boolean;
}

export function cachedPortalFeed<T extends WebGamesFeed>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
  options: CachedPortalFeedOptions = {},
): Promise<T> {
  const hit = cacheLookup<T>(key);
  if (!options.force && hit && Date.now() - hit.at < ttl) {
    return Promise.resolve({ ...hit.value, stale: false, fetchedAt: hit.at } as T);
  }
  return load().then(
    (value) => {
      cacheStore(key, value);
      return { ...value, stale: false, fetchedAt: Date.now() } as T;
    },
    (error: unknown) => {
      if (hit) return { ...hit.value, stale: true, fetchedAt: hit.at } as T;
      throw error;
    },
  );
}

/**
 * Cached portal detail with provenance, mirroring {@link cachedPortalFeed}.
 *
 * `refresh` (explicit user refresh) skips the fresh-cache fast path; a loader
 * failure with any cached hit serves it marked `stale: true` so the UI can say
 * so instead of silently showing old data. Without a hit the error propagates.
 */
export function cachedPortalDetail<T extends WebGameDetail>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
  options: { refresh?: boolean } = {},
): Promise<T> {
  const hit = cacheLookup<T>(key);
  if (!options.refresh && hit && Date.now() - hit.at < ttl) {
    return Promise.resolve({ ...hit.value, stale: false } as T);
  }
  return load().then(
    (value) => {
      cacheStore(key, value);
      return { ...value, stale: false } as T;
    },
    (error: unknown) => {
      if (hit) return { ...hit.value, stale: true } as T;
      throw error;
    },
  );
}

export function ensureOk(response: WebGameResponse, what: string): void {
  if (response.status === 403 || response.status === 429) {
    throw new Error(
      `${hostOf(response.url)} rate-limited the ${what}. Wait a minute, then refresh.`,
    );
  }
  if (response.status === 404) throw new Error(`${hostOf(response.url)}: ${what} not found.`);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${hostOf(response.url)}: ${what} returned HTTP ${response.status}.`);
  }
}

/** Decode the handful of entities the portals put in titles and blurbs. */
export function decodeEntities(value: string): string {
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

/**
 * Plain text from portal HTML/markup.
 *
 * Entities are decoded *before* stripping: the old order (strip, then decode)
 * turned `&lt;script&gt;` into a literal `<script>` string, which became live
 * markup wherever the result was wrapped in HTML (descriptions). Decoding
 * first means entity-encoded tags are stripped like real ones. Callers that
 * embed the result in HTML should still pass it through {@link escapeHtml}
 * (the Spawn adapter's pattern) — a lone `<` from plain text can survive.
 */
export function stripTags(html: string | null | undefined): string | null {
  if (!html) return null;
  const text = decodeEntities(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

/** Escape plain text for interpolation into generated HTML (descriptions). */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function absoluteUrl(base: string, value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
}

/** Normalise a rating to 0–5 without inventing precision. */
export function ratingOutOfFive(value: unknown, scale = 5): number | null {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  const five = (number / scale) * 5;
  return Math.min(5, Math.max(0, Number(five.toFixed(2))));
}

export function pageNumber(value: unknown): number {
  const page = Math.floor(Number(value));
  return Number.isFinite(page) && page > 0 ? page : 1;
}

export function parseDate(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value < 1e12 ? value * 1000 : value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
