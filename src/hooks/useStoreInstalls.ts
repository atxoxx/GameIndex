import { useCallback, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { StoreInstall, StoreInstallFinished } from "../types/storeInstalls";

/**
 * Live store-side install progress.
 *
 * A module-level store rather than a provider: the state is global, tiny
 * (a handful of entries), and read from places far apart in the tree —
 * library cards, the game hero, the downloads page. Threading a provider
 * through the documented nesting order to carry it would buy nothing, and
 * `useSyncExternalStore` gives consumers exactly the granularity they need.
 */

let snapshot: StoreInstall[] = [];
let byGame = new Map<string, StoreInstall>();
const snapshotSubs = new Set<() => void>();
/** Per-game subscribers, so one transfer's progress cannot re-render every card. */
const gameSubs = new Map<string, Set<() => void>>();
const finishedSubs = new Set<(finished: StoreInstallFinished) => void>();
let wired = false;

function sameInstall(a: StoreInstall, b: StoreInstall): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a) as (keyof StoreInstall)[];
  const bKeys = Object.keys(b) as (keyof StoreInstall)[];
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => a[key] === b[key]);
}

function setSnapshot(next: StoreInstall[]) {
  const prevByGame = byGame;
  const merged = next.map((entry) => {
    const prev = prevByGame.get(entry.gameId);
    return prev && sameInstall(prev, entry) ? prev : entry;
  });
  const nextByGame = new Map(merged.map((entry) => [entry.gameId, entry]));

  const arrayChanged =
    merged.length !== snapshot.length ||
    merged.some((entry, index) => entry !== snapshot[index]);
  snapshot = arrayChanged ? merged : snapshot;
  byGame = nextByGame;

  if (arrayChanged) {
    for (const cb of snapshotSubs) cb();
  }
  for (const [gameId, subs] of gameSubs) {
    if (prevByGame.get(gameId) !== nextByGame.get(gameId)) {
      for (const cb of subs) cb();
    }
  }
}

function subscribeGame(gameId: string, cb: () => void): () => void {
  wire();
  let subs = gameSubs.get(gameId);
  if (!subs) {
    subs = new Set();
    gameSubs.set(gameId, subs);
  }
  subs.add(cb);
  return () => {
    subs.delete(cb);
    if (subs.size === 0) gameSubs.delete(gameId);
  };
}

/** `invoke`/`listen` throw outside a Tauri webview (plain `npm run dev`). */
function safeListen<T>(event: string, handler: (payload: T) => void) {
  try {
    void listen<T>(event, (e) => handler(e.payload)).catch(() => {});
  } catch {
    // Browser-only preview: progress simply never arrives.
  }
}

function safeInvoke<T>(command: string): Promise<T | null> {
  try {
    return invoke<T>(command).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

function wire() {
  if (wired) return;
  wired = true;

  safeListen<StoreInstall[]>("store-install-progress", (payload) => {
    setSnapshot(payload ?? []);
  });
  safeListen<StoreInstallFinished>("store-install-finished", (payload) => {
    if (!payload) return;
    for (const cb of finishedSubs) cb(payload);
  });

  // The event feed only carries changes; seed from the backend so a
  // remount (or a webview reload mid-download) paints immediately.
  void safeInvoke<StoreInstall[]>("store_installs_list").then((list) => {
    if (list) setSnapshot(list);
  });
}

function subscribe(cb: () => void) {
  wire();
  snapshotSubs.add(cb);
  return () => {
    snapshotSubs.delete(cb);
  };
}

function getSnapshot() {
  return snapshot;
}

/** Every store transfer currently in progress. */
export function useStoreInstalls(): StoreInstall[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The transfer belonging to one library game, if any. */
export function useStoreInstallFor(gameId: string | undefined): StoreInstall | null {
  const subscribe = useCallback(
    (cb: () => void) => (gameId ? subscribeGame(gameId, cb) : () => {}),
    [gameId],
  );
  const getSnapshotForGame = useCallback(
    () => (gameId ? byGame.get(gameId) ?? null : null),
    [gameId],
  );
  return useSyncExternalStore(subscribe, getSnapshotForGame, getSnapshotForGame);
}

/**
 * Finish feed for the one consumer that needs to act on completion
 * (library refresh + toast). Returns an unsubscribe function.
 */
export function subscribeStoreInstallFinished(
  cb: (finished: StoreInstallFinished) => void
): () => void {
  wire();
  finishedSubs.add(cb);
  return () => {
    finishedSubs.delete(cb);
  };
}

/**
 * Ask the backend to scan now instead of waiting out its idle cadence.
 * Called right after an install hand-off so the button turns into a
 * progress bar immediately.
 */
export function nudgeStoreInstallScan(): void {
  void safeInvoke("store_installs_scan_now");
}
