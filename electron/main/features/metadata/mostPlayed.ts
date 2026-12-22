/**
 * Steam "Most played" leaderboard for the Store page modal.
 *
 * SteamDB has no public API and its chart page is Cloudflare-protected, so the
 * live ranking comes from Steam's official `ISteamChartsService` endpoint (the
 * same underlying concurrent-player feed SteamDB charts visualize). Names and
 * capsule art are enriched through cached Steam store `appdetails` responses
 * with bounded concurrency; every row links out to SteamDB for deeper charts.
 */
import { httpJson } from "../../lib/http";
import { cacheDelete, cacheGet, cacheSet, cached, TTL } from "./cache";
import type {
  MostPlayedGame,
  MostPlayedResponse,
} from "../../../../src/types/mostPlayed";

const CHARTS_URL =
  "https://api.steampowered.com/ISteamChartsService/GetGamesByConcurrentPlayers/v1/";
const STORE_API = "https://store.steampowered.com/api/appdetails";
const CACHE_NAMESPACE = "steam";
const CHART_CACHE_KEY = "most-played:chart:v2";
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const ENRICH_CONCURRENCY = 6;
const APP_DETAILS_TTL_MS = 24 * 60 * 60_000;

interface ChartRank {
  rank?: number | string;
  appid?: number | string;
  concurrent_in_game?: number | string;
  peak_in_game?: number | string;
}

interface ChartsPayload {
  response?: {
    last_update?: number;
    ranks?: ChartRank[];
  };
}

interface AppGenre {
  id?: string | number;
  description?: string;
}

interface AppBasic {
  name?: string;
  header_image?: string;
  capsule_image?: string;
  is_free?: boolean;
  genres?: AppGenre[];
  release_date?: {
    coming_soon?: boolean;
    date?: string;
  };
}

interface AppDetailsPayload {
  [appId: string]: {
    success?: boolean;
    data?: AppBasic;
  };
}

interface AppMeta {
  name: string;
  headerUrl: string | null;
  capsuleUrl: string | null;
  isFree: boolean;
  genres: string[];
  releaseYear: number | null;
}

interface ChartEntry {
  rank: number;
  appId: number;
  currentPlayers: number;
  peakPlayers: number;
}

interface ChartPayload {
  lastUpdate: number | null;
  entries: ChartEntry[];
}

export interface MostPlayedRequest {
  limit?: number;
  forceRefresh?: boolean;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseReleaseYear(date: string | undefined): number | null {
  if (!date) return null;
  const match = /\b(19|20)\d{2}\b/.exec(date);
  if (!match) return null;
  const year = Number.parseInt(match[0], 10);
  return Number.isFinite(year) ? year : null;
}

async function fetchAppMeta(appId: number): Promise<AppMeta | null> {
  const cacheKey = `mp-app:v2:${appId}`;
  const hit = cacheGet<AppMeta>(CACHE_NAMESPACE, cacheKey, APP_DETAILS_TTL_MS);
  if (hit !== undefined) return hit;
  try {
    const payload = await httpJson<AppDetailsPayload>(
      `${STORE_API}?appids=${appId}&filters=basic,genres,release_date&cc=us&l=en`,
      { timeoutMs: 8_000, retries: 1 },
    );
    const wrapper = payload?.[String(appId)];
    const data = wrapper?.success && wrapper.data ? wrapper.data : undefined;
    const name = data?.name?.trim();
    if (!name) return null;
    const genres = Array.isArray(data?.genres)
      ? data.genres
          .map((genre) => genre?.description?.trim() ?? "")
          .filter(Boolean)
      : [];
    const meta: AppMeta = {
      name,
      headerUrl:
        data?.header_image ??
        `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg`,
      capsuleUrl:
        data?.capsule_image ??
        `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/capsule_231x87.jpg`,
      isFree: data?.is_free === true,
      genres,
      releaseYear: parseReleaseYear(data?.release_date?.date),
    };
    cacheSet(CACHE_NAMESPACE, cacheKey, meta);
    return meta;
  } catch {
    return null;
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let nextIndex = 0;
  const runnerCount = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: runnerCount }, async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index] as T, index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function fetchChartEntries(): Promise<ChartPayload> {
  const payload = await httpJson<ChartsPayload>(CHARTS_URL, {
    timeoutMs: 15_000,
    retries: 1,
  });
  const ranks = payload?.response?.ranks;
  if (!Array.isArray(ranks) || ranks.length === 0) {
    throw new Error("Steam most-played chart returned no player data");
  }

  const entries: ChartEntry[] = [];
  for (let index = 0; index < ranks.length; index += 1) {
    const row = ranks[index] ?? {};
    const appId = toFiniteNumber(row.appid);
    if (appId === null || appId <= 0) continue;
    const current = Math.max(0, Math.trunc(toFiniteNumber(row.concurrent_in_game) ?? 0));
    const peak = Math.max(current, Math.trunc(toFiniteNumber(row.peak_in_game) ?? 0));
    const rank = Math.max(1, Math.trunc(toFiniteNumber(row.rank) ?? index + 1));
    entries.push({
      rank,
      appId: Math.trunc(appId),
      currentPlayers: current,
      peakPlayers: peak,
    });
  }
  if (entries.length === 0) {
    throw new Error("Steam most-played chart returned no valid apps");
  }
  const lastUpdateRaw = toFiniteNumber(payload?.response?.last_update);
  return {
    lastUpdate: lastUpdateRaw !== null ? lastUpdateRaw * 1000 : null,
    entries: entries.slice(0, MAX_LIMIT),
  };
}

export async function fetchMostPlayedSteamGames(
  request: MostPlayedRequest = {},
): Promise<MostPlayedResponse> {
  const requested = request.limit ?? DEFAULT_LIMIT;
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Math.trunc(Number.isFinite(requested) ? requested : DEFAULT_LIMIT)),
  );
  if (request.forceRefresh) cacheDelete(CACHE_NAMESPACE, CHART_CACHE_KEY);
  const chart = await cached(
    CACHE_NAMESPACE,
    CHART_CACHE_KEY,
    TTL.mostPlayed,
    fetchChartEntries,
  );
  const capped = chart.entries.slice(0, limit);

  const deadline = Date.now() + 20_000;
  const metas = await mapWithConcurrency(
    capped,
    ENRICH_CONCURRENCY,
    (entry) =>
      Date.now() > deadline
        ? Promise.resolve(null)
        : fetchAppMeta(entry.appId),
  );

  const games: MostPlayedGame[] = [];
  for (let index = 0; index < capped.length; index += 1) {
    const entry = capped[index];
    const meta = metas[index];
    if (!entry || !meta) continue;
    games.push({
      rank: entry.rank,
      appId: entry.appId,
      name: meta.name,
      currentPlayers: entry.currentPlayers,
      peakPlayers: entry.peakPlayers,
      isFree: meta.isFree,
      genres: meta.genres,
      releaseYear: meta.releaseYear,
      headerUrl: meta.headerUrl,
      capsuleUrl: meta.capsuleUrl,
      storeUrl: `https://store.steampowered.com/app/${entry.appId}/`,
      steamDbUrl: `https://steamdb.info/app/${entry.appId}/charts/`,
    });
  }
  if (games.length === 0) {
    throw new Error("Steam store details are unavailable for the most-played chart");
  }

  return {
    source: "steam",
    fetchedAt: Date.now(),
    lastUpdate: chart.lastUpdate,
    games,
  };
}
