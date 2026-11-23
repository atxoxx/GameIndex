import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

import type { VrModEntry, VrModGameGroup } from "../../../types/vrMod";
import { resetVrModAssetCache } from "./vrModAssets";
import { makeLink } from "./vrModData";
import VrModDetailModal, { resetVrModDetailModalCaches } from "./VrModDetailModal";

const readmes: Record<string, string> = {
  "https://github.com/alice/alyssa-vr": "# Alyssa VR\n\nMain repository README.",
  "https://github.com/bob/alyssa-vr": "# Alyssa VR fork\n\nFork README.",
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    const url = String(args?.url ?? "");
    if (cmd === "get_vr_mod_repo") {
      const [owner, repo] = url.split("/").slice(-2);
      return {
        host: "github",
        owner,
        repo,
        url,
        description: `Repo ${owner}`,
        stars: 42,
        topics: [],
      };
    }
    if (cmd === "get_vr_mod_readme") {
      return { markdown: readmes[url] ?? "", sourceUrl: url, repo: null };
    }
    return null;
  }),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

// A stable `t`: the modal's README effect depends on it, and a fresh function
// per render would re-run that effect forever (the real context memoises it).
const { translate } = vi.hoisted(() => ({ translate: (key: string) => key }));
const { copyText } = vi.hoisted(() => ({ copyText: vi.fn(async (_value: string) => true) }));

vi.mock("../../../context/LanguageContext", () => ({
  useLanguage: () => ({ language: "en", t: translate }),
}));

vi.mock("../../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => copyText,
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

const group: VrModGameGroup = {
  key: "alyssa",
  title: "Alyssa",
  entries: [
    entry({
      id: "a",
      modName: "Alyssa VR",
      description: "A short description.",
      details: "Platform: PCVR\nMotion controls: supported",
      links: [makeLink("Source", "https://github.com/alice/alyssa-vr")],
      date: "2026-01-01",
      author: "Alice",
    }),
    entry({
      id: "b",
      modName: "Alyssa VR Fork",
      description: "Fork description.",
      details: "Platform: PCVR\nFork feature: yes",
      links: [makeLink("Fork", "https://github.com/bob/alyssa-vr")],
      author: "Bob",
    }),
  ],
  githubLinks: [
    makeLink("Source", "https://github.com/alice/alyssa-vr"),
    makeLink("Fork", "https://github.com/bob/alyssa-vr"),
  ],
  image: null,
  date: "2026-01-01",
  kinds: ["dedicated"],
  platforms: ["PCVR"],
  sources: [{ id: "vrportnews", name: "VR Port News", url: "https://vrportnews.com" }],
  author: "Alice",
};

function itemSelect(): HTMLSelectElement {
  return screen.getByRole("combobox", { name: "ports.vrMods.itemSelect" }) as HTMLSelectElement;
}

const detailsPayload = {
  keys: ["d:fetched", "d:slow"],
  lines: {
    "d:fetched": "Fetched detail: yes",
    "d:slow": "Slow detail: loaded",
  },
};

const fetchMock = vi.fn(async (_input: RequestInfo | URL) => jsonResponse(detailsPayload));

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function detailsGroup(key: string, detailKey: string): VrModGameGroup {
  return {
    ...group,
    key,
    entries: [
      entry({
        id: `${key}-entry`,
        modName: "Alyssa VR",
        gameKey: key,
        details: detailKey,
        links: [makeLink("Source", "https://github.com/alice/alyssa-vr")],
      }),
    ],
    githubLinks: [makeLink("Source", "https://github.com/alice/alyssa-vr")],
  };
}

describe("VrModDetailModal", () => {
  beforeEach(() => {
    cleanup();
    resetVrModAssetCache();
    resetVrModDetailModalCaches();
    fetchMock.mockClear();
    copyText.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("shows the first mod's description, details and repository", async () => {
    render(<VrModDetailModal group={group} onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Alyssa")).toBeInTheDocument();
    expect(screen.getByText("A short description.")).toBeInTheDocument();
    expect(screen.getByText("supported")).toBeInTheDocument();
    // Flush the asynchronous repository-meta effect before cleanup.
    expect(await screen.findByText("Repo alice")).toBeInTheDocument();
  });

  it("lists the game's mods and switches the whole modal to another one", async () => {
    render(<VrModDetailModal group={group} onClose={() => {}} />);

    const select = itemSelect();
    expect(select.options).toHaveLength(2);
    expect(select.options[0].textContent).toContain("Alyssa VR");
    expect(select.options[0].textContent).toContain("alice/alyssa-vr");
    expect(select.options[1].textContent).toContain("Alyssa VR Fork");
    expect(select.options[1].textContent).toContain("bob/alyssa-vr");

    fireEvent.change(select, { target: { value: "1" } });

    // Every part of the modal follows the selected item, not just the repo.
    expect(screen.getByText("Fork description.")).toBeInTheDocument();
    expect(screen.getByText("Fork feature")).toBeInTheDocument();
    expect(screen.queryByText("A short description.")).not.toBeInTheDocument();
    expect(await screen.findByText("Repo bob")).toBeInTheDocument();
  });

  it("swaps the README with the selected mod's repository", async () => {
    render(<VrModDetailModal group={group} onClose={() => {}} />);

    fireEvent.click(screen.getByRole("tab", { name: "ports.vrMods.tab.readme" }));
    expect(await screen.findByText(/Main repository README/)).toBeInTheDocument();

    fireEvent.change(itemSelect(), { target: { value: "1" } });
    expect(await screen.findByText(/Fork README/)).toBeInTheDocument();
  });

  it("keeps mods without a repository selectable", async () => {
    const noRepo: VrModGameGroup = {
      ...group,
      entries: [
        group.entries[0],
        entry({
          id: "c",
          modName: "Alyssa VR (Patreon)",
          description: "Patreon-only build.",
          links: [makeLink("Patreon", "https://www.patreon.com/alyssa-vr")],
        }),
      ],
      githubLinks: group.githubLinks.slice(0, 1),
    };

    render(<VrModDetailModal group={noRepo} onClose={() => {}} />);
    expect(itemSelect().options).toHaveLength(2);

    fireEvent.change(itemSelect(), { target: { value: "1" } });
    expect(screen.getByText("Patreon-only build.")).toBeInTheDocument();
    // The repo section disappears, but the link list still offers the page.
    expect(screen.queryByText("ports.vrMods.repo.title")).not.toBeInTheDocument();
    expect(screen.getByText("Patreon")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "ports.vrMods.tab.readme" }));
    expect(await screen.findByText("ports.vrMods.readme.noRepo")).toBeInTheDocument();
  });

  it("fetches structured details from the asset and renders them", async () => {
    render(<VrModDetailModal group={detailsGroup("fetched-game", "d:fetched")} onClose={() => {}} />);

    expect(await screen.findByText("yes")).toBeInTheDocument();
    expect(screen.getByText("Fetched detail")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/data\/vr-mods\.details\.json$/);
  });

  it("shows the details skeleton until the details asset arrives", async () => {
    let resolveFetch!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    fetchMock.mockImplementationOnce(() => pending);

    render(<VrModDetailModal group={detailsGroup("slow-game", "d:slow")} onClose={() => {}} />);

    expect(document.querySelector(".vrmod-details-skeleton")).toBeInTheDocument();

    await act(async () => resolveFetch(jsonResponse(detailsPayload)));

    expect(await screen.findByText("loaded")).toBeInTheDocument();
    expect(document.querySelector(".vrmod-details-skeleton")).not.toBeInTheDocument();
  });

  it("renders compact mod tabs for a small group and switches with them", async () => {
    render(<VrModDetailModal group={group} onClose={() => {}} />);

    const first = screen.getByRole("button", {
      name: "Alyssa VR · ports.vrMods.kind.dedicated",
    });
    const fork = screen.getByRole("button", {
      name: "Alyssa VR Fork · ports.vrMods.kind.dedicated",
    });
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(fork).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(fork);
    expect(screen.getByText("Fork description.")).toBeInTheDocument();
    expect(fork).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("Repo bob")).toBeInTheDocument();
  });

  it("steps between mods with the prev/next chevrons and disables the ends", async () => {
    render(<VrModDetailModal group={group} onClose={() => {}} />);

    const prev = screen.getByRole("button", { name: "ports.vrMods.prevMod" });
    const next = screen.getByRole("button", { name: "ports.vrMods.nextMod" });
    expect(prev).toBeDisabled();
    expect(next).not.toBeDisabled();

    fireEvent.click(next);
    expect(screen.getByText("Fork description.")).toBeInTheDocument();
    expect(next).toBeDisabled();
    expect(prev).not.toBeDisabled();

    fireEvent.click(prev);
    expect(screen.getByText("A short description.")).toBeInTheDocument();
    expect(await screen.findByText("Repo alice")).toBeInTheDocument();
  });

  it("renders game navigation only when the page passes onNavigate", () => {
    const onNavigate = vi.fn();
    const { unmount } = render(<VrModDetailModal group={group} onClose={() => {}} />);
    expect(screen.queryByRole("button", { name: "ports.prevGame" })).not.toBeInTheDocument();
    unmount();

    render(
      <VrModDetailModal
        group={group}
        onClose={() => {}}
        onNavigate={onNavigate}
        canNavigate={{ prev: false, next: true }}
      />,
    );
    const prev = screen.getByRole("button", { name: "ports.prevGame" });
    const next = screen.getByRole("button", { name: "ports.nextGame" });
    expect(prev).toBeDisabled();

    fireEvent.click(next);
    expect(onNavigate).toHaveBeenCalledWith(1);
    fireEvent.click(prev);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("reopens a game on the mod the user picked last", async () => {
    const { unmount } = render(<VrModDetailModal group={group} onClose={() => {}} />);
    fireEvent.change(itemSelect(), { target: { value: "1" } });
    expect(screen.getByText("Fork description.")).toBeInTheDocument();
    unmount();

    // A rebuilt entries array (same ids) must still restore the selection.
    render(<VrModDetailModal group={{ ...group, entries: [...group.entries] }} onClose={() => {}} />);
    expect(screen.getByText("Fork description.")).toBeInTheDocument();
    expect(screen.queryByText("A short description.")).not.toBeInTheDocument();
    expect(await screen.findByText("Repo bob")).toBeInTheDocument();
  });

  it("opens link rows in an in-app preview and closes it before the modal", async () => {
    const onClose = vi.fn();
    render(<VrModDetailModal group={group} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: /^Source/ }));
    expect(screen.getByRole("region", { name: "ports.preview.title" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "ports.preview.title" })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      await Promise.resolve();
    });
  });

  it("shows a friendly README failure with retry and diagnostic copy", async () => {
    render(<VrModDetailModal group={group} onClose={() => {}} />);
    // The repository-meta call already went out at mount; reject the README one.
    vi.mocked(invoke).mockRejectedValueOnce(new Error("git clone failed"));
    fireEvent.click(screen.getByRole("tab", { name: "ports.vrMods.tab.readme" }));

    expect(await screen.findByText("ports.readme.errorHint")).toBeInTheDocument();
    expect(screen.getByText("ports.vrMods.readme.unavailable")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "ports.error.copyDetails" }));
    expect(copyText).toHaveBeenCalledWith("git clone failed");

    fireEvent.click(screen.getByRole("button", { name: "ports.retry" }));
    expect(await screen.findByText(/Main repository README/)).toBeInTheDocument();
  });
});
