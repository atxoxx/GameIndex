import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({
  hydrated: false,
  invoke: vi.fn(),
  revealTasks: new Set<() => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("./GameContext", () => ({
  useGames: () => ({ gamesHydrated: h.hydrated }),
}));
vi.mock("../utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    h.revealTasks.add(task);
    return () => h.revealTasks.delete(task);
  },
}));

import { SetupWizardProvider, useSetupWizard } from "./SetupWizardContext";

const wrapper = ({ children }: { children: ReactNode }) => (
  <SetupWizardProvider>{children}</SetupWizardProvider>
);

function revealShell() {
  const tasks = [...h.revealTasks];
  h.revealTasks.clear();
  act(() => {
    for (const task of tasks) task();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("SetupWizardContext", () => {
  beforeEach(() => {
    h.hydrated = false;
    h.revealTasks.clear();
    h.invoke.mockReset();
  });

  afterEach(() => {
    h.hydrated = false;
  });

  it("auto-opens on first launch once the library has hydrated (happy path)", async () => {
    h.invoke.mockResolvedValue({
      completed: false,
      skipped: false,
      version: 1,
      completedAtMs: null,
    });

    const { result, rerender } = renderHook(() => useSetupWizard(), { wrapper });
    expect(h.invoke).not.toHaveBeenCalled();
    revealShell();
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith("setup_get_state"));
    expect(result.current.isOpen).toBe(false);

    act(() => {
      h.hydrated = true;
    });
    rerender();

    await waitFor(() => expect(result.current.isOpen).toBe(true));
  });

  it("does not auto-open when the wizard was already completed", async () => {
    h.invoke.mockResolvedValue({
      completed: true,
      skipped: true,
      version: 1,
      completedAtMs: 1,
    });

    const { result, rerender } = renderHook(() => useSetupWizard(), { wrapper });
    revealShell();
    await waitFor(() => expect(result.current.completed).toBe(true));

    act(() => {
      h.hydrated = true;
    });
    rerender();
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.isOpen).toBe(false);
  });

  it("never auto-opens when loading the state fails (error path)", async () => {
    h.invoke.mockRejectedValue(new Error("no backend"));

    const { result, rerender } = renderHook(() => useSetupWizard(), { wrapper });
    expect(h.invoke).not.toHaveBeenCalled();
    revealShell();
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith("setup_get_state"));

    act(() => {
      h.hydrated = true;
    });
    rerender();
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.isOpen).toBe(false);
    expect(result.current.completed).toBe(false);
  });

  it("finishWizard persists completion and closes", async () => {
    h.invoke.mockResolvedValue({
      completed: false,
      skipped: false,
      version: 1,
      completedAtMs: null,
    });
    h.hydrated = true;

    const { result } = renderHook(() => useSetupWizard(), { wrapper });
    revealShell();
    await waitFor(() => expect(result.current.isOpen).toBe(true));

    h.invoke.mockResolvedValue(undefined);
    act(() => {
      result.current.finishWizard();
    });

    expect(result.current.isOpen).toBe(false);
    expect(h.invoke).toHaveBeenCalledWith(
      "setup_set_state",
      expect.objectContaining({
        state: expect.objectContaining({ completed: true, skipped: false }),
      }),
    );
  });

  it("does not let a delayed read overwrite an open/Skip before hydration", async () => {
    h.hydrated = true;
    const read = deferred<Record<string, unknown>>();
    h.invoke.mockImplementation((command: string) =>
      command === "setup_get_state" ? read.promise : Promise.resolve(),
    );

    const { result } = renderHook(() => useSetupWizard(), { wrapper });
    revealShell();
    expect(h.invoke).toHaveBeenCalledWith("setup_get_state");

    act(() => {
      result.current.openWizard();
    });
    expect(result.current.isOpen).toBe(true);
    act(() => {
      result.current.closeWizard();
    });
    expect(result.current.isOpen).toBe(false);
    expect(result.current.completed).toBe(true);

    await act(async () => {
      read.resolve({ completed: false, skipped: false, version: 1, completedAtMs: null });
      await read.promise;
    });

    expect(result.current.completed).toBe(true);
    expect(result.current.state.skipped).toBe(true);
    expect(result.current.isOpen).toBe(false);
  });

  it("does not let a delayed read overwrite Finish before hydration", async () => {
    h.hydrated = true;
    const read = deferred<Record<string, unknown>>();
    h.invoke.mockImplementation((command: string) =>
      command === "setup_get_state" ? read.promise : Promise.resolve(),
    );

    const { result } = renderHook(() => useSetupWizard(), { wrapper });
    revealShell();

    act(() => {
      result.current.openWizard();
      result.current.finishWizard();
    });
    expect(result.current.isOpen).toBe(false);
    expect(result.current.completed).toBe(true);

    await act(async () => {
      read.resolve({ completed: false, skipped: false, version: 1, completedAtMs: null });
      await read.promise;
    });

    expect(result.current.completed).toBe(true);
    expect(result.current.state.skipped).toBe(false);
    expect(result.current.isOpen).toBe(false);
  });
});
