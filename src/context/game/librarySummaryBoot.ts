/**
 * Boot-time primed library read.
 *
 * `load_games_summary` is what the splash reveal waits on, but it used to be
 * issued from `usePersistence`'s mount effect — i.e. *after* React had already
 * flushed every other provider's mount effect. Each of those effects queues an
 * IPC (sessions, news snapshot, saves summary, download settings, shelves, …),
 * and because the main process handles them on one thread with synchronous
 * SQLite reads, the library read was queued behind all of them.
 *
 * `main.tsx` primes this promise before importing the App chunk, so the
 * request is already in flight while the renderer parses the bundle and mounts
 * the provider tree. `usePersistence` reads the primed promise instead of
 * issuing its own; a window that never primes it — the overlay, the detail
 * popout, a test harness — falls back to the normal invoke, so behaviour is
 * identical where the prime does not happen.
 *
 * The promise is peeked, not consumed: React StrictMode mounts effects twice
 * in development, and both runs must await the same read rather than fire a
 * second one (which would also make the *first* (cancelled) run the one that
 * resolves first).
 */
import { invoke } from "@tauri-apps/api/core";
import type { Game } from "../../types/game";

let primed: Promise<Game[]> | null = null;

/** Start the library summary read. Safe to call more than once. */
export function primeLibrarySummaryLoad(): void {
  if (primed) return;
  const promise = invoke<Game[]>("load_games_summary");
  // The provider consumes this exact promise and owns the visible error path.
  // This catch only stops a boot-time rejection from surfacing as an unhandled
  // rejection before React has mounted its handler.
  promise.catch(() => {});
  primed = promise;
}

/** The primed read, if this window primed one. */
export function getPrimedLibrarySummary(): Promise<Game[]> | null {
  return primed;
}
