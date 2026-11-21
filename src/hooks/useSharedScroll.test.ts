import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useSharedScroll } from "./useSharedScroll";

function fireScroll() {
  act(() => {
    window.dispatchEvent(new Event("scroll"));
  });
}

function scrollAdds(calls: unknown[][]): unknown[][] {
  return calls.filter(([type]) => type === "scroll");
}

describe("useSharedScroll", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not install a listener while disabled", () => {
    const add = vi.spyOn(window, "addEventListener");
    const cb = vi.fn();
    const hook = renderHook(({ enabled }) => useSharedScroll(enabled, cb), {
      initialProps: { enabled: false },
    });

    expect(scrollAdds(add.mock.calls)).toHaveLength(0);
    fireScroll();
    expect(cb).not.toHaveBeenCalled();

    hook.unmount();
  });

  it("installs one listener for many subscribers and removes it on last unsubscribe", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const a = vi.fn();
    const b = vi.fn();

    const first = renderHook(() => useSharedScroll(true, a));
    const second = renderHook(() => useSharedScroll(true, b));

    const installs = scrollAdds(add.mock.calls);
    expect(installs).toHaveLength(1);
    expect(installs[0][2]).toEqual({ capture: true, passive: true });

    fireScroll();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    // Removing one subscriber keeps the shared listener and the other callback.
    first.unmount();
    expect(scrollAdds(remove.mock.calls)).toHaveLength(0);
    fireScroll();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);

    // Last subscriber leaving tears the listener down.
    second.unmount();
    expect(scrollAdds(remove.mock.calls)).toHaveLength(1);
    fireScroll();
    expect(b).toHaveBeenCalledTimes(2);
  });

  it("stays balanced under StrictMode's double-invoked effects", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const cb = vi.fn();

    const hook = renderHook(() => useSharedScroll(true, cb), {
      wrapper: StrictMode,
    });

    // Dev StrictMode mounts, cleans up and remounts; the refcount must end
    // with exactly one *net* live listener, not a leaked duplicate.
    expect(scrollAdds(add.mock.calls).length - scrollAdds(remove.mock.calls).length).toBe(1);

    fireScroll();
    expect(cb).toHaveBeenCalledTimes(1);

    hook.unmount();
    expect(scrollAdds(add.mock.calls).length - scrollAdds(remove.mock.calls).length).toBe(0);
  });

  it("uses the latest callback without re-subscribing", () => {
    const add = vi.spyOn(window, "addEventListener");
    const first = vi.fn();
    const second = vi.fn();

    const hook = renderHook(({ cb }) => useSharedScroll(true, cb), {
      initialProps: { cb: first },
    });
    hook.rerender({ cb: second });

    expect(scrollAdds(add.mock.calls)).toHaveLength(1);

    fireScroll();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
