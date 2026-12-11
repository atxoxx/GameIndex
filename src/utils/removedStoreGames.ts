/**
 * Tombstones for store games that vanished from a store sync.
 *
 * When a store stops reporting a title it used to report, the sync apply
 * pass snapshots the library row here instead of losing its user fields
 * (notes, rating, status, …) to a hard delete. The snapshot lives under
 * `gamelib-removed-<store>-games` as an array of
 * `{ snapshot, missingCount }` entries keyed by the snapshot row's id:
 *
 *   • a complete sync that still misses the title bumps `missingCount`;
 *     the first miss only snapshots (the row stays put), and only a
 *     second consecutive complete-sync miss (`missingCount >= 2`)
 *     hard-deletes the row. Snapshots survive the delete so a later
 *     reappearance can restore the row with its original id and user
 *     fields intact.
 *   • when the title reappears in a sync, the caller clears the entry
 *     (and, for a row that was hard-deleted in the meantime, restores
 *     the snapshot merged with the fresh store fields).
 *
 * Renderer-local storage is enough: both the sync apply passes and the
 * snapshots they consult run here.
 */
import type { Game } from "../types/game";
import { readJson, writeJson } from "./persistedJson";

/** One tombstoned row: the game as it was when it went missing, plus how
 *  many consecutive complete syncs have missed it since. */
export interface RemovedStoreGameSnapshot {
  snapshot: Game;
  missingCount: number;
  /** Epoch-ms when the snapshot was first taken (Steam wrapper compat). */
  removedAt?: number;
}

/** Storage key for one store's tombstones: `gamelib-removed-<store>-games`. */
export function removedStoreGamesKey(store: string): string {
  return `gamelib-removed-${store}-games`;
}

function isSnapshotEntry(value: unknown): value is RemovedStoreGameSnapshot {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<RemovedStoreGameSnapshot>;
  return (
    Boolean(entry.snapshot) &&
    typeof entry.snapshot === "object" &&
    typeof (entry.snapshot as Game).id === "string" &&
    Boolean((entry.snapshot as Game).id)
  );
}

function loadRemoved(store: string): RemovedStoreGameSnapshot[] {
  const raw = readJson<unknown>(removedStoreGamesKey(store), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(isSnapshotEntry).map((entry) => ({
    snapshot: entry.snapshot,
    missingCount:
      typeof entry.missingCount === "number" && Number.isFinite(entry.missingCount) && entry.missingCount > 0
        ? Math.floor(entry.missingCount)
        : 0,
    ...(typeof entry.removedAt === "number" && Number.isFinite(entry.removedAt)
      ? { removedAt: entry.removedAt }
      : {}),
  }));
}

function saveRemoved(store: string, entries: RemovedStoreGameSnapshot[]): void {
  writeJson(removedStoreGamesKey(store), entries);
}

/**
 * Snapshot games about to be treated as missing for `store`. A game that
 * already has a tombstone keeps its `missingCount` and original snapshot
 * time — re-snapshotting on the next miss must not reset the grace count.
 */
export function snapshotRemovedGames(store: string, games: Game[]): void {
  if (!store || !games?.length) return;
  try {
    const entries = loadRemoved(store);
    const byId = new Map(entries.map((entry) => [entry.snapshot.id, entry]));
    let changed = false;
    for (const game of games) {
      if (!game || typeof game.id !== "string" || !game.id) continue;
      if (byId.has(game.id)) continue;
      const entry: RemovedStoreGameSnapshot = {
        snapshot: { ...game },
        missingCount: 0,
        removedAt: Date.now(),
      };
      entries.push(entry);
      byId.set(game.id, entry);
      changed = true;
    }
    if (changed) saveRemoved(store, entries);
  } catch {
    /* best effort — a missed snapshot only loses the grace/restore nicety */
  }
}

/** The tombstone for one library row id, or `null` when none is stored. */
export function getRemovedSnapshot(store: string, gameId: string): RemovedStoreGameSnapshot | null {
  if (!store || !gameId) return null;
  return loadRemoved(store).find((entry) => entry.snapshot.id === gameId) ?? null;
}

/**
 * Record one more complete sync missing `gameId` and return its new
 * `missingCount` (1 = first miss, kept; 2 = hard-delete). Call
 * `snapshotRemovedGames` first so there is a row to count against; with
 * no snapshot stored this returns 1 without persisting anything.
 */
export function bumpMissing(store: string, gameId: string): number {
  if (!store || !gameId) return 1;
  try {
    const entries = loadRemoved(store);
    const entry = entries.find((candidate) => candidate.snapshot.id === gameId);
    if (!entry) return 1;
    entry.missingCount += 1;
    saveRemoved(store, entries);
    return entry.missingCount;
  } catch {
    return 1;
  }
}

/** Drop the tombstone for one library row id (title seen again). */
export function clearRemoved(store: string, id: string): void {
  if (!store || !id) return;
  try {
    const entries = loadRemoved(store);
    const next = entries.filter((entry) => entry.snapshot.id !== id);
    if (next.length !== entries.length) saveRemoved(store, next);
  } catch {
    /* best effort — a stale tombstone only delays a future restore */
  }
}

/** Every tombstone stored for `store`, oldest-snapshotted first. */
export function listRemoved(store: string): RemovedStoreGameSnapshot[] {
  if (!store) return [];
  return loadRemoved(store);
}
