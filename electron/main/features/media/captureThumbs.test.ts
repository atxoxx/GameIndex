/**
 * Capture derivatives: bounded PNG cache, revision-aware invalidation, and the
 * honest `null` result that makes the renderer fall back to the original.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);

const holder = vi.hoisted(() => ({
  userData: "",
  createFromPath: null as null | ((file: string) => unknown),
  createThumbnail: null as null | ((file: string, size: { width: number; height: number }) => unknown),
  createFromPathCalls: 0,
  createThumbnailCalls: 0,
  resizes: [] as Array<{ width: number; height: number }>,
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => (name === "userData" ? holder.userData : holder.userData),
    on: vi.fn(),
  },
  nativeImage: {
    createFromPath: (file: string) => {
      holder.createFromPathCalls += 1;
      return holder.createFromPath
        ? holder.createFromPath(file)
        : {
            isEmpty: () => false,
            getSize: () => ({ width: 3840, height: 2160 }),
            resize: ({ width, height }: { width: number; height: number }) => {
              holder.resizes.push({ width, height });
              return { toPNG: () => PNG_BYTES };
            },
            toPNG: () => PNG_BYTES,
          };
    },
    createThumbnailFromPath: async (
      file: string,
      size: { width: number; height: number },
    ) => {
      holder.createThumbnailCalls += 1;
      if (!holder.createThumbnail) throw new Error("not available in test");
      return holder.createThumbnail(file, size);
    },
  },
}));

import { captureThumbRoot, captureThumbnailPath, removeCaptureThumbnails } from "./captureThumbs";
import { registerMediaRoot } from "./paths";
import { closeAllDatabases } from "../../state/db";

let tempDir = "";
let source = "";
let capturesDir = "";

function write(file: string, bytes: Buffer | string, mtimeSeconds?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  if (mtimeSeconds !== undefined) {
    const time = new Date(mtimeSeconds * 1000);
    fs.utimesSync(file, time, time);
  }
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-capture-thumbs-"));
  holder.userData = path.join(tempDir, "userData");
  holder.createFromPath = null;
  holder.createThumbnail = null;
  holder.createFromPathCalls = 0;
  holder.createThumbnailCalls = 0;
  holder.resizes.length = 0;
  capturesDir = path.join(tempDir, "captures");
  source = path.join(capturesDir, "shot.png");
  write(source, Buffer.from("fake-png"), 1_700_000_000);
  // Thumbnail generation is only allowed inside a scanned/configured root.
  registerMediaRoot(capturesDir);
});

afterEach(() => {
  closeAllDatabases();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("captureThumbnailPath", () => {
  it("generates a bounded PNG derivative in the cache root", async () => {
    const thumb = await captureThumbnailPath(source);

    expect(thumb).not.toBeNull();
    expect(path.dirname(thumb!)).toBe(captureThumbRoot());
    // cachePath(), not the user-data root.
    expect(captureThumbRoot()).toBe(
      path.join(holder.userData, "cache", "capture-thumbs"),
    );
    // Safe cache name: path hash + numeric revision + png.
    expect(path.basename(thumb!)).toMatch(/^[a-f0-9]{40}-\d+-\d+\.png$/);
    expect(fs.readFileSync(thumb!)).toEqual(PNG_BYTES);
    // 3840×2160 bounded by a 480 px long edge.
    expect(holder.resizes[0]).toEqual({ width: 480, height: 270 });
  });

  it("reuses the same derivative for an unchanged source", async () => {
    const first = await captureThumbnailPath(source);
    const second = await captureThumbnailPath(source);
    expect(second).toBe(first);
    expect(holder.resizes).toHaveLength(1);
  });

  it("prefers target-size decode without a full-resolution decode on win/mac", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    try {
      holder.createThumbnail = (_file, size) => ({
        isEmpty: () => false,
        getSize: () => ({ width: size.width, height: size.height }),
        toPNG: () => PNG_BYTES,
      });

      const thumb = await captureThumbnailPath(source);

      expect(thumb).not.toBeNull();
      expect(holder.createThumbnailCalls).toBe(1);
      expect(holder.createFromPathCalls).toBe(0);
      expect(holder.resizes).toHaveLength(0);
    } finally {
      platform.mockRestore();
    }
  });

  it("invalidates the derivative when the source size/mtime changes", async () => {
    const first = await captureThumbnailPath(source);
    write(source, Buffer.from("fake-png-new"), 1_700_000_900);
    const second = await captureThumbnailPath(source);

    expect(second).not.toBe(first);
    expect(fs.existsSync(first!)).toBe(true);
    // Old revision is reclaimable by the bounded prune, not removed eagerly.
    await removeCaptureThumbnails(source);
    expect(fs.existsSync(first!)).toBe(false);
    expect(fs.existsSync(second!)).toBe(false);
    expect(fs.readdirSync(captureThumbRoot())).toEqual([]);
  });

  it("returns null for videos, missing files and undecodable images", async () => {
    const video = path.join(tempDir, "captures", "clip.mp4");
    write(video, Buffer.from("video"));
    await expect(captureThumbnailPath(video)).resolves.toBeNull();

    await expect(
      captureThumbnailPath(path.join(tempDir, "captures", "missing.png")),
    ).resolves.toBeNull();

    holder.createFromPath = () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) });
    await expect(captureThumbnailPath(source)).resolves.toBeNull();
  });

  it("refuses files outside every known/configured capture root", async () => {
    const outsideDir = path.join(tempDir, "outside");
    const outside = path.join(outsideDir, "shot.png");
    write(outside, Buffer.from("fake-png"), 1_700_000_000);

    await expect(captureThumbnailPath(outside)).resolves.toBeNull();
    await expect(captureThumbnailPath("relative/shot.png")).resolves.toBeNull();
    expect(fs.existsSync(captureThumbRoot())).toBe(false);
  });
});
