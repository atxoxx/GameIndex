import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  updateShow: false,
  updateStatus: "idle",
  setupImported: false,
  updateImported: false,
  invoke: vi.fn(),
  revealTasks: new Set<() => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));

vi.mock("react-router-dom", () => ({
  HashRouter: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/ThemeContext", () => ({
  ThemeProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/LanguageContext", () => ({
  LanguageProvider: ({ children }: { children: unknown }) => children,
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("./context/ToastContext", () => ({
  ToastProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/UpdateContext", () => ({
  UpdateProvider: ({ children }: { children: unknown }) => children,
  useUpdate: () => ({ showModal: h.updateShow, status: h.updateStatus }),
}));
vi.mock("./context/SplashContext", () => ({
  SplashProvider: ({ children }: { children: unknown }) => children,
  useSplash: () => ({ inline: false }),
}));
vi.mock("./context/GameContext", () => ({
  GameProvider: ({ children }: { children: unknown }) => children,
  useGames: () => ({ gamesHydrated: false }),
}));
vi.mock("./context/ActivityContext", () => ({
  ActivityProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/AchievementContext", () => ({
  AchievementProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/DensityContext", () => ({
  DensityProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/LibraryFilterContext", () => ({
  LibraryFilterProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/ShelfContext", () => ({
  ShelfProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/WishlistContext", () => ({
  WishlistProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/NewsContext", () => ({
  NewsProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/SourceContext", () => ({
  SourceProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/DownloadContext", () => ({
  DownloadProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/SavesContext", () => ({
  SavesProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/SettingsContext", () => ({
  SettingsProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/SessionNotesContext", () => ({
  SessionNotesProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/BigScreenContext", () => ({
  BigScreenProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/BigScreenPrefsContext", () => ({
  BigScreenPrefsProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/PresenceContext", () => ({
  PresenceProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./context/ServiceHealthContext", () => ({
  ServiceHealthProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./sync/friends/FriendsSyncProvider", () => ({
  FriendsSyncProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./sync/stores/StoreSyncContext", () => ({
  StoreSyncProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./components/WindowReveal", () => ({ default: () => null }));
vi.mock("./components/LaunchSplashBridge", () => ({ default: () => null }));
vi.mock("./components/downloads/BandwidthRecorder", () => ({ default: () => null }));
vi.mock("./components/ThemeAccentSync", () => ({ ThemeAccentSync: () => null }));
vi.mock("./components/ui/UpdateNotification", () => ({ UpdateNotification: () => null }));
vi.mock("./components/GamePopoutBridge", () => ({ default: () => null }));
vi.mock("./components/AppNavigationBridge", () => ({ default: () => null }));
vi.mock("./hooks/useDiscordPresence", () => ({ useDiscordPresence: vi.fn() }));
vi.mock("./hooks/useTrayNavigation", () => ({ useTrayNavigation: vi.fn() }));
vi.mock("./hooks/useTrayStrings", () => ({ useTrayStrings: vi.fn() }));
vi.mock("./utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    h.revealTasks.add(task);
    return () => h.revealTasks.delete(task);
  },
}));
vi.mock("./components/setup/SetupWizard", () => {
  h.setupImported = true;
  return { default: () => "setup-wizard" };
});
vi.mock("./components/ui/UpdateModal", () => {
  h.updateImported = true;
  return { UpdateModal: () => "update-modal" };
});

import { ShellProviders } from "./AppProviders";
import { useSetupWizard } from "./context/SetupWizardContext";

function SetupControls() {
  const { isOpen, openWizard, closeWizard } = useSetupWizard();
  return (
    <>
      <button type="button" onClick={openWizard}>open-setup</button>
      <button type="button" onClick={closeWizard}>close-setup</button>
      <span data-testid="setup-open">{String(isOpen)}</span>
    </>
  );
}

function shell() {
  return (
    <ShellProviders>
      <span>shell</span>
      <SetupControls />
    </ShellProviders>
  );
}

describe("ShellProviders lazy modals", () => {
  beforeEach(() => {
    h.updateShow = false;
    h.updateStatus = "idle";
    h.revealTasks.clear();
    h.invoke.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => cleanup());

  it("imports each modal chunk only while its surface is visible", async () => {
    const { rerender } = render(shell());
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText("shell")).toBeInTheDocument();
    expect(screen.getByTestId("setup-open")).toHaveTextContent("false");
    expect(h.setupImported).toBe(false);
    expect(h.updateImported).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "open-setup" }));
    expect(await screen.findByText(/setup-wizard/)).toBeInTheDocument();
    expect(h.setupImported).toBe(true);
    expect(h.updateImported).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "close-setup" }));
    h.updateShow = true;
    h.updateStatus = "idle";
    rerender(shell());
    expect(screen.queryByText(/setup-wizard/)).not.toBeInTheDocument();
    expect(h.updateImported).toBe(false);

    h.updateStatus = "available";
    rerender(shell());
    expect(await screen.findByText(/update-modal/)).toBeInTheDocument();
    expect(h.updateImported).toBe(true);

    h.updateStatus = "up-to-date";
    rerender(shell());
    expect(screen.queryByText(/update-modal/)).not.toBeInTheDocument();
  });
});
