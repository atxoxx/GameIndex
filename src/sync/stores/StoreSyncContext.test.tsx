import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  hydrated: true,
  syncIntervalMinutes: 0,
  revealTasks: new Set<() => void>(),
  useSteamIntegration: vi.fn(),
  useEpicIntegration: vi.fn(),
  useGogIntegration: vi.fn(),
  steamSync: vi.fn(),
  epicSync: vi.fn(),
  gogSync: vi.fn(),
}));

vi.mock("../../context/SettingsContext", () => ({
  useSettings: () => ({ syncIntervalMinutes: h.syncIntervalMinutes }),
}));
vi.mock("../../context/GameContext", () => ({
  useGamesHydrated: () => h.hydrated,
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../pages/settings/useSteamIntegration", () => ({
  useSteamIntegration: h.useSteamIntegration,
}));
vi.mock("../../pages/settings/useEpicIntegration", () => ({
  useEpicIntegration: h.useEpicIntegration,
}));
vi.mock("../../pages/settings/useGogIntegration", () => ({
  useGogIntegration: h.useGogIntegration,
}));
vi.mock("../../state/notificationStore", () => ({ pushNotification: vi.fn() }));
vi.mock("../../state/taskStore", () => ({ startTask: vi.fn() }));
vi.mock("../../utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    h.revealTasks.add(task);
    return () => h.revealTasks.delete(task);
  },
}));

import { StoreSyncProvider, useStoreSync } from "./StoreSyncContext";

function revealShell() {
  const tasks = [...h.revealTasks];
  h.revealTasks.clear();
  act(() => {
    for (const task of tasks) task();
  });
}

function DemandProbe() {
  useStoreSync();
  return null;
}

describe("StoreSyncProvider activation", () => {
  beforeEach(() => {
    h.hydrated = true;
    h.syncIntervalMinutes = 0;
    h.revealTasks.clear();
    h.steamSync.mockReset().mockResolvedValue(undefined);
    h.epicSync.mockReset().mockResolvedValue(undefined);
    h.gogSync.mockReset().mockResolvedValue(undefined);
    h.useSteamIntegration.mockReset().mockImplementation(() => ({
      steamAuthReady: true,
      steamAuth: { isAuthenticated: true },
      steamSettings: { autoSyncOnLaunch: true },
      isSteamLoggingIn: false,
      isSyncing: false,
      syncProgress: null,
      lastStatus: null,
      cancelSync: vi.fn(),
      handleSyncNow: h.steamSync,
    }));
    h.useEpicIntegration.mockReset().mockImplementation(() => ({
      epicAuth: { isAuthenticated: false },
      isEpicLoggingIn: false,
      isEpicSyncing: false,
      syncProgress: null,
      lastStatus: null,
      cancelSync: vi.fn(),
      handleEpicSync: h.epicSync,
    }));
    h.useGogIntegration.mockReset().mockImplementation(() => ({
      gogAuth: { isAuthenticated: false },
      isGogLoggingIn: false,
      isGogSyncing: false,
      syncProgress: null,
      lastStatus: null,
      cancelSync: vi.fn(),
      handleGogSync: h.gogSync,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps integration effects inactive until shell reveal", async () => {
    render(
      <StoreSyncProvider>
        <span>shell</span>
      </StoreSyncProvider>,
    );

    expect(h.useSteamIntegration).toHaveBeenLastCalledWith(false);
    expect(h.useEpicIntegration).toHaveBeenLastCalledWith(false);
    expect(h.useGogIntegration).toHaveBeenLastCalledWith(false);
    expect(h.steamSync).not.toHaveBeenCalled();

    revealShell();

    await waitFor(() => expect(h.steamSync).toHaveBeenCalledOnce());
    expect(h.useSteamIntegration).toHaveBeenLastCalledWith(true);
    expect(h.useEpicIntegration).toHaveBeenLastCalledWith(true);
    expect(h.useGogIntegration).toHaveBeenLastCalledWith(true);
  });

  it("activates on first consumer demand without waiting for reveal", async () => {
    render(
      <StoreSyncProvider>
        <DemandProbe />
      </StoreSyncProvider>,
    );

    await waitFor(() => expect(h.steamSync).toHaveBeenCalledOnce());
    expect(h.useSteamIntegration).toHaveBeenLastCalledWith(true);

    revealShell();
    expect(h.steamSync).toHaveBeenCalledOnce();
  });

  it("preserves the context value identity when store slices are unchanged", async () => {
    const steam = {
      steamAuthReady: true,
      steamAuth: { isAuthenticated: true },
      steamSettings: { autoSyncOnLaunch: true },
      isSteamLoggingIn: false,
      isSyncing: false,
      syncProgress: null,
      lastStatus: null,
      cancelSync: vi.fn(),
      handleSyncNow: h.steamSync,
    };
    const epic = {
      epicAuth: { isAuthenticated: false },
      isEpicLoggingIn: false,
      isEpicSyncing: false,
      syncProgress: null,
      lastStatus: null,
      cancelSync: vi.fn(),
      handleEpicSync: h.epicSync,
    };
    const gog = {
      gogAuth: { isAuthenticated: false },
      isGogLoggingIn: false,
      isGogSyncing: false,
      syncProgress: null,
      lastStatus: null,
      cancelSync: vi.fn(),
      handleGogSync: h.gogSync,
    };
    h.useSteamIntegration.mockReturnValue(steam);
    h.useEpicIntegration.mockReturnValue(epic);
    h.useGogIntegration.mockReturnValue(gog);

    const observed: unknown[] = [];
    function IdentityProbe() {
      observed.push(useStoreSync());
      return null;
    }
    const tree = () => (
      <StoreSyncProvider>
        <IdentityProbe />
      </StoreSyncProvider>
    );

    const { rerender } = render(tree());
    await waitFor(() => expect(h.steamSync).toHaveBeenCalledOnce());
    const initialValue = observed.at(-1);
    const hookCallsBefore = h.useSteamIntegration.mock.calls.length;
    observed.length = 0;

    h.hydrated = false;
    rerender(tree());

    expect(h.useSteamIntegration.mock.calls.length).toBeGreaterThan(hookCallsBefore);
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.at(-1)).toBe(initialValue);
    expect(new Set(observed).size).toBe(1);
  });

  it("does not install the background interval before activation", async () => {
    vi.useFakeTimers();
    h.syncIntervalMinutes = 1;
    render(
      <StoreSyncProvider>
        <span>shell</span>
      </StoreSyncProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.steamSync).not.toHaveBeenCalled();

    revealShell();
    h.steamSync.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.steamSync).toHaveBeenCalledWith(undefined, { silent: true });
  });

  it("cancels reveal activation when unmounted", () => {
    const { unmount } = render(
      <StoreSyncProvider>
        <span>shell</span>
      </StoreSyncProvider>,
    );
    expect(h.revealTasks.size).toBe(1);

    unmount();
    expect(h.revealTasks.size).toBe(0);
    revealShell();
    expect(h.steamSync).not.toHaveBeenCalled();
  });
});
