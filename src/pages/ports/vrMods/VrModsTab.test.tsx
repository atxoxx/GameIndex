import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { VrModEntry, VrModsCatalog } from "../../../types/vrMod";
import VrModsTab from "./VrModsTab";
import { resetVrModAssetCache } from "./vrModAssets";

const { translate } = vi.hoisted(() => ({ translate: (key: string) => key }));

vi.mock("../../../context/LanguageContext", () => ({
  useLanguage: () => ({ language: "en", t: translate }),
}));

function entry(overrides: Partial<VrModEntry> & Pick<VrModEntry, "id" | "modName">): VrModEntry {
  return {
    gameKey: "alyssa",
    gameTitle: "Alyssa",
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
    { id: "vrportnews", name: "VR Port News", url: "https://vrportnews.com", count: 2, ok: true },
  ],
  entries: [
    entry({ id: "a", modName: "Alyssa VR", gameKey: "alyssa", gameTitle: "Alyssa" }),
    entry({
      id: "b",
      modName: "Zelda VR",
      gameKey: "zelda",
      gameTitle: "Zelda (UEVR conversion)",
      kind: "uevr",
      platforms: ["PCVR", "Quest"],
      date: "2026-01-02",
    }),
  ],
};

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function deferredResponse(): { promise: Promise<Response>; resolve: (value: Response) => void } {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  resetVrModAssetCache();
  vi.unstubAllGlobals();
});

describe("VrModsTab", () => {
  it("shows the loading skeleton until the catalogue asset resolves", async () => {
    const pending = deferredResponse();
    vi.stubGlobal("fetch", vi.fn(() => pending.promise));

    render(<VrModsTab />);

    expect(screen.getByRole("status", { name: "ports.vrMods.loading" })).toBeInTheDocument();
    expect(screen.queryByText("Alyssa")).not.toBeInTheDocument();

    await act(async () => pending.resolve(jsonResponse(catalog)));

    expect(await screen.findByText("Alyssa")).toBeInTheDocument();
    expect(screen.getByText("Zelda")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "ports.vrMods.loading" })).not.toBeInTheDocument();
    // The filter's platform list is derived from the loaded catalogue.
    expect((screen.getByRole("combobox", { name: /ports\.vrMods\.filter\.platform/ }) as HTMLSelectElement)
      .options).toHaveLength(3);
  });

  it("offers a retry when the catalogue fetch fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("missing", { status: 500 }))
      .mockResolvedValueOnce(jsonResponse(catalog));
    vi.stubGlobal("fetch", fetchMock);

    render(<VrModsTab />);

    expect(await screen.findByText("ports.error.title")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "ports.retry" }));

    expect(await screen.findByText("Alyssa")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
