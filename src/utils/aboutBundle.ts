import { invoke } from "@tauri-apps/api/core";
import type { AboutBundle } from "../types/game";

/**
 * Shared client cache for `get_about_bundle`.
 *
 * Two Overview components ask for the same bundle on mount — the About card
 * and the media spotlight (for trailers). Without sharing, the first game page
 * of a session fired the request twice: the backend fetched the same six
 * Steam languages twice (the pair races on an empty cache), and the renderer
 * received two full bundles over IPC and kept them in two component states.
 * That lands exactly on the first page open, which is already the busiest
 * moment of the session.
 *
 * The entry is short-lived: it only exists to coalesce mounts that happen
 * together, not to replace the backend's own 6-hour cache. Concurrent callers
 * share one in-flight promise; late mounts inside the TTL reuse the result.
 */
const RESULT_TTL_MS = 30_000;
/** Bundles can carry six languages of HTML; keep the fan-out bounded. */
const MAX_RESULTS = 6;

interface CachedBundle {
  at: number;
  bundle: AboutBundle;
}

const results = new Map<string, CachedBundle>();
const inflight = new Map<string, Promise<AboutBundle>>();

/** `0`/`null` mean "no Steam id"; normalise so both callers share a key. */
function normalizeAppId(steamAppId: number | null | undefined): number | undefined {
  return typeof steamAppId === "number" && steamAppId > 0 ? steamAppId : undefined;
}

function identityKey(steamAppId: number | undefined, gameName: string | null | undefined): string {
  return `${steamAppId ?? ""}|${(gameName ?? "").trim().toLowerCase()}`;
}

/**
 * Fetch one game's about bundle, coalescing concurrent callers.
 *
 * The backend treats a missing app id as an empty bundle, so dropping `0`
 * here changes nothing except letting the two callers agree on the identity.
 */
export function getAboutBundle(
  steamAppId?: number | null,
  gameName?: string | null,
): Promise<AboutBundle> {
  const appId = normalizeAppId(steamAppId);
  const key = identityKey(appId, gameName);

  const cached = results.get(key);
  if (cached && Date.now() - cached.at < RESULT_TTL_MS) {
    return Promise.resolve(cached.bundle);
  }

  const pending = inflight.get(key);
  if (pending) return pending;

  const promise = invoke<AboutBundle>("get_about_bundle", {
    steamAppId: appId,
    gameName: gameName ?? undefined,
  })
    .then((bundle) => {
      results.set(key, { at: Date.now(), bundle });
      if (results.size > MAX_RESULTS) {
        const oldest = results.keys().next().value;
        if (oldest !== undefined) results.delete(oldest);
      }
      return bundle;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

/** Test seam: forget every cached/in-flight bundle. */
export function resetAboutBundleCacheForTests(): void {
  results.clear();
  inflight.clear();
}
