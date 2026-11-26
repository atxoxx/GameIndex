import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { GameMetadataResult, StoreCache, StoreGameSummary } from "../types/game";
import { STORE_CACHE_VERSION } from "../types/game";
import {
  STORE_CATEGORY_CACHE_MAX_ENTRIES,
  STORE_DETAIL_CACHE_MAX_ENTRIES,
  useStoreCache,
} from "./useStoreCache";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

const mockedInvoke = vi.mocked(invoke);

const summary = {
  id: 1,
  name: "Hades",
  slug: "hades",
  summary: null,
  rating: null,
  aggregatedRating: null,
  coverUrl: null,
  logoUrl: null,
  genres: [],
  platforms: [],
  firstReleaseDate: null,
  totalRatingCount: 0,
  hypes: 0,
} satisfies StoreGameSummary;

const detail = { title: "Hades", slug: "hades" } as unknown as GameMetadataResult;

function commands(name: string): unknown[][] {
  return mockedInvoke.mock.calls.filter(([command]) => command === name);
}

beforeEach(() => {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation((command: string) => {
    if (command === "load_store_cache") return Promise.resolve("");
    return Promise.resolve(null);
  });
});

describe("useStoreCache targeted persistence", () => {
  it("patches category and detail entries without serializing the full cache", async () => {
    const { result } = renderHook(() => useStoreCache());
    await waitFor(() => expect(commands("load_store_cache")).toHaveLength(1));

    await act(async () => {
      await Promise.all([
        result.current.setCategoryCache("all", [summary]),
        result.current.setDetailCache("hades", detail),
      ]);
    });

    expect(commands("save_store_cache")).toHaveLength(0);
    expect(commands("save_store_cache_patch")).toHaveLength(2);
    expect(commands("save_store_cache_patch")[0][1]).toMatchObject({
      categories: { all: { data: [summary] } },
      evictions: { categories: [] },
    });
    expect(commands("save_store_cache_patch")[1][1]).toMatchObject({
      detailCache: { hades: { data: detail } },
      evictions: { details: [] },
    });
    expect(result.current.getCategoryCache("all")).toEqual([summary]);
    expect(result.current.getDetailCache("hades")).toEqual(detail);
  });

  it("applies client-side 120/600 bounds and sends exact evictions", async () => {
    const categories = Object.fromEntries(
      Array.from({ length: STORE_CATEGORY_CACHE_MAX_ENTRIES }, (_, index) => [
        `cat-${index}`,
        { data: [summary], fetchedAt: index + 1 },
      ])
    );
    const detailCache = Object.fromEntries(
      Array.from({ length: STORE_DETAIL_CACHE_MAX_ENTRIES }, (_, index) => [
        `detail-${index}`,
        { data: detail, fetchedAt: index + 1 },
      ])
    );
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_store_cache") {
        return Promise.resolve(JSON.stringify({ version: STORE_CACHE_VERSION, categories, detailCache }));
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useStoreCache());
    await waitFor(() => expect(Object.keys(result.current.cache.categories)).toHaveLength(120));

    await act(async () => {
      await Promise.all([
        result.current.setCategoryCache("new-category", [summary]),
        result.current.setDetailCache("new-detail", detail),
      ]);
    });

    const patches = commands("save_store_cache_patch");
    expect(patches[0][1]).toMatchObject({ evictions: { categories: ["cat-0"] } });
    expect(patches[1][1]).toMatchObject({ evictions: { details: ["detail-0"] } });
    expect(result.current.cache.categories["cat-0"]).toBeUndefined();
    expect(result.current.cache.categories["new-category"]).toBeDefined();
    expect(result.current.cache.detailCache["detail-0"]).toBeUndefined();
    expect(result.current.cache.detailCache["new-detail"]).toBeDefined();
  });

  it("waits for hydration before computing a patch so existing entries are retained", async () => {
    let resolveLoad: (raw: string) => void = () => {};
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_store_cache") {
        return new Promise<string>((resolve) => {
          resolveLoad = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useStoreCache());
    await waitFor(() => expect(commands("load_store_cache")).toHaveLength(1));

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.setCategoryCache("new", [summary]);
    });
    await act(async () => {
      resolveLoad(
        JSON.stringify({
          version: STORE_CACHE_VERSION,
          categories: { old: { data: [summary], fetchedAt: Date.now() } },
          detailCache: {},
        })
      );
      await pending;
    });

    expect(result.current.getCategoryCache("old")).toEqual([summary]);
    expect(result.current.getCategoryCache("new")).toEqual([summary]);
  });

  it("keeps saveCache as a full-replacement compatibility path", async () => {
    const { result } = renderHook(() => useStoreCache());
    await waitFor(() => expect(commands("load_store_cache")).toHaveLength(1));
    const replacement: StoreCache = {
      version: STORE_CACHE_VERSION,
      categories: { imported: { data: [summary], fetchedAt: 10 } },
      detailCache: { imported: { data: detail, fetchedAt: 11 } },
    };

    await act(async () => {
      await result.current.saveCache(replacement);
    });

    expect(commands("save_store_cache_patch")).toHaveLength(0);
    expect(commands("save_store_cache")).toHaveLength(1);
    expect(commands("save_store_cache")[0][1]).toEqual({ data: JSON.stringify(replacement) });
    expect(result.current.cache).toEqual(replacement);
  });

  it("publishes a full replacement after any earlier queued patch", async () => {
    let releasePatch: () => void = () => {};
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_store_cache") return Promise.resolve("");
      if (command === "save_store_cache_patch") {
        return new Promise<void>((resolve) => {
          releasePatch = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useStoreCache());
    await waitFor(() => expect(commands("load_store_cache")).toHaveLength(1));

    const patch = result.current.setCategoryCache("patched", [summary]);
    await waitFor(() => expect(commands("save_store_cache_patch")).toHaveLength(1));
    const replacement: StoreCache = {
      version: STORE_CACHE_VERSION,
      categories: { replacement: { data: [summary], fetchedAt: 30 } },
      detailCache: {},
    };
    const save = result.current.saveCache(replacement);

    releasePatch();
    await act(async () => {
      await Promise.all([patch, save]);
    });

    expect(result.current.cache).toEqual(replacement);
    expect(mockedInvoke.mock.calls.map(([command]) => command)).toEqual([
      "load_store_cache",
      "save_store_cache_patch",
      "save_store_cache",
    ]);
  });

  it("does not let a late hydration response overwrite a full replacement", async () => {
    let resolveLoad: (raw: string) => void = () => {};
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_store_cache") {
        return new Promise<string>((resolve) => {
          resolveLoad = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useStoreCache());
    await waitFor(() => expect(commands("load_store_cache")).toHaveLength(1));
    const replacement: StoreCache = {
      version: STORE_CACHE_VERSION,
      categories: { replacement: { data: [summary], fetchedAt: 20 } },
      detailCache: {},
    };

    await act(async () => {
      await result.current.saveCache(replacement);
      resolveLoad(
        JSON.stringify({
          version: STORE_CACHE_VERSION,
          categories: { stale: { data: [summary], fetchedAt: 1 } },
          detailCache: {},
        })
      );
    });

    expect(result.current.cache).toEqual(replacement);
  });
});
