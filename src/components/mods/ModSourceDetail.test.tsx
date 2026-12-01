import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GameMod, RemoteModDetail } from "../../types/mods";
import ModSourceDetail from "./ModSourceDetail";
import { modDetailTarget } from "./modDetailTarget";

const { invokeMock, openUrlMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  openUrlMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: openUrlMock }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));

function makeMod(overrides: Partial<GameMod> = {}): GameMod {
  return {
    id: "mod-1",
    gameId: "game",
    name: "Workshop #123",
    engine: "workshop",
    kind: "folder",
    path: "C:/steamapps/workshop/content/730/123",
    notes: "workshop:123",
    enabled: true,
    loadOrder: 0,
    updateAvailable: false,
    detectedAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeNexusMod(overrides: Partial<GameMod> = {}): GameMod {
  return makeMod({
    engine: "generic",
    kind: "folder",
    name: "Nexus Mod",
    path: "C:/mods/NexusMod",
    notes: undefined,
    source: "nexus",
    sourceModId: "12604",
    nexusModId: 12604,
    nexusDomain: "skyrimspecialedition",
    ...overrides,
  });
}

function makeDetail(overrides: Partial<RemoteModDetail> = {}): RemoteModDetail {
  return {
    summary: {
      source: "workshop",
      id: "123",
      name: "Test Item",
      author: "76561198000000000",
      downloads: 1200,
      endorsements: 34,
      updatedAt: "1700000000",
      thumbnailUrl: "https://cdn.example/preview.jpg",
      url: "https://steamcommunity.com/sharedfiles/filedetails/?id=123",
    },
    description: "A [b]great[/b] mod.",
    gallery: ["https://cdn.example/extra.jpg", "https://cdn.example/extra2.jpg"],
    files: [
      {
        id: "123",
        name: "item",
        isPrimary: true,
        downloadKind: "steam",
        sizeBytes: 2048,
      },
    ],
    tags: ["Maps", "Tools"],
    dependencies: [
      {
        id: "456",
        title: "Required Base",
        url: "https://steamcommunity.com/sharedfiles/filedetails/?id=456",
      },
      {
        id: "789",
        title: "Missing Dep",
        url: "https://steamcommunity.com/sharedfiles/filedetails/?id=789",
      },
    ],
    ...overrides,
  };
}

function renderBlock(mod: GameMod, mods: GameMod[] = [mod]) {
  const target = modDetailTarget(mod) ?? {
    source: "workshop" as const,
    externalId: "",
    modId: "123",
  };
  return render(
    <ModSourceDetail mod={mod} mods={mods} target={target} workshopTitles={{}} />,
  );
}

describe("ModSourceDetail", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    openUrlMock.mockReset();
  });

  afterEach(cleanup);

  it("renders the workshop image, description, stats, tags and required items", async () => {
    invokeMock.mockResolvedValue(makeDetail());
    const base = makeMod({
      id: "mod-2",
      name: "Base Mod",
      path: "C:/steamapps/workshop/content/730/456",
      notes: "workshop:456",
      enabled: false,
    });

    const { container } = renderBlock(makeMod(), [makeMod(), base]);

    await waitFor(() =>
      expect(container.querySelector(".mods-mod-desc")).toBeInTheDocument(),
    );
    expect(container.querySelector(".mods-mod-desc")?.textContent).toContain(
      "A great mod.",
    );
    expect(invokeMock).toHaveBeenCalledWith("mods_source_detail", {
      source: "workshop",
      externalId: "",
      modId: "123",
    });

    const hero = container.querySelector(".mods-workshop-hero img");
    expect(hero).toHaveAttribute("src", "https://cdn.example/preview.jpg");

    expect(screen.getByText("Maps")).toBeInTheDocument();
    expect(screen.getByText("Tools")).toBeInTheDocument();
    expect(screen.getByText("1.2k")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();

    expect(screen.getByText("Required Base")).toBeInTheDocument();
    expect(screen.getByText("mods.workshop.installedDisabled")).toBeInTheDocument();
    expect(screen.getByText("Missing Dep")).toBeInTheDocument();
    expect(screen.getByText("mods.workshop.missing")).toBeInTheDocument();

    expect(
      container.querySelectorAll(".mods-workshop-gallery-grid button"),
    ).toHaveLength(2);
  });

  it("loads a linked Nexus mod with Nexus labels and no workshop dependencies", async () => {
    invokeMock.mockResolvedValue(
      makeDetail({
        summary: {
          ...makeDetail().summary,
          source: "nexus",
          id: "12604",
          name: "Nexus Item",
          downloads: 5000,
          endorsements: 12,
          url: "https://www.nexusmods.com/skyrimspecialedition/mods/12604",
        },
      }),
    );

    renderBlock(makeNexusMod());

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("mods_source_detail", {
        source: "nexus",
        externalId: "skyrimspecialedition",
        modId: "12604",
      }),
    );

    expect(await screen.findByText("Nexus Mods")).toBeInTheDocument();
    expect(screen.getByText("mods.discover.downloads")).toBeInTheDocument();
    expect(screen.getByText("mods.discover.endorsements")).toBeInTheDocument();
    expect(screen.queryByText("mods.workshop.subscribers")).toBeNull();
    expect(screen.getByText("5.0k")).toBeInTheDocument();
    // Required items are a Workshop concept; a Nexus payload must not show them.
    expect(screen.queryByText("mods.workshop.requiredItems")).toBeNull();
    expect(screen.queryByText("Required Base")).toBeNull();
  });

  it("collapses a long overview behind a show-more toggle", async () => {
    invokeMock.mockResolvedValue(
      makeDetail({
        description: "A long workshop overview sentence. ".repeat(60),
      }),
    );
    renderBlock(makeMod());

    const more = await screen.findByText("mods.workshop.showMore");
    expect(more).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(more);
    const less = await screen.findByText("mods.workshop.showLess");
    expect(less).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(less);
    expect(await screen.findByText("mods.workshop.showMore")).toBeInTheDocument();
  });

  it("keeps the pane usable when Steam returns no detail, and retries", async () => {
    invokeMock.mockRejectedValueOnce("Workshop item not found or no longer public");
    renderBlock(makeMod());

    expect(await screen.findByText("mods.workshop.loadError")).toBeInTheDocument();

    invokeMock.mockResolvedValueOnce(makeDetail());
    fireEvent.click(screen.getByText("mods.discover.retry"));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Maps")).toBeInTheDocument();
  });

  it("shows the Nexus key hint when the API key is missing", async () => {
    invokeMock.mockRejectedValue(
      "Nexus Mods API key not set — add it in Settings → Mods to browse",
    );
    renderBlock(makeNexusMod());

    expect(await screen.findByText("mods.nexus.noKey")).toBeInTheDocument();
  });
});
