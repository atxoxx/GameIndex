import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DeferredMount from "./DeferredMount";

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];

  constructor(
    private readonly callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn(() => []);

  intersect() {
    this.callback(
      [{ isIntersecting: true, target: document.querySelector("[data-deferred-mount]") } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

describe("DeferredMount", () => {
  beforeEach(() => {
    FakeIntersectionObserver.instances = [];
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("mounts secondary content when its anchor approaches the viewport", () => {
    render(
      <DeferredMount>
        <div>secondary card</div>
      </DeferredMount>,
    );

    expect(screen.queryByText("secondary card")).not.toBeInTheDocument();
    expect(FakeIntersectionObserver.instances[0].options?.rootMargin).toBe("400px");

    act(() => FakeIntersectionObserver.instances[0].intersect());

    expect(screen.getByText("secondary card")).toBeInTheDocument();
  });

  it("falls back to idle mounting and cancels that work on unmount", () => {
    const idle = vi.mocked(window.requestIdleCallback);
    const cancel = vi.mocked(window.cancelIdleCallback);
    const first = render(
      <DeferredMount idleTimeout={900}>
        <div>idle card</div>
      </DeferredMount>,
    );

    expect(screen.queryByText("idle card")).not.toBeInTheDocument();
    expect(idle).toHaveBeenCalledWith(expect.any(Function), { timeout: 900 });

    first.unmount();
    expect(cancel).toHaveBeenCalledWith(1);

    render(
      <DeferredMount idleTimeout={900}>
        <div>idle card</div>
      </DeferredMount>,
    );
    const callback = idle.mock.calls.at(-1)?.[0] as IdleRequestCallback;
    act(() => callback({ didTimeout: false, timeRemaining: () => 20 }));

    expect(screen.getByText("idle card")).toBeInTheDocument();
  });

  it("keeps mounted content alive across parent rerenders", () => {
    const view = render(
      <DeferredMount rootMargin="600px">
        <div>first card</div>
      </DeferredMount>,
    );
    act(() => FakeIntersectionObserver.instances[0].intersect());

    view.rerender(
      <DeferredMount>
        <div>updated card</div>
      </DeferredMount>,
    );

    expect(screen.queryByText("first card")).not.toBeInTheDocument();
    expect(screen.getByText("updated card")).toBeInTheDocument();
    expect(FakeIntersectionObserver.instances).toHaveLength(1);
  });
});
