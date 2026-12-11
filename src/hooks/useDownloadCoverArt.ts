import { useState, useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useGameById, useLibraryTitleIndex } from "../context/GameContext";
import { thumbVariantUrl } from "../utils/artworkUrl";
import { normalizeTitle as normalizeLibraryTitle } from "../utils/gameTitle";
import type { Game, GameMetadataResult } from "../types/game";
import type { TorrentDownload } from "../types/download";

const STORAGE_KEY = "gameindex_dl_posters_v1";

// Posters are matched by cleaned release title, so this map grows with every
// distinct download name the user has ever had. Cap it: the whole map is
// mirrored into localStorage and re-serialized on every write, so leaving it
// unbounded both bloats memory and makes the persisted JSON grow forever.
const COVER_ART_CACHE_MAX = 200;

// In-memory cache backed by localStorage. Map insertion order doubles as the
// recency order used for eviction.
const coverArtCache = new Map<string, string | null>();

function trimCoverArtCache(): void {
  while (coverArtCache.size > COVER_ART_CACHE_MAX) {
    const oldest = coverArtCache.keys().next().value;
    if (oldest === undefined) break;
    coverArtCache.delete(oldest);
  }
}

function cacheCoverArt(key: string, value: string | null): void {
  // Re-insert so the touched entry becomes the most recent.
  coverArtCache.delete(key);
  coverArtCache.set(key, value);
  trimCoverArtCache();
}

// Initialize cache from localStorage
try {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    const parsed = JSON.parse(saved);
    if (parsed && typeof parsed === "object") {
      Object.entries(parsed).forEach(([k, v]) => {
        if (typeof v === "string" || v === null) {
          coverArtCache.set(k, v);
        }
      });
      trimCoverArtCache();
    }
  }
} catch {}

function saveCacheToStorage() {
  try {
    const obj: Record<string, string | null> = {};
    coverArtCache.forEach((v, k) => {
      obj[k] = v;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

/**
 * Strips release tags, scene groups, repacker names, versions, and brackets from download names.
 * e.g. "S.T.A.L.K.E.R. 2 [FitGirl Monkey Repack]" -> "S.T.A.L.K.E.R. 2"
 */
export function cleanGameTitle(rawName: string): string {
  let cleaned = rawName
    // Remove bracketed info: [FitGirl], [DODI], [RUNE], [FLT], [MULTI12], etc.
    .replace(/\[[^\]]*\]/g, " ")
    // Remove paren info with scene/repack terms
    .replace(/\([^)]*(repack|fitgirl|dodi|build|version|v\d|multi\d|dlc|update|edition|crack|portable)[^)]*\)/gi, " ")
    // Remove common release keywords
    .replace(
      /\b(repack|fitgirl|dodi|elamigos|tenoke|rune|skidrow|codex|empress|goldberg|steamrip|kaoskrew|gog|portable|monkey|rip|iso|flt|razor1911|cpty)\b/gi,
      " ",
    )
    // Normalize underscores to spaces
    .replace(/([a-zA-Z0-9])_([a-zA-Z0-9])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();

  // Strip trailing dashes, versions, numbers
  cleaned = cleaned.replace(/[-–—]\s*$/, "").trim();

  return cleaned || rawName;
}

interface CompactTitleIndex {
  byCompact: Map<string, Game>;
  keys: string[];
}

// The shared title index only changes when ids/names change. Build the compact
// punctuation-free lookup once per index identity, not once per download row.
const compactTitleIndexCache = new WeakMap<ReadonlyMap<string, Game>, CompactTitleIndex>();

function compactIndexFor(byTitle: ReadonlyMap<string, Game>): CompactTitleIndex {
  const cached = compactTitleIndexCache.get(byTitle);
  if (cached) return cached;

  const byCompact = new Map<string, Game>();
  const keys: string[] = [];
  for (const [title, game] of byTitle) {
    const compact = title.replace(/[^a-z0-9]/g, "");
    if (!compact || byCompact.has(compact)) continue;
    byCompact.set(compact, game);
    keys.push(compact);
  }
  const index = { byCompact, keys };
  compactTitleIndexCache.set(byTitle, index);
  return index;
}

/**
 * In-flight poster fetches keyed by the normalized cache key. Rows mount in
 * batches (the whole downloads list at once), and several rows can share a
 * cleaned title — without this each one fired its own chained scraper
 * searches before the cache had anything to hit.
 */
const posterFetchesInFlight = new Map<string, Promise<string | null>>();

function fetchPosterShared(cacheKey: string, title: string): Promise<string | null> {
  const existing = posterFetchesInFlight.get(cacheKey);
  if (existing) return existing;
  const task = fetchPosterMetadata(title).finally(() => {
    posterFetchesInFlight.delete(cacheKey);
  });
  posterFetchesInFlight.set(cacheKey, task);
  return task;
}

/**
 * Helper to fetch game poster from backend scraper with fallback searches.
 */
async function fetchPosterMetadata(title: string): Promise<string | null> {
  // 1. Direct search with cleaned title
  try {
    const results = await invoke<GameMetadataResult[]>("search_game_metadata", {
      gameName: title,
      skipLaunchbox: false,
    });
    if (results && results.length > 0) {
      for (const res of results) {
        const cover = res.images?.cover || res.images?.hero || res.images?.banner || res.images?.icon;
        if (cover) return cover;
      }
    }
  } catch {}

  // 2. Alternative search stripping periods (e.g. "S.T.A.L.K.E.R. 2" -> "STALKER 2")
  const strippedDots = title.replace(/\./g, "").trim();
  if (strippedDots !== title && strippedDots.length > 1) {
    try {
      const results = await invoke<GameMetadataResult[]>("search_game_metadata", {
        gameName: strippedDots,
        skipLaunchbox: false,
      });
      if (results && results.length > 0) {
        for (const res of results) {
          const cover = res.images?.cover || res.images?.hero || res.images?.banner || res.images?.icon;
          if (cover) return cover;
        }
      }
    } catch {}
  }

  return null;
}

/**
 * Custom hook to resolve the best vertical poster artwork and matched Game entity for a download.
 *
 * 1. Checks `download.gameId` in local GameContext.
 * 2. Fuzzy-matches cleaned download title against local library titles.
 * 3. Falls back to querying `search_game_metadata` from the scraper (Steam / IGDB) and caching the result.
 */
export function useDownloadCoverArt(download: TorrentDownload): {
  matchedGame: Game | null;
  coverArtUrl: string | null;
  loading: boolean;
} {
  const titleIndex = useLibraryTitleIndex();
  const cleanedName = useMemo(() => cleanGameTitle(download.name), [download.name]);
  const normalizedLibraryTitle = useMemo(
    () => normalizeLibraryTitle(cleanedName),
    [cleanedName],
  );
  const normCleaned = useMemo(
    () => normalizedLibraryTitle.replace(/[^a-z0-9]/g, ""),
    [normalizedLibraryTitle],
  );

  // Resolve only an id from the shared index; the narrow per-game subscription
  // below supplies the live record (artwork/installed can change without the
  // title index republishing).
  const matchedId = useMemo(() => {
    if (download.gameId && titleIndex.byId.has(download.gameId)) {
      return download.gameId;
    }
    if (!normCleaned) return null;

    const exact = titleIndex.byTitle.get(normalizedLibraryTitle);
    if (exact) return exact.id;

    const compact = compactIndexFor(titleIndex.byTitle);
    const compactExact = compact.byCompact.get(normCleaned);
    if (compactExact) return compactExact.id;

    // Substring fallback uses the cached compact keys: no per-row pass over
    // the library and no re-normalization of every library title.
    for (const key of compact.keys) {
      if (normCleaned.includes(key) || key.includes(normCleaned)) {
        return compact.byCompact.get(key)?.id ?? null;
      }
    }
    return null;
  }, [download.gameId, normCleaned, normalizedLibraryTitle, titleIndex]);

  // Hooks cannot be conditional; an empty id simply has no subscribers.
  const liveMatchedGame = useGameById(matchedId ?? "");
  const matchedGame = matchedId ? liveMatchedGame ?? null : null;

  const localArtwork = matchedGame?.coverArtUrl || matchedGame?.coverSourceUrl || matchedGame?.iconUrl || null;
  const [remoteArtwork, setRemoteArtwork] = useState<string | null>(() => {
    return coverArtCache.get(normCleaned) || null;
  });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    // If the download carries the game page poster, the local game has
    // artwork, or we already have a cached remote artwork, nothing to fetch
    if (download.gamePoster || localArtwork || coverArtCache.has(normCleaned)) {
      if (coverArtCache.has(normCleaned)) {
        setRemoteArtwork(coverArtCache.get(normCleaned) || null);
      }
      // A fetch started moments ago (no local art yet) must not leave
      // `loading` stuck on: that effect's cleanup already muted its
      // `.finally`, and this early return is the only path left to clear it.
      setLoading(false);
      return;
    }

    if (!cleanedName || cleanedName.length < 2) {
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    // Drop any artwork resolved for a previous title: this branch only runs
    // on a cache miss, so the held value cannot belong to the current
    // cleaned name and would otherwise flash as this download's poster.
    setRemoteArtwork(null);

    fetchPosterShared(normCleaned, cleanedName)
      .then((art) => {
        if (!isMounted) return;
        // Rows sharing this fetch resolve in the same microtask turn; only
        // the first should re-serialize the whole cache to localStorage.
        if (!coverArtCache.has(normCleaned)) {
          cacheCoverArt(normCleaned, art);
          saveCacheToStorage();
        }
        setRemoteArtwork(art);
      })
      .catch((err) => {
        console.warn(`[useDownloadCoverArt] Failed to fetch poster for "${cleanedName}":`, err);
        if (!coverArtCache.has(normCleaned)) {
          cacheCoverArt(normCleaned, null);
          saveCacheToStorage();
        }
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [cleanedName, normCleaned, localArtwork, download.gamePoster]);

  const rawArtwork = download.gamePoster || localArtwork || remoteArtwork;
  return {
    matchedGame,
    // The game page poster (persisted on the download record when the
    // download started from a store/game page) wins over every fallback.
    // Both consumers render small tiles, so serve the thumb variant first.
    coverArtUrl: thumbVariantUrl(rawArtwork) ?? rawArtwork,
    loading,
  };
}
