import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  SettingsProvider,
  useDiscordSettings,
  useSettings,
} from "./SettingsContext";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

const discordRender = vi.fn();

function DiscordProbe() {
  const settings = useDiscordSettings();
  discordRender();
  return (
    <span data-testid="show-art">{String(settings.discordShowArt)}</span>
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
      <button type="button" onClick={() => settings.setDiscordShowArt(false)}>
        hide art
      </button>
    </div>
  );
}

beforeEach(() => {
  localStorage.clear();
  discordRender.mockClear();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => {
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

afterEach(() => {
  cleanup();
});

describe("Discord presence settings slice", () => {
  it("does not rerender for unrelated settings and tracks presence options", async () => {
    render(
      <SettingsProvider>
        <DiscordProbe />
        <Controls />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("ready")).toHaveTextContent("true"));

    const before = discordRender.mock.calls.length;
    act(() => {
      screen.getByText("unrelated").click();
    });
    expect(screen.getByTestId("show-art")).toHaveTextContent("true");
    expect(discordRender).toHaveBeenCalledTimes(before);

    act(() => {
      screen.getByText("hide art").click();
    });
    expect(screen.getByTestId("show-art")).toHaveTextContent("false");
    expect(discordRender.mock.calls.length).toBeGreaterThan(before);
  });
});
