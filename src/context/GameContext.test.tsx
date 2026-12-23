import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("./LanguageContext", async () => {
  const { translate } = await import("../i18n");
  const value = {
    language: "en",
    setLanguage: async () => {},
    languages: [],
    t: (key: string, vars?: Record<string, unknown>) => translate(key, "en", vars),
  };
  return {
    useLanguage: () => value,
  };
});

import { render, screen, fireEvent, act, cleanup, renderHook } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { GameProvider, useGameActions, useGames, useLibraryCounts, useLibraryTitleIndex, useSelectedGameId, type GameActions } from "./GameContext";
import { normalizeTitle } from "../utils/gameTitle";
import { useEnrich, enrichAttemptsThisSession } from "./game/useEnrich";
import type { Game, GameMetadataResult } from "../types/game";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((p: string) => p),
  Channel: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));

vi.mock("../utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    task();
    return () => {};
  },
}));

const { showToastMock, splashMock } = vi.hoisted(() => ({
  showToastMock: vi.fn(),
  splashMock: {
    visible: false,
    inline: false,
    record: null,
    open: vi.fn(),
    updateStatus: vi.fn(),
    updateLaunchStep: vi.fn(),
    close: vi.fn(),
  },
}));

vi.mock("./ToastContext", () => ({
  useToast: () => ({ showToast: showToastMock }),
}));

vi.mock("./SplashContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./SplashContext")>();
  return { ...actual, useSplash: () => splashMock };
});

const mockedInvoke = vi.mocked(invoke);

const SPLASH_KEY = "gamelib-show-splash";

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "game-a",
    name: "Alpha",
    path: "C:/games/alpha.exe",
    platform: "Local",
    installed: true,
    playTime: "0h",
    addedAt: 1_700_000_000_000,
    description: "Description",
    genres: ["Action", "RPG"],
    similarGames: [],
    metadataSource: "IGDB",
    ...overrides,
  };
}

function makeMeta(overrides: Partial<GameMetadataResult> = {}): GameMetadataResult {
  return {
    title: "Beta",
    description: "Enriched Beta",
    developer: "Dev",
    publisher: "Pub",
    releaseDate: null,
    genres: ["Action"],
    images: { icon: null, cover: null, hero: null, banner: null, logo: null },
    sourceUrl: "https://example.test/beta",
    sourceName: "IGDB",
    ...overrides,
  };
}

let loadedGames: Game[] = [];
let metadataResults: GameMetadataResult[] = [];
let metadataError: Error | null = null;
let launchHandler: () => Promise<unknown> = () => Promise.resolve("session-1");

function installInvokeMock() {
  mockedInvoke.mockImplementation((command: string, args?: unknown) => {
    switch (command) {
      case "load_games_summary":
        return Promise.resolve(loadedGames);
      case "get_game_detail": {
        const id = (args as { id?: string } | undefined)?.id;
        const base = loadedGames.find((game) => game.id === id);
        return Promise.resolve(
          base
            ? {
                ...base,
                screenshots: [`https://example.test/shot-${id}.png`],
              }
            : null,
        );
      }
      case "launch_game":
        return launchHandler();
      case "search_game_metadata":
        return metadataError ? Promise.reject(metadataError) : Promise.resolve(metadataResults);
      case "get_igdb_game_by_id":
        return Promise.resolve(null);
      case "sgdb_get_assets":
        return Promise.resolve(null);
      default:
        return Promise.resolve(null);
    }
  });
}

function Probe() {
  const { games, runningGameIds, launchGame, enqueueEnrich } = useGames();
  const gameA = games.find((g) => g.id === "game-a");
  const gameB = games.find((g) => g.id === "game-b");
  return (
    <div>
      <span data-testid="count">{games.length}</span>
      <span data-testid="running">{runningGameIds.join(",")}</span>
      <span data-testid="last-played">{String(gameA?.lastPlayed ?? "")}</span>
      <span data-testid="desc-a">{gameA?.description ?? ""}</span>
      <span data-testid="dev-b">{gameB?.developer ?? ""}</span>
      <button onClick={() => gameA && void launchGame(gameA)}>launch</button>
      <button
        onClick={() =>
          gameA &&
          void launchGame(gameA, {
            path: "C:/games/alpha-mod.exe",
            arguments: "-mod",
            runAsAdmin: true,
          })
        }
      >
        launch-extra
      </button>
      <button
        onClick={() =>
          gameA && void launchGame(gameA, { path: "C:/games/companion.exe" })
        }
      >
        launch-extra-noargs
      </button>
      <button onClick={() => gameB && enqueueEnrich({ id: gameB.id, name: gameB.name })}>
        enrich-b
      </button>
    </div>
  );
}

async function flush(ms = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

interface ActionsProbeStats {
  renders: number;
  latest: GameActions | null;
}

function ActionsProbe({ stats }: { stats: ActionsProbeStats }) {
  const actions = useGameActions();
  stats.renders += 1;
  stats.latest = actions;
  return (
    <button onClick={() => actions.updateGame("game-a", { description: "Patched A" })}>
      patch-a
    </button>
  );
}

function SelectedGameProbe({ stats }: { stats: { renders: number } }) {
  const selectedGameId = useSelectedGameId();
  stats.renders += 1;
  return <span data-testid="selected-id">{selectedGameId ?? "none"}</span>;
}

function SelectionControls() {
  const { setSelectedGameId } = useGameActions();
  return (
    <>
      <button onClick={() => setSelectedGameId("game-b")}>select-b</button>
      <button onClick={() => setSelectedGameId(null)}>select-none</button>
    </>
  );
}

function LibraryProbe() {
  const { games } = useGames();
  return <span data-testid="desc-a">{games.find((g) => g.id === "game-a")?.description ?? ""}</span>;
}

function WideGamesProbe({ stats }: { stats: { renders: number; latest?: ReturnType<typeof useGames> } }) {
  const value = useGames();
  stats.renders += 1;
  stats.latest = value;
  return null;
}

function DetailCacheProbe({ ids }: { ids: string[] }) {
  const { games, setSelectedGameId, loadGameDetail } = useGames();
  const shot = games.find((g) => g.id === "game-a")?.screenshots?.[0] ?? "none";
  return (
    <div>
      <span data-testid="detail-shot">{shot}</span>
      <button onClick={() => setSelectedGameId("game-a")}>select-a</button>
      <button
        onClick={() => {
          void Promise.all(ids.map((id) => loadGameDetail(id)));
        }}
      >
        load-all
      </button>
    </div>
  );
}

describe("GameProvider launch flow", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    // Keep the launch path focused: splash off unless a test turns it on.
    localStorage.setItem(SPLASH_KEY, "false");
    loadedGames = [];
    metadataResults = [];
    metadataError = null;
    launchHandler = () => Promise.resolve("session-1");
    showToastMock.mockReset();
    splashMock.open.mockReset();
    splashMock.updateStatus.mockReset();
    enrichAttemptsThisSession.clear();
    mockedInvoke.mockReset();
    installInvokeMock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("invokes launch_game with the full payload and marks the game running (happy path)", async () => {
    loadedGames = [makeGame()];
    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    await flush();

    expect(screen.getByTestId("count")).toHaveTextContent("1");
    expect(screen.getByTestId("running")).toHaveTextContent("");

    fireEvent.click(screen.getByText("launch"));
    await flush();

    expect(mockedInvoke).toHaveBeenCalledWith("launch_game", {
      gameId: "game-a",
      gameName: "Alpha",
      gamePath: "C:/games/alpha.exe",
      platform: "Local",
      steamAppId: null,
      gpuId: null,
      gpuName: null,
      gpuSelection: null,
      launchArguments: null,
      runAsAdmin: null,
      showSteamLaunchSelection: null,
      preLaunchScript: null,
      preLaunchAdmin: null,
      postExitScript: null,
      postExitAdmin: null,
      companionApps: null,
      bypassSteam: false,
    });

    // The game is registered as running with a fresh lastPlayed stamp.
    expect(screen.getByTestId("running")).toHaveTextContent("game-a");
    expect(Number(screen.getByTestId("last-played").textContent)).toBeGreaterThan(0);
    expect(showToastMock).toHaveBeenCalledWith(expect.any(String), "success");
  });

  it("launches an extra executable directly even for a Steam title", async () => {
    loadedGames = [makeGame({ platform: "Steam", steamAppId: 123 })];
    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    await flush();

    fireEvent.click(screen.getByText("launch-extra"));
    await flush();

    expect(mockedInvoke).toHaveBeenCalledWith(
      "launch_game",
      expect.objectContaining({
        gamePath: "C:/games/alpha-mod.exe",
        launchArguments: "-mod",
        bypassSteam: true,
      }),
    );
  });

  it("does not inherit the main game's launch arguments for an auxiliary exe", async () => {
    loadedGames = [makeGame({ launchArguments: "-beamng-game-flag" })];
    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    await flush();

    fireEvent.click(screen.getByText("launch-extra-noargs"));
    await flush();

    expect(mockedInvoke).toHaveBeenCalledWith(
      "launch_game",
      expect.objectContaining({
        gamePath: "C:/games/companion.exe",
        launchArguments: null,
      }),
    );
  });

  it("launches a chosen executable directly for a Rockstar or Ubisoft title", async () => {
    for (const overrides of [
      { platform: "Rockstar", rockstarTitleId: "title-1" },
      { platform: "Ubisoft", uplayGameId: "uplay-42" },
    ]) {
      cleanup();
      vi.mocked(invoke).mockClear();
      loadedGames = [makeGame(overrides)];
      render(
        <GameProvider>
          <Probe />
        </GameProvider>,
      );
      await flush();

      fireEvent.click(screen.getByText("launch-extra"));
      await flush();

      expect(mockedInvoke).not.toHaveBeenCalledWith(
        "rockstar_launch_game",
        expect.anything(),
      );
      expect(mockedInvoke).not.toHaveBeenCalledWith("uplay_launch_game", expect.anything());
      expect(mockedInvoke).toHaveBeenCalledWith(
        "launch_game",
        expect.objectContaining({
          gamePath: "C:/games/alpha-mod.exe",
          launchArguments: "-mod",
          bypassSteam: true,
        }),
      );
    }
  });

  it("surfaces a launch_game rejection and does not leave the game stuck running (error path)", async () => {    loadedGames = [makeGame({ lastPlayed: 1_600_000_000_000 })];
    localStorage.setItem(SPLASH_KEY, "true");
    launchHandler = () => Promise.reject(new Error("spawn failed"));

    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    await flush();
    fireEvent.click(screen.getByText("launch"));
    await flush();

    expect(showToastMock).toHaveBeenCalledWith(
      expect.stringContaining("spawn failed"),
      "error",
    );
    expect(splashMock.updateStatus).toHaveBeenCalledWith("error", "Error: spawn failed");
    // A failed launch registers no session, so no `game-exited` will ever
    // arrive — the app must ask the backend to un-hide the window itself.
    expect(mockedInvoke).toHaveBeenCalledWith("restore_main_window");
    expect(screen.getByTestId("running")).toHaveTextContent("");
    // A failed launch must not bump the game in the "Continue Playing" rail.
    expect(screen.getByTestId("last-played")).toHaveTextContent("1600000000000");

    // A second launch must actually reach the backend instead of bailing out
    // on a stale "already running" flag.
    launchHandler = () => Promise.resolve("session-2");
    showToastMock.mockClear();
    fireEvent.click(screen.getByText("launch"));
    await flush();

    const launchCalls = mockedInvoke.mock.calls.filter((c) => c[0] === "launch_game");
    expect(launchCalls).toHaveLength(2);
    expect(showToastMock).toHaveBeenCalledWith(expect.any(String), "success");
    expect(screen.getByTestId("running")).toHaveTextContent("game-a");
  });
});

describe("useEnrich isolation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    loadedGames = [];
    metadataResults = [];
    metadataError = null;
    launchHandler = () => Promise.resolve("session-1");
    showToastMock.mockReset();
    enrichAttemptsThisSession.clear();
    mockedInvoke.mockReset();
    installInvokeMock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("patches only the enriched game and leaves the other game untouched", async () => {
    const alpha = makeGame({ id: "game-a", name: "Alpha" });
    const beta = makeGame({ id: "game-b", name: "Beta", description: "" });
    const gamesRef = { current: [alpha, beta] };
    const updateGame = vi.fn();
    metadataResults = [makeMeta()];

    const { result } = renderHook(() =>
      useEnrich({ gamesRef, updateGame, loadGameDetail: vi.fn().mockResolvedValue(null) })
    );
    await act(async () => {
      await result.current.enrichGameMetadata("game-b", "Beta");
    });

    expect(updateGame).toHaveBeenCalledTimes(1);
    expect(updateGame.mock.calls[0][0]).toBe("game-b");
    expect(updateGame.mock.calls[0][1].developer).toBe("Dev");
    expect(updateGame.mock.calls.some((c) => c[0] === "game-a")).toBe(false);
    // The source array still carries the original Alpha record.
    expect(gamesRef.current[0]).toBe(alpha);
    expect(alpha.description).toBe("Description");
  });

  it("background enrichment of one game does not clobber another through GameProvider", async () => {
    loadedGames = [
      makeGame({ id: "game-a", name: "Alpha" }),
      makeGame({ id: "game-b", name: "Beta", description: "Original B" }),
    ];
    metadataResults = [makeMeta({ description: "Enriched Beta" })];

    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    await flush();
    expect(screen.getByTestId("count")).toHaveTextContent("2");
    expect(screen.getByTestId("desc-a")).toHaveTextContent("Description");

    fireEvent.click(screen.getByText("enrich-b"));
    await flush(400);

    expect(screen.getByTestId("dev-b")).toHaveTextContent("Dev");
    expect(screen.getByTestId("desc-a")).toHaveTextContent("Description");
  });

  it("leaves both games untouched when the metadata search rejects (error path)", async () => {
    const alpha = makeGame({ id: "game-a", name: "Alpha" });
    const beta = makeGame({ id: "game-b", name: "Beta", description: "" });
    const gamesRef = { current: [alpha, beta] };
    const updateGame = vi.fn();
    metadataError = new Error("igdb down");

    const { result } = renderHook(() =>
      useEnrich({ gamesRef, updateGame, loadGameDetail: vi.fn().mockResolvedValue(null) })
    );
    await act(async () => {
      await result.current.enrichGameMetadata("game-b", "Beta");
    });

    expect(updateGame).not.toHaveBeenCalled();
    expect(gamesRef.current[0]).toBe(alpha);
    expect(gamesRef.current[1]).toBe(beta);
  });
});

describe("useGameActions stability", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    localStorage.setItem(SPLASH_KEY, "false");
    loadedGames = [];
    metadataResults = [];
    metadataError = null;
    launchHandler = () => Promise.resolve("session-1");
    showToastMock.mockReset();
    enrichAttemptsThisSession.clear();
    mockedInvoke.mockReset();
    installInvokeMock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("does not re-render action-only consumers when the library changes", async () => {
    loadedGames = [
      makeGame({ id: "game-a", name: "Alpha", description: "Original A" }),
      makeGame({ id: "game-b", name: "Beta" }),
    ];
    const stats: ActionsProbeStats = { renders: 0, latest: null };

    render(
      <GameProvider>
        <ActionsProbe stats={stats} />
        <LibraryProbe />
      </GameProvider>,
    );
    await flush();

    const initialActions = stats.latest;
    expect(initialActions).not.toBeNull();
    const getGamesAction = initialActions!.getGames;
    expect(getGamesAction().find((game) => game.id === "game-a")?.description).toBe("Original A");
    const rendersAfterMount = stats.renders;

    fireEvent.click(screen.getByText("patch-a"));
    await flush();

    // The wide consumer sees the new library, so the update really happened…
    expect(screen.getByTestId("desc-a")).toHaveTextContent("Patched A");
    // …while the action-only consumer neither re-rendered nor got a new value.
    expect(stats.renders).toBe(rendersAfterMount);
    expect(stats.latest).toBe(initialActions);
    expect(stats.latest!.getGames).toBe(getGamesAction);
    expect(getGamesAction().find((game) => game.id === "game-a")?.description).toBe("Patched A");
  });

  it("does not re-render a selected-id-only consumer for unrelated library patches", async () => {
    loadedGames = [
      makeGame({ id: "game-a", name: "Alpha", description: "Original A" }),
      makeGame({ id: "game-b", name: "Beta" }),
    ];
    const selectedStats = { renders: 0 };
    const wideStats: { renders: number; latest?: ReturnType<typeof useGames> } = { renders: 0 };

    render(
      <GameProvider>
        <SelectedGameProbe stats={selectedStats} />
        <SelectionControls />
        <ActionsProbe stats={{ renders: 0, latest: null }} />
        <WideGamesProbe stats={wideStats} />
      </GameProvider>,
    );
    await flush();
    expect(screen.getByTestId("selected-id")).toHaveTextContent("none");
    for (let index = 0; index < 5; index += 1) await flush();
    const settledWideValue = wideStats.latest;
    await flush();
    expect(wideStats.latest).toBe(settledWideValue);
    const rendersAfterMount = selectedStats.renders;

    fireEvent.click(screen.getByText("patch-a"));
    await flush();
    await flush();
    const stableAfterPatch = wideStats.latest;
    await flush();
    expect(wideStats.latest).toBe(stableAfterPatch);
    expect(selectedStats.renders).toBe(rendersAfterMount);
    const wideRendersAfterPatch = wideStats.renders;
    const wideValueAfterPatch = wideStats.latest;

    fireEvent.click(screen.getByText("select-b"));
    expect(screen.getByTestId("selected-id")).toHaveTextContent("game-b");
    expect(selectedStats.renders).toBe(rendersAfterMount + 1);
    const before = wideValueAfterPatch as unknown as Record<string, unknown>;
    const after = wideStats.latest as unknown as Record<string, unknown>;
    expect(Object.keys(before).filter((key) => before[key] !== after[key])).toEqual([]);
    expect(wideStats.renders).toBe(wideRendersAfterPatch);

    fireEvent.click(screen.getByText("select-none"));
    expect(screen.getByTestId("selected-id")).toHaveTextContent("none");
    expect(selectedStats.renders).toBe(rendersAfterMount + 2);
    expect(wideStats.renders).toBe(wideRendersAfterPatch);
  });

  it("does not rerender a counts-only consumer for unrelated library patches", async () => {
    loadedGames = [
      makeGame({ id: "game-a", name: "Alpha", installed: true }),
      makeGame({ id: "game-b", name: "Beta", installed: false }),
    ];
    const renders = { n: 0 };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <GameProvider>{children}</GameProvider>
    );
    const { result } = renderHook(
      () => {
        renders.n += 1;
        const actions = useGameActions();
        return { counts: useLibraryCounts(), actions };
      },
      { wrapper },
    );
    await flush();
    expect(result.current.counts).toEqual({ total: 2, installed: 1 });
    const snapshot = result.current.counts;
    const rendersAfterHydration = renders.n;

    act(() => {
      result.current.actions.patchGames([
        {
          id: "game-a",
          patch: {
            coverArtUrl: "https://example.test/new-cover.png",
            description: "Metadata only",
            playTime: "3h",
          },
        },
      ]);
    });
    await flush(1);
    expect(result.current.counts).toBe(snapshot);
    expect(renders.n).toBe(rendersAfterHydration);

    act(() => {
      result.current.actions.patchGames([{ id: "game-b", patch: { installed: true } }]);
    });
    await flush(1);
    expect(result.current.counts).toEqual({ total: 2, installed: 2 });
    expect(result.current.counts).not.toBe(snapshot);
    expect(renders.n).toBe(rendersAfterHydration + 1);

    act(() => {
      result.current.actions.mergeGames([
        makeGame({ id: "game-c", name: "Gamma", installed: false }),
      ]);
    });
    await flush(1);
    expect(result.current.counts).toEqual({ total: 3, installed: 2 });
    expect(renders.n).toBe(rendersAfterHydration + 2);
  });

  it("keeps the title index stable across unrelated patches and refreshes on name changes", async () => {
    loadedGames = [
      makeGame({ id: "game-a", name: "Alpha", installed: true }),
      makeGame({ id: "game-b", name: "Pokémon™", installed: false }),
    ];
    const renders = { n: 0 };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <GameProvider>{children}</GameProvider>
    );
    const { result } = renderHook(
      () => {
        renders.n += 1;
        const actions = useGameActions();
        return { index: useLibraryTitleIndex(), actions };
      },
      { wrapper },
    );
    await flush();
    expect(result.current.index.byId.get("game-a")?.name).toBe("Alpha");
    expect(result.current.index.byTitle.get(normalizeTitle("pokemon"))?.id).toBe("game-b");
    const snapshot = result.current.index;
    const rendersAfterHydration = renders.n;

    act(() => {
      result.current.actions.patchGames([
        {
          id: "game-a",
          patch: {
            coverArtUrl: "https://example.test/new-cover.png",
            description: "Metadata only",
            playTime: "3h",
          },
        },
      ]);
    });
    await flush(1);
    expect(result.current.index).toBe(snapshot);
    expect(renders.n).toBe(rendersAfterHydration);

    act(() => {
      result.current.actions.patchGames([
        { id: "game-a", patch: { name: "Alpha Deluxe" } },
      ]);
    });
    await flush(1);
    expect(result.current.index).not.toBe(snapshot);
    expect(result.current.index.byId.get("game-a")?.name).toBe("Alpha Deluxe");
    expect(result.current.index.byTitle.get(normalizeTitle("alpha deluxe"))?.id).toBe("game-a");
    expect(result.current.index.byTitle.get(normalizeTitle("alpha"))).toBeUndefined();
    expect(renders.n).toBe(rendersAfterHydration + 1);

    act(() => {
      result.current.actions.patchGames([
        { id: "game-a", patch: { displayName: "Alpha Deluxe Remastered" } },
      ]);
    });
    await flush(1);
    expect(result.current.index.byId.get("game-a")?.displayName).toBe(
      "Alpha Deluxe Remastered",
    );
    expect(renders.n).toBe(rendersAfterHydration + 2);
  });
});

describe("GameProvider mergeGames", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <GameProvider>{children}</GameProvider>
  );

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    localStorage.setItem(SPLASH_KEY, "false");
    loadedGames = [];
    metadataResults = [];
    metadataError = null;
    launchHandler = () => Promise.resolve("session-1");
    showToastMock.mockReset();
    enrichAttemptsThisSession.clear();
    mockedInvoke.mockReset();
    installInvokeMock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("upserts a batch in one map while preserving untouched row identities", async () => {
    const a = makeGame({ id: "game-a", name: "Alpha" });
    const b = makeGame({ id: "game-b", name: "Beta" });
    const c = makeGame({ id: "game-c", name: "Gamma" });
    loadedGames = [a, b, c];
    const incomingA = makeGame({
      id: "game-a",
      name: "Alpha updated",
      screenshots: ["https://example.test/a.png"],
    });
    const incomingD = makeGame({
      id: "game-d",
      name: "Delta",
      screenshots: ["https://example.test/d.png"],
    });

    const { result } = renderHook(
      () => ({ games: useGames(), actions: useGameActions() }),
      { wrapper },
    );
    await flush();
    const mergeAction = result.current.actions.mergeGames;
    const wideMerge = result.current.games.mergeGames;

    act(() => {
      result.current.actions.mergeGames([incomingA, incomingD]);
    });

    expect(result.current.games.games.map((game) => game.id)).toEqual([
      "game-a",
      "game-b",
      "game-c",
      "game-d",
    ]);
    expect(result.current.games.games[0]).toBe(incomingA);
    expect(result.current.games.games[1]).toBe(b);
    expect(result.current.games.games[2]).toBe(c);
    expect(result.current.games.games[3]).toBe(incomingD);
    expect(result.current.games.isGameDetailLoaded("game-a")).toBe(true);
    expect(result.current.games.isGameDetailLoaded("game-d")).toBe(true);
    expect(result.current.actions.mergeGames).toBe(mergeAction);
    expect(result.current.games.mergeGames).toBe(wideMerge);
  });

  it("marks the incoming batch detail-loaded before one pinned eviction pass", async () => {
    const ids = ["game-a", ...Array.from({ length: 17 }, (_, index) => `game-${index + 1}`)];
    loadedGames = ids.map((id) => makeGame({ id, name: id }));
    const incoming = ids.map((id) =>
      makeGame({ id, name: id, screenshots: [`https://example.test/${id}.png`] }),
    );

    const { result } = renderHook(
      () => ({ games: useGames(), actions: useGameActions() }),
      { wrapper },
    );
    await flush();
    act(() => {
      result.current.games.setSelectedGameId("game-a");
    });
    await flush();
    act(() => {
      result.current.actions.mergeGames(incoming);
    });

    const byId = new Map(result.current.games.games.map((game) => [game.id, game]));
    expect(byId.get("game-a")?.screenshots).toEqual(["https://example.test/game-a.png"]);
    expect(byId.get("game-1")?.screenshots).toBeUndefined();
    expect(byId.get("game-10")?.screenshots).toBeUndefined();
    expect(byId.get("game-11")?.screenshots).toEqual(["https://example.test/game-11.png"]);
    expect(result.current.games.isGameDetailLoaded("game-a")).toBe(true);
    expect(result.current.games.isGameDetailLoaded("game-1")).toBe(false);
    expect(result.current.games.isGameDetailLoaded("game-11")).toBe(true);
  });
});

describe("GameProvider patchGames", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <GameProvider>{children}</GameProvider>
  );

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    localStorage.setItem(SPLASH_KEY, "false");
    loadedGames = [];
    metadataResults = [];
    metadataError = null;
    launchHandler = () => Promise.resolve("session-1");
    showToastMock.mockReset();
    enrichAttemptsThisSession.clear();
    mockedInvoke.mockReset();
    installInvokeMock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("applies per-row patches in one map and preserves unchanged identities", async () => {
    const a = makeGame({ id: "game-a", name: "Alpha" });
    const b = makeGame({ id: "game-b", name: "Beta", description: "Unchanged" });
    const c = makeGame({ id: "game-c", name: "Gamma" });
    loadedGames = [a, b, c];

    const { result } = renderHook(
      () => ({ games: useGames(), actions: useGameActions() }),
      { wrapper },
    );
    await flush();
    const patchAction = result.current.actions.patchGames;
    const widePatch = result.current.games.patchGames;
    mockedInvoke.mockClear();

    act(() => {
      result.current.actions.patchGames([
        { id: "game-a", patch: { name: "Alpha updated" } },
        { id: "game-a", patch: { description: "Combined duplicate patch" } },
        { id: "game-b", patch: { description: "Unchanged" } },
        { id: "game-c", patch: { favorite: true } },
        { id: "missing", patch: { installed: false } },
      ]);
    });

    const [nextA, nextB, nextC] = result.current.games.games;
    expect(result.current.games.games).toHaveLength(3);
    expect(nextA).not.toBe(a);
    expect(nextA).toMatchObject({
      name: "Alpha updated",
      description: "Combined duplicate patch",
    });
    expect(nextB).toBe(b);
    expect(nextC).not.toBe(c);
    expect(nextC.favorite).toBe(true);
    expect(result.current.actions.patchGames).toBe(patchAction);
    expect(result.current.games.patchGames).toBe(widePatch);

    await flush(500);
    expect(
      mockedInvoke.mock.calls.filter(([command]) => command === "rebuild_watcher_index"),
    ).toHaveLength(1);
  });

  it("only rebuilds the watcher for fields it matches on", async () => {
    loadedGames = [makeGame({ id: "game-a", name: "Alpha" })];
    const wrapper = ({ children }: { children: ReactNode }) => (
      <GameProvider>{children}</GameProvider>
    );
    const { result } = renderHook(
      () => ({ games: useGames(), actions: useGameActions() }),
      { wrapper },
    );
    await flush(500);
    mockedInvoke.mockClear();

    result.current.actions.updateGame("game-a", { description: "Metadata only" });
    await flush(500);
    expect(
      mockedInvoke.mock.calls.filter(([command]) => command === "rebuild_watcher_index"),
    ).toHaveLength(0);

    result.current.actions.updateGame("game-a", { path: "C:/new/alpha.exe" });
    await flush(500);
    expect(
      mockedInvoke.mock.calls.filter(([command]) => command === "rebuild_watcher_index"),
    ).toHaveLength(1);
  });

  it("does not promote partially patched summary rows to detail-loaded", async () => {
    const a = makeGame({ id: "game-a", name: "Alpha" });
    const b = makeGame({ id: "game-b", name: "Beta" });
    loadedGames = [a, b];

    const { result } = renderHook(
      () => ({ games: useGames(), actions: useGameActions() }),
      { wrapper },
    );
    await flush();
    await act(async () => {
      await result.current.games.loadGameDetail("game-a");
    });
    expect(result.current.games.isGameDetailLoaded("game-a")).toBe(true);
    expect(result.current.games.isGameDetailLoaded("game-b")).toBe(false);

    act(() => {
      result.current.actions.patchGames([
        { id: "game-a", patch: { description: "Edited full row" } },
        { id: "game-b", patch: { favorite: true, screenshots: ["partial-only"] } },
      ]);
    });

    expect(result.current.games.isGameDetailLoaded("game-a")).toBe(true);
    expect(result.current.games.isGameDetailLoaded("game-b")).toBe(false);
    expect(result.current.games.games.find((game) => game.id === "game-b")).toMatchObject({
      favorite: true,
      screenshots: ["partial-only"],
    });
  });
});

describe("detail cache residency", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    localStorage.setItem(SPLASH_KEY, "false");
    loadedGames = [];
    metadataResults = [];
    metadataError = null;
    launchHandler = () => Promise.resolve("session-1");
    showToastMock.mockReset();
    splashMock.open.mockReset();
    splashMock.updateStatus.mockReset();
    enrichAttemptsThisSession.clear();
    mockedInvoke.mockReset();
    installInvokeMock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("does not sweep metadata for the whole library on hydration", async () => {
    loadedGames = [makeGame({ description: "", genres: [], similarGames: [] })];

    render(
      <GameProvider>
        <LibraryProbe />
      </GameProvider>,
    );
    // Long enough to cover the old launch-time enrichment queue (and its
    // first network request) if it came back.
    await flush(1_000);

    const searches = mockedInvoke.mock.calls.filter(
      ([command]) => command === "search_game_metadata",
    );
    expect(searches).toHaveLength(0);
  });

  it("keeps the open game's screenshots when other details load past the cache cap", async () => {
    const ids = ["game-a", ...Array.from({ length: 17 }, (_, index) => `game-${index + 1}`)];
    loadedGames = ids.map((id) => makeGame({ id, name: id }));

    render(
      <GameProvider>
        <DetailCacheProbe ids={ids} />
      </GameProvider>,
    );
    await flush();

    fireEvent.click(screen.getByText("select-a"));
    await flush();
    fireEvent.click(screen.getByText("load-all"));
    await flush(100);

    // 18 detail loads against an 8-entry cache: the selected game must not be
    // the one evicted, or its media section would vanish while it is open.
    expect(screen.getByTestId("detail-shot")).toHaveTextContent("shot-game-a.png");
  });
});

describe("GameProvider detail requests", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <GameProvider>{children}</GameProvider>
  );

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    localStorage.setItem(SPLASH_KEY, "false");
    loadedGames = [];
    metadataResults = [];
    metadataError = null;
    launchHandler = () => Promise.resolve("session-1");
    showToastMock.mockReset();
    enrichAttemptsThisSession.clear();
    mockedInvoke.mockReset();
    installInvokeMock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("coalesces concurrent detail requests and normalizes the shared result", async () => {
    loadedGames = [makeGame()];
    let resolveDetail!: (game: Game | null) => void;
    const detail = new Promise<Game | null>((resolve) => {
      resolveDetail = resolve;
    });
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "get_game_detail") return detail;
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useGames(), { wrapper });
    await flush();

    let first!: Promise<Game | null>;
    let second!: Promise<Game | null>;
    await act(async () => {
      first = result.current.loadGameDetail("game-a");
      second = result.current.loadGameDetail("game-a");
      await Promise.resolve();
    });

    expect(second).toBe(first);
    expect(mockedInvoke.mock.calls.filter(([command]) => command === "get_game_detail")).toHaveLength(1);

    const full = makeGame({
      coverArtUrl: "http://asset.localhost/cover.png",
      screenshots: ["https://example.test/full.png"],
    });
    await act(async () => {
      resolveDetail(full);
      expect(await first).toEqual({
        ...full,
        coverArtUrl: "giasset://local/cover.png",
      });
    });

    expect(result.current.isGameDetailLoaded("game-a")).toBe(true);
    expect(result.current.games[0].screenshots).toEqual(["https://example.test/full.png"]);
    expect(result.current.games[0].coverArtUrl).toBe("giasset://local/cover.png");
  });

  const inFlightMutations: Array<{
    label: string;
    patch: Partial<Game>;
    verify: (game: Game) => void;
  }> = [
    {
      label: "scalar edits",
      patch: { name: "Renamed locally", favorite: true },
      verify: (game) => {
        expect(game.name).toBe("Renamed locally");
        expect(game.favorite).toBe(true);
      },
    },
    {
      label: "scalar clears",
      patch: { description: undefined },
      verify: (game) => {
        expect(game.description).toBeUndefined();
      },
    },
    {
      label: "session updates",
      patch: { lastPlayed: 1_800_000_000_000, playTime: "2h" },
      verify: (game) => {
        expect(game.lastPlayed).toBe(1_800_000_000_000);
        expect(game.playTime).toBe("2h");
      },
    },
  ];

  it.each(inFlightMutations)("rebases detail over $label made while loading", async ({ patch, verify }) => {
    loadedGames = [makeGame({ description: "Original description" })];
    let resolveDetail!: (game: Game | null) => void;
    const detail = new Promise<Game | null>((resolve) => {
      resolveDetail = resolve;
    });
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "get_game_detail") return detail;
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useGames(), { wrapper });
    await flush();

    let request!: Promise<Game | null>;
    await act(async () => {
      request = result.current.loadGameDetail("game-a");
      await Promise.resolve();
    });
    act(() => {
      result.current.updateGame("game-a", patch);
    });
    await flush();

    const full = makeGame({
      name: "Older detail name",
      description: "Older detail description",
      screenshots: ["https://example.test/rebased.png"],
      compatibility: { enabled: true },
    });
    let merged: Game | null = null;
    await act(async () => {
      resolveDetail(full);
      merged = await request;
    });

    expect(merged).not.toBeNull();
    verify(merged!);
    expect(merged!.screenshots).toEqual(["https://example.test/rebased.png"]);
    expect(merged!.compatibility).toEqual({ enabled: true });
    verify(result.current.games[0]);
    expect(result.current.games[0].screenshots).toEqual(["https://example.test/rebased.png"]);
  });

  it("clears a failed request so the next caller retries", async () => {
    loadedGames = [makeGame()];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let attempts = 0;
    const full = makeGame({ screenshots: ["https://example.test/retry.png"] });
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "get_game_detail") {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("detail unavailable"))
          : Promise.resolve(full);
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useGames(), { wrapper });
    await flush();

    await act(async () => {
      expect(await result.current.loadGameDetail("game-a")).toBeNull();
    });
    expect(result.current.isGameDetailLoaded("game-a")).toBe(false);

    await act(async () => {
      expect(await result.current.loadGameDetail("game-a")).toEqual(full);
    });
    expect(attempts).toBe(2);
    expect(result.current.isGameDetailLoaded("game-a")).toBe(true);
    warn.mockRestore();
  });

  it("preserves null results without marking the game detail-loaded", async () => {
    loadedGames = [makeGame()];
    mockedInvoke.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "get_game_detail") return Promise.resolve(null);
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useGames(), { wrapper });
    await flush();

    await act(async () => {
      expect(await result.current.loadGameDetail("game-a")).toBeNull();
      expect(await result.current.loadGameDetail("game-a")).toBeNull();
    });

    expect(mockedInvoke.mock.calls.filter(([command]) => command === "get_game_detail")).toHaveLength(2);
    expect(result.current.isGameDetailLoaded("game-a")).toBe(false);
  });

  it("refreshes LRU recency when a resident detail is touched", async () => {
    const ids = ["game-a", ...Array.from({ length: 17 }, (_, index) => `game-${index + 1}`)];
    loadedGames = ids.map((id) => makeGame({ id, name: id }));

    const { result } = renderHook(() => useGames(), { wrapper });
    await flush();

    for (const id of ids.slice(0, 17)) {
      await act(async () => {
        await result.current.loadGameDetail(id);
      });
    }
    // Touch the oldest resident entry, then force one more eviction.
    await act(async () => {
      await result.current.loadGameDetail("game-a");
      await result.current.loadGameDetail(ids[17]);
    });

    expect(result.current.games.find((game) => game.id === "game-a")?.screenshots).toEqual([
      "https://example.test/shot-game-a.png",
    ]);
    expect(result.current.games.find((game) => game.id === "game-1")?.screenshots).toBeUndefined();
  });
});
