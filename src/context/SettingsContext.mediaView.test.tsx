import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  SettingsProvider,
  useAnimatedMediaEnabled,
  useSettings,
  useWebviewContentFilterEnabled,
} from "./SettingsContext";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

const animatedRender = vi.fn();
const filterRender = vi.fn();

function MediaConsumer() {
  const animated = useAnimatedMediaEnabled();
  const filtered = useWebviewContentFilterEnabled();
  animatedRender();
  filterRender();
  return (
    <div>
      <span data-testid="animated">{String(animated)}</span>
      <span data-testid="filtered">{String(filtered)}</span>
    </div>
  );
}

function SettingsControls() {
  const settings = useSettings();
  return (
    <div>
      <span data-testid="ready">{String(settings.ready)}</span>
      <button type="button" onClick={() => settings.setUiSoundVolume(40)}>
        unrelated
      </button>
      <button type="button" onClick={() => settings.setAnimatedMediaEnabled(false)}>
        disable animated
      </button>
      <button type="button" onClick={() => settings.setWebviewContentFilter(false)}>
        disable filter
      </button>
    </div>
  );
}

beforeEach(() => {
  localStorage.clear();
  animatedRender.mockClear();
  filterRender.mockClear();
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

describe("media/view settings subscriptions", () => {
  it("does not rerender media consumers for unrelated settings changes", async () => {
    render(
      <SettingsProvider>
        <MediaConsumer />
        <SettingsControls />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("ready")).toHaveTextContent("true"));

    const animatedRenders = animatedRender.mock.calls.length;
    const filterRenders = filterRender.mock.calls.length;

    act(() => {
      screen.getByText("unrelated").click();
    });

    expect(screen.getByTestId("animated")).toHaveTextContent("true");
    expect(screen.getByTestId("filtered")).toHaveTextContent("true");
    expect(animatedRender).toHaveBeenCalledTimes(animatedRenders);
    expect(filterRender).toHaveBeenCalledTimes(filterRenders);

    act(() => {
      screen.getByText("disable animated").click();
    });
    expect(screen.getByTestId("animated")).toHaveTextContent("false");
    expect(animatedRender.mock.calls.length).toBeGreaterThan(animatedRenders);

    const afterAnimatedChange = animatedRender.mock.calls.length;
    act(() => {
      screen.getByText("disable filter").click();
    });
    expect(screen.getByTestId("filtered")).toHaveTextContent("false");
    expect(animatedRender.mock.calls.length).toBeGreaterThan(afterAnimatedChange);
  });
});
