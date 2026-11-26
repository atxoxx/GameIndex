import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  SettingsProvider,
  useNavbarSettings,
  useSettings,
} from "./SettingsContext";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

const navbarRender = vi.fn();

function NavbarConsumer() {
  const settings = useNavbarSettings();
  navbarRender();
  return (
    <span data-testid="navbar">
      {settings.navbarMode}:{String(settings.showNavbarNowPlaying)}
    </span>
  );
}

function Controls() {
  const settings = useSettings();
  return (
    <div>
      <span data-testid="ready">{String(settings.ready)}</span>
      <button type="button" onClick={() => settings.setUiSoundVolume(40)}>
        unrelated
      </button>
      <button type="button" onClick={() => settings.setNavbarMode("full")}>
        full navbar
      </button>
      <button type="button" onClick={() => settings.setShowNavbarNowPlaying(false)}>
        hide now playing
      </button>
    </div>
  );
}

beforeEach(() => {
  localStorage.clear();
  navbarRender.mockClear();
  invokeMock.mockReset().mockImplementation(async (command: string) => {
    switch (command) {
      case "get_platform":
        return "windows";
      case "get_launcher_settings":
        return {
          closeToTrayEnabled: false,
          minimizeOnLaunchEnabled: false,
          restoreOnExitEnabled: false,
          disableElevationPrompts: false,
          startupSplashEnabled: true,
        };
      case "is_autostart_enabled":
        return false;
      default:
        return undefined;
    }
  });
});

afterEach(cleanup);

describe("navbar settings subscription", () => {
  it("ignores unrelated settings changes and observes only navbar values", async () => {
    render(
      <SettingsProvider>
        <NavbarConsumer />
        <Controls />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("ready")).toHaveTextContent("true"));
    const initialRenders = navbarRender.mock.calls.length;

    act(() => screen.getByText("unrelated").click());
    expect(navbarRender).toHaveBeenCalledTimes(initialRenders);

    act(() => screen.getByText("full navbar").click());
    expect(screen.getByTestId("navbar")).toHaveTextContent("full:true");
    expect(navbarRender.mock.calls.length).toBeGreaterThan(initialRenders);

    const afterMode = navbarRender.mock.calls.length;
    act(() => screen.getByText("hide now playing").click());
    expect(screen.getByTestId("navbar")).toHaveTextContent("full:false");
    expect(navbarRender.mock.calls.length).toBeGreaterThan(afterMode);
  });
});
