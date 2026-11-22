import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("./LanguageContext", async () => {
  const { translate } = await import("../i18n");
  return {
    useLanguage: () => ({
      language: "en",
      setLanguage: async () => {},
      languages: [],
      t: (key: string, vars?: Record<string, unknown>) => translate(key, "en", vars),
    }),
  };
});

import { render, screen, fireEvent, act, cleanup, renderHook } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { GameProvider, useGameActions, useGames, type GameActions } from "./GameContext";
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

function LibraryProbe() {
  const { games } = useGames();
  return <span data-testid="desc-a">{games.find((g) => g.id === "game-a")?.description ?? ""}</span>;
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
    const rendersAfterMount = stats.renders;

    fireEvent.click(screen.getByText("patch-a"));
    await flush();

    // The wide consumer sees the new library, so the update really happened…
    expect(screen.getByTestId("desc-a")).toHaveTextContent("Patched A");
    // …while the action-only consumer neither re-rendered nor got a new value.
    expect(stats.renders).toBe(rendersAfterMount);
    expect(stats.latest).toBe(initialActions);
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

    // 18 detail loads against a 16-entry cache: the selected game must not be
    // the one evicted, or its media section would vanish while it is open.
    expect(screen.getByTestId("detail-shot")).toHaveTextContent("shot-game-a.png");
  });
});
