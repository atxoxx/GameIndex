import { StrictMode } from "react";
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
    this.intersectAll();
  }

  intersectAll() {
    const targets = Array.from(document.querySelectorAll("[data-deferred-mount]"));
    this.callback(
      targets.map((target) => ({ isIntersecting: true, target } as IntersectionObserverEntry)),
      this as unknown as IntersectionObserver,
    );
  }
}

let frames: FrameRequestCallback[];

function flushFrame() {
  const callback = frames.shift();
  if (!callback) throw new Error("no animation frame scheduled");
  act(() => callback(0));
}

describe("DeferredMount", () => {
  beforeEach(() => {
    frames = [];
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    }));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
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

    act(() => FakeIntersectionObserver.instances.at(-1)!.intersect());
    expect(screen.queryByText("secondary card")).not.toBeInTheDocument();
    flushFrame();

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
    flushFrame();

    expect(screen.getByText("idle card")).toBeInTheDocument();
  });

  it("spreads simultaneously visible cards over separate frames", () => {
    render(
      <>
        <DeferredMount><div>first card</div></DeferredMount>
        <DeferredMount><div>second card</div></DeferredMount>
      </>,
    );

    act(() => {
      FakeIntersectionObserver.instances.at(-1)!.intersectAll();
    });
    flushFrame();
    expect(screen.getByText("first card")).toBeInTheDocument();
    expect(screen.queryByText("second card")).not.toBeInTheDocument();

    flushFrame();
    expect(screen.getByText("second card")).toBeInTheDocument();
  });

  it("cancels a queued mount when navigation unmounts the card", () => {
    const first = render(
      <DeferredMount>
        <div>stale card</div>
      </DeferredMount>,
    );
    act(() => FakeIntersectionObserver.instances.at(-1)!.intersect());
    first.unmount();

    expect(frames).toHaveLength(1);
    flushFrame();
    expect(screen.queryByText("stale card")).not.toBeInTheDocument();
  });

  it("survives StrictMode effect replay without IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(
      <StrictMode>
        <DeferredMount>
          <div>strict card</div>
        </DeferredMount>
      </StrictMode>,
    );

    flushFrame();
    expect(screen.getByText("strict card")).toBeInTheDocument();
  });

  it("keeps mounted content alive across parent rerenders", () => {
    const view = render(
      <DeferredMount rootMargin="600px">
        <div>first card</div>
      </DeferredMount>,
    );
    act(() => FakeIntersectionObserver.instances.at(-1)!.intersect());
    flushFrame();
    const observerCount = FakeIntersectionObserver.instances.length;

    view.rerender(
      <DeferredMount>
        <div>updated card</div>
      </DeferredMount>,
    );

    expect(screen.queryByText("first card")).not.toBeInTheDocument();
    expect(screen.getByText("updated card")).toBeInTheDocument();
    expect(FakeIntersectionObserver.instances).toHaveLength(observerCount);
  });
});
