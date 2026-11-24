import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SettingsProvider, useSettings } from "./SettingsContext";

const { invokeMock, revealTasks, afterShellRevealedMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  revealTasks: [] as Array<() => void>,
  afterShellRevealedMock: vi.fn((task: () => void) => {
    revealTasks.push(task);
    return () => {
      const index = revealTasks.indexOf(task);
      if (index >= 0) revealTasks.splice(index, 1);
    };
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("../utils/reveal", () => ({ afterShellRevealed: afterShellRevealedMock }));

function Controls() {
  const settings = useSettings();
  return (
    <div>
      <button type="button" onClick={() => settings.setAccentColor("#123456")}>
        accent
      </button>
      <button type="button" onClick={() => settings.setDiscordRichPresence(true)}>
        presence
      </button>
    </div>
  );
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <SettingsProvider>{children}</SettingsProvider>
);

function commandCalls(command: string) {
  return invokeMock.mock.calls.filter(([name]) => name === command);
}

async function revealBootTasks() {
  await act(async () => {
    for (const task of revealTasks.splice(0)) task();
    await Promise.resolve();
  });
}

beforeEach(() => {
  localStorage.clear();
  revealTasks.length = 0;
  afterShellRevealedMock.mockClear();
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

describe("SettingsContext reveal barrier", () => {
  it("holds the initial accent mirror and Discord initialization until reveal", async () => {
    render(<Controls />, { wrapper });

    expect(afterShellRevealedMock).toHaveBeenCalledTimes(2);
    expect(afterShellRevealedMock).toHaveBeenNthCalledWith(1, expect.any(Function), 2500);
    expect(afterShellRevealedMock).toHaveBeenNthCalledWith(2, expect.any(Function), 2500);
    expect(commandCalls("set_accent_color")).toHaveLength(0);
    expect(commandCalls("set_discord_presence_enabled")).toHaveLength(0);

    await revealBootTasks();

    expect(commandCalls("set_accent_color")).toEqual([
      ["set_accent_color", { accent: "" }],
    ]);
    expect(commandCalls("set_discord_presence_enabled")).toEqual([
      ["set_discord_presence_enabled", { enabled: false }],
    ]);
  });

  it("keeps user-triggered accent and Discord writes immediate before reveal", async () => {
    render(<Controls />, { wrapper });

    await act(async () => {
      screen.getByText("accent").click();
      screen.getByText("presence").click();
    });

    expect(commandCalls("set_accent_color")).toEqual([
      ["set_accent_color", { accent: "#123456" }],
    ]);
    expect(commandCalls("set_discord_presence_enabled")).toEqual([
      ["set_discord_presence_enabled", { enabled: true }],
    ]);
  });

  it("cancels pending boot writes on unmount", async () => {
    const view = render(<Controls />, { wrapper });
    view.unmount();

    expect(revealTasks).toHaveLength(0);
    await revealBootTasks();
    expect(commandCalls("set_accent_color")).toHaveLength(0);
    expect(commandCalls("set_discord_presence_enabled")).toHaveLength(0);
  });

  it("does not bypass reveal during StrictMode effect replay", async () => {
    render(
      <StrictMode>
        <SettingsProvider>
          <Controls />
        </SettingsProvider>
      </StrictMode>,
    );

    expect(commandCalls("set_accent_color")).toHaveLength(0);
    expect(commandCalls("set_discord_presence_enabled")).toHaveLength(0);
    expect(revealTasks).toHaveLength(2);

    await revealBootTasks();

    expect(commandCalls("set_accent_color")).toHaveLength(1);
    expect(commandCalls("set_discord_presence_enabled")).toHaveLength(1);
  });
});
