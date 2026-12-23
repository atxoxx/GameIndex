// Per-game update check for installed games.
//
// Detects the installed version locally (store manifests / exe / manual
// record entry via `detect_game_version`), searches the download sources for
// the same title, and compares the newest version found in the results
// against the installed one. Game/store detail pages mount this cache-only
// (`{ auto: false }`) so opening a page never triggers the heavy automatic
// plugin-runtime + source search; the explicit "Check for updates" button
// calls `refresh()` to run the live check. Callers that pass no options keep
// the deferred automatic check. The
// outcome feeds the "Update available" label on the DownloadButton and
// the version rows in the Info card. Build-number detections are never
// compared against marketing titles — that stays "unknown".
//
// The result is cached per game in localStorage with a 6h TTL (same
// convention as the store cache) and validated by the detection
// fingerprint: revisits re-run only the cheap local detect, and reuse the
// cached latest while the fingerprint matches and the entry is fresh.
// The exe read + source search are both best-effort: any failure
// degrades to "unknown", which simply keeps the default Download label.
// `refresh()` clears the cached entry and re-runs the check immediately
// (used by the "Check for updates" button).
//
// Several components on the game page mount this hook for the same
// game (the hero DownloadButton and the Info card). A module-level
// in-flight map dedupes the source search so it fires once per page
// visit instead of once per consumer.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Game } from "../types/game";
import { compareVersions, pickLatestReleaseVersion } from "../utils/gameVersions";
import { searchDownloads } from "../context/SourceContext";
import { useGameActions, type GameActions } from "../context/GameContext";
import { deferAfterDelayToIdle } from "../utils/idle";
import { readJson, writeJson } from "../utils/persistedJson";

export type GameUpdateStatus =
  /** Not an installed game with an exe path — no check runs. */
  | "idle"
  /** Version check in flight. */
  | "checking"
  /** A newer version exists in the sources. */
  | "update-available"
  /** Installed version is current. */
  | "up-to-date"
  /** Installed or latest version couldn't be determined. */
  | "unknown";

/** Marketing version (e.g. "1.2.3") vs an opaque build number ("14820", a Steam buildid). */
export type DetectedVersionKind = "marketing" | "build";

export type DetectedVersionConfidence = "high" | "medium" | "low";

export interface GameUpdateResult {
  status: GameUpdateStatus;
  /** File version read from the installed exe (e.g. "1.2.3"). */
  installedVersion: string | null;
  /** Newest version parsed from the download result titles. */
  latestVersion: string | null;
  /** Detection source of `installedVersion` (e.g. "steam_manifest", "manual"). */
  source?: string | null;
  /** Marketing vs build numbering of `installedVersion`, when detected. */
  kind?: DetectedVersionKind;
  confidence?: DetectedVersionConfidence;
  /** Epoch ms when `latestVersion` was last checked (the cache timestamp). */
  checkedAt?: number;
  /** Re-run the check now, ignoring the 6h cache. */
  refresh: () => void;
}

/** localStorage key for the per-game update check cache. */
const UPDATE_CACHE_KEY = "gamelib_game_updates_v1";
/** TTL for cached update checks (mirrors the 6h store-cache convention). */
const UPDATE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface UpdateCacheEntry {
  status: GameUpdateStatus;
  installedVersion: string | null;
  latestVersion: string | null;
  checkedAt: number;
  source?: string | null;
  kind?: DetectedVersionKind;
  confidence?: DetectedVersionConfidence;
  /** Validates the cached `latestVersion` against the installed copy: a
   *  changed fingerprint (exe/manifest changed) forces a fresh search. */
  fingerprint?: string;
}

function loadCache(): Record<string, UpdateCacheEntry> {
  return readJson<Record<string, UpdateCacheEntry>>(UPDATE_CACHE_KEY, {});
}

function saveCache(cache: Record<string, UpdateCacheEntry>) {
  writeJson(UPDATE_CACHE_KEY, cache);
}

const COMPARABLE_VERSION_RE =
  /^(?:v|ver\.?|version|build|update|patch|hotfix)?\s*(\d+(?:[._\-]\d+)*(?:[a-zA-Z])?)$/i;

export function isComparableVersion(v: string): boolean {
  const trimmed = v.trim();
  return COMPARABLE_VERSION_RE.test(trimmed);
}

/**
 * Decide the update status from the installed and latest versions.
 * Pure so the comparison logic is unit-testable in isolation.
 *
 * Kind-aware: a build-number installed version (Steam buildid, ELF build-id)
 * is not comparable against a marketing version parsed from result titles,
 * so the status stays "unknown" instead of faking up-to-date/update. The
 * kind may be passed as a bare `"marketing" | "build"` or an options object.
 */
export function deriveUpdateStatus(
  installedVersion: string | null,
  latestVersion: string | null,
  installedKindOrOptions?:
    | DetectedVersionKind
    | { installedKind?: DetectedVersionKind; latestKind?: DetectedVersionKind }
): GameUpdateStatus {
  const installedKind =
    typeof installedKindOrOptions === "string"
      ? installedKindOrOptions
      : installedKindOrOptions?.installedKind;
  const latestKind =
    typeof installedKindOrOptions === "object" ? installedKindOrOptions?.latestKind : undefined;
  if (installedKind === "build" && latestKind !== "build") {
    return "unknown";
  }
  if (
    installedVersion &&
    latestVersion &&
    isComparableVersion(installedVersion) &&
    isComparableVersion(latestVersion) &&
    compareVersions(latestVersion, installedVersion) > 0
  ) {
    return "update-available";
  }
  if (
    installedVersion &&
    latestVersion &&
    isComparableVersion(installedVersion) &&
    isComparableVersion(latestVersion)
  ) {
    return "up-to-date";
  }
  return "unknown";
}

/** Identity fields of a game the check needs (subset of `Game`). */
interface UpdateCheckTarget {
  id: string;
  name: string;
  version?: string;
  steamAppId?: number;
  path?: string;
  detectedExe?: string;
  platform?: string;
  installDir?: string;
}

/** Module-level in-flight dedupe: hero + Info card mount the hook for the
 *  same game on one page; share the running check so the source search
 *  doesn't fire once per consumer. */
const inflightChecks = new Map<string, Promise<UpdateCacheEntry>>();

/** Mounted hook instances, notified by `refresh()` so every consumer on the
 *  page (hero DownloadButton + Info card) re-checks together instead of the
 *  clicked instance updating while the others keep a stale label. Entries
 *  carry their gameId so a refresh only re-checks instances of that game. */
interface RefreshListenerEntry {
  gameId: string;
  listener: () => void;
}
const refreshListeners = new Set<RefreshListenerEntry>();

interface DetectedVersionResponse {
  version: string;
  source?: string;
  kind?: DetectedVersionKind;
  confidence?: DetectedVersionConfidence;
  fingerprint?: string;
}

interface DetectedInstalledVersion {
  version: string | null;
  source: string | null;
  kind: DetectedVersionKind;
  confidence: DetectedVersionConfidence | undefined;
  fingerprint: string | null;
}

function emptyDetection(): DetectedInstalledVersion {
  return { version: null, source: null, kind: "marketing", confidence: undefined, fingerprint: null };
}

function manualDetection(version: string): DetectedInstalledVersion {
  return {
    version,
    source: "manual",
    kind: "marketing",
    confidence: undefined,
    fingerprint: `manual:${version}`,
  };
}

function normalizeConfidence(v: unknown): DetectedVersionConfidence | undefined {
  return v === "high" || v === "medium" || v === "low" ? v : undefined;
}

/** Games+versions already persisted by persist-on-detect (loop guard). */
const persistedDetections = new Set<string>();

/**
 * Persist a confidently detected marketing version onto the game record when
 * the user hasn't set one. Runs at most once per game+version; the resulting
 * `game.version` change re-runs the hook into its explicit-version fast path.
 */
function maybePersistDetectedVersion(
  gameId: string,
  gameVersion: string | undefined,
  detected: DetectedInstalledVersion,
  updateGame: GameActions["updateGame"] | null
): void {
  if (!updateGame) return;
  if (gameVersion?.trim()) return;
  if (!detected.version || detected.kind !== "marketing") return;
  if (detected.confidence !== "high" && detected.confidence !== "medium") return;
  if (!isComparableVersion(detected.version)) return;
  const key = `${gameId}:${detected.version}`;
  if (persistedDetections.has(key)) return;
  persistedDetections.add(key);
  try {
    updateGame(gameId, { version: detected.version });
  } catch {
    persistedDetections.delete(key);
  }
}

export function getCachedInstalledVersion(gameId: string): string | null {
  try {
    return loadCache()[gameId]?.installedVersion ?? null;
  } catch {
    return null;
  }
}

async function detectInstalledVersionDetailed(
  game: UpdateCheckTarget
): Promise<DetectedInstalledVersion> {
  // If the user manually set a version on the game record, prioritize it
  if (game.version && game.version.trim()) {
    return manualDetection(game.version.trim());
  }

  try {
    const res = await invoke<DetectedVersionResponse | string | null>("detect_game_version", {
      query: {
        gameId: game.id,
        path: game.path,
        detectedExe: game.detectedExe,
        installDir: game.installDir,
        platform: game.platform,
        steamAppId: game.steamAppId,
      },
    });
    if (typeof res === "string" && res.trim()) {
      const version = res.trim();
      // Legacy string shape: no source/kind/confidence/fingerprint metadata.
      return {
        version,
        source: null,
        kind: "marketing",
        confidence: undefined,
        fingerprint: `detected:${version}`,
      };
    }
    if (res && typeof res === "object" && typeof res.version === "string" && res.version.trim()) {
      const version = res.version.trim();
      const source =
        typeof res.source === "string" && res.source.trim() ? res.source.trim() : null;
      return {
        version,
        source,
        // Pre-kind backend responses are treated as marketing versions.
        kind: res.kind === "build" ? "build" : "marketing",
        confidence: normalizeConfidence(res.confidence),
        fingerprint:
          typeof res.fingerprint === "string" && res.fingerprint.trim()
            ? res.fingerprint.trim()
            : `${source ?? "detected"}:${version}`,
      };
    }
  } catch {
    // Fall back to get_exe_file_version
  }

  const exePath = game.path || game.detectedExe;
  if (!exePath) return emptyDetection();
  const exeVersion = await invoke<string | null>("get_exe_file_version", { path: exePath }).catch(
    () => null
  );
  const version =
    typeof exeVersion === "string" && exeVersion.trim() ? exeVersion.trim() : null;
  return version
    ? {
        version,
        source: "exe",
        kind: "marketing",
        confidence: undefined,
        fingerprint: `exe:${version}`,
      }
    : emptyDetection();
}

/** Module-level dedupe for the local detect: several mounted consumers of
 *  the same game share one main-process detect per mount/refresh round. */
const inflightLocalDetects = new Map<string, Promise<DetectedInstalledVersion>>();

function detectInstalledVersionOnce(game: UpdateCheckTarget): Promise<DetectedInstalledVersion> {
  const existing = inflightLocalDetects.get(game.id);
  if (existing) return existing;
  const promise = detectInstalledVersionDetailed(game);
  inflightLocalDetects.set(game.id, promise);
  promise.finally(() => {
    if (inflightLocalDetects.get(game.id) === promise) {
      inflightLocalDetects.delete(game.id);
    }
  });
  return promise;
}

/**
 * Search phase of the check. The installed version is already detected
 * (cheap local detect, possibly deduped across consumers); this only runs
 * the source search and derives the kind-aware status against its pick.
 */
async function runUpdateCheck(
  game: UpdateCheckTarget,
  detected: DetectedInstalledVersion
): Promise<UpdateCacheEntry> {
  // The source search is best-effort — a failed fetch just means
  // no titles to compare against (treated as "unknown").
  const results = await searchDownloads(game.name, game.steamAppId).catch(() => []);
  const latestVersion = pickLatestReleaseVersion(results, game.name);
  const entry: UpdateCacheEntry = {
    status: deriveUpdateStatus(detected.version, latestVersion, detected.kind),
    installedVersion: detected.version,
    latestVersion,
    checkedAt: Date.now(),
    source: detected.source,
    kind: detected.kind,
    confidence: detected.confidence,
    fingerprint: detected.fingerprint ?? undefined,
  };
  const next = loadCache();
  next[game.id] = entry;
  saveCache(next);
  return entry;
}

export interface GameUpdateCheckOptions {
  /**
   * Allow the hook to run its automatic local detect + download-source search
   * after the idle window. Callers on the game/store detail pages pass `false`
   * so opening a page never kicks off the cold plugin-runtime / catalogue work
   * in the background (which blocked the main thread); cached results still
   * paint immediately and an explicit `refresh()` always runs the full check.
   */
  auto?: boolean;
}

export function useGameUpdateCheck(
  game: Game | null | undefined,
  options: GameUpdateCheckOptions = {},
): GameUpdateResult {
  const auto = options.auto !== false;
  const [result, setResult] = useState<Omit<GameUpdateResult, "refresh">>({
    status: "idle",
    installedVersion: null,
    latestVersion: null,
    source: null,
  });
  // Bumped by `refresh()` to force the effect to re-run despite the cache.
  const [refreshKey, setRefreshKey] = useState(0);

  // Persist-on-detect goes through the library actions, but this hook also
  // runs outside a GameProvider (tests, isolated mounts) where
  // `useGameActions` throws — degrade to "no persistence" there instead of
  // breaking the check. GameContext does not import this hook, so there is
  // no import cycle.
  let gameActions: GameActions | null = null;
  try {
    gameActions = useGameActions();
  } catch {
    gameActions = null;
  }
  const updateGameRef = useRef<GameActions["updateGame"] | null>(null);
  updateGameRef.current = gameActions?.updateGame ?? null;

  // Register this instance so `refresh()` on any other instance of the SAME
  // game re-runs the check here too (the cache clear is global to the game).
  useEffect(() => {
    if (!game?.id) return;
    const entry: RefreshListenerEntry = {
      gameId: game.id,
      listener: () => setRefreshKey((k) => k + 1),
    };
    refreshListeners.add(entry);
    return () => {
      refreshListeners.delete(entry);
    };
  }, [game?.id]);

  useEffect(() => {
    if (!game || !game.installed) {
      setResult({ status: "idle", installedVersion: null, latestVersion: null, source: null });
      return;
    }
    const hasLocation = !!(game.version || game.path || game.detectedExe || game.sizeRootPath || game.steamAppId);
    if (!hasLocation) {
      setResult({ status: "unknown", installedVersion: null, latestVersion: null, source: null });
      return;
    }

    const gameId = game.id;
    let cancelled = false;

    const explicitVersion = game.version?.trim() || null;
    const cached = loadCache()[gameId];
    const isCacheFresh = cached && Date.now() - cached.checkedAt < UPDATE_CACHE_TTL_MS;

    const target: UpdateCheckTarget = {
      id: gameId,
      name: game.name,
      version: game.version,
      steamAppId: game.steamAppId,
      path: game.path,
      detectedExe: game.detectedExe,
      platform: game.platform,
      installDir: game.sizeRootPath,
    };

    // Explicit-version fast path: a manual version on the record has the
    // `manual:<version>` fingerprint by construction, and a fresh cached
    // latest lets us re-derive the status instantly (0ms) without
    // re-scraping — both when the manual version just changed and when it
    // matches the cached entry. Stamping the manual fingerprint keeps
    // later mounts on this path.
    if (explicitVersion && cached && isCacheFresh) {
      const detected = manualDetection(explicitVersion);
      const updatedEntry: UpdateCacheEntry = {
        ...cached,
        installedVersion: explicitVersion,
        status: deriveUpdateStatus(explicitVersion, cached.latestVersion, detected.kind),
        source: detected.source,
        kind: detected.kind,
        confidence: undefined,
        fingerprint: detected.fingerprint ?? undefined,
        checkedAt: cached.installedVersion === explicitVersion ? cached.checkedAt : Date.now(),
      };
      const next = loadCache();
      next[gameId] = updatedEntry;
      saveCache(next);
      setResult(updatedEntry);
      return;
    }

    // Optimistic initial state: preserve any known version (explicit or cached) immediately.
    // Without an automatic check there is nothing in flight to wait for, so an
    // uncached row reports "unknown" (and keeps the manual refresh enabled)
    // instead of a permanent "checking" state.
    const optimisticInstalled = explicitVersion || cached?.installedVersion || null;
    const optimisticLatest = cached?.latestVersion || null;
    const optimisticStatus: GameUpdateStatus =
      optimisticInstalled && optimisticLatest
        ? deriveUpdateStatus(optimisticInstalled, optimisticLatest, cached?.kind)
        : auto || refreshKey > 0
          ? "checking"
          : "unknown";

    setResult({
      status: optimisticStatus,
      installedVersion: optimisticInstalled,
      latestVersion: optimisticLatest,
      source: explicitVersion ? "manual" : (cached?.source ?? null),
      kind: explicitVersion ? "marketing" : cached?.kind,
      confidence: cached?.confidence,
      checkedAt: cached?.checkedAt,
    });

    let cancelScheduled: (() => void) | undefined;

    const startSearchPhase = (detected: DetectedInstalledVersion): void => {
      let promise = inflightChecks.get(gameId);
      if (!promise) {
        promise = runUpdateCheck(target, detected);
        inflightChecks.set(gameId, promise);
      }
      promise
        .then(
          (entry) => {
            if (!cancelled) {
              maybePersistDetectedVersion(
                gameId,
                explicitVersion ?? undefined,
                {
                  version: entry.installedVersion,
                  source: entry.source ?? null,
                  kind: entry.kind ?? "marketing",
                  confidence: entry.confidence,
                  fingerprint: entry.fingerprint ?? null,
                },
                updateGameRef.current
              );
              setResult({
                status: entry.status,
                installedVersion: entry.installedVersion,
                latestVersion: entry.latestVersion,
                source: entry.source ?? null,
                kind: entry.kind,
                confidence: entry.confidence,
                checkedAt: entry.checkedAt,
              });
            }
          },
          () => {
            if (!cancelled) {
              setResult({ status: "unknown", installedVersion: null, latestVersion: null, source: null });
            }
          }
        )
        .finally(() => {
          inflightChecks.delete(gameId);
        });
    };

    // Apply a local detection: validate the fingerprint cache first, only
    // then (on mismatch/staleness/absence) schedule the source search.
    // `searchImmediately` is set when the detect itself was deferred to
    // idle (below) — the interaction window has already passed by then.
    const applyDetected = (
      detected: DetectedInstalledVersion,
      searchImmediately = false,
    ): void => {
      if (cancelled) return;
      maybePersistDetectedVersion(
        gameId,
        explicitVersion ?? undefined,
        detected,
        updateGameRef.current
      );

      const fingerprintMatches =
        refreshKey === 0 &&
        !!cached &&
        isCacheFresh &&
        ((cached.fingerprint != null &&
          detected.fingerprint != null &&
          cached.fingerprint === detected.fingerprint) ||
          // Legacy bridge: pre-fingerprint cache entries validate by version
          // equality (or a failed detect, which must not invalidate them).
          (cached.fingerprint == null &&
            (detected.version == null || detected.version === cached.installedVersion)));

      if (fingerprintMatches && cached) {
        // Reuse the cached latest/status — no source search. A failed
        // detect (no version) keeps the cached source/kind/confidence.
        const installedVersion = detected.version ?? cached.installedVersion;
        const kind = detected.version ? detected.kind : (cached.kind ?? detected.kind);
        const entry: UpdateCacheEntry = {
          ...cached,
          installedVersion,
          status: deriveUpdateStatus(installedVersion, cached.latestVersion, kind),
          source: detected.version ? detected.source : (cached.source ?? detected.source),
          kind,
          confidence: detected.version ? detected.confidence : (cached.confidence ?? detected.confidence),
          fingerprint: detected.fingerprint ?? cached.fingerprint,
        };
        const next = loadCache();
        next[gameId] = entry;
        saveCache(next);
        setResult({
          status: entry.status,
          installedVersion: entry.installedVersion,
          latestVersion: entry.latestVersion,
          source: entry.source ?? null,
          kind: entry.kind,
          confidence: entry.confidence,
          checkedAt: entry.checkedAt,
        });
        return;
      }

      // Surface the detected version immediately; the search phase (below)
      // completes latestVersion/status when it lands.
      setResult((prev) => ({
        status: prev.latestVersion
          ? deriveUpdateStatus(detected.version ?? prev.installedVersion, prev.latestVersion, detected.kind)
          : prev.status,
        installedVersion: detected.version ?? prev.installedVersion,
        latestVersion: prev.latestVersion,
        source: detected.version ? detected.source : (prev.source ?? null),
        kind: detected.version ? detected.kind : prev.kind,
        confidence: detected.version ? detected.confidence : prev.confidence,
        checkedAt: prev.checkedAt,
      }));

      // The search's main-process work (plugin-runtime init, catalogue-wide
      // source scoring) must not land on the game-page mount itself: on a
      // cold first open it blocked the main thread and the window went
      // unresponsive. Auto checks wait for the same interaction window as
      // detail/enrichment; an explicit "Check for updates" refresh
      // (refreshKey bump) runs immediately. The local detect itself is
      // likewise deferred on auto mounts (see scheduling below) — running
      // it on mount made every game-page open pay a full main-process
      // store/exe scan before the page settled.
      if (refreshKey > 0 || searchImmediately) {
        startSearchPhase(detected);
      } else if (auto) {
        cancelScheduled = deferAfterDelayToIdle(() => startSearchPhase(detected), 6_000, 4_000);
      }
    };

    if (explicitVersion) {
      applyDetected(manualDetection(explicitVersion));
    } else if (refreshKey > 0) {
      detectInstalledVersionOnce(target).then((detected) => {
        if (!cancelled) applyDetected(detected);
      });
    } else if (auto) {
      // Auto mounts: the optimistic cache above already paints instantly;
      // run the (deduped) local detect in the same deferred idle window
      // as the search phase, then search immediately after it lands.
      cancelScheduled = deferAfterDelayToIdle(() => {
        detectInstalledVersionOnce(target).then((detected) => {
          if (!cancelled) applyDetected(detected, true);
        });
      }, 6_000, 4_000);
    }

    return () => {
      cancelled = true;
      cancelScheduled?.();
    };
    // Keyed by identity fields only — a re-render with the same game
    // must not re-run the check (and cache hits already short-circuit).
    // `refreshKey` re-runs the effect deliberately, after clearing the cache.
  }, [game?.id, game?.installed, game?.name, game?.version, game?.steamAppId, game?.path, game?.detectedExe, game?.platform, game?.sizeRootPath, refreshKey, auto]);

  const refresh = useCallback(() => {
    if (!game?.id) return;
    const next = loadCache();
    delete next[game.id];
    saveCache(next);
    // Nudge every mounted instance for THIS game only (the listener set
    // includes this one) so the hero DownloadButton and the Info card
    // refresh together without disturbing other games' instances.
    refreshListeners.forEach((entry) => {
      if (entry.gameId === game.id) entry.listener();
    });
  }, [game?.id]);

  const { status, installedVersion, latestVersion, source, kind, confidence, checkedAt } =
    result;
  return useMemo(
    () => ({
      status,
      installedVersion,
      latestVersion,
      source,
      kind,
      confidence,
      checkedAt,
      refresh,
    }),
    [status, installedVersion, latestVersion, source, kind, confidence, checkedAt, refresh]
  );
}
