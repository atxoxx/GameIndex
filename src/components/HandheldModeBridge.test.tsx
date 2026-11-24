import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { BigScreenPrefsProvider, useBigScreenPrefs } from "../context/BigScreenPrefsContext";
import {
  setHandheldDetected,
  setHandheldPref,
  useHandheldMode,
} from "../hooks/useHandheldMode";
import HandheldModeBridge, { PREV_PRESET_KEY } from "./HandheldModeBridge";

const { invokeMock, setBigScreenMock, revealTasks } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  setBigScreenMock: vi.fn(),
  revealTasks: new Set<() => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

// The real provider only supplies the mode flag + the fullscreen side effect;
// the bridge's job here is detection and preset hand-off.
vi.mock("../context/BigScreenContext", () => ({
  useBigScreen: () => ({
    isBigScreen: false,
    setBigScreen: setBigScreenMock,
    ready: true,
    exitConfirmOpen: false,
    requestExit: vi.fn(),
    cancelExit: vi.fn(),
  }),
}));
vi.mock("../utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    revealTasks.add(task);
    return () => revealTasks.delete(task);
  },
}));

interface ProbeInfo {
  isHandheld: boolean;
  reason?: string;
  vendor?: string | null;
  model?: string | null;
}

function installInvoke(info: ProbeInfo) {
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "get_handheld_info":
        return info;
      case "bigscreen_prefs_get":
        return null;
      default:
        return undefined;
    }
  });
}

function Probe() {
  const { prefs, ready, setPreset } = useBigScreenPrefs();
  const { enabled, detected } = useHandheldMode();
  return (
    <div>
      <span data-testid="preset">{prefs.preset}</span>
      <span data-testid="ready">{String(ready)}</span>
      <span data-testid="detected">{String(detected)}</span>
      <span data-testid="enabled">{String(enabled)}</span>
      <button type="button" onClick={() => setPreset("steam")}>
        pick-steam
      </button>
    </div>
  );
}

function Harness() {
  return (
    <BigScreenPrefsProvider>
      <Probe />
      <HandheldModeBridge />
    </BigScreenPrefsProvider>
  );
}

async function ready() {
  await waitFor(() =>
    expect(screen.getByTestId("ready")).toHaveTextContent("true"),
  );
}

function revealShell() {
  const tasks = [...revealTasks];
  revealTasks.clear();
  act(() => {
    for (const task of tasks) task();
  });
}

beforeEach(() => {
  localStorage.clear();
  try {
    sessionStorage.clear();
  } catch {
    /* jsdom may not expose sessionStorage */
  }
  invokeMock.mockReset();
  setBigScreenMock.mockReset();
  revealTasks.clear();
  setHandheldDetected(false);
  setHandheldPref("off");
  document.documentElement.removeAttribute("data-handheld");
  document.documentElement.removeAttribute("data-handheld-mode");
});

afterEach(() => {
  cleanup();
});

describe("HandheldModeBridge detection", () => {
  it("marks the host handheld from the main-process probe", async () => {
    setHandheldPref("auto");
    installInvoke({ isHandheld: true, reason: "dmi", model: "Jupiter" });

    render(<Harness />);

    await waitFor(() =>
      expect(screen.getByTestId("detected")).toHaveTextContent("true"),
    );
    expect(screen.getByTestId("enabled")).toHaveTextContent("true");
    expect(document.documentElement.hasAttribute("data-handheld")).toBe(true);
    expect(document.documentElement.getAttribute("data-handheld-mode")).toBe(
      "on",
    );
  });

  it("does not read durable Big Screen preferences before shell reveal", async () => {
    localStorage.setItem(
      "gamelib.bigscreen.prefs",
      JSON.stringify({ preset: "steam", navVisibility: "always" }),
    );
    installInvoke({ isHandheld: false });

    render(
      <BigScreenPrefsProvider>
        <HandheldModeBridge />
      </BigScreenPrefsProvider>,
    );

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("get_handheld_info"),
    );
    expect(document.documentElement).toHaveAttribute("data-bs-preset", "steam");
    expect(invokeMock).not.toHaveBeenCalledWith("bigscreen_prefs_get");

    revealShell();

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("bigscreen_prefs_get"),
    );
    expect(document.documentElement).toHaveAttribute("data-bs-preset", "steam");
  });

  it("keeps the user-agent fallback when the probe is unavailable", async () => {
    installInvoke({ isHandheld: false });

    render(<Harness />);

    await ready();
    expect(screen.getByTestId("detected")).toHaveTextContent("false");
    expect(document.documentElement.hasAttribute("data-handheld")).toBe(false);
  });

  it("adopts the handheld layout on the first boot of a detected handheld", async () => {
    localStorage.setItem(
      "gamelib.bigscreen.prefs",
      JSON.stringify({ preset: "steam", navVisibility: "always" }),
    );
    setHandheldPref("auto");
    installInvoke({ isHandheld: true, reason: "dmi", model: "Jupiter" });

    render(<Harness />);

    await waitFor(() =>
      expect(screen.getByTestId("preset")).toHaveTextContent("handheld"),
    );
    expect(localStorage.getItem(PREV_PRESET_KEY)).toBe("steam");
  });
});

describe("HandheldModeBridge preset hand-off", () => {
  beforeEach(() => {
    localStorage.setItem(
      "gamelib.bigscreen.prefs",
      JSON.stringify({ preset: "steam", navVisibility: "always" }),
    );
  });

  it("saves the previous layout on enable and restores it on disable", async () => {
    installInvoke({ isHandheld: false });
    render(<Harness />);
    await ready();
    expect(screen.getByTestId("preset")).toHaveTextContent("steam");

    act(() => setHandheldPref("on"));
    await waitFor(() =>
      expect(screen.getByTestId("preset")).toHaveTextContent("handheld"),
    );
    expect(localStorage.getItem(PREV_PRESET_KEY)).toBe("steam");

    act(() => setHandheldPref("off"));
    await waitFor(() =>
      expect(screen.getByTestId("preset")).toHaveTextContent("steam"),
    );
    expect(localStorage.getItem(PREV_PRESET_KEY)).toBeNull();
  });

  it("does not overwrite a manual layout choice made while enabled", async () => {
    installInvoke({ isHandheld: false });
    render(<Harness />);
    await ready();

    act(() => setHandheldPref("on"));
    await waitFor(() =>
      expect(screen.getByTestId("preset")).toHaveTextContent("handheld"),
    );

    fireEvent.click(screen.getByText("pick-steam"));
    await waitFor(() =>
      expect(screen.getByTestId("preset")).toHaveTextContent("steam"),
    );

    act(() => setHandheldPref("off"));
    await waitFor(() =>
      expect(screen.getByTestId("enabled")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("preset")).toHaveTextContent("steam");
    expect(localStorage.getItem(PREV_PRESET_KEY)).toBeNull();
  });
});
