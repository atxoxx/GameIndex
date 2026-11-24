import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (file: string) => `giasset://local/${file}`,
}));

import {
  artworkThumbFileName,
  isGeneratedArtworkFile,
  supportsArtworkDerivative,
} from "../../electron/main/features/media/artworkFiles";
import { thumbVariantUrl } from "./artworkUrl";

/**
 * The backend derivative name and the renderer URL must make the same
 * support/naming decision for every source format. ICO/AVIF are the cases the
 * structure scan found drifting: `nativeImage` cannot reliably decode them, so
 * neither side may produce/request a `_thumb.*` sibling.
 */
describe("artwork derivative parity", () => {
  const supported: Array<[string, string]> = [
    ["png", "png"],
    ["jpg", "png"],
    ["jpeg", "png"],
    ["gif", "gif"],
    ["webp", "webp"],
  ];

  for (const [sourceExtension, derivativeExtension] of supported) {
    it(`agrees on ${sourceExtension}`, () => {
      const expected = `cover_thumb.${derivativeExtension}`;
      expect(supportsArtworkDerivative(sourceExtension)).toBe(true);
      expect(artworkThumbFileName("cover", sourceExtension)).toBe(expected);
      expect(
        thumbVariantUrl(`giasset://local/artwork/g1/cover.${sourceExtension}`),
      ).toBe(`giasset://local/artwork/g1/${expected}`);
    });
  }

  for (const unsupported of ["ico", "avif", "bmp", "svg"]) {
    it(`agrees that ${unsupported} has no derivative`, () => {
      expect(supportsArtworkDerivative(unsupported)).toBe(false);
      expect(artworkThumbFileName("cover", unsupported)).toBeNull();
      expect(
        thumbVariantUrl(`giasset://local/artwork/g1/cover.${unsupported}`),
      ).toBeNull();
    });
  }

  it("still recognises legacy generated names for cleanup", () => {
    expect(isGeneratedArtworkFile("cover_thumb.webp")).toBe(true);
    expect(isGeneratedArtworkFile("cover_thumb.meta.json")).toBe(true);
    expect(isGeneratedArtworkFile("cover.jpg")).toBe(false);
  });
});
