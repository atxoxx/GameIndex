import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOW_FREE_BYTES,
  MIN_FREE_BYTES,
  describeFreeSpace,
  freeBytesAt,
  hasRoomForRecording,
  isLowOnDisk,
} from "./diskGuard";

describe("disk guard", () => {
  it("treats a readable volume by its free space", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-disk-"));
    try {
      const free = freeBytesAt(dir);
      expect(free === null || free > 0).toBe(true);
      const room = hasRoomForRecording(dir);
      // The two reads can straddle a write by another process, so compare the
      // derived verdict with the same read instead of the earlier snapshot.
      expect(room.free === null || room.free > 0).toBe(true);
      expect(room.ok).toBe(room.free === null || room.free >= MIN_FREE_BYTES);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not block when the volume cannot be read", () => {
    expect(freeBytesAt(path.join(os.tmpdir(), "gi-does-not-exist", "nope"))).toBeNull();
    expect(hasRoomForRecording(path.join(os.tmpdir(), "gi-does-not-exist", "nope"))).toEqual({
      ok: true,
      free: null,
    });
    expect(isLowOnDisk(null)).toBe(false);
  });

  it("flags low space thresholds", () => {
    expect(isLowOnDisk(LOW_FREE_BYTES - 1)).toBe(true);
    expect(isLowOnDisk(LOW_FREE_BYTES)).toBe(false);
    expect(isLowOnDisk(4 * 1024 * 1024 * 1024)).toBe(false);
  });

  it("formats free space for error copy", () => {
    expect(describeFreeSpace(null)).toBe("unknown");
    expect(describeFreeSpace(512 * 1024 * 1024)).toBe("512 MB");
    expect(describeFreeSpace(2.5 * 1024 * 1024 * 1024)).toBe("2.5 GB");
  });
});
