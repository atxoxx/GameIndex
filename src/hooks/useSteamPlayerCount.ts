import { useCallback, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * useSteamPlayerCount
 * ───────────────────
 * Live Steam concurrent-player count for an appid, plus the per-appid
 * freshness timestamp the player-count modal uses for "Updated 12s ago".
 *
 * Shared store
 * ────────────
 * The same game routinely shows up in several rails/heroes/session rows at
 * once. Each of those used to mount its own 60s interval, its own `window`
 * focus listener and its own invoke — the Activity page alone could open
 * 60+ listeners for one screen. This hook keeps a module-level store keyed
 * by appid: one timer, one in-flight request and one cached reading per
 * appid, fanned out to every subscriber, plus a single global focus
 * listener. The last subscriber to leave drops the entry so the map stays
 * bounded by what is currently on screen.
 *
 * `count` is `null` when the appid is missing, Steam reported no players,
 * or the fetch failed. Steam counts of 0 are treated as "no data" because a
 * "0 playing" badge is noise.
 */

/** Keep in lockstep with `PLAYER_COUNT_CACHE_TTL` in `src-tauri/src/lib.rs`. */
const REFRESH_INTERVAL_MS = 60_000;

export interface SteamPlayerCountInfo {
  /** Live count, or `null` when there is nothing worth showing. */
  count: number | null;
  /** Unix-ms of the last successful fetch. `null` before the first one. */
  updatedAt: number | null;
}

const EMPTY_INFO: SteamPlayerCountInfo = { count: null, updatedAt: null };

interface PlayerCountEntry {
  /** Stable snapshot object so `useSyncExternalStore` never loops. */
  info: SteamPlayerCountInfo;
  listeners: Set<() => void>;
  inFlight: boolean;
  pending: Promise<void> | null;
}

const entries = new Map<number, PlayerCountEntry>();
/** One shared poll for every mounted badge instead of one timer per appid. */
let heartbeatTimer: number | null = null;
let focusBound = false;
/**
 * Number of live subscriptions across every appid. Drives teardown of the
 * shared focus listener (and heartbeat) so neither outlives its consumers.
 */
let subscriberCount = 0;

/** Entries fresher than this skip the focus refetch (backend cache TTL is 60s). */
const FOCUS_REFRESH_TTL_MS = 60_000;

/**
 * Poll only what is actually stale, and not at all while the window is hidden:
 * the backend keeps its own 60s cache, so the first visible tick catches up.
 */
function heartbeat() {
  if (typeof document !== "undefined" && document.hidden) return;
  const now = Date.now();
  for (const [appId, entry] of entries) {
    if (entry.info.updatedAt && now - entry.info.updatedAt < REFRESH_INTERVAL_MS) {
      continue;
    }
    void fetchCount(appId);
  }
}

function ensureHeartbeat() {
  if (heartbeatTimer !== null || typeof window === "undefined") return;
  heartbeatTimer = window.setInterval(heartbeat, REFRESH_INTERVAL_MS);
}

function stopHeartbeatIfIdle() {
  if (entries.size > 0 || heartbeatTimer === null) return;
  window.clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

function publish(entry: PlayerCountEntry, next: SteamPlayerCountInfo) {
  if (entry.info.count === next.count && entry.info.updatedAt === next.updatedAt) {
    return;
  }
  entry.info = next;
  entry.listeners.forEach((listener) => listener());
}

/** Named so the same reference can be removed when the last consumer leaves. */
function handleFocus() {
  // The 60 s poll interval keeps entries fresh; only refetch entries
  // that are actually stale, and rate-limit the whole pass so rapid
  // alt-tabbing can't fan out one IPC + fetch per cached appid.
  const now = Date.now();
  for (const [appId, entry] of entries) {
    if (entry.info.updatedAt && now - entry.info.updatedAt < FOCUS_REFRESH_TTL_MS) {
      continue;
    }
    void fetchCount(appId);
  }
}

/**
 * A window restored from minimize/tray never fired `focus` while hidden, so the
 * badge could show a count from before the pause. Run the same stale-only pass
 * when the document becomes visible — not a backlog replay: entries fresher than
 * the cache TTL are skipped.
 */
function handleVisibilityChange() {
  if (typeof document !== "undefined" && document.hidden) return;
  handleFocus();
}

function ensureFocusListener() {
  if (focusBound || typeof window === "undefined") return;
  focusBound = true;
  window.addEventListener("focus", handleFocus);
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

/** Detach the global focus listener once nobody needs player counts. */
function stopFocusListenerIfIdle() {
  if (!focusBound || typeof window === "undefined") return;
  window.removeEventListener("focus", handleFocus);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  focusBound = false;
}

async function fetchCount(appId: number, force = false): Promise<void> {
  if (!force && typeof document !== "undefined" && document.hidden) return;
  const entry = entries.get(appId);
  if (!entry) return;
  if (entry.inFlight) return entry.pending ?? Promise.resolve();

  entry.inFlight = true;
  entry.pending = (async () => {
    try {
      const result = await invoke<number | null>("get_steam_player_count", {
        appId,
      });
      // Guard against the entry being torn down while the request was in flight.
      if (entries.get(appId) !== entry) return;
      const next = result && result > 0 ? result : null;
      publish(entry, { count: next, updatedAt: Date.now() });
    } catch (err) {
      console.warn(`[useSteamPlayerCount] fetch failed for appid ${appId}:`, err);
      if (entries.get(appId) === entry) {
        publish(entry, EMPTY_INFO);
      }
    } finally {
      entry.inFlight = false;
      entry.pending = null;
    }
  })();

  return entry.pending;
}

function subscribe(appId: number, listener: () => void): () => void {
  let entry = entries.get(appId);
  if (!entry) {
    entry = { info: EMPTY_INFO, listeners: new Set(), inFlight: false, pending: null };
    entries.set(appId, entry);
  }
  entry.listeners.add(listener);
  subscriberCount += 1;
  ensureFocusListener();
  ensureHeartbeat();

  // The first subscriber for an appid owns the initial fetch.
  if (entry.listeners.size === 1) {
    void fetchCount(appId);
  }

  let closed = false;
  return () => {
    // React StrictMode may call the unsubscribe twice for one subscribe;
    // decrementing more than once would tear the shared listener down early.
    if (closed) return;
    closed = true;

    const current = entries.get(appId);
    if (current) {
      current.listeners.delete(listener);
      if (current.listeners.size === 0) {
        entries.delete(appId);
      }
    }

    subscriberCount = Math.max(0, subscriberCount - 1);
    if (subscriberCount === 0) {
      stopHeartbeatIfIdle();
      stopFocusListenerIfIdle();
    }
  };
}

/** Count + freshness for an appid, shared across every mounted badge. */
export function useSteamPlayerCountInfo(appId?: number): SteamPlayerCountInfo {
  const subscribeFn = useCallback(
    (listener: () => void) => (appId ? subscribe(appId, listener) : () => undefined),
    [appId]
  );
  const getSnapshot = useCallback(
    () => (appId ? entries.get(appId)?.info ?? EMPTY_INFO : EMPTY_INFO),
    [appId]
  );

  return useSyncExternalStore(subscribeFn, getSnapshot, getSnapshot);
}

/**
 * Force a fresh reading for an appid without waiting for the 60s tick.
 * Used by the modal's refresh action; resolves once the request settles.
 */
export async function refreshSteamPlayerCount(appId?: number): Promise<void> {
  if (!appId) return;
  await fetchCount(appId, true);
}

export default function useSteamPlayerCount(appId?: number): number | null {
  return useSteamPlayerCountInfo(appId).count;
}
