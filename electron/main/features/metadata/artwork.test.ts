/**
 * Artwork store: derivative format, source-size/mtime invalidation, and the
 * list/delete/backfill paths that must agree on generated file names.
 *
 * Electron is replaced with a tiny fake: `app.getPath` points at a fresh temp
 * tree and `nativeImage` reports a fixed 1200×1800 image whose PNG encode is a
 * real PNG signature. That is enough to prove the derivative bytes are honest
 * without needing a native image codec in CI.
 */
import fs from "node:fs";
import type { Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const holder = vi.hoisted(() => ({
  userData: "",
  appData: "",
  resizes: [] as Array<{ width: number; height: number }>,
  createFromPath: null as null | ((file: string) => unknown),
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => (name === "appData" ? holder.appData : holder.userData),
  },
  nativeImage: {
    createFromPath: (file: string) =>
      holder.createFromPath
        ? holder.createFromPath(file)
        : {
            isEmpty: () => false,
            getSize: () => ({ width: 1200, height: 1800 }),
            resize: ({ width, height }: { width: number; height: number }) => {
              holder.resizes.push({ width, height });
              return { toPNG: () => PNG_BYTES };
            },
            toPNG: () => PNG_BYTES,
          },
  },
}));

const library = vi.hoisted(() => ({
  game: null as Record<string, unknown> | null,
  patches: [] as Array<{ id: string; patch: Record<string, unknown> }>,
}));

vi.mock("../../state/libraryStore", () => ({
  getGame: () => library.game,
  patchGameRecord: (id: string, patch: Record<string, unknown>) =>
    library.patches.push({ id, patch }),
}));

import {
  deleteGameArtwork,
  ensureArtworkThumbnail,
  ensureArtworkThumbnails,
  listGameArtwork,
  storeArtworkFile,
} from "./artwork";

let tempDir = "";

function userData(...parts: string[]): string {
  return path.join(holder.userData, ...parts);
}

function gameDir(gameId = "g1"): string {
  return userData("artwork", gameId);
}

function stat(file: string): Stats {
  return fs.statSync(file);
}

function write(file: string, bytes: Buffer | string, mtimeSeconds?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  if (mtimeSeconds !== undefined) {
    const time = new Date(mtimeSeconds * 1000);
    fs.utimesSync(file, time, time);
  }
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-artwork-"));
  holder.userData = path.join(tempDir, "userData");
  holder.appData = path.join(tempDir, "appData");
  holder.resizes.length = 0;
  holder.createFromPath = null;
  library.game = null;
  library.patches.length = 0;
  fs.mkdirSync(holder.userData, { recursive: true });
  fs.mkdirSync(holder.appData, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("storeArtworkFile", () => {
  it("writes the source and an honest PNG derivative plus its source signature", async () => {
    const source = path.join(tempDir, "picked.jpg");
    write(source, Buffer.from("not-really-a-jpeg"));

    const relative = await storeArtworkFile("g1", "cover", source);

    expect(relative).toBe("artwork/g1/cover.jpg");
    expect(fs.readFileSync(userData("artwork", "g1", "cover.jpg"), "utf8")).toBe(
      "not-really-a-jpeg",
    );
    const derivative = userData("artwork", "g1", "cover_thumb.png");
    expect(fs.readFileSync(derivative)).toEqual(PNG_BYTES);
    expect(fs.existsSync(userData("artwork", "g1", "cover_thumb.webp"))).toBe(false);

    const meta = JSON.parse(
      fs.readFileSync(userData("artwork", "g1", "cover_thumb.meta.json"), "utf8"),
    );
    expect(meta.file).toBe("cover_thumb.png");
    expect(meta.sourceSize).toBe(fs.statSync(path.join(gameDir(), "cover.jpg")).size);
    // The cover spec is 300×450, so the long side sets the scale.
    expect(holder.resizes[0]).toEqual({ width: 300, height: 450 });
  });

  it("copies animated GIF sources verbatim under a GIF name", async () => {
    const source = path.join(tempDir, "animated.gif");
    const gif = Buffer.from("GIF89a" + "0".repeat(16), "latin1");
    write(source, gif);

    await storeArtworkFile("g1", "cover", source);

    const derivative = userData("artwork", "g1", "cover_thumb.gif");
    expect(fs.readFileSync(derivative)).toEqual(gif);
    expect(fs.existsSync(userData("artwork", "g1", "cover_thumb.png"))).toBe(false);
  });

  it("keeps the existing slot validation and returns null for missing files", async () => {
    await expect(storeArtworkFile("g1", "bogus", "x")).rejects.toThrow(
      'Unknown artwork slot "bogus"',
    );
    await expect(storeArtworkFile("g1", "cover", path.join(tempDir, "missing.jpg"))).resolves.toBeNull();
  });
});

describe("derivative invalidation", () => {
  it("skips regeneration for an unchanged source, then rebuilds for a new size/mtime", async () => {
    const source = userData("artwork", "g1", "cover.jpg");
    write(source, Buffer.from("aaaa"), 1_700_000_000);

    await expect(ensureArtworkThumbnail(source, "g1", "cover")).resolves.toBe(true);
    const firstDerivative = stat(userData("artwork", "g1", "cover_thumb.png"));
    const firstMeta = fs.readFileSync(
      userData("artwork", "g1", "cover_thumb.meta.json"),
      "utf8",
    );

    await expect(ensureArtworkThumbnail(source, "g1", "cover")).resolves.toBe(false);
    expect(stat(userData("artwork", "g1", "cover_thumb.png")).mtimeMs).toBe(
      firstDerivative.mtimeMs,
    );

    write(source, Buffer.from("bbbbbbbb"), 1_700_000_100);
    await expect(ensureArtworkThumbnail(source, "g1", "cover")).resolves.toBe(true);
    const meta = JSON.parse(
      fs.readFileSync(userData("artwork", "g1", "cover_thumb.meta.json"), "utf8"),
    );
    expect(meta.sourceSize).toBe(8);
    expect(meta.sourceMtimeMs).toBe(Math.trunc(stat(source).mtimeMs));
    expect(JSON.parse(firstMeta).sourceSize).toBe(4);
  });

  it("replaces a legacy PNG-bytes-in-.webp thumbnail", async () => {
    const source = userData("artwork", "g1", "cover.jpg");
    write(source, Buffer.from("source"));
    write(userData("artwork", "g1", "cover_thumb.webp"), PNG_BYTES);

    await expect(ensureArtworkThumbnail(source, "g1", "cover")).resolves.toBe(true);

    expect(fs.existsSync(userData("artwork", "g1", "cover_thumb.webp"))).toBe(false);
    expect(fs.readFileSync(userData("artwork", "g1", "cover_thumb.png"))).toEqual(PNG_BYTES);
  });

  it("leaves the previous derivative in place when the source cannot be decoded", async () => {
    const source = userData("artwork", "g1", "cover.jpg");
    write(source, Buffer.from("source"));
    write(userData("artwork", "g1", "cover_thumb.png"), PNG_BYTES);
    holder.createFromPath = () => ({
      isEmpty: () => true,
      getSize: () => ({ width: 0, height: 0 }),
      resize: () => ({ toPNG: () => PNG_BYTES }),
      toPNG: () => PNG_BYTES,
    });

    await expect(ensureArtworkThumbnail(source, "g1", "cover")).resolves.toBe(false);
    expect(fs.existsSync(userData("artwork", "g1", "cover_thumb.png"))).toBe(true);
  });
});

describe("listGameArtwork", () => {
  it("hides generated derivatives and their metadata", async () => {
    write(userData("artwork", "g1", "cover.jpg"), Buffer.from("cover"));
    write(userData("artwork", "g1", "cover_thumb.png"), PNG_BYTES);
    write(userData("artwork", "g1", "cover_thumb.meta.json"), "{}");
    write(userData("artwork", "g1", "cover_thumb.webp"), PNG_BYTES);
    write(userData("artwork", "g1", "logo.png"), Buffer.from("logo"));
    library.game = {
      id: "g1",
      coverArtUrl: pathToFileURL(userData("artwork", "g1", "cover.jpg")).toString(),
    };

    const files = await listGameArtwork("g1");

    expect(files.map((file) => file.fileName).sort()).toEqual(["cover.jpg", "logo.png"]);
    expect(files.find((file) => file.fileName === "cover.jpg")?.referenced).toBe(true);
    expect(files.every((file) => file.thumbnail === false)).toBe(true);
  });
});

describe("deleteGameArtwork", () => {
  it("removes the source, its derivative, sidecar and legacy sibling", async () => {
    write(userData("artwork", "g1", "cover.jpg"), Buffer.from("cover-bytes"));
    write(userData("artwork", "g1", "cover_thumb.png"), PNG_BYTES);
    write(userData("artwork", "g1", "cover_thumb.meta.json"), "{}");
    write(userData("artwork", "g1", "cover_thumb.webp"), PNG_BYTES);
    library.game = {
      id: "g1",
      coverArtUrl: pathToFileURL(userData("artwork", "g1", "cover.jpg")).toString(),
      coverSourceUrl: "ignored",
    };

    const result = await deleteGameArtwork("g1", "artwork/g1/cover.jpg");

    expect(result.deleted).toBe(true);
    expect(result.freedBytes).toBeGreaterThan(0);
    expect(result.clearedSlots).toEqual(["cover"]);
    expect(library.patches[0]).toEqual({
      id: "g1",
      patch: { coverArtUrl: "", coverSourceUrl: "" },
    });
    expect(fs.readdirSync(gameDir())).toEqual([]);
  });
});

describe("ensureArtworkThumbnails", () => {
  it("backfills cover/banner sources once and ignores derivatives", async () => {
    write(userData("artwork", "g1", "cover.jpg"), Buffer.from("cover"));
    write(userData("artwork", "g1", "banner.png"), Buffer.from("banner"));
    write(userData("artwork", "g2", "hero.jpeg"), Buffer.from("hero"));
    write(userData("artwork", "g2", "icon.png"), Buffer.from("icon"));

    await expect(ensureArtworkThumbnails()).resolves.toBe(3);
    expect(fs.existsSync(userData("artwork", "g1", "cover_thumb.png"))).toBe(true);
    expect(fs.existsSync(userData("artwork", "g1", "banner_thumb.png"))).toBe(true);
    expect(fs.existsSync(userData("artwork", "g2", "hero_thumb.png"))).toBe(true);
    expect(fs.existsSync(userData("artwork", "g2", "icon_thumb.png"))).toBe(false);

    await expect(ensureArtworkThumbnails()).resolves.toBe(0);
  });
});
