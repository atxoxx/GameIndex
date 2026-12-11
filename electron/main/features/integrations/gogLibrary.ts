/**
 * GOG owned-library fetch (Bearer token + session cookies).
 *
 * Ownership: Galaxy releases (`galaxy-library.gog.com/users/<id>/releases`,
 * paged by `next_page_token`, Heroic shape) first, falling back to
 * `embed.gog.com/user/data/games` (bare product ids; needs the session
 * cookies). Metadata: bulk `api.gog.com/products?ids=…` (≤50 per call) first,
 * falling back per-game to `embed.gog.com/account/gameDetails/<id>.json` —
 * either way results are cached across syncs in `kv`. Playtime is mirrored
 * from `gameplay.gog.com/clients/<userId>/playtime`, preferring the Galaxy
 * user id (some accounts 403 "Wrong user" with the website id).
 *
 * Achievements are read-only here (`…/clients/<productId>/users/<userId>/
 * achievements`, Heroic shape with `X-Gog-Lc` + `page_token` paging); on
 * 401/403 a per-game token exchange (Comet-style: client credentials from the
 * content-system builds list, then a game-scoped token) is attempted before
 * giving up. Two-way playtime uploads go through the kv queue at the bottom
 * (`POST …/games/<id>/users/<userId>/sessions`, Heroic PR pattern).
 */
import { DEFAULT_USER_AGENT, httpJson, httpText } from "../../lib/http";
import { readSecret, writeSecret } from "../../lib/secureDocument";
import {
  getGogCookies,
  getGogGalaxyUserId,
  getGogSession,
  refreshGogIfNeeded,
} from "./gogAuth";
import {
  reportSyncProgress,
  throwIfCancelled,
  type SyncJob,
} from "../stores/syncProgress";
import type { GogSyncedGame } from "../../../../src/types/gog";
import type { AuthCookie } from "../../surfaces/authWindow";

const USER_AGENT = DEFAULT_USER_AGENT;
const PRODUCT_CACHE_KEY = "gog_product_cache";
const PLAYTIME_QUEUE_KEY = "gog_playtime_queue";
const PRODUCT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PRODUCT_CACHE_MAX = 2000;
const MAX_RELEASE_PAGES = 50;
const MAX_ACHIEVEMENT_PAGES = 20;

interface OwnedResponse {
  owned?: unknown;
}

interface GameDetails {
  id?: unknown;
  title?: unknown;
  images?: {
    boxArtImage?: unknown;
    backgroundImage?: unknown;
    logo?: unknown;
    icon?: unknown;
  };
  image?: unknown;
  backgroundImage?: unknown;
  developer?: unknown;
  publisher?: unknown;
  genres?: unknown;
}

interface PlaytimeRow {
  product_id?: unknown;
  productId?: unknown;
  playtime?: unknown;
  last_session?: unknown;
  lastSession?: unknown;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cookieHeader(cookies: AuthCookie[]): string {
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

function ownedIds(payload: OwnedResponse): string[] {
  const owned = Array.isArray(payload.owned) ? payload.owned : [];
  const ids: string[] = [];
  for (const entry of owned) {
    if (typeof entry === "number" || typeof entry === "string") {
      const value = String(entry).trim();
      if (value) ids.push(value);
      continue;
    }
    if (entry && typeof entry === "object") {
      const record = entry as Record<string, unknown>;
      const value = text(record.id) || text(record.gameId) || text(record.productId);
      if (value) ids.push(value);
    }
  }
  return ids;
}

function coverFrom(details: GameDetails | null): string | undefined {
  const images = details?.images;
  return (
    text(images?.boxArtImage) ||
    text(images?.backgroundImage) ||
    text(details?.image) ||
    text(details?.backgroundImage) ||
    undefined
  );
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

// ── Product metadata cache (kv, keyed by product id) ───────────────────

interface ProductCacheEntry {
  title: string | null;
  coverUrl: string | null;
  fetchedAt: number;
}

interface ProductCacheDocument {
  entries: Record<string, ProductCacheEntry>;
}

function loadProductCache(): ProductCacheDocument {
  const doc = readSecret<ProductCacheDocument>(PRODUCT_CACHE_KEY);
  if (!doc || typeof doc !== "object" || !doc.entries || typeof doc.entries !== "object") {
    return { entries: {} };
  }
  return doc;
}

function productCacheGet(id: string): ProductCacheEntry | null {
  const entry = loadProductCache().entries[id];
  if (!entry) return null;
  if (Date.now() - (entry.fetchedAt || 0) > PRODUCT_CACHE_TTL_MS) return null;
  return entry;
}

function productCacheSet(id: string, entry: ProductCacheEntry): void {
  try {
    const doc = loadProductCache();
    doc.entries[id] = entry;
    const keys = Object.keys(doc.entries);
    if (keys.length > PRODUCT_CACHE_MAX) {
      keys.sort((a, b) => (doc.entries[a].fetchedAt || 0) - (doc.entries[b].fetchedAt || 0));
      for (const stale of keys.slice(0, keys.length - PRODUCT_CACHE_MAX)) {
        delete doc.entries[stale];
      }
    }
    writeSecret(PRODUCT_CACHE_KEY, doc);
  } catch {
    /* cache is best-effort */
  }
}

// ── Bulk product metadata (api.gog.com/products, ≤50 ids per call) ─────

interface ProductMeta {
  title: string;
  coverUrl?: string;
}

function coverFromProduct(product: Record<string, unknown>): string | undefined {
  const images = product.images as Record<string, unknown> | undefined;
  return (
    text(images?.boxArtImage) ||
    text(images?.backgroundImage) ||
    text(images?.logo) ||
    text(images?.icon) ||
    text(product.image) ||
    text(product.backgroundImage) ||
    text(product.coverImage) ||
    text(product.coverUrl) ||
    undefined
  );
}

/**
 * Bulk metadata for many ids in one/few calls. Returns `null` on ANY error or
 * empty result — the caller then uses the proven per-game gameDetails path.
 * Payload parsing is defensive (array / `{products}` / `{_embedded:{products}}`).
 */
async function fetchBulkProductMeta(
  ids: string[],
  headers: Record<string, string>,
): Promise<Map<string, ProductMeta> | null> {
  const map = new Map<string, ProductMeta>();
  try {
    for (let offset = 0; offset < ids.length; offset += 50) {
      const chunk = ids.slice(offset, offset + 50);
      const query = new URLSearchParams({ ids: chunk.join(",") });
      const payload = await httpJson<unknown>(
        `https://api.gog.com/products?${query.toString()}`,
        { headers, timeoutMs: 30_000 },
      );
      const products: unknown[] = Array.isArray(payload)
        ? payload
        : Array.isArray((payload as Record<string, unknown>)?.products)
          ? ((payload as Record<string, unknown>).products as unknown[])
          : Array.isArray(
                (
                  (payload as Record<string, unknown>) as {
                    _embedded?: { products?: unknown };
                  }
                )?._embedded?.products,
              )
            ? (
                (
                  payload as Record<string, unknown>
                )._embedded as { products: unknown[] }
              ).products
            : [];
      for (const entry of products) {
        if (!entry || typeof entry !== "object") continue;
        const product = entry as Record<string, unknown>;
        const id =
          typeof product.id === "number" || typeof product.id === "string"
            ? String(product.id).trim()
            : text(product.productId);
        const title = text(product.title) || text(product.name);
        if (!id || !title) continue;
        map.set(id, { title, coverUrl: coverFromProduct(product) });
      }
    }
  } catch {
    return null;
  }
  return map.size > 0 ? map : null;
}

// ── Ownership via Galaxy releases (paged), embed fallback ──────────────

interface GalaxyReleasesPage {
  items?: unknown;
  next_page_token?: unknown;
  page_token?: unknown;
}

function galaxyReleaseIds(page: GalaxyReleasesPage): string[] {
  const items = Array.isArray(page.items) ? page.items : [];
  const ids: string[] = [];
  for (const entry of items) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const platform = text(record.platform_id);
    if (platform && platform !== "gog") continue;
    const id =
      text(record.external_id) || text(record.id) || text(record.product_id);
    if (id) ids.push(id);
  }
  return ids;
}

async function fetchOwnedViaGalaxy(
  userId: string,
  headers: Record<string, string>,
): Promise<{ ids: string[]; complete: boolean } | null> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_RELEASE_PAGES; page += 1) {
    const url = new URL(
      `https://galaxy-library.gog.com/users/${encodeURIComponent(userId)}/releases`,
    );
    if (pageToken) url.searchParams.set("page_token", pageToken);
    let payload: GalaxyReleasesPage;
    try {
      payload = await httpJson<GalaxyReleasesPage>(url.toString(), {
        headers,
        timeoutMs: 30_000,
      });
    } catch {
      return null;
    }
    ids.push(...galaxyReleaseIds(payload));
    const next = text(payload.next_page_token) || text(payload.page_token);
    if (!next || next === pageToken) {
      return { ids: [...new Set(ids)], complete: true };
    }
    pageToken = next;
  }
  return { ids: [...new Set(ids)], complete: false };
}

export interface GogLibraryFetch {
  games: GogSyncedGame[];
  errors: string[];
  /** False only when Galaxy releases paging was cut short by the page cap. */
  libraryComplete: boolean;
}

/** Owned GOG games (installed flags are filled in by the caller). */
export async function fetchGogLibrary(
  job?: SyncJob | null,
): Promise<GogLibraryFetch> {
  const tokens = await refreshGogIfNeeded();
  if (!tokens) {
    throw new Error("GOG is not authenticated — connect your GOG account first.");
  }
  const session = getGogSession();
  const cookies = getGogCookies();
  const headers: Record<string, string> = {
    authorization: `Bearer ${tokens.accessToken}`,
    "user-agent": USER_AGENT,
  };
  if (cookies.length > 0) headers.cookie = cookieHeader(cookies);
  const bareHeaders: Record<string, string> = {
    authorization: `Bearer ${tokens.accessToken}`,
    "user-agent": USER_AGENT,
  };

  const errors: string[] = [];
  throwIfCancelled(job);
  reportSyncProgress("gog", "library", 0, 0);

  // Ownership: Galaxy releases first (no cookies needed), embed fallback.
  let ids: string[] = [];
  let libraryComplete = true;
  const galaxyUserId = getGogGalaxyUserId();
  const releases = galaxyUserId
    ? await fetchOwnedViaGalaxy(galaxyUserId, bareHeaders)
    : null;
  if (releases && releases.ids.length > 0) {
    ids = releases.ids;
    libraryComplete = releases.complete;
    if (!libraryComplete) {
      errors.push(
        "GOG library fetch was truncated (more release pages than the sync cap) — " +
          "treating the library as incomplete so no games are removed.",
      );
    }
  } else {
    const ownedPayload = await httpJson<OwnedResponse>(
      "https://embed.gog.com/user/data/games",
      { headers, timeoutMs: 30_000 },
    );
    ids = [...new Set(ownedIds(ownedPayload))];
    if (ids.length === 0) {
      errors.push(
        "GOG returned no owned games — the session may have expired; reconnect your account.",
      );
    }
  }
  throwIfCancelled(job);

  // Playtime: Galaxy id first (website id 403s "Wrong user" on some
  // accounts), then the session/token ids as fallbacks.
  const playtime = new Map<string, { minutes?: number; lastSession?: number }>();
  reportSyncProgress("gog", "playtime", 0, ids.length);
  const playtimeIds = [
    ...new Set(
      [galaxyUserId, session?.userId ?? "", tokens.userId ?? ""].filter(Boolean),
    ),
  ];
  let lastPlaytimeError: unknown = null;
  for (const playtimeUserId of playtimeIds) {
    try {
      const rows = await httpJson<PlaytimeRow[]>(
        `https://gameplay.gog.com/clients/${encodeURIComponent(playtimeUserId)}/playtime`,
        { headers, timeoutMs: 20_000 },
      );
      for (const row of Array.isArray(rows) ? rows : []) {
        const id = text(row.product_id) || text(row.productId);
        if (!id) continue;
        const minutes = Number(row.playtime);
        const lastSession = Number(row.last_session ?? row.lastSession);
        playtime.set(id, {
          minutes: Number.isFinite(minutes) ? minutes : undefined,
          lastSession: Number.isFinite(lastSession) ? lastSession : undefined,
        });
      }
      lastPlaytimeError = null;
      break;
    } catch (error) {
      lastPlaytimeError = error;
    }
  }
  if (lastPlaytimeError !== null && playtimeIds.length > 0) {
    errors.push(
      `GOG playtime could not be fetched: ${
        lastPlaytimeError instanceof Error
          ? lastPlaytimeError.message
          : String(lastPlaytimeError)
      }`,
    );
  }
  throwIfCancelled(job);
  reportSyncProgress("gog", "playtime", ids.length, ids.length);

  // Metadata: cache → bulk products → per-game gameDetails.
  const missingIds = ids.filter((id) => !productCacheGet(id));
  const bulkMeta = missingIds.length > 0
    ? await fetchBulkProductMeta(missingIds, bareHeaders)
    : null;
  throwIfCancelled(job);

  let metadataMissing = 0;
  const total = ids.length;
  let completed = 0;
  const games = await mapLimit(ids, 8, async (id) => {
    throwIfCancelled(job);
    reportSyncProgress("gog", "metadata", completed, total, id);
    const cached = productCacheGet(id);
    const bulk = bulkMeta?.get(id);
    let title = cached?.title || bulk?.title || "";
    let coverUrl = cached?.coverUrl || bulk?.coverUrl || undefined;
    if (bulk && !cached) {
      productCacheSet(id, {
        title: bulk.title || null,
        coverUrl: bulk.coverUrl ?? null,
        fetchedAt: Date.now(),
      });
    }
    if (!title) {
      let details: GameDetails | null = null;
      try {
        details = await httpJson<GameDetails>(
          `https://embed.gog.com/account/gameDetails/${encodeURIComponent(id)}.json`,
          { headers, timeoutMs: 20_000 },
        );
      } catch {
        metadataMissing += 1;
      }
      title = text(details?.title);
      coverUrl = coverFrom(details);
      if (details) {
        productCacheSet(id, {
          title: title || null,
          coverUrl: coverUrl ?? null,
          fetchedAt: Date.now(),
        });
      }
    }
    completed += 1;
    const stats = playtime.get(id);
    return {
      id: `gog-${id}`,
      title: title || `GOG Game ${id}`,
      gogGameId: id,
      isInstalled: false,
      playtimeMinutes: stats?.minutes,
      lastPlayed: stats?.lastSession,
      coverUrl,
    } satisfies GogSyncedGame;
  });
  throwIfCancelled(job);
  reportSyncProgress("gog", "metadata", total, total);

  if (metadataMissing > 0) {
    errors.push(
      `${metadataMissing} of ${ids.length} owned games returned no metadata — using fallback titles.`,
    );
  }
  return { games, errors, libraryComplete };
}

// ── Achievements (gameplay.gog.com, read-only) ─────────────────────────

/** One GOG achievement definition merged with the player's unlock state. */
export interface GogAchievementRow {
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

interface GogAchievementsPageShape {
  items?: unknown;
  next_page_token?: unknown;
  page_token?: unknown;
}

function gogUnlockSeconds(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.trunc(value < 100_000_000_000 ? value : value / 1000);
  }
  const raw = text(value);
  if (!raw) return 0;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.trunc(numeric < 100_000_000_000 ? numeric : numeric / 1000);
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? Math.trunc(parsed / 1000) : 0;
}

function gogPercent(value: unknown): number {
  const raw =
    value && typeof value === "object"
      ? Number((value as Record<string, unknown>).percent ?? Number.NaN)
      : Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  // GOG rarity arrives either as a 0–100 percentage or (rarely) a 0–1
  // fraction; values below 1 are far more likely fractions than sub-1%.
  const percent = raw < 1 ? raw * 100 : raw;
  return Math.min(100, Math.max(0, percent));
}

function gogAchievementRow(raw: unknown): GogAchievementRow | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const apiName =
    text(row.achievement_key) || text(row.id) || text(row.key) || text(row.name);
  if (!apiName) return null;
  const unlockTime = gogUnlockSeconds(row.date_unlocked ?? row.dateUnlocked);
  const achieved = unlockTime > 0 || row.date_unlocked === true;
  const visible = row.visible !== false;
  return {
    apiName,
    displayName: text(row.name) || apiName,
    description:
      !visible && !achieved ? "Hidden achievement" : text(row.description),
    icon: text(row.image_url_unlocked) || text(row.image_url_locked),
    iconGray: text(row.image_url_locked),
    achieved,
    unlockTime: achieved ? unlockTime : 0,
    percent: gogPercent(row.rarity),
  };
}

async function fetchGogAchievementItems(
  productId: string,
  userId: string,
  bearerToken: string,
  locale: string,
): Promise<GogAchievementRow[]> {
  const rows: GogAchievementRow[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_ACHIEVEMENT_PAGES; page += 1) {
    const url = new URL(
      `https://gameplay.gog.com/clients/${encodeURIComponent(productId)}/users/${encodeURIComponent(userId)}/achievements`,
    );
    if (pageToken) url.searchParams.set("page_token", pageToken);
    const response = await httpText(url.toString(), {
      headers: {
        authorization: `Bearer ${bearerToken}`,
        "user-agent": USER_AGENT,
        "x-gog-lc": locale,
      },
      timeoutMs: 30_000,
    });
    if (!response.ok) {
      // Status rides in the message so the caller can decide on the
      // per-game-token fallback (401/403 only).
      throw new Error(`HTTP ${response.status} for GOG achievements`);
    }
    let payload: GogAchievementsPageShape;
    try {
      payload = JSON.parse(response.text) as GogAchievementsPageShape;
    } catch {
      throw new Error("GOG achievements returned invalid JSON");
    }
    const items = Array.isArray(payload.items) ? payload.items : [];
    for (const item of items) {
      const row = gogAchievementRow(item);
      if (row) rows.push(row);
    }
    const next = text(payload.next_page_token) || text(payload.page_token);
    if (!next || next === pageToken) break;
    pageToken = next;
  }
  return rows;
}

/**
 * Per-game-scoped token fallback (Comet pattern): resolve this game's Galaxy
 * client credentials from the content-system builds list, exchange the user's
 * refresh token for a game-scoped access token, and retry read-only.
 * `null` when no usable credentials are exposed for the build.
 */
async function fetchGogGameScopedToken(
  productId: string,
  userBearerToken: string,
  userRefreshToken: string,
): Promise<string | null> {
  try {
    const builds = await httpJson<Record<string, unknown>>(
      `https://content-system.gog.com/products/${encodeURIComponent(productId)}/os/windows/builds?generation=2`,
      {
        headers: {
          authorization: `Bearer ${userBearerToken}`,
          "user-agent": USER_AGENT,
        },
        timeoutMs: 20_000,
      },
    );
    const items = Array.isArray(builds?.items)
      ? (builds.items as Array<Record<string, unknown>>)
      : [];
    const build =
      items.find((item) => !item?.branch) ?? items[0];
    if (!build) return null;
    const clientId =
      text(build.client_id) || text(build.clientId) || text(build.galaxy_client_id);
    const clientSecret =
      text(build.client_secret) || text(build.clientSecret) || text(build.galaxy_client_secret);
    if (!clientId || !clientSecret || !userRefreshToken) return null;
    const query = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: userRefreshToken,
    });
    const exchanged = await httpJson<{ access_token?: string }>(
      `https://auth.gog.com/token?${query.toString()}`,
      { headers: { "user-agent": USER_AGENT }, timeoutMs: 20_000 },
    );
    return exchanged?.access_token?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Achievements for one GOG product. Heroic shape first; on 401/403 the
 * per-game token fallback is attempted. Read-only — achievements are never set.
 */
export async function fetchGogAchievementsForGame(
  productId: string,
  locale = "en-US",
): Promise<GogAchievementRow[]> {
  const id = productId.trim();
  if (!id) throw new Error("GOG achievements need the numeric product id.");
  const tokens = await refreshGogIfNeeded();
  if (!tokens) {
    throw new Error(
      "GOG is not authenticated — connect your GOG account first (token missing).",
    );
  }
  const userId = getGogGalaxyUserId() || tokens.userId;
  if (!userId) {
    throw new Error("GOG achievements need your Galaxy user id (token missing it).");
  }
  try {
    return await fetchGogAchievementItems(id, userId, tokens.accessToken, locale);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/HTTP (401|403)\b/.test(message)) throw error;
    const gameToken = await fetchGogGameScopedToken(
      id,
      tokens.accessToken,
      tokens.refreshToken,
    );
    if (!gameToken) throw error;
    return fetchGogAchievementItems(id, userId, gameToken, locale);
  }
}

// ── Two-way playtime upload queue (kv) ─────────────────────────────────

export interface GogPlaytimeQueueEntry {
  productId: string;
  minutes: number;
  /** Unix seconds when the session ended. */
  endedAtUnix: number;
  queuedAt: number;
}

interface GogPlaytimeQueueDocument {
  entries: GogPlaytimeQueueEntry[];
}

function loadGogPlaytimeQueue(): GogPlaytimeQueueEntry[] {
  const doc = readSecret<GogPlaytimeQueueDocument>(PLAYTIME_QUEUE_KEY);
  return doc && Array.isArray(doc.entries) ? doc.entries : [];
}

function saveGogPlaytimeQueue(entries: GogPlaytimeQueueEntry[]): void {
  writeSecret(PLAYTIME_QUEUE_KEY, { entries });
}

function isValidGogEntry(entry: GogPlaytimeQueueEntry): boolean {
  return (
    typeof entry?.productId === "string" &&
    entry.productId.trim().length > 0 &&
    Number.isFinite(entry.minutes) &&
    entry.minutes >= 1 &&
    Number.isFinite(entry.endedAtUnix) &&
    entry.endedAtUnix > 0
  );
}

/** Persist one finished session for a later `uploadGogPlaytimeQueue()` flush. */
export function queueGogPlaytime(
  productId: string,
  minutes: number,
  endedAtUnix: number,
): { queued: number } {
  const id = productId?.trim();
  if (!id) throw new Error("gog_queue_playtime needs a `productId`.");
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Error("gog_queue_playtime needs positive `minutes`.");
  }
  if (!Number.isFinite(endedAtUnix) || endedAtUnix <= 0) {
    throw new Error("gog_queue_playtime needs a positive `endedAtUnix` (seconds).");
  }
  const entries = loadGogPlaytimeQueue();
  entries.push({ productId: id, minutes, endedAtUnix, queuedAt: Date.now() });
  saveGogPlaytimeQueue(entries);
  return { queued: entries.length };
}

/**
 * Upload queued sessions sequentially (`POST …/sessions`, Heroic shape:
 * `{session_date: <start unix>, time: <minutes>}`). Entries under 60 s or
 * malformed are dropped; the first failure stops the flush with the rest kept.
 */
export async function uploadGogPlaytimeQueue(): Promise<{
  uploaded: number;
  remaining: number;
}> {
  const entries = loadGogPlaytimeQueue();
  const valid = entries.filter(isValidGogEntry);
  if (valid.length === 0) {
    if (entries.length !== 0) saveGogPlaytimeQueue(valid);
    return { uploaded: 0, remaining: 0 };
  }

  const tokens = await refreshGogIfNeeded();
  if (!tokens) {
    throw new Error(
      "GOG is not authenticated — connect your GOG account before uploading playtime (token missing).",
    );
  }
  const userId = getGogGalaxyUserId() || tokens.userId;
  if (!userId) {
    throw new Error("GOG playtime upload needs your Galaxy user id (token missing it).");
  }

  let uploaded = 0;
  const remaining = [...valid];
  for (const entry of valid) {
    const minutes = Math.trunc(entry.minutes);
    const sessionDate = Math.trunc(entry.endedAtUnix) - minutes * 60;
    const url = `https://gameplay.gog.com/games/${encodeURIComponent(entry.productId)}/users/${encodeURIComponent(userId)}/sessions`;
    const response = await httpText(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.accessToken}`,
        "content-type": "application/json",
        "user-agent": USER_AGENT,
      },
      body: JSON.stringify({ session_date: sessionDate, time: minutes }),
      timeoutMs: 20_000,
    });
    if (!response.ok) {
      console.warn(
        `[gog] playtime upload failed for ${entry.productId} (HTTP ${response.status}); keeping ${remaining.length} queued.`,
      );
      break;
    }
    uploaded += 1;
    remaining.shift();
    saveGogPlaytimeQueue(remaining);
  }
  saveGogPlaytimeQueue(remaining);
  return { uploaded, remaining: remaining.length };
}
