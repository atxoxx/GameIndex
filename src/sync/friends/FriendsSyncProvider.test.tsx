import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  revealTasks: new Set<() => void>(),
  initNostrKeys: vi.fn(),
  identityReady: vi.fn(() => true),
  engineConstruct: vi.fn(),
  engineStart: vi.fn(),
  engineStop: vi.fn(),
  engineResume: vi.fn(),
  setSharedGames: vi.fn(),
  subscribeStatus: vi.fn(() => vi.fn()),
  getStatus: vi.fn(() => ({
    phase: "idle",
    manualSync: "idle",
    manualSyncFinishedAt: null,
    relayStatus: {},
    lastSyncedAt: null,
    lastError: null,
    pendingPublish: 0,
    peers: {},
  })),
}));

vi.mock("../../context/GameContext", () => ({
  useGames: () => ({ games: [] }),
}));
vi.mock("../../context/AchievementContext", () => ({
  useAchievementOverview: () => ({ summaries: {} }),
}));
vi.mock("../../utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    h.revealTasks.add(task);
    return () => h.revealTasks.delete(task);
  },
}));
vi.mock("./engine", () => ({
  FriendsSyncEngine: class {
    constructor() {
      h.engineConstruct();
    }
    subscribeStatus = h.subscribeStatus;
    getStatus = h.getStatus;
    setSharedGames = h.setSharedGames;
    start = h.engineStart;
    stop = h.engineStop;
    resume = h.engineResume;
    requestPublish = vi.fn();
  },
}));
vi.mock("./relay", () => ({ createRelayPort: vi.fn(() => ({})) }));
vi.mock("./adapter", () => ({ createFriendsSyncAdapter: vi.fn(() => ({})) }));
vi.mock("../../pages/friendsStorage", () => ({
  isNostrIdentityReady: h.identityReady,
  initNostrKeys: h.initNostrKeys,
}));

type FriendsModule = typeof import("./FriendsSyncProvider");
let FriendsSyncProvider: FriendsModule["FriendsSyncProvider"];
let useFriendsSync: FriendsModule["useFriendsSync"];

async function revealShell() {
  const tasks = [...h.revealTasks];
  h.revealTasks.clear();
  await act(async () => {
    for (const task of tasks) task();
    await Promise.resolve();
  });
}

describe("FriendsSyncProvider boot scheduling", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ FriendsSyncProvider, useFriendsSync } = await import("./FriendsSyncProvider"));
    h.revealTasks.clear();
    h.initNostrKeys.mockReset().mockResolvedValue(undefined);
    h.identityReady.mockReset().mockReturnValue(true);
    h.engineConstruct.mockReset();
    h.engineStart.mockReset();
    h.engineStop.mockReset();
    h.engineResume.mockReset();
    h.setSharedGames.mockReset();
    h.subscribeStatus.mockClear();
    h.getStatus.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("does not load the engine, storage or identity before shell reveal", async () => {
    render(
      <FriendsSyncProvider>
        <span>shell</span>
      </FriendsSyncProvider>,
    );

    expect(h.revealTasks.size).toBe(1);
    expect(h.initNostrKeys).not.toHaveBeenCalled();
    expect(h.engineStart).not.toHaveBeenCalled();

    await revealShell();

    await waitFor(() => expect(h.engineStart).toHaveBeenCalledOnce());
    expect(h.initNostrKeys).not.toHaveBeenCalled();
  });

  it("activates for an early consumer and coalesces demand, reveal and StrictMode", async () => {
    function Consumer() {
      useFriendsSync();
      return <span>friends</span>;
    }

    render(
      <StrictMode>
        <FriendsSyncProvider>
          <Consumer />
        </FriendsSyncProvider>
      </StrictMode>,
    );

    await waitFor(() => expect(h.engineStart).toHaveBeenCalledOnce());
    expect(h.engineConstruct).toHaveBeenCalledOnce();
    expect(h.subscribeStatus).toHaveBeenCalledOnce();

    await revealShell();

    expect(h.engineStart).toHaveBeenCalledOnce();
    expect(h.engineConstruct).toHaveBeenCalledOnce();
    expect(h.subscribeStatus).toHaveBeenCalledOnce();
  });

  it("cancels boot when unmounted before reveal", async () => {
    const { unmount } = render(
      <FriendsSyncProvider>
        <span>shell</span>
      </FriendsSyncProvider>,
    );
    unmount();
    await revealShell();

    expect(h.initNostrKeys).not.toHaveBeenCalled();
    expect(h.engineStart).not.toHaveBeenCalled();
  });

  it("hydrates a missing identity before starting relays", async () => {
    h.identityReady.mockReturnValueOnce(false).mockReturnValue(true);
    render(
      <FriendsSyncProvider>
        <span>shell</span>
      </FriendsSyncProvider>,
    );

    await revealShell();

    await waitFor(() => expect(h.initNostrKeys).toHaveBeenCalledOnce());
    await waitFor(() => expect(h.engineStart).toHaveBeenCalledOnce());
  });

  it("retries a transient identity failure and starts after recovery", async () => {
    vi.useFakeTimers();
    h.identityReady.mockReturnValueOnce(false).mockReturnValue(true);
    h.initNostrKeys
      .mockRejectedValueOnce(new Error("keychain temporarily locked"))
      .mockResolvedValueOnce(undefined);
    render(
      <FriendsSyncProvider>
        <span>shell</span>
      </FriendsSyncProvider>,
    );

    await revealShell();
    expect(h.engineStart).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(h.initNostrKeys).toHaveBeenCalledTimes(2);
    expect(h.engineStart).toHaveBeenCalledOnce();
  });

  it("surfaces a terminal identity failure without starting relays", async () => {
    vi.useFakeTimers();
    h.identityReady.mockReturnValue(false);
    h.initNostrKeys.mockRejectedValue(new Error("key store unavailable"));
    function Consumer() {
      const { status } = useFriendsSync();
      return <span>{status.lastError}</span>;
    }
    render(
      <FriendsSyncProvider>
        <Consumer />
      </FriendsSyncProvider>,
    );

    await revealShell();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250 + 1_000 + 3_000);
    });

    expect(h.initNostrKeys).toHaveBeenCalledTimes(4);
    expect(h.engineStart).not.toHaveBeenCalled();
    expect(screen.getByText("key store unavailable")).toBeInTheDocument();
  });

  it("resumes live sync when the window becomes visible", async () => {
    render(
      <FriendsSyncProvider>
        <span>shell</span>
      </FriendsSyncProvider>,
    );
    await revealShell();
    await waitFor(() => expect(h.engineStart).toHaveBeenCalledOnce());

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(h.engineResume).toHaveBeenCalledOnce();
  });
});
