import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Hover-grained animated SteamGridDB grid lookup.
 *
 * The store grid used to ask for all six SGDB asset kinds for every mounted
 * card, behind a 300 ms global throttle, so the batch could take tens of
 * seconds and later cards never animated on first hover. This hook asks for
 * exactly one animated grid for the card the pointer is on (plus one name
 * search when the Steam app id has none), and caches the answer per session.
 */

interface CachedAnimatedGrid {
  url: string | null;
  at: number;
}

/** Re-read a resolved value after this long; the backend keeps the long TTL. */
const CACHE_TTL_MS = 10 * 60_000;
/** Do not hammer SGDB after a transport failure. */
const RETRY_AFTER_MS = 30_000;

const cache = new Map<string, CachedAnimatedGrid>();
const inflight = new Map<string, Promise<string | null>>();
const failedAt = new Map<string, number>();

export function animatedGridKey(
  appId: number | null | undefined,
  gameName: string | null | undefined,
): string | null {
  if (appId != null && appId > 0) return `steam:${appId}`;
  const name = gameName?.trim();
  return name ? `name:${name.toLowerCase()}` : null;
}

export function useAnimatedGridArt(
  appId: number | null | undefined,
  gameName: string | null | undefined,
  enabled: boolean,
): string | null {
  const key = animatedGridKey(appId, gameName);
  const [state, setState] = useState<{ key: string; url: string | null } | null>(
    null,
  );
  const shown =
    key !== null && state?.key === key
      ? state.url
      : key !== null
        ? cache.get(key)?.url ?? null
        : null;

  useEffect(() => {
    if (!key) return;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      setState({ key, url: hit.url });
      return;
    }
    if (!enabled) return;
    const failed = failedAt.get(key);
    if (failed && Date.now() - failed < RETRY_AFTER_MS) return;

    let active = true;
    let task = inflight.get(key);
    if (!task) {
      task = invoke<string | null>("sgdb_get_animated_grid", {
        steamAppId: appId != null && appId > 0 ? appId : null,
        gameName: gameName ?? null,
      })
        .then((res) => {
          const url = typeof res === "string" && res.trim() ? res : null;
          cache.set(key, { url, at: Date.now() });
          failedAt.delete(key);
          return url;
        })
        .catch(() => {
          failedAt.set(key, Date.now());
          return null;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, task);
    }
    void task.then((url) => {
      if (active) setState({ key, url });
    });
    return () => {
      active = false;
    };
  }, [key, enabled, appId, gameName]);

  return shown;
}

/** Test-only reset of the module-level session cache. */
export function __resetAnimatedGridArtForTests(): void {
  cache.clear();
  inflight.clear();
  failedAt.clear();
}
