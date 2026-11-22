/**
 * `saves-progress` emission and cancellation for the backup engine.
 *
 * The renderer keeps one shared progress bar (`SavesContext`) and treats
 * `percent >= 100` as "finished, refresh the summary". Emitting per file would
 * flood the event bridge on a folder with tens of thousands of saves, so all
 * callers go through `SaveProgressReporter`, which throttles to ~10/s and
 * always flushes the final message.
 */
import { emit } from "../../ipc";
import type { SaveProgressPayload } from "./types";

const MIN_INTERVAL_MS = 100;

/**
 * Cadence is shared per phase, not per reporter instance.
 *
 * `saves_backup_all` creates one reporter per game, so an instance-local
 * timestamp reset on every game and still emitted a frame per row. The renderer
 * coalesces to one commit per frame, but each frame is an IPC serialisation and
 * a fan-out to every window; a 500-game run should not send 500 of them.
 */
const lastEmitAt = new Map<SaveProgressPayload["phase"], number>();

export class SaveProgressReporter {
  constructor(
    private readonly phase: SaveProgressPayload["phase"],
    private readonly gameId = "",
    private readonly gameName = "",
  ) {}

  /** Emit at most once per 100 ms unless `force` (phase changes, completion). */
  emit(current: number, total: number, message: string, force = false): void {
    const now = Date.now();
    const last = lastEmitAt.get(this.phase) ?? 0;
    if (!force && now - last < MIN_INTERVAL_MS) return;
    lastEmitAt.set(this.phase, now);
    const percent =
      total <= 0 ? 0 : Math.min(100, Math.max(0, Math.round((current / total) * 100)));
    const payload: SaveProgressPayload = {
      phase: this.phase,
      gameId: this.gameId,
      gameName: this.gameName,
      current,
      total,
      percent,
      message,
    };
    emit("saves-progress", payload);
  }

  /** Final 100% frame so the renderer clears its progress bar. */
  finish(message: string): void {
    this.emit(1, 1, message, true);
  }
}

/** One cancel token shared by the long-running save operations. */
let activeController: AbortController | null = null;

/** Start a new cancellable operation, superseding any previous one. */
export function beginOperation(): AbortController {
  if (activeController) activeController.abort();
  activeController = new AbortController();
  return activeController;
}

/** Mark the current operation cancelled. Returns false when idle. */
export function cancelActiveOperation(): boolean {
  if (!activeController || activeController.signal.aborted) return false;
  activeController.abort();
  return true;
}

/** Clear the token once the operation settles (only if still the active one). */
export function endOperation(controller: AbortController): void {
  if (activeController === controller) activeController = null;
}

/** Error thrown when the user cancels; callers surface it verbatim. */
export function cancelledError(): Error {
  return new Error("Operation cancelled");
}

export function isCancelled(controller: AbortController): boolean {
  return controller.signal.aborted;
}
