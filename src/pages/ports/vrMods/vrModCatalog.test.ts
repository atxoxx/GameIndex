import { describe, expect, it } from "vitest";

import type { VrModEntry, VrModLink, VrModsCatalog } from "../../../types/vrMod";
import { buildVrCatalogIndex } from "./vrModCatalog";

function repo(label: string, url: string): VrModLink {
  return { label, url, kind: "github", repoKey: url.replace("https://github.com/", "github:") };
}

function entry(overrides: Partial<VrModEntry> & Pick<VrModEntry, "id" | "gameKey">): VrModEntry {
  return {
    gameTitle: overrides.gameKey,
    modName: `Mod ${overrides.id}`,
    description: "",
    details: "",
    links: [],
    image: null,
    date: null,
    kind: "dedicated",
    platforms: ["PCVR"],
    sources: [{ id: "vrportnews", name: "VR Port News", url: "https://vrportnews.com" }],
    author: null,
    compatibility: null,
    ...overrides,
  };
}

const catalog: VrModsCatalog = {
  source: "fixture",
  generatedAt: Date.UTC(2026, 0, 1),
  stale: false,
  sources: [
    { id: "vrportnews", name: "VR Port News", url: "https://vrportnews.com", count: 3, ok: true },
  ],
  entries: [
    entry({ id: "a1", gameKey: "alpha", gameTitle: "Alpha" }),
    entry({
      id: "b1",
      gameKey: "bravo",
      gameTitle: "Bravo",
      links: [repo("one", "https://github.com/example/one")],
    }),
    entry({
      id: "b2",
      gameKey: "bravo",
      gameTitle: "Bravo",
      links: [
        repo("one", "https://github.com/example/one"),
        repo("two", "https://github.com/example/two"),
      ],
    }),
    entry({
      id: "c1",
      gameKey: "charlie",
      gameTitle: "Charlie",
      links: [repo("one", "https://github.com/example/one")],
    }),
  ],
};

describe("buildVrCatalogIndex", () => {
  it("precomputes the mod-count order with the most entries first", () => {
    const index = buildVrCatalogIndex(catalog);
    const keys = index.modsOrder.map((group) => group.key);
    expect(keys[0]).toBe("bravo");
    expect(new Set(keys)).toEqual(new Set(["alpha", "bravo", "charlie"]));
  });

  it("precomputes the repo-count order from deduped links", () => {
    const index = buildVrCatalogIndex(catalog);
    const bravo = index.reposOrder[0];
    expect(bravo.key).toBe("bravo");
    // The same URL on both entries is one repository, not two.
    expect(bravo.githubLinks).toHaveLength(2);
    expect(index.reposOrder.at(-1)?.key).toBe("alpha");
  });

  it("counts repositories once across the whole catalogue", () => {
    const index = buildVrCatalogIndex(catalog);
    expect(index.stats).toMatchObject({ games: 3, mods: 4, repos: 2, sources: 1 });
  });
});
