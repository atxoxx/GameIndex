/**
 * Per-store library-sync job registry: cancellation plus progress fan-out.
 *
 * A sync is a long, user-triggered job (owned-games page fetch, metadata
 * fan-out, disk enrichment), so the Settings UI needs two things the plain
 * command promise cannot give it:
 *
 *   • `store-sync-progress` events while it runs, and
 *   • a way to ask the job to stop.
 *
 * One job per store is enough: two syncs of the same store would fight over the
 * same persisted status and reconcile the same rows. `beginSyncJob` therefore
 * refuses a second one while the first is alive.
 *
 * The registry lives in module scope (like the watcher's snapshot) because both
 * the command table and the sync helpers need it without threading a context
 * object through every call. Sync helpers take the returned `SyncJob` and call
 * `throwIfCancelled` between expensive items; the command wrapper always calls
 * `finishSyncJob` in a `finally`, so a throw can never strand a store as
 * "already running".
 */
import { emit } from "../../ipc";
import type {
  StoreSyncPhase,
  StoreSyncProgress,
  StoreSyncStore,
} from "../../../../src/types/storeSync";

const STORE_LABELS: Record<StoreSyncStore, string> = {
  steam: "Steam",
  epic: "Epic",
  gog: "GOG",
};

/** Thrown by `throwIfCancelled` when the user asked the sync to stop. */
export class SyncCancelledError extends Error {
  readonly store: StoreSyncStore;

  constructor(store: StoreSyncStore) {
    super(`${STORE_LABELS[store] ?? store} library sync was cancelled.`);
    this.name = "SyncCancelledError";
    this.store = store;
  }
}

export interface SyncJob {
  readonly store: StoreSyncStore;
  /** Set by `cancelSyncJob`; helpers poll it between items. */
  cancelled: boolean;
}

const jobs = new Map<StoreSyncStore, SyncJob>();

/**
 * Register a running sync. Throws when one is already running for this store
 * so the caller can surface a readable "already running" error instead of
 * corrupting the progress stream and the persisted last-sync status.
 */
export function beginSyncJob(store: StoreSyncStore): SyncJob {
  if (jobs.has(store)) {
    throw new Error(
      `${STORE_LABELS[store] ?? store} library sync is already running — wait for it to finish or cancel it first.`,
    );
  }
  const job: SyncJob = { store, cancelled: false };
  jobs.set(store, job);
  return job;
}

/** Signal the running job to stop. `false` when nothing was running. */
export function cancelSyncJob(store: StoreSyncStore): boolean {
  const job = jobs.get(store);
  if (!job) return false;
  job.cancelled = true;
  return true;
}

/** Always call from a `finally`; a stale job never removes a newer one. */
export function finishSyncJob(store: StoreSyncStore, job: SyncJob): void {
  if (jobs.get(store) === job) jobs.delete(store);
}

/** The job currently registered for this store, if any. */
export function activeSyncJob(store: StoreSyncStore): SyncJob | null {
  return jobs.get(store) ?? null;
}

export function isSyncJobRunning(store: StoreSyncStore): boolean {
  return jobs.has(store);
}

/** Cheap between-items cancellation check (no allocation unless cancelled). */
export function throwIfCancelled(job: SyncJob | null | undefined): void {
  if (job?.cancelled) throw new SyncCancelledError(job.store);
}

/**
 * Emit one `store-sync-progress` event. Ignored when no job is running (the
 * helper was called outside a command, e.g. from a test) or the job was already
 * cancelled — late ticks after a cancel would only fight the UI's stopping
 * state.
 */
export function reportSyncProgress(
  store: StoreSyncStore,
  phase: StoreSyncPhase,
  completed = 0,
  total = 0,
  current?: string,
): void {
  const job = jobs.get(store);
  if (!job || job.cancelled) return;

  const payload: StoreSyncProgress = {
    store,
    phase,
    completed: Number.isFinite(completed) ? Math.max(0, Math.trunc(completed)) : 0,
    total: Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0,
  };
  if (current) payload.current = current;

  emit("store-sync-progress", payload);
}
