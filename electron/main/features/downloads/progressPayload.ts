/**
 * `download-progress` payload builder.
 *
 * The Downloads UI only needs a *summary* of every live download on the
 * routine byte tick: id, status, counters, speeds, peers and friends. The
 * per-file list is by far the biggest part of a record (a 10k-file torrent
 * serialises to hundreds of KB) and changes structurally only when:
 *
 *   - the file set changes (metadata resolved, files added/removed),
 *   - a file's `selected` flag is toggled, or
 *   - a file finishes (`downloaded >= size`).
 *
 * We therefore keep a monotonic revision per record and only attach `files`
 * to the wire row when that revision has not been sent yet. Routine byte
 * ticks ship the summary plus compact `[index, downloaded, progress]` patches
 * for files whose counters moved; the renderer applies those patches to the
 * list it already cached for the same id.
 *
 * This module is deliberately free of Electron imports so the payload shape
 * can be unit-tested directly.
 */
import type { DownloadFile, DownloadRecord } from "./types";

/** Compact update for one file on a summary-only progress tick. */
export type DownloadFileProgressPatch = [
  index: number,
  downloaded: number,
  progress: number,
];

/** Progress row as it crosses IPC: full files are optional on routine ticks. */
export type DownloadProgressWireRow = Omit<DownloadRecord, "files"> & {
  files?: DownloadFile[];
  /** Changed `[fileIndex, downloadedBytes, progressFraction]` tuples. */
  fileProgress?: DownloadFileProgressPatch[];
  /** Monotonic revision of the record's structural file list. */
  filesRevision?: number;
  /** Monotonic revision for any visible file-data update, including patches. */
  fileProgressRevision?: number;
};

export interface FileRevisionState {
  /** Latest structural revision per record id; bumped on file-list changes. */
  current: Map<string, number>;
  /** Revision whose `files` were last handed to the renderer per record id. */
  sent: Map<string, number>;
  /** Last file counters handed to the renderer, used to build compact patches. */
  progress: Map<string, Array<{ downloaded: number; progress: number }>>;
  /** Monotonic revision for structural or counter updates. */
  progressRevision: Map<string, number>;
}

export function createFileRevisionState(): FileRevisionState {
  return {
    current: new Map(),
    sent: new Map(),
    progress: new Map(),
    progressRevision: new Map(),
  };
}

/** Current file-list revision for a record (0 before the first bump). */
export function fileRevision(state: FileRevisionState, id: string): number {
  return state.current.get(id) ?? 0;
}

/** Mark a record's file list as structurally changed. */
export function bumpFileRevision(state: FileRevisionState, id: string): void {
  state.current.set(id, fileRevision(state, id) + 1);
}

/** Drop all revision bookkeeping for a record that left the queue. */
export function forgetFileRevision(state: FileRevisionState, id: string): void {
  state.current.delete(id);
  state.sent.delete(id);
  state.progress.delete(id);
  state.progressRevision.delete(id);
}

/**
 * Build the progress payload for a queue snapshot.
 *
 * Records whose structural file revision was already sent become summary rows
 * with compact counter patches (no full `files` array). A record seen for the
 * first time always carries its files so the renderer can start complete.
 *
 * The returned `files` is the record's live array, not a copy: Electron
 * serialises the payload when it sends it, and the manager never mutates the
 * list between this call and `emit()`.
 */
export function buildProgressPayload(
  records: DownloadRecord[],
  state: FileRevisionState,
): DownloadProgressWireRow[] {
  return records.map((record) => {
    const revision = fileRevision(state, record.id);
    const includeFiles = state.sent.get(record.id) !== revision;
    if (includeFiles) state.sent.set(record.id, revision);

    const previous = state.progress.get(record.id) ?? [];
    const patches: DownloadFileProgressPatch[] = [];
    for (let index = 0; index < record.files.length; index += 1) {
      const file = record.files[index];
      const last = previous[index];
      if (!last || last.downloaded !== file.downloaded || last.progress !== file.progress) {
        patches.push([index, file.downloaded, file.progress]);
      }
    }

    const progressChanged = patches.length > 0;
    if (includeFiles || progressChanged) {
      // Update the cached counters in place instead of allocating a fresh
      // {downloaded,progress} object per file on every tick (a 10k-file
      // torrent otherwise allocates 10k objects 4x/s). The map above already
      // proved which entries moved; untouched entries keep their object.
      const cached = state.progress.get(record.id);
      const next =
        cached && cached.length === record.files.length
          ? cached
          : record.files.map((file) => ({
              downloaded: file.downloaded,
              progress: file.progress,
            }));
      if (next === cached) {
        for (const [index, downloaded, progress] of patches) {
          const entry = next[index];
          if (entry) {
            entry.downloaded = downloaded;
            entry.progress = progress;
          }
        }
      }
      state.progress.set(record.id, next);
      state.progressRevision.set(
        record.id,
        (state.progressRevision.get(record.id) ?? 0) + 1,
      );
    }

    const { files, ...summary } = record;
    const base: DownloadProgressWireRow = {
      ...summary,
      filesRevision: revision,
      fileProgressRevision: state.progressRevision.get(record.id) ?? 0,
    };
    if (includeFiles) return { ...base, files };
    if (progressChanged) return { ...base, fileProgress: patches };
    return base;
  });
}
