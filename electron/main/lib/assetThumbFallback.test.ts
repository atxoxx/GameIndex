import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findArtworkThumbnailFallback } from "./assetThumbFallback";

let root = "";

function write(name: string): string {
  const file = path.join(root, "artwork", "game-1", name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "image");
  return file;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gi-artwork-fallback-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("findArtworkThumbnailFallback", () => {
  it("prefers the full-size source for a missing current thumbnail", () => {
    const source = write("cover.jpg");
    const missing = path.join(root, "artwork", "game-1", "cover_thumb.png");

    expect(findArtworkThumbnailFallback(missing)).toBe(source);
  });

  it("handles hero/banner aliases and legacy webp derivatives", () => {
    const banner = write("banner.webp");
    const missing = path.join(root, "artwork", "game-1", "hero_thumb.png");
    expect(findArtworkThumbnailFallback(missing)).toBe(banner);

    fs.rmSync(banner);
    const legacy = write("hero_thumb.webp");
    expect(findArtworkThumbnailFallback(missing)).toBe(legacy);
  });

  it("ignores unrelated asset names", () => {
    write("cover.jpg");
    expect(
      findArtworkThumbnailFallback(
        path.join(root, "artwork", "game-1", "icon_thumb.png"),
      ),
    ).toBeNull();
  });
});
