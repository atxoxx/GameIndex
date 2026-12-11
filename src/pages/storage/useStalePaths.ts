import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Game } from "../../types/game";
import {
  addedMeasuredPaths,
  collectMeasuredPaths,
  measuredPathSignature,
  type MeasuredPath,
} from "./measuredPaths";

/** Per-game staleness: `true` = the `sizeRootPath` no longer exists on
 *  disk, `false` = it still exists, and absence from the map = the
 *  game has no measured size yet (or its path was just cleared). */
export type StaleMap = Map<string, boolean>;

interface UseStalePathsResult {
  /** `game.id` -> true when the path is stale, false when it still
   *  exists. Missing keys mean "no path to check" (not yet measured). */
  staleMap: StaleMap;
  /** Re-check a single game's path. Useful after an Auto-detect that
   *  overwrites `sizeRootPath`, or after a folder pick. */
  refresh: (gameId: string) => Promise<void>;
  /** Re-check every sized game's path. Bumps a hidden counter so the
   *  bulk effect re-runs even if the game list didn't change. */
  refreshAll: () => void;
  /** True while the batch existence probe is in flight. */
  checking: boolean;
}

function staleMapFrom(
  paths: readonly MeasuredPath[],
  results: ReadonlyMap<string, boolean>,
): StaleMap {
  const next: StaleMap = new Map();
  for (const { id, path } of paths) {
    const exists = results.get(path);
    if (exists !== undefined) next.set(id, !exists);
  }
  return next;
}

/** Phase-7 stale-path detection.
 *
 *  Strategy:
 *    1. Only the measured roots form the effect key. A name, artwork, or
 *       playtime patch leaves the signature unchanged and causes no IPC.
 *    2. On a path-set change, only newly added roots are probed. Removing an
 *       uninstalled/moved root prunes its cached result without another stat.
 *    3. Race-condition guards tag both bulk and single-path requests so an
 *       older response can never overwrite a newer path set.
 *    4. `refreshAll()` deliberately probes every current root again (e.g. a
 *       drive was reconnected). */
export function useStalePaths(games: Game[]): UseStalePathsResult {
  const [staleMap, setStaleMap] = useState<StaleMap>(() => new Map());
  const [checking, setChecking] = useState(false);
  const [bump, setBump] = useState(0);

  const pathList = useMemo(() => collectMeasuredPaths(games), [games]);
  const signature = useMemo(() => measuredPathSignature(pathList), [pathList]);
  const pathListRef = useRef(pathList);
  pathListRef.current = pathList;
  const signatureRef = useRef(signature);
  signatureRef.current = signature;

  // Path -> exists. Kept across renders so unchanged roots reuse their result.
  const pathResultsRef = useRef(new Map<string, boolean>());
  const knownPathsRef = useRef(new Set<string>());
  const forceAllRef = useRef(false);
  const pendingRef = useRef(0);
  const pathVersionRef = useRef(new Map<string, number>());

  const beginProbe = useCallback((paths: readonly string[]) => {
    const versions = pathVersionRef.current;
    const stamped: Array<[string, number]> = [];
    for (const path of paths) {
      const version = (versions.get(path) ?? 0) + 1;
      versions.set(path, version);
      stamped.push([path, version]);
    }
    pendingRef.current += 1;
    setChecking(true);
    return stamped;
  }, []);

  const finishProbe = useCallback(() => {
    pendingRef.current = Math.max(0, pendingRef.current - 1);
    if (pendingRef.current === 0) setChecking(false);
  }, []);

  const applyResults = useCallback(
    (entries: ReadonlyArray<readonly [string, number]>, results: readonly boolean[]) => {
      const versions = pathVersionRef.current;
      entries.forEach(([path, version], index) => {
        if (versions.get(path) !== version) return;
        const exists = results[index];
        if (typeof exists === "boolean") pathResultsRef.current.set(path, exists);
      });
      setStaleMap(staleMapFrom(pathListRef.current, pathResultsRef.current));
    },
    [],
  );

  useEffect(() => {
    const paths = pathListRef.current;
    const nextPaths = [...new Set(paths.map((entry) => entry.path))];
    const nextSet = new Set(nextPaths);
    const forceAll = forceAllRef.current;
    forceAllRef.current = false;

    // Drop cache entries for roots no longer present.
    for (const path of pathResultsRef.current.keys()) {
      if (!nextSet.has(path)) pathResultsRef.current.delete(path);
    }
    for (const path of knownPathsRef.current) {
      if (!nextSet.has(path)) knownPathsRef.current.delete(path);
    }

    const changed = forceAll
      ? nextPaths
      : addedMeasuredPaths(knownPathsRef.current, nextPaths);

    if (nextPaths.length === 0) {
      setStaleMap(new Map());
      return;
    }

    if (changed.length === 0) {
      // A game id may have changed while its root did not; remap from cache.
      setStaleMap(staleMapFrom(paths, pathResultsRef.current));
      return;
    }

    const requestSignature = signature;
    let cancelled = false;
    const entries = beginProbe(changed);
    invoke<boolean[]>("check_paths_exist", { paths: changed })
      .then((results) => {
        if (cancelled || signatureRef.current !== requestSignature) return;
        applyResults(entries, results ?? []);
        // Promote only after a response we actually applied. A probe cancelled
        // by a signature change must stay "unknown" so the next effect retries
        // it instead of silently dropping the root forever.
        for (const path of changed) knownPathsRef.current.add(path);
      })
      .catch((err) => {
        if (cancelled) return;
        // Keep the previous map on transient errors; the next signature change
        // or manual refresh retries the affected roots.
        console.error("check_paths_exist failed", err);
      })
      .finally(finishProbe);

    return () => {
      cancelled = true;
    };
  }, [applyResults, beginProbe, finishProbe, signature, bump]);

  const refresh = useCallback(
    async (gameId: string) => {
      const paths = pathListRef.current.filter((entry) => entry.id === gameId);
      if (paths.length === 0) {
        setStaleMap((prev) => {
          if (!prev.has(gameId)) return prev;
          const next = new Map(prev);
          next.delete(gameId);
          return next;
        });
        return;
      }

      const path = paths[0].path;
      const [[, version]] = beginProbe([path]);
      try {
        const results = await invoke<boolean[]>("check_paths_exist", { paths: [path] });
        if (pathVersionRef.current.get(path) !== version) return;
        const exists = results?.[0];
        if (typeof exists === "boolean") pathResultsRef.current.set(path, exists);
        setStaleMap(staleMapFrom(pathListRef.current, pathResultsRef.current));
      } catch (err) {
        console.error("check_paths_exist (single) failed", err);
      } finally {
        finishProbe();
      }
    },
    [beginProbe, finishProbe],
  );

  const refreshAll = useCallback(() => {
    forceAllRef.current = true;
    setBump((value) => value + 1);
  }, []);

  // Stable identity while the fields are unchanged (see useLeftoverScan).
  return useMemo(
    () => ({ staleMap, refresh, refreshAll, checking }),
    [staleMap, refresh, refreshAll, checking],
  );
}
