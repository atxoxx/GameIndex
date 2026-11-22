import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildStoreCoverIndex,
  getStoreCoverBySlug,
  resetStoreCoverCacheForTest,
} from "./storeCoverCache";

const KEY = "gamelib.store.cache";

function cacheWith(categories: Record<string, { data: { id: string | number; coverUrl?: string }[] }>) {
  return JSON.stringify({ version: 1, categories });
}

describe("storeCoverCache", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStoreCoverCacheForTest();
    vi.restoreAllMocks();
  });

  it("indexes the first cover URL seen per store id", () => {
    const covers = buildStoreCoverIndex(
      cacheWith({
        top: { data: [{ id: "hades", coverUrl: "https://cdn/hades-a.jpg" }] },
        new: { data: [{ id: "hades", coverUrl: "https://cdn/hades-b.jpg" }] },
      }),
    );
    expect(covers.get("hades")).toBe("https://cdn/hades-a.jpg");
  });

  it("tolerates a corrupt or empty cache", () => {
    expect(buildStoreCoverIndex("{broken").size).toBe(0);
    expect(buildStoreCoverIndex(null).size).toBe(0);
    expect(buildStoreCoverIndex(JSON.stringify({ categories: { x: { data: [null, 5] } } })).size).toBe(0);
  });

  it("parses the persisted catalogue once and reuses it across lookups", () => {
    localStorage.setItem(
      KEY,
      cacheWith({ top: { data: [{ id: "hades", coverUrl: "https://cdn/hades.jpg" }] } }),
    );
    const parse = vi.spyOn(JSON, "parse");

    expect(getStoreCoverBySlug("hades")).toBe("https://cdn/hades.jpg");
    expect(getStoreCoverBySlug("missing")).toBeUndefined();
    expect(getStoreCoverBySlug("hades")).toBe("https://cdn/hades.jpg");

    // One parse for the first lookup; the next two are pure map reads.
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("rebuilds when the persisted catalogue changes", () => {
    localStorage.setItem(
      KEY,
      cacheWith({ top: { data: [{ id: "hades", coverUrl: "https://cdn/old.jpg" }] } }),
    );
    expect(getStoreCoverBySlug("hades")).toBe("https://cdn/old.jpg");

    localStorage.setItem(
      KEY,
      cacheWith({ top: { data: [{ id: "hades", coverUrl: "https://cdn/new.jpg" }] } }),
    );
    expect(getStoreCoverBySlug("hades")).toBe("https://cdn/new.jpg");
  });
});
