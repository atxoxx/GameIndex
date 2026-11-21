import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listen } from "@tauri-apps/api/event";
import { useStoreSyncProgress } from "./useStoreSyncProgress";

// The hook subscribes through one shared event name; capture the handler so a
// test can emit a payload the way the backend would.
const harness = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: unknown }) => void),
  unlisten: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (
      _event: string,
      handler: (event: { payload: unknown }) => void,
    ) => {
      harness.handler = handler;
      return harness.unlisten;
    },
  ),
}));

describe("useStoreSyncProgress", () => {
  beforeEach(() => {
    harness.handler = null;
    harness.unlisten.mockClear();
    vi.mocked(listen).mockClear();
  });

  it("subscribes to the shared progress event", async () => {
    renderHook(() => useStoreSyncProgress("steam"));

    await waitFor(() => expect(listen).toHaveBeenCalled());
    expect(vi.mocked(listen).mock.calls[0][0]).toBe("store-sync-progress");
  });

  it("ignores progress emitted for another store", async () => {
    const { result } = renderHook(() => useStoreSyncProgress("steam"));
    await waitFor(() => expect(harness.handler).not.toBeNull());

    act(() => {
      harness.handler!({
        payload: { store: "epic", phase: "library", completed: 0, total: 9 },
      });
    });
    expect(result.current).toBeNull();

    const steamProgress = {
      store: "steam" as const,
      phase: "playtime" as const,
      completed: 3,
      total: 9,
    };
    act(() => {
      harness.handler!({ payload: steamProgress });
    });
    expect(result.current).toEqual(steamProgress);
  });

  it("clears the phase and unsubscribes when the sync stops", async () => {
    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => useStoreSyncProgress("steam", active),
      { initialProps: { active: true } },
    );
    await waitFor(() => expect(harness.handler).not.toBeNull());

    act(() => {
      harness.handler!({
        payload: { store: "steam", phase: "finishing", completed: 1, total: 1 },
      });
    });
    expect(result.current?.phase).toBe("finishing");

    rerender({ active: false });

    await waitFor(() => expect(result.current).toBeNull());
    expect(harness.unlisten).toHaveBeenCalled();
  });
});
