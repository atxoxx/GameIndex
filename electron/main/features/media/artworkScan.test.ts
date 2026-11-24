/**
 * Storage-health artwork sweep: live derivatives are hidden cache, but a
 * derivative whose source stem disappeared must be reported and deletable.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
  app: { getPath: () => holder.userData },
}));

vi.mock("../../state/libraryStore", () => ({
  listGames: () => [],
}));

import { deleteOrphanedArtwork, scanArtwork } from "./artworkScan";

let tempDir = "";
let artworkRoot = "";

function write(relative: string, bytes: string): void {
  const file = path.join(artworkRoot, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-artwork-scan-"));
  holder.userData = path.join(tempDir, "userData");
  artworkRoot = path.join(holder.userData, "artwork");
  fs.mkdirSync(artworkRoot, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("scanArtwork generated derivatives", () => {
  it("keeps live derivatives out of the orphan list", async () => {
    write("g1/cover.jpg", "cover");
    write("g1/cover_thumb.png", "thumb");
    write("g1/cover_thumb.meta.json", "{}");

    const orphans = await scanArtwork(artworkRoot, new Map());

    // The source is unreferenced (reported); its live derivative is not.
    expect(orphans.map((entry) => entry.relativePath)).toEqual(["artwork/g1/cover.jpg"]);
  });

  it("reports derivatives whose source stem is gone", async () => {
    write("g1/cover_thumb.png", "thumb");
    write("g1/cover_thumb.meta.json", "{}");

    const orphans = await scanArtwork(artworkRoot, new Map([["g1", []]]));

    expect(orphans.map((entry) => entry.relativePath).sort()).toEqual([
      "artwork/g1/cover_thumb.meta.json",
      "artwork/g1/cover_thumb.png",
    ]);
    for (const entry of orphans) {
      expect(entry.slot).toBe("cover");
      expect(entry.reason).toBe("unreferencedSlot");
    }
  });

  it("deletes a stale generated derivative and reports reclaimed bytes", async () => {
    write("g1/cover_thumb.png", "thumb");
    const before = fs.statSync(path.join(artworkRoot, "g1", "cover_thumb.png")).size;

    const freed = await deleteOrphanedArtwork(["artwork/g1/cover_thumb.png"]);

    expect(freed).toBe(before);
    expect(fs.existsSync(path.join(artworkRoot, "g1", "cover_thumb.png"))).toBe(false);
  });
});
