import { describe, expect, it } from "vitest";
import { decodeDownloadStatus, encodeDownloadStatus } from "./codecs";

describe("download history status codec", () => {
  it("round-trips the DownloadStatus object through JSON", () => {
    const encoded = encodeDownloadStatus({ kind: "completed" });
    expect(encoded).toBe('{"kind":"completed"}');
    expect(decodeDownloadStatus(encoded, 1_700_000_000)).toEqual({
      kind: "completed",
    });
  });

  it("reads bare legacy kind strings", () => {
    expect(decodeDownloadStatus("removed", null)).toEqual({ kind: "removed" });
  });

  it("infers completed rows whose blank status was lost by the old codec", () => {
    expect(decodeDownloadStatus("", 1_700_000_000)).toEqual({
      kind: "completed",
    });
  });

  it("infers removed rows that never completed", () => {
    expect(decodeDownloadStatus("", null)).toEqual({ kind: "removed" });
  });

  it("accepts an already-decoded object", () => {
    expect(decodeDownloadStatus({ kind: "error", message: "boom" }, null)).toEqual({
      kind: "error",
      message: "boom",
    });
  });
});
