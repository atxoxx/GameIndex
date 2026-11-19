import { describe, expect, it } from "vitest";
import {
  buildProgressPayload,
  bumpFileRevision,
  createFileRevisionState,
} from "./progressPayload";
import type { DownloadFile, DownloadRecord } from "./types";

function makeFiles(count: number): DownloadFile[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `file-${index}.bin`,
    size: 1024,
    downloaded: 0,
    progress: 0,
    selected: true,
  }));
}

function makeRecord(files: DownloadFile[]): DownloadRecord {
  return {
    id: "dl_1",
    kind: "torrent",
    name: "Sample",
    sourceUri: "magnet:?xt=urn:btih:abc",
    savePath: "C:/downloads",
    downloaded: 0,
    totalSize: files.length * 1024,
    progress: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    peers: 0,
    seeds: 0,
    status: { kind: "downloading" },
    gameId: null,
    sourceName: "Test",
    addedAt: 1,
    files,
  };
}

describe("download progress payload", () => {
  it("ships the file list once, then omits it on byte-only ticks", () => {
    const state = createFileRevisionState();
    const record = makeRecord(makeFiles(500));

    const first = buildProgressPayload([record], state)[0];
    expect(first.files).toHaveLength(500);
    expect(first.filesRevision).toBe(0);

    // A routine tick: bytes move, the file list shrinks/grows not at all.
    record.downloaded += 1_000_000;
    record.progress = 0.1;
    record.files[0].downloaded = 1024;
    record.files[0].progress = 1;

    const second = buildProgressPayload([record], state)[0];
    // The key is absent, not just empty: no per-file array crosses IPC.
    expect("files" in second).toBe(false);
    expect(second.files).toBeUndefined();
    // The summary still carries everything the progress bar needs.
    expect(second.downloaded).toBe(record.downloaded);
    expect(second.progress).toBe(0.1);
    expect(second.filesRevision).toBe(0);
    // Quantify it: the routine tick is a small fraction of the first payload.
    expect(JSON.stringify(second).length).toBeLessThan(
      JSON.stringify(first).length / 50,
    );
  });

  it("re-attaches the file list on the event that carries a new revision", () => {
    const state = createFileRevisionState();
    const record = makeRecord(makeFiles(3));

    buildProgressPayload([record], state);
    expect(buildProgressPayload([record], state)[0].files).toBeUndefined();

    // Selection toggle / file completion: the manager bumps the revision.
    record.files[1].selected = false;
    bumpFileRevision(state, record.id);

    const changed = buildProgressPayload([record], state)[0];
    expect(changed.files).toHaveLength(3);
    expect(changed.files?.[1].selected).toBe(false);
    expect(changed.filesRevision).toBe(1);

    // And the next routine tick goes back to summary-only.
    expect(buildProgressPayload([record], state)[0].files).toBeUndefined();
  });

  it("always includes files for a record seen for the first time", () => {
    const state = createFileRevisionState();
    const record = makeRecord(makeFiles(2));

    expect(buildProgressPayload([record], state)[0].files).toHaveLength(2);
    // Even at revision 0, a brand-new id gets its full row.
    const later = makeRecord(makeFiles(1));
    later.id = "dl_2";
    expect(buildProgressPayload([record, later], state)[1].files).toHaveLength(1);
  });
});
