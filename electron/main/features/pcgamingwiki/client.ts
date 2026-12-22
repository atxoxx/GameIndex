/**
 * PCGamingWiki client.
 *
 * Resolution order matches the tab's contract: Steam AppID first (via the
 * MediaWiki `idlookup` API), then a title search (`opensearch`). The resulting
 * page is fetched as wikitext with `action=parse` and parsed into the shared
 * `PcgwGameData` contract. Every normalized payload is cached for seven days
 * through the metadata two-tier cache; a manual refresh deletes the entry
 * before re-fetching.
 */
import { httpJson } from "../../lib/http";
import { cacheDelete, cached, TTL } from "../metadata/cache";
import { parsePcgwWikitext } from "./wikitext";
import type {
  PcgwGameResponse,
  PcgwMatchMethod,
} from "../../../../src/types/pcgamingwiki";

const API_BASE = "https://www.pcgamingwiki.com/w/api.php";
const CACHE_NAMESPACE = "pcgamingwiki";
const TIMEOUT_MS = 20_000;

interface IdLookupResponse {
  idlookup?: Array<{ title?: string | { Page?: string } }>;
  error?: unknown;
}

interface ParseResponse {
  parse?: {
    title?: string;
    pageid?: number;
    displaytitle?: string;
    wikitext?: string | { "*"?: string };
  };
  error?: { code?: string; info?: string } | string;
}

export interface PcgwLookupRequest {
  appId?: number;
  title?: string;
  pageTitle?: string;
  forceRefresh?: boolean;
}

function apiUrl(params: Record<string, string>): string {
  const url = new URL(API_BASE);
  url.searchParams.set("format", "json");
  url.searchParams.set("formatversion", "2");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function normalizeTitleKey(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function chooseBestTitle(query: string, candidates: string[]): string | undefined {
  if (candidates.length === 0) return undefined;
  const wanted = normalizeTitleKey(query);
  if (!wanted) return candidates[0];
  const exact = candidates.find(
    (candidate) => normalizeTitleKey(candidate) === wanted,
  );
  if (exact) return exact;
  const prefixed = candidates.find((candidate) => {
    const normalized = normalizeTitleKey(candidate);
    return normalized.startsWith(wanted) || wanted.startsWith(normalized);
  });
  return prefixed ?? candidates[0];
}

async function lookupSteamAppId(appId: number): Promise<string[]> {
  try {
    const payload = await httpJson<IdLookupResponse>(
      apiUrl({
        action: "idlookup",
        field: "steamappid",
        value: String(appId),
      }),
      { timeoutMs: TIMEOUT_MS, retries: 1 },
    );
    if (!payload || payload.error || !Array.isArray(payload.idlookup)) return [];
    const titles: string[] = [];
    for (const row of payload.idlookup) {
      const raw = row?.title;
      const title =
        typeof raw === "string"
          ? raw
          : raw && typeof raw === "object" && typeof raw.Page === "string"
            ? raw.Page
            : "";
      const trimmed = title.trim();
      if (trimmed && !titles.includes(trimmed)) titles.push(trimmed);
    }
    return titles;
  } catch {
    // AppID lookup is best-effort; the caller falls back to the title search.
    return [];
  }
}

async function searchByTitle(title: string): Promise<string[]> {
  const payload = await httpJson<unknown>(
    apiUrl({
      action: "opensearch",
      search: title,
      redirects: "resolve",
      limit: "10",
    }),
    { timeoutMs: TIMEOUT_MS, retries: 1 },
  );
  if (!Array.isArray(payload)) return [];
  const titles = payload[1];
  if (!Array.isArray(titles)) return [];
  const out: string[] = [];
  for (const value of titles) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function decodeDisplayTitle(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const stripped = value
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || fallback;
}

function cacheKeyFor(request: PcgwLookupRequest): string {
  if (request.pageTitle?.trim()) {
    return `page:${normalizeTitleKey(request.pageTitle)}`;
  }
  if (request.appId && request.appId > 0) return `app:${request.appId}`;
  const title = normalizeTitleKey(request.title ?? "");
  return title ? `title:${title}` : "";
}

function notFound(
  matchMethod: PcgwMatchMethod,
  alternatives: string[],
  pageTitle?: string,
): PcgwGameResponse {
  return {
    found: false,
    matchMethod,
    pageTitle,
    alternatives,
    fetchedAt: Date.now(),
  };
}

async function loadPcgwGame(request: PcgwLookupRequest): Promise<PcgwGameResponse> {
  let pageTitle = request.pageTitle?.trim() ?? "";
  let alternatives: string[] = [];
  let matchMethod: PcgwMatchMethod = pageTitle ? "page" : "none";

  if (!pageTitle && request.appId && request.appId > 0) {
    const titles = await lookupSteamAppId(request.appId);
    alternatives = titles;
    if (titles.length > 0) {
      pageTitle = titles[0] ?? "";
      matchMethod = "steamAppId";
    }
  }

  if (!pageTitle && request.title?.trim()) {
    const titles = await searchByTitle(request.title.trim());
    alternatives = titles;
    const chosen = chooseBestTitle(request.title, titles);
    if (chosen) {
      pageTitle = chosen;
      matchMethod = "title";
    }
  }

  if (!pageTitle) {
    return notFound("none", alternatives);
  }

  const payload = await httpJson<ParseResponse>(
    apiUrl({
      action: "parse",
      page: pageTitle,
      prop: "wikitext|displaytitle",
      redirects: "1",
    }),
    { timeoutMs: TIMEOUT_MS, retries: 1 },
  );

  if (!payload || payload.error || !payload.parse) {
    return notFound(matchMethod, alternatives, pageTitle);
  }

  const rawWiki = payload.parse.wikitext;
  const wikitext =
    typeof rawWiki === "string"
      ? rawWiki
      : rawWiki && typeof rawWiki === "object" && typeof rawWiki["*"] === "string"
        ? rawWiki["*"]
        : "";
  if (!wikitext.trim()) {
    return notFound(matchMethod, alternatives, pageTitle);
  }

  const canonicalTitle = (payload.parse.title ?? pageTitle).trim() || pageTitle;
  const wikiUrl = `https://www.pcgamingwiki.com/wiki/${encodeURIComponent(
    canonicalTitle.replace(/ /g, "_"),
  )}`;
  const displayTitle = decodeDisplayTitle(
    payload.parse.displaytitle,
    canonicalTitle,
  );
  const fetchedAt = Date.now();
  const data = parsePcgwWikitext(wikitext, {
    pageTitle: canonicalTitle,
    title: displayTitle,
    pageId: payload.parse.pageid,
    wikiUrl,
    fetchedAt,
  });

  return {
    found: true,
    matchMethod,
    pageTitle: canonicalTitle,
    wikiUrl,
    alternatives,
    fetchedAt,
    data,
  };
}

export async function fetchPcgamingwikiGame(
  request: PcgwLookupRequest,
): Promise<PcgwGameResponse> {
  const key = cacheKeyFor(request);
  if (!key) return notFound("none", []);
  if (request.forceRefresh) cacheDelete(CACHE_NAMESPACE, key);
  return cached(CACHE_NAMESPACE, key, TTL.pcgamingwiki, () =>
    loadPcgwGame(request),
  );
}
