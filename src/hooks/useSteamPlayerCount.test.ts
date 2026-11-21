import { afterEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import useSteamPlayerCount from "./useSteamPlayerCount";

// The hook fires an initial fetch for the first subscriber of each appid.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => 1234) }));

function focusAdds(add: ReturnType<typeof vi.spyOn>) {
  return add.mock.calls.filter((args: unknown[]) => args[0] === "focus").length;
}

function focusRemoves(remove: ReturnType<typeof vi.spyOn>) {
  return remove.mock.calls.filter((args: unknown[]) => args[0] === "focus").length;
}

describe("useSteamPlayerCount focus listener lifecycle", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("attaches once on mount and detaches when the last consumer unmounts", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const hook = renderHook(() => useSteamPlayerCount(100));
    expect(focusAdds(add)).toBe(1);
    expect(focusRemoves(remove)).toBe(0);

    hook.unmount();
    expect(focusRemoves(remove)).toBe(1);
  });

  it("keeps the listener attached while another consumer remains", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const first = renderHook(() => useSteamPlayerCount(101));
    const second = renderHook(() => useSteamPlayerCount(102));
    expect(focusAdds(add)).toBe(1);

    // One consumer leaving must not tear down the shared listener.
    first.unmount();
    expect(focusRemoves(remove)).toBe(0);

    // The last one leaving does.
    second.unmount();
    expect(focusRemoves(remove)).toBe(1);
  });

  it("re-attaches cleanly after every consumer has left", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const first = renderHook(() => useSteamPlayerCount(103));
    first.unmount();
    expect(focusRemoves(remove)).toBe(1);

    const second = renderHook(() => useSteamPlayerCount(103));
    expect(focusAdds(add)).toBe(2);
    second.unmount();
    expect(focusRemoves(remove)).toBe(2);
  });

  it("balances add/remove under React StrictMode double mount", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const hook = renderHook(() => useSteamPlayerCount(104), {
      wrapper: StrictMode,
    });
    hook.unmount();

    // StrictMode may subscribe/unsubscribe twice; the guard flag must be
    // reset each time so every attach is paired with a detach and the count
    // never goes negative or leaves a listener behind.
    expect(focusAdds(add)).toBe(focusRemoves(remove));
    expect(focusRemoves(remove)).toBeGreaterThan(0);
  });
});
