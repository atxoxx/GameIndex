import { describe, expect, it } from "vitest";
import { isChunkLoadError } from "./asyncSurfaceCore";

describe("isChunkLoadError", () => {
  it("recognises Vite/Chromium dynamic-import failures", () => {
    expect(
      isChunkLoadError(
        new TypeError(
          "Failed to fetch dynamically imported module: https://app/assets/LibraryPage-abc.js",
        ),
      ),
    ).toBe(true);
    expect(
      isChunkLoadError(
        new Error("Loading chunk 42 failed.\n(error: https://app/assets/x.js)"),
      ),
    ).toBe(true);
    expect(
      isChunkLoadError(new Error("error loading dynamically imported module")),
    ).toBe(true);
  });

  it("recognises a named ChunkLoadError without a message", () => {
    const error = new Error("");
    error.name = "ChunkLoadError";
    expect(isChunkLoadError(error)).toBe(true);
  });

  it("leaves ordinary render errors for the page boundary", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(
      false,
    );
    expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(
      false,
    );
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});
