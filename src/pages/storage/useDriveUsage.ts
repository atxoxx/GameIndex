import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Game } from "../../types/game";
import { publishMounts, type MountUsage } from "./mounts";
import {
  addedMeasuredPaths,
  collectMeasuredPaths,
  distinctMeasuredPaths,
  measuredPathSignature,
} from "./measuredPaths";

/** A single drive's capacity + availability, keyed by the same drive
 *  label the breakdown card uses (`C:`, `/run/media/u/disk`, …). */
export interface DriveUsage {
  total: number;
  free: number;
  available: number;
}

function usageFrom(pathMounts: ReadonlyMap<string, MountUsage>): Map<string, DriveUsage> {
  const usage = new Map<string, DriveUsage>();
  for (const row of pathMounts.values()) {
    const label = row.mountPoint || row.path;
    if (usage.has(label)) continue;
    usage.set(label, {
      total: row.total,
      free: row.free,
      available: row.available,
    });
  }
  return usage;
}

/** Per-drive capacity for the "By drive" breakdown card.
 *
 *  The probe is keyed by the measured-root signature rather than the games
 *  array. Installing/uninstalling or remeasuring a game resolves only roots
 *  that are new to the probe; a metadata/playtime patch causes no IPC.
 */
export function useDriveUsage(games: Game[]): Map<string, DriveUsage> {
  const [usage, setUsage] = useState<Map<string, DriveUsage>>(() => new Map());

  const pathList = useMemo(() => collectMeasuredPaths(games), [games]);
  const signature = useMemo(() => measuredPathSignature(pathList), [pathList]);
  const roots = useMemo(() => distinctMeasuredPaths(pathList), [pathList]);
  const rootsRef = useRef(roots);
  rootsRef.current = roots;

  const pathMountsRef = useRef(new Map<string, MountUsage>());
  const knownRootsRef = useRef(new Set<string>());

  useEffect(() => {
    const nextRoots = rootsRef.current;
    const nextSet = new Set(nextRoots);

    for (const path of pathMountsRef.current.keys()) {
      if (!nextSet.has(path)) pathMountsRef.current.delete(path);
    }
    for (const path of knownRootsRef.current) {
      if (!nextSet.has(path)) knownRootsRef.current.delete(path);
    }

    const changed = addedMeasuredPaths(knownRootsRef.current, nextRoots);

    if (nextRoots.length === 0) {
      publishMounts([]);
      setUsage(new Map());
      return;
    }

    if (changed.length === 0) {
      // Reuse the mount rows already resolved for surviving roots.
      publishMounts([...pathMountsRef.current.values()]);
      setUsage(usageFrom(pathMountsRef.current));
      return;
    }

    let cancelled = false;
    invoke<MountUsage[]>("resolve_mounts", { paths: changed })
      .then((rows) => {
        if (cancelled) return;
        rows?.forEach((row, index) => {
          const requested = changed[index];
          if (!requested || !row) return;
          // Key by the requested root: the backend may normalize separators or
          // a trailing slash, and the signature compares the requested form.
          pathMountsRef.current.set(requested, { ...row, path: requested });
        });
        for (const path of changed) knownRootsRef.current.add(path);
        publishMounts([...pathMountsRef.current.values()]);
        setUsage(usageFrom(pathMountsRef.current));
      })
      .catch(() => {
        // Keep capacity rows already resolved for surviving roots. Leave the
        // failed roots unknown so a signature change retries them.
        if (!cancelled) setUsage(usageFrom(pathMountsRef.current));
      });

    return () => {
      cancelled = true;
    };
  }, [signature]);

  return usage;
}
