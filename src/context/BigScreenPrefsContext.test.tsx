import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({
  bigScreen: false,
  loadPrefs: vi.fn(),
  revealTasks: new Set<() => void>(),
}));

vi.mock("../bigscreen/prefs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../bigscreen/prefs")>();
  return { ...actual, loadPrefs: h.loadPrefs };
});
vi.mock("./BigScreenContext", () => ({
  useBigScreen: () => ({ isBigScreen: h.bigScreen }),
}));
vi.mock("../utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    h.revealTasks.add(task);
    return () => h.revealTasks.delete(task);
  },
}));

import { PREFS_LS_KEY, type BigScreenPrefs } from "../bigscreen/prefs";
import {
  BigScreenPrefsProvider,
  useBigScreenPrefs,
  useBigScreenPrefsSnapshot,
} from "./BigScreenPrefsContext";

const wrapper = ({ children }: { children: ReactNode }) => (
  <BigScreenPrefsProvider>{children}</BigScreenPrefsProvider>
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

describe("BigScreenPrefsProvider hydration", () => {
  beforeEach(() => {
    localStorage.clear();
    h.bigScreen = false;
    h.revealTasks.clear();
    h.loadPrefs.mockReset().mockResolvedValue({
      preset: "xbox",
      navVisibility: "always",
    });
  });

  afterEach(() => cleanup());

  it("paints the localStorage mirror synchronously and hydrates on consumer demand", async () => {
    const read = deferred<BigScreenPrefs>();
    h.loadPrefs.mockReturnValue(read.promise);
    localStorage.setItem(
      PREFS_LS_KEY,
      JSON.stringify({ preset: "xbox", navVisibility: "compact" }),
    );

    const { result } = renderHook(() => useBigScreenPrefs(), { wrapper });

    expect(result.current.prefs).toEqual({
      preset: "xbox",
      navVisibility: "compact",
    });
    expect(result.current.ready).toBe(false);
    expect(document.documentElement).toHaveAttribute("data-bs-preset", "xbox");
    expect(document.documentElement).toHaveAttribute("data-bs-nav", "compact");
    expect(h.loadPrefs).toHaveBeenCalledOnce();

    await act(async () => {
      read.resolve({ preset: "xbox", navVisibility: "always" });
      await read.promise;
    });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.prefs.navVisibility).toBe("always");
  });

  it("lets a cache-only snapshot consumer paint the mirror without activating hydration", async () => {
    localStorage.setItem(
      PREFS_LS_KEY,
      JSON.stringify({ preset: "steam", navVisibility: "always" }),
    );

    const { result } = renderHook(() => useBigScreenPrefsSnapshot(), { wrapper });

    expect(result.current.prefs.preset).toBe("steam");
    expect(result.current.ready).toBe(false);
    expect(document.documentElement).toHaveAttribute("data-bs-preset", "steam");
    expect(h.loadPrefs).not.toHaveBeenCalled();

    revealShell();
    await waitFor(() => expect(h.loadPrefs).toHaveBeenCalledOnce());
  });

  it("starts durable hydration immediately when Big Screen is active", async () => {
    h.bigScreen = true;
    render(
      <BigScreenPrefsProvider>
        <span>big screen</span>
      </BigScreenPrefsProvider>,
    );

    await waitFor(() => expect(h.loadPrefs).toHaveBeenCalledOnce());
  });

  it("defers a desktop read until reveal when no consumer demands preferences", async () => {
    render(
      <BigScreenPrefsProvider>
        <span>desktop</span>
      </BigScreenPrefsProvider>,
    );

    expect(h.loadPrefs).not.toHaveBeenCalled();
    revealShell();
    await waitFor(() => expect(h.loadPrefs).toHaveBeenCalledOnce());
  });

  it("discards a stale durable read after a local edit and restores the mirror", async () => {
    const read = deferred<BigScreenPrefs>();
    h.loadPrefs.mockReturnValue(read.promise);
    localStorage.setItem(
      PREFS_LS_KEY,
      JSON.stringify({ preset: "gameindex", navVisibility: "auto" }),
    );

    const { result } = renderHook(() => useBigScreenPrefs(), { wrapper });
    act(() => {
      result.current.setPreset("steam");
    });
    expect(result.current.prefs.preset).toBe("steam");

    // Emulate loadPrefs writing its stale durable result to the shared mirror.
    localStorage.setItem(
      PREFS_LS_KEY,
      JSON.stringify({ preset: "xbox", navVisibility: "always" }),
    );
    await act(async () => {
      read.resolve({ preset: "xbox", navVisibility: "always" });
      await read.promise;
    });

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.prefs.preset).toBe("steam");
    expect(JSON.parse(localStorage.getItem(PREFS_LS_KEY) || "{}").preset).toBe(
      "steam",
    );
  });

  it("cancels the deferred read when the provider unmounts before reveal", () => {
    const { unmount } = render(
      <BigScreenPrefsProvider>
        <span>desktop</span>
      </BigScreenPrefsProvider>,
    );
    unmount();
    revealShell();

    expect(h.loadPrefs).not.toHaveBeenCalled();
  });
});
