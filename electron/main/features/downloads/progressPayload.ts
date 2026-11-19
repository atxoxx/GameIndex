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
 * to the wire row when that revision has not been sent yet. A routine byte
 * tick ships the summary alone; the renderer merges it with the file list it
 * already cached for the same id.
 *
 * This module is deliberately free of Electron imports so the payload shape
 * can be unit-tested directly.
 */
import type { DownloadFile, DownloadRecord } from "./types";

/** Progress row as it crosses IPC: `files` is optional and omitted on routine ticks. */
export type DownloadProgressWireRow = Omit<DownloadRecord, "files"> & {
  files?: DownloadFile[];
  /** Monotonic revision of the record's file list (see module docs). */
  filesRevision?: number;
};

export interface FileRevisionState {
  /** Latest revision per record id; bumped on structural file-list changes. */
  current: Map<string, number>;
  /** Revision whose `files` were last handed to the renderer per record id. */
  sent: Map<string, number>;
}

export function createFileRevisionState(): FileRevisionState {
  return { current: new Map(), sent: new Map() };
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
}

/**
 * Build the progress payload for a queue snapshot.
 *
 * Records whose file revision was already sent become summary-only rows
 * (no `files` key at all) — no per-file allocation, no structured-clone of
 * the array. A record seen for the first time always carries its files so
 * the renderer can start from a complete row.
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
    const { files, ...summary } = record;
    return includeFiles
      ? { ...summary, files, filesRevision: revision }
      : { ...summary, filesRevision: revision };
  });
}
