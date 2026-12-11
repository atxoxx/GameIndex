/**
 * Epic owned-library fetch using the persisted launcher tokens.
 *
 * Library items are returned by `library-service`, which only carries
 * identifiers. Titles and cover art come from the catalog bulk endpoint, one
 * request per unique item (bounded concurrency, failures degrade to a readable
 * fallback title). Catalog metadata is cached across syncs in `kv`.
 *
 * Also here (all launcher-token authenticated, Legendary-shaped):
 *  • playtime read (`…/playtime/account/<id>/all`, joined by `appName` ==
 *    `artifactId`) and the two-way playtime upload queue
 *    (`PUT …/playtime/account/<id>`, Irori-style: entries under 60 s or
 *    malformed are dropped at flush time);
 *  • achievement definitions + player progress via the launcher GraphQL
 *    (`productAchievementsRecordBySandbox` / `playerAchievementGameRecordsBySandbox`
 *    on `launcher.store.epicgames.com/graphql`, store UA) — read-only;
 *  • current/upcoming free-game promotions (unauthenticated store feed,
 *    shaped for a "claim in browser" button; claiming itself stays in the
 *    browser).
 */
import { randomUUID } from "node:crypto";
import { httpJson, httpText } from "../../lib/http";
import { readSecret, writeSecret } from "../../lib/secureDocument";
import {
  getEpicLauncherUserAgent,
  getEpicStoreUserAgent,
  refreshEpicIfNeeded,
} from "./epicAuth";
import { readEpicManifests } from "../stores/epic";
import {
  reportSyncProgress,
  throwIfCancelled,
  type SyncJob,
} from "../stores/syncProgress";
import type { EpicSyncedGame } from "../../../../src/types/epic";

const LIBRARY_URL =
  "https://library-service.live.use1a.on.epicgames.com/library/api/public/items";
const PLAYTIME_URL =
  "https://library-service.live.use1a.on.epicgames.com/library/api/public/playtime";
const CATALOG_URL =
  "https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace";
const ASSETS_URL =
  "https://launcher-public-service-prod06.ol.epicgames.com/launcher/api/public/assets/Windows";
const GRAPHQL_URL = "https://launcher.store.epicgames.com/graphql";
const FREE_GAMES_URL =
  "https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions";
const CATALOG_CACHE_KEY = "epic_catalog_cache";
const PLAYTIME_QUEUE_KEY = "epic_playtime_queue";
const MACHINE_ID_KEY = "epic_machine_id";
/** Catalog metadata is presentation-only; a week-old title/cover is fine. */
const CATALOG_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CATALOG_CACHE_MAX = 2000;

interface EpicLibraryRecord {
  namespace?: unknown;
  catalogItemId?: unknown;
  appName?: unknown;
  productId?: unknown;
}

interface EpicLibraryResponse {
  records?: unknown;
  responseMetadata?: { nextCursor?: unknown };
}

interface EpicCatalogItem {
  title?: unknown;
  keyImages?: Array<{ type?: unknown; url?: unknown }>;
}

interface EpicPlaytimeRow {
  artifactId?: unknown;
  appName?: unknown;
  totalTimeSeconds?: unknown;
  total_time_seconds?: unknown;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function humanize(appName: string): string {
  return appName
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function coverFrom(item: EpicCatalogItem | null | undefined): string | undefined {
  const images = Array.isArray(item?.keyImages) ? item!.keyImages : [];
  const order = [
    "DieselGameBoxTall",
    "Thumbnail",
    "OfferImageTall",
    "DieselGameBox",
    "OfferImageWide",
    "DieselStoreFrontWide",
  ];
  for (const type of order) {
    const match = images.find((image) => text(image.type) === type && text(image.url));
    if (match) return text(match.url);
  }
  return images.map((image) => text(image.url)).find(Boolean) || undefined;
}

async function fetchCatalog(
  token: string,
  namespace: string,
  catalogItemId: string,
): Promise<EpicCatalogItem | null> {
  const url =
    `${CATALOG_URL}/${encodeURIComponent(namespace)}/bulk/items` +
    `?id=${encodeURIComponent(catalogItemId)}` +
    "&includeDLCDetails=false&includeMainGameDetails=false&country=US&locale=en-US";
  try {
    const response = await httpJson<Record<string, EpicCatalogItem>>(url, {
      headers: { authorization: `Bearer ${token}`, "user-agent": getEpicLauncherUserAgent() },
      timeoutMs: 20_000,
    });
    return response[catalogItemId] ?? null;
  } catch {
    return null;
  }
}

// ── Catalog metadata cache (kv, keyed by namespace:catalogItemId) ──────

interface CatalogCacheEntry {
  title: string | null;
  coverUrl: string | null;
  fetchedAt: number;
}

interface CatalogCacheDocument {
  entries: Record<string, CatalogCacheEntry>;
}

function loadCatalogCache(): CatalogCacheDocument {
  const doc = readSecret<CatalogCacheDocument>(CATALOG_CACHE_KEY);
  if (!doc || typeof doc !== "object" || !doc.entries || typeof doc.entries !== "object") {
    return { entries: {} };
  }
  return doc;
}

function catalogCacheGet(key: string): CatalogCacheEntry | null {
  const entry = loadCatalogCache().entries[key];
  if (!entry) return null;
  if (Date.now() - (entry.fetchedAt || 0) > CATALOG_CACHE_TTL_MS) return null;
  return entry;
}

function catalogCacheSet(key: string, entry: CatalogCacheEntry): void {
  try {
    const doc = loadCatalogCache();
    doc.entries[key] = entry;
    const keys = Object.keys(doc.entries);
    if (keys.length > CATALOG_CACHE_MAX) {
      keys.sort((a, b) => (doc.entries[a].fetchedAt || 0) - (doc.entries[b].fetchedAt || 0));
      for (const stale of keys.slice(0, keys.length - CATALOG_CACHE_MAX)) {
        delete doc.entries[stale];
      }
    }
    writeSecret(CATALOG_CACHE_KEY, doc);
  } catch {
    /* cache is best-effort */
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

/** Synced game plus the launcher `appName` the cloud record/manifest carries. */
export interface EpicSyncedGameWithAppName extends EpicSyncedGame {
  appName?: string;
}

export interface EpicLibraryFetch {
  games: EpicSyncedGameWithAppName[];
  errors: string[];
  /**
   * True only when every library page was fetched. A cursor left over after
   * the page cap means the list is truncated and reconciliation (removing
   * "disappeared" games) would be unsafe.
   */
  libraryComplete: boolean;
}

/** Playtime by `artifactId` (== `appName`), minutes. Empty map on any failure. */
async function fetchEpicPlaytimeMinutes(
  token: string,
  accountId: string,
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const rows = await httpJson<EpicPlaytimeRow[]>(
    `${PLAYTIME_URL}/account/${encodeURIComponent(accountId)}/all`,
    {
      headers: { authorization: `Bearer ${token}`, "user-agent": getEpicLauncherUserAgent() },
      timeoutMs: 30_000,
    },
  );
  for (const row of Array.isArray(rows) ? rows : []) {
    const artifactId = text(row?.artifactId) || text(row?.appName);
    const seconds = Number(
      row?.totalTimeSeconds ?? row?.total_time_seconds ?? Number.NaN,
    );
    if (!artifactId || !Number.isFinite(seconds) || seconds <= 0) continue;
    map.set(artifactId, Math.round(seconds / 60));
  }
  return map;
}

/** `.item` manifest `appName` by `namespace:catalogItemId`, for records that omit it. */
async function manifestAppNames(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const { manifests } = await readEpicManifests();
    for (const manifest of manifests) {
      if (!manifest.catalogNamespace || !manifest.catalogItemId || !manifest.appName) {
        continue;
      }
      map.set(`${manifest.catalogNamespace}:${manifest.catalogItemId}`, manifest.appName);
    }
  } catch {
    /* manifest fill-in is best-effort */
  }
  return map;
}

/** Owned Epic games (installed flags are filled in by the caller). */
export async function fetchEpicLibrary(
  job?: SyncJob | null,
): Promise<EpicLibraryFetch> {
  const tokens = await refreshEpicIfNeeded();
  if (!tokens) {
    throw new Error("Epic is not authenticated — connect your Epic account first.");
  }
  const headers = {
    authorization: `Bearer ${tokens.accessToken}`,
    "user-agent": getEpicLauncherUserAgent(),
  };

  const raw: EpicLibraryRecord[] = [];
  let cursor: string | null = null;
  reportSyncProgress("epic", "library", 0, 0);
  for (let page = 0; page < 50; page += 1) {
    throwIfCancelled(job);
    const url = new URL(LIBRARY_URL);
    url.searchParams.set("includeMetadata", "true");
    url.searchParams.set("platform", "Windows");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await httpJson<EpicLibraryResponse>(url.toString(), {
      headers,
      timeoutMs: 30_000,
    });
    const records = Array.isArray(response.records) ? response.records : [];
    for (const record of records) raw.push((record ?? {}) as EpicLibraryRecord);
    // Page count is the only total the paging API gives us up front.
    reportSyncProgress("epic", "library", page + 1, 0);
    const nextCursor = text(response.responseMetadata?.nextCursor);
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }
  throwIfCancelled(job);
  // A leftover cursor after the loop means the page cap (or a stuck cursor)
  // cut the library short — the caller must not reconcile removals on this.
  const libraryComplete = cursor === null;

  const errors: string[] = [];
  if (!libraryComplete) {
    errors.push(
      "Epic library fetch was truncated (more pages than the sync cap) — " +
        "treating the library as incomplete so no games are removed.",
    );
  }

  // appName: cloud record first, installed-manifest fill-in second. It is the
  // join key for playtime (`artifactId`) and achievements (`storeId`).
  const fromManifests = await manifestAppNames();

  const seen = new Set<string>();
  const items: Array<{
    namespace: string;
    catalogItemId: string;
    appName: string;
    productId: string;
  }> = [];
  for (const record of raw) {
    const namespace = text(record.namespace);
    const catalogItemId = text(record.catalogItemId);
    if (!namespace || !catalogItemId) continue;
    const key = `${namespace}:${catalogItemId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      namespace,
      catalogItemId,
      appName: text(record.appName) || fromManifests.get(key) || "",
      productId: text(record.productId),
    });
  }

  let playtimeByAppName = new Map<string, number>();
  if (tokens.accountId) {
    reportSyncProgress("epic", "playtime", 0, items.length);
    try {
      playtimeByAppName = await fetchEpicPlaytimeMinutes(
        tokens.accessToken,
        tokens.accountId,
      );
    } catch (error) {
      errors.push(
        `Epic playtime could not be fetched: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    reportSyncProgress("epic", "playtime", items.length, items.length);
  }

  let metadataMissing = 0;
  const total = items.length;
  let completed = 0;
  const games = await mapLimit(items, 8, async (item) => {
    throwIfCancelled(job);
    reportSyncProgress(
      "epic",
      "metadata",
      completed,
      total,
      item.appName || item.catalogItemId,
    );
    const cacheKey = `${item.namespace}:${item.catalogItemId}`;
    const cached = catalogCacheGet(cacheKey);
    let title = cached?.title || "";
    let coverUrl = cached?.coverUrl || undefined;
    if (!cached) {
      const catalog = await fetchCatalog(tokens.accessToken, item.namespace, item.catalogItemId);
      if (!catalog) {
        metadataMissing += 1;
      } else {
        title = text(catalog.title);
        coverUrl = coverFrom(catalog);
        catalogCacheSet(cacheKey, {
          title: title || null,
          coverUrl: coverUrl ?? null,
          fetchedAt: Date.now(),
        });
      }
    }
    completed += 1;
    if (!title) {
      title = humanize(item.appName || item.productId || item.catalogItemId);
    }
    const minutes = item.appName ? playtimeByAppName.get(item.appName) : undefined;
    return {
      id: `epic-${item.namespace}-${item.catalogItemId}`,
      title,
      namespace: item.namespace,
      catalogItemId: item.catalogItemId,
      appName: item.appName || undefined,
      isInstalled: false,
      playtimeMinutes: minutes,
      coverUrl,
    } satisfies EpicSyncedGameWithAppName;
  });
  throwIfCancelled(job);
  reportSyncProgress("epic", "metadata", total, total);

  if (metadataMissing > 0) {
    errors.push(
      `${metadataMissing} of ${items.length} owned games returned no catalog metadata — using readable fallback titles.`,
    );
  }
  return { games, errors, libraryComplete };
}

// ── Achievements (launcher GraphQL, read-only) ─────────────────────────

// Queries verbatim from Legendary (`legendary/models/gql.py`), which works
// with the eg1 Bearer token plus the launcher store UA.
const EPIC_ACHIEVEMENTS_QUERY = `
query Achievement($sandboxId: String!, $locale: String!) {
  Achievement {
    productAchievementsRecordBySandbox(sandboxId: $sandboxId, locale: $locale) {
      sandboxId
      totalAchievements
      achievements {
        achievement {
          name
          hidden
          isBase
          unlockedDisplayName
          lockedDisplayName
          unlockedDescription
          lockedDescription
          unlockedIconId
          lockedIconId
          unlockedIconLink
          lockedIconLink
          rarity {
            percent
          }
        }
      }
    }
  }
}`;

const EPIC_ACHIEVEMENTS_USER_QUERY = `
query PlayerAchievement($epicAccountId: String!, $sandboxId: String!) {
  PlayerAchievement {
    playerAchievementGameRecordsBySandbox(epicAccountId: $epicAccountId, sandboxId: $sandboxId) {
      records {
        playerAchievements {
          playerAchievement {
            unlocked
            unlockDate
            achievementName
          }
        }
      }
    }
  }
}`;

/** One Epic achievement definition merged with the player's unlock state. */
export interface EpicAchievementRow {
  apiName: string;
  displayName: string;
  description: string;
  icon: string;
  iconGray: string;
  achieved: boolean;
  /** Unix seconds, 0 while locked. */
  unlockTime: number;
  /** Global unlock percentage (0–100). */
  percent: number;
}

async function epicGraphQL(
  token: string,
  query: string,
  variables: Record<string, string>,
): Promise<Record<string, unknown>> {
  const response = await httpText(GRAPHQL_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": getEpicStoreUserAgent(),
    },
    body: JSON.stringify({ query, variables }),
    timeoutMs: 30_000,
  });
  let parsed: { data?: Record<string, unknown>; errors?: unknown };
  try {
    parsed = JSON.parse(response.text) as typeof parsed;
  } catch {
    throw new Error(`Epic GraphQL returned invalid JSON (HTTP ${response.status})`);
  }
  if (!response.ok || !parsed.data) {
    const detail = Array.isArray(parsed.errors)
      ? parsed.errors
          .map((entry) =>
            entry && typeof entry === "object"
              ? text((entry as Record<string, unknown>).message)
              : "",
          )
          .filter(Boolean)
          .join("; ")
      : "";
    throw new Error(
      `Epic achievements GraphQL failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}`,
    );
  }
  return parsed.data;
}

/**
 * Definitions + unlock state for one sandbox (`namespace`). Throws when signed
 * out or either GraphQL call fails — callers fall back to their cache.
 */
export async function fetchEpicAchievementsForGame(
  sandboxId: string,
): Promise<EpicAchievementRow[]> {
  const sandbox = sandboxId.trim();
  if (!sandbox) {
    throw new Error("Epic achievements need the game's namespace (sandbox id).");
  }
  const tokens = await refreshEpicIfNeeded();
  if (!tokens) {
    throw new Error("Epic is not authenticated — connect your Epic account first.");
  }

  const [definitionsData, playerData] = await Promise.all([
    epicGraphQL(tokens.accessToken, EPIC_ACHIEVEMENTS_QUERY, {
      sandboxId: sandbox,
      locale: "en-US",
    }),
    epicGraphQL(tokens.accessToken, EPIC_ACHIEVEMENTS_USER_QUERY, {
      epicAccountId: tokens.accountId,
      sandboxId: sandbox,
    }),
  ]);

  const record = (
    ((definitionsData.Achievement as Record<string, unknown> | undefined)?.[
      "productAchievementsRecordBySandbox"
    ] as Record<string, unknown> | undefined) ?? {}
  );
  const definitionRows = Array.isArray(record.achievements) ? record.achievements : [];

  const playerRecord = (
    (
      (playerData.PlayerAchievement as Record<string, unknown> | undefined)?.[
        "playerAchievementGameRecordsBySandbox"
      ] as Record<string, unknown> | undefined
    )?.records as Array<Record<string, unknown>> | undefined
  )?.[0];
  const unlockMap = new Map<string, { unlocked: boolean; unlockTime: number }>();
  const playerRows = Array.isArray(playerRecord?.playerAchievements)
    ? (playerRecord!.playerAchievements as Array<Record<string, unknown>>)
    : [];
  for (const row of playerRows) {
    const inner = row?.playerAchievement as Record<string, unknown> | undefined;
    const name = text(inner?.achievementName);
    if (!name) continue;
    const parsedDate = text(inner?.unlockDate) ? Date.parse(text(inner?.unlockDate)) : Number.NaN;
    unlockMap.set(name, {
      unlocked: inner?.unlocked === true,
      unlockTime: Number.isFinite(parsedDate) ? Math.trunc(parsedDate / 1000) : 0,
    });
  }

  const rows: EpicAchievementRow[] = [];
  for (const entry of definitionRows) {
    const achievement = (entry as Record<string, unknown>)?.achievement as
      | Record<string, unknown>
      | undefined;
    const name = text(achievement?.name);
    if (!name) continue;
    const state = unlockMap.get(name);
    const achieved = state?.unlocked === true;
    const rarity = achievement?.rarity as Record<string, unknown> | undefined;
    const percentRaw = Number(rarity?.percent ?? Number.NaN);
    rows.push({
      apiName: name,
      displayName:
        (achieved
          ? text(achievement?.unlockedDisplayName)
          : text(achievement?.lockedDisplayName)) || name,
      description:
        (achieved
          ? text(achievement?.unlockedDescription)
          : text(achievement?.lockedDescription)) ||
        (achievement?.hidden === true && !achieved ? "Hidden achievement" : ""),
      icon:
        (achieved ? text(achievement?.unlockedIconLink) : text(achievement?.lockedIconLink)) ||
        text(achievement?.unlockedIconLink) ||
        text(achievement?.lockedIconLink),
      iconGray: text(achievement?.lockedIconLink),
      achieved,
      unlockTime: achieved ? (state?.unlockTime ?? 0) : 0,
      percent: Number.isFinite(percentRaw) ? Math.min(100, Math.max(0, percentRaw)) : 0,
    });
  }
  return rows;
}

let namespaceByAppNameCache: Record<string, string> | null = null;

/**
 * `appName` → sandbox (`namespace`) via the launcher assets list (Legendary's
 * `get_game_assets` shape: a record keyed by app name). `null` when unknown.
 */
export async function resolveEpicNamespace(appName: string): Promise<string | null> {
  const name = appName.trim();
  if (!name) return null;
  if (!namespaceByAppNameCache) {
    try {
      const tokens = await refreshEpicIfNeeded();
      const headers: Record<string, string> = { "user-agent": getEpicLauncherUserAgent() };
      if (tokens) headers.authorization = `Bearer ${tokens.accessToken}`;
      const payload = await httpJson<Record<string, unknown>>(
        `${ASSETS_URL}?label=Live`,
        { headers, timeoutMs: 30_000 },
      );
      const map: Record<string, string> = {};
      const source =
        payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
      for (const [key, value] of Object.entries(source)) {
        const namespace =
          value && typeof value === "object"
            ? text((value as Record<string, unknown>).namespace)
            : "";
        if (key && namespace) map[key] = namespace;
      }
      namespaceByAppNameCache = map;
    } catch {
      return null;
    }
  }
  return namespaceByAppNameCache[name] ?? null;
}

// ── Free games (unauthenticated store feed) ────────────────────────────

export interface EpicFreeGame {
  title: string;
  namespace: string;
  offerId: string;
  productSlug?: string;
  urlSlug?: string;
  coverUrl?: string;
  /** Smallest-currency-unit integers from `price.totalPrice`, when present. */
  originalPrice?: number;
  discountPrice?: number;
  currencyCode?: string;
  startsAt?: string;
  endsAt?: string;
  /** True when the 100%-off window has not started yet. */
  upcoming: boolean;
  /** Browser checkout page; claiming happens there, never from this process. */
  claimUrl?: string;
}

export interface EpicFreeGames {
  current: EpicFreeGame[];
  upcoming: EpicFreeGame[];
}

interface EpicPromoWindow {
  startDate?: unknown;
  endDate?: unknown;
  discountSetting?: { discountType?: unknown; discountPercentage?: unknown };
}

function promoWindows(groups: unknown): EpicPromoWindow[] {
  const out: EpicPromoWindow[] = [];
  if (!Array.isArray(groups)) return out;
  for (const group of groups) {
    const offers = (group as Record<string, unknown>)?.promotionalOffers;
    if (!Array.isArray(offers)) continue;
    for (const offer of offers) out.push(offer as EpicPromoWindow);
  }
  return out;
}

function isFullDiscount(window: EpicPromoWindow): boolean {
  return Number(window?.discountSetting?.discountPercentage) === 0;
}

/**
 * Current + upcoming 100%-off Epic promotions. No auth required; the shape is
 * `{ current, upcoming }` of claimable-in-browser offers.
 */
export async function fetchEpicFreeGames(
  locale = "en-US",
  country = "US",
): Promise<EpicFreeGames> {
  const params = new URLSearchParams({
    locale,
    country,
    allowCountries: country,
  });
  const payload = await httpJson<Record<string, unknown>>(
    `${FREE_GAMES_URL}?${params.toString()}`,
    { headers: { "user-agent": getEpicStoreUserAgent() }, timeoutMs: 30_000 },
  );
  const elements = (
    (
      (payload?.data as Record<string, unknown> | undefined)?.Catalog as
        | Record<string, unknown>
        | undefined
    )?.searchStore as Record<string, unknown> | undefined
  )?.elements;
  const list = Array.isArray(elements) ? elements : [];

  const now = Date.now();
  const current: EpicFreeGame[] = [];
  const upcoming: EpicFreeGame[] = [];
  const seen = new Set<string>();

  for (const raw of list) {
    const el = (raw ?? {}) as Record<string, unknown>;
    const promotions = (el.promotions ?? {}) as Record<string, unknown>;
    const activeWindows = promoWindows(promotions.promotionalOffers).filter(isFullDiscount);
    const futureWindows = promoWindows(promotions.upcomingPromotionalOffers).filter(
      isFullDiscount,
    );
    if (activeWindows.length === 0 && futureWindows.length === 0) continue;

    const title = text(el.title);
    const namespace = text(el.namespace);
    const offerId = text(el.id);
    const dedupeKey = `${namespace}:${offerId}`;
    if (!title || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const price = (el.price as Record<string, unknown> | undefined)?.totalPrice as
      | Record<string, unknown>
      | undefined;
    const productSlugRaw = text(el.productSlug);
    const productSlug =
      productSlugRaw && productSlugRaw !== "[]" ? productSlugRaw : undefined;
    const urlSlug = text(el.urlSlug) || undefined;
    const slug = productSlug || urlSlug;

    const activeWindow = activeWindows.find((window) => {
      const start = text(window.startDate) ? Date.parse(text(window.startDate)) : Number.NaN;
      const end = text(window.endDate) ? Date.parse(text(window.endDate)) : Number.NaN;
      return (
        (!Number.isFinite(start) || start <= now) &&
        (!Number.isFinite(end) || now < end)
      );
    });
    const isUpcoming = !activeWindow;
    const window = activeWindow ?? activeWindows[0] ?? futureWindows[0];

    const game: EpicFreeGame = {
      title,
      namespace,
      offerId,
      productSlug,
      urlSlug,
      coverUrl: coverFrom(el as EpicCatalogItem),
      originalPrice: Number.isFinite(Number(price?.originalPrice))
        ? Number(price?.originalPrice)
        : undefined,
      discountPrice: Number.isFinite(Number(price?.discountPrice))
        ? Number(price?.discountPrice)
        : undefined,
      currencyCode: text(price?.currencyCode) || undefined,
      startsAt: text(window?.startDate) || undefined,
      endsAt: text(window?.endDate) || undefined,
      upcoming: isUpcoming,
      claimUrl: slug
        ? `https://store.epicgames.com/en-US/p/${slug.replace(/^\//, "")}`
        : undefined,
    };
    (isUpcoming ? upcoming : current).push(game);
  }

  return { current, upcoming };
}

// ── Two-way playtime upload queue (kv) ─────────────────────────────────

export interface EpicPlaytimeQueueEntry {
  appName: string;
  minutes: number;
  /** Unix seconds when the session ended. */
  endedAtUnix: number;
  queuedAt: number;
}

interface EpicPlaytimeQueueDocument {
  entries: EpicPlaytimeQueueEntry[];
}

function loadEpicPlaytimeQueue(): EpicPlaytimeQueueEntry[] {
  const doc = readSecret<EpicPlaytimeQueueDocument>(PLAYTIME_QUEUE_KEY);
  return doc && Array.isArray(doc.entries) ? doc.entries : [];
}

function saveEpicPlaytimeQueue(entries: EpicPlaytimeQueueEntry[]): void {
  writeSecret(PLAYTIME_QUEUE_KEY, { entries });
}

function epicMachineId(): string {
  const stored = readSecret<{ machineId?: string }>(MACHINE_ID_KEY);
  const existing = stored?.machineId?.trim();
  if (existing) return existing;
  const machineId = randomUUID();
  writeSecret(MACHINE_ID_KEY, { machineId });
  return machineId;
}

function isValidEpicEntry(entry: EpicPlaytimeQueueEntry): boolean {
  return (
    typeof entry?.appName === "string" &&
    entry.appName.trim().length > 0 &&
    Number.isFinite(entry.minutes) &&
    entry.minutes >= 1 &&
    Number.isFinite(entry.endedAtUnix) &&
    entry.endedAtUnix > 0
  );
}

/** Persist one finished session for a later `uploadEpicPlaytimeQueue()` flush. */
export function queueEpicPlaytime(
  appName: string,
  minutes: number,
  endedAtUnix: number,
): { queued: number } {
  const name = appName?.trim();
  if (!name) throw new Error("epic_queue_playtime needs an `appName`.");
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Error("epic_queue_playtime needs positive `minutes`.");
  }
  if (!Number.isFinite(endedAtUnix) || endedAtUnix <= 0) {
    throw new Error("epic_queue_playtime needs a positive `endedAtUnix` (seconds).");
  }
  const entries = loadEpicPlaytimeQueue();
  entries.push({ appName: name, minutes, endedAtUnix, queuedAt: Date.now() });
  saveEpicPlaytimeQueue(entries);
  return { queued: entries.length };
}

/**
 * Upload queued sessions sequentially (`PUT …/playtime/account/<id>`).
 * Entries under 60 s (`minutes < 1`) or malformed are dropped permanently;
 * the first failed upload stops the flush with the rest kept queued.
 */
export async function uploadEpicPlaytimeQueue(): Promise<{
  uploaded: number;
  remaining: number;
}> {
  const entries = loadEpicPlaytimeQueue();
  const valid = entries.filter(isValidEpicEntry);
  if (valid.length === 0) {
    // Everything queued was malformed or under 60 s: drop it permanently.
    if (entries.length !== 0) saveEpicPlaytimeQueue(valid);
    return { uploaded: 0, remaining: 0 };
  }

  const tokens = await refreshEpicIfNeeded();
  if (!tokens) {
    throw new Error(
      "Epic is not authenticated — connect your Epic account before uploading playtime (token missing).",
    );
  }
  const machineId = epicMachineId();
  const url = `${PLAYTIME_URL}/account/${encodeURIComponent(tokens.accountId)}`;

  let uploaded = 0;
  const remaining = [...valid];
  for (const entry of valid) {
    const endMs = entry.endedAtUnix * 1000;
    const startMs = endMs - entry.minutes * 60 * 1000;
    const response = await httpText(url, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${tokens.accessToken}`,
        "content-type": "application/json",
        "user-agent": getEpicLauncherUserAgent(),
      },
      body: JSON.stringify({
        machineId,
        artifactId: entry.appName,
        startTime: new Date(startMs).toISOString(),
        endTime: new Date(endMs).toISOString(),
      }),
      timeoutMs: 20_000,
    });
    if (!response.ok) {
      console.warn(
        `[epic] playtime upload failed for ${entry.appName} (HTTP ${response.status}); keeping ${remaining.length} queued.`,
      );
      break;
    }
    uploaded += 1;
    remaining.shift();
    // Persist after each success so a crash mid-flush never double-uploads.
    saveEpicPlaytimeQueue(remaining);
  }
  saveEpicPlaytimeQueue(remaining);
  return { uploaded, remaining: remaining.length };
}
