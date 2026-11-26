import { StrictMode, useCallback, useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  useVirtualCollection,
  type UseVirtualCollectionOptions,
  type UseVirtualCollectionResult,
} from "./useVirtualCollection";

interface Item {
  id: string;
}

const getItemKey = (item: Item) => item.id;

function makeItems(count: number): Item[] {
  return Array.from({ length: count }, (_, index) => ({ id: String(index) }));
}

function makeRect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 100,
    width: 100,
    height,
    toJSON: () => ({ top, height }),
  };
}

function setBox(element: HTMLElement, clientHeight: number, scrollHeight: number): void {
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    value: clientHeight,
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: scrollHeight,
  });
}

function prepareSelf(scrollTop = 0, viewportHeight = 100, scrollHeight = 10_000) {
  return (element: HTMLDivElement) => {
    setBox(element, viewportHeight, scrollHeight);
    element.scrollTop = scrollTop;
    element.getBoundingClientRect = () => makeRect(0, viewportHeight);
  };
}

const observerInstances: TestResizeObserver[] = [];

class TestResizeObserver implements ResizeObserver {
  readonly targets = new Set<Element>();
  readonly observe = vi.fn((target: Element) => this.targets.add(target));
  readonly unobserve = vi.fn((target: Element) => this.targets.delete(target));
  readonly disconnect = vi.fn(() => this.targets.clear());

  constructor(private readonly callback: ResizeObserverCallback) {
    observerInstances.push(this);
  }

  emit(target: Element): void {
    this.callback([{ target } as ResizeObserverEntry], this);
  }
}

let frameCallbacks = new Map<number, FrameRequestCallback>();
let nextFrameId = 1;
let cancelFrameMock = vi.fn();

function flushFrames(): void {
  const callbacks = [...frameCallbacks.values()];
  frameCallbacks.clear();
  act(() => {
    for (const callback of callbacks) callback(performance.now());
  });
}

interface VirtualItemProps {
  itemKey: string;
  register: (element: HTMLElement | null) => void;
  prepare?: (key: string, element: HTMLElement) => void;
  focusable: boolean;
  children: ReactNode;
}

function VirtualItem({
  itemKey,
  register,
  prepare,
  focusable,
  children,
}: VirtualItemProps) {
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;
  const ref = useCallback(
    (element: HTMLElement | null) => {
      if (element) prepareRef.current?.(itemKey, element);
      register(element);
    },
    [itemKey, register],
  );
  return (
    <div ref={ref} data-testid={`item-${itemKey}`}>
      {focusable ? <button data-virtual-key={itemKey}>{children}</button> : children}
    </div>
  );
}

interface HarnessProps<TItem> extends UseVirtualCollectionOptions<TItem> {
  onResult?: (result: UseVirtualCollectionResult<TItem>) => void;
  prepareContainer?: (element: HTMLDivElement) => void;
  prepareItem?: (key: string, element: HTMLElement) => void;
  focusable?: boolean;
}

function Harness<TItem>(props: HarnessProps<TItem>) {
  const result = useVirtualCollection(props);
  props.onResult?.(result);
  const prepareRef = useRef(props.prepareContainer);
  prepareRef.current = props.prepareContainer;
  const containerCallback = useCallback((element: HTMLDivElement | null) => {
    result.containerRef.current = element;
    if (element) prepareRef.current?.(element);
  }, [result.containerRef]);

  return (
    <div key={props.containerKey} ref={containerCallback} data-testid="container">
      <div data-testid="top-spacer" style={{ height: result.topSpacer }} />
      {result.visibleItems.map((item, offset) => {
        const index = result.startIndex + offset;
        const key = props.getItemKey(item, index);
        return (
          <VirtualItem
            key={key}
            itemKey={key}
            register={result.registerItem(key)}
            prepare={props.prepareItem}
            focusable={props.focusable ?? false}
          >
            {key}
          </VirtualItem>
        );
      })}
      <div data-testid="bottom-spacer" style={{ height: result.bottomSpacer }} />
    </div>
  );
}

beforeEach(() => {
  observerInstances.length = 0;
  frameCallbacks = new Map();
  nextFrameId = 1;
  cancelFrameMock = vi.fn();
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId;
    nextFrameId += 1;
    frameCallbacks.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelFrameMock(id);
    frameCallbacks.delete(id);
  });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useVirtualCollection", () => {
  it("reuses the key Set until the key-array identity changes", () => {
    const NativeSet = globalThis.Set;
    const keySetConstructions = vi.fn();
    class TrackingSet<T> extends NativeSet<T> {
      constructor(iterable?: Iterable<T> | null) {
        super(iterable);
        if (
          Array.isArray(iterable) &&
          iterable.length === 3 &&
          iterable.every((value, index) => value === String(index))
        ) {
          keySetConstructions();
        }
      }
    }
    vi.stubGlobal("Set", TrackingSet);

    const props = {
      getItemKey,
      estimateHeight: 20,
      threshold: 100,
      overscan: 0,
      scrollOwner: "self" as const,
    };
    const items = makeItems(3);
    const view = render(<Harness {...props} items={items} />);
    const initialConstructions = keySetConstructions.mock.calls.length;

    view.rerender(<Harness {...props} items={items} />);
    expect(keySetConstructions).toHaveBeenCalledTimes(initialConstructions);

    view.rerender(<Harness {...props} items={makeItems(3)} />);
    expect(keySetConstructions.mock.calls.length).toBeGreaterThan(initialConstructions);
  });

  it("commits self-scroll ranges on rAF and skips unchanged geometry", () => {
    let result!: UseVirtualCollectionResult<Item>;
    let renders = 0;
    const view = render(
      <Harness
        items={makeItems(100)}
        getItemKey={getItemKey}
        estimateHeight={20}
        threshold={10}
        overscan={2}
        scrollOwner="self"
        prepareContainer={prepareSelf(0, 90, 2_000)}
        onResult={(next) => {
          result = next;
          renders += 1;
        }}
      />,
    );
    const container = view.getByTestId("container");
    const initialRenders = renders;

    expect(result).toMatchObject({
      active: true,
      startIndex: 0,
      endIndex: 7,
      totalHeight: 2_000,
      topSpacer: 0,
      bottomSpacer: 1_860,
    });

    act(() => {
      container.scrollTop = 5;
      container.dispatchEvent(new Event("scroll"));
      container.dispatchEvent(new Event("scroll"));
    });
    expect(frameCallbacks.size).toBe(1);
    flushFrames();
    expect(renders).toBe(initialRenders);

    act(() => {
      container.scrollTop = 100;
      container.dispatchEvent(new Event("scroll"));
    });
    flushFrames();
    expect(renders).toBe(initialRenders + 1);
    expect(result).toMatchObject({
      startIndex: 3,
      endIndex: 12,
      topSpacer: 60,
      bottomSpacer: 1_760,
    });
  });

  it("uses an ancestor scroll owner and preserves initial restored scroll", () => {
    const owner = document.createElement("div");
    owner.style.overflowY = "auto";
    setBox(owner, 120, 2_000);
    owner.getBoundingClientRect = () => makeRect(50, 120);
    owner.scrollTop = 200;
    const host = document.createElement("div");
    owner.append(host);
    document.body.append(owner);

    let result!: UseVirtualCollectionResult<Item>;
    const prepareContainer = (element: HTMLDivElement) => {
      setBox(element, 600, 2_000);
      element.getBoundingClientRect = () => makeRect(100 - owner.scrollTop, 600);
    };
    const props = {
      items: makeItems(100),
      getItemKey,
      estimateHeight: 20,
      threshold: 10,
      overscan: 0,
      resetKey: "initial",
      prepareContainer,
      onResult: (next: UseVirtualCollectionResult<Item>) => {
        result = next;
      },
    };
    const view = render(<Harness {...props} />, { container: host });

    expect(owner.scrollTop).toBe(200);
    expect(result).toMatchObject({
      startIndex: 7,
      endIndex: 14,
      topSpacer: 140,
      bottomSpacer: 1_720,
    });

    view.rerender(<Harness {...props} resetKey="filtered" />);
    expect(owner.scrollTop).toBe(50);
    expect(result).toMatchObject({ startIndex: 0, endIndex: 6, topSpacer: 0 });
  });

  it("rebinds observers/listeners for a new containerKey without resetting it", () => {
    let result!: UseVirtualCollectionResult<Item>;
    // Use a closure that changes with the rendered branch instead of DOM order.
    let branch = "first";
    const prepare = (element: HTMLDivElement) => {
      setBox(element, 100, 2_000);
      element.scrollTop = branch === "second" ? 120 : 20;
      element.getBoundingClientRect = () => makeRect(0, 100);
    };
    const props = {
      items: makeItems(100),
      getItemKey,
      estimateHeight: 20,
      threshold: 10,
      overscan: 0,
      scrollOwner: "self" as const,
      resetKey: "same-reset",
      prepareContainer: prepare,
      onResult: (next: UseVirtualCollectionResult<Item>) => {
        result = next;
      },
    };
    const view = render(<Harness {...props} containerKey="first" />);
    const firstContainer = view.getByTestId("container");
    const firstObserver = observerInstances[0];

    branch = "second";
    view.rerender(<Harness {...props} containerKey="second" />);
    const secondContainer = view.getByTestId("container");

    expect(secondContainer).not.toBe(firstContainer);
    expect(firstObserver.disconnect).toHaveBeenCalledOnce();
    expect(observerInstances).toHaveLength(2);
    expect(observerInstances[1].targets.has(secondContainer)).toBe(true);
    expect(secondContainer.scrollTop).toBe(120);
    expect(result).toMatchObject({ startIndex: 6, endIndex: 11, topSpacer: 120 });
  });

  it("measures registered rows and compensates an above-viewport resize", () => {
    const heights = new Map<string, number>();
    let result!: UseVirtualCollectionResult<Item>;
    const view = render(
      <Harness
        items={makeItems(20)}
        getItemKey={getItemKey}
        estimateHeight={50}
        threshold={3}
        overscan={1}
        scrollOwner="self"
        prepareContainer={prepareSelf(150, 100, 1_000)}
        prepareItem={(key, element) => {
          heights.set(key, heights.get(key) ?? 50);
          element.getBoundingClientRect = () => makeRect(0, heights.get(key) ?? 50);
        }}
        onResult={(next) => {
          result = next;
        }}
      />,
    );
    const container = view.getByTestId("container");
    const observer = observerInstances[0];
    const row = view.getByTestId("item-2");

    expect(observer.targets.has(row)).toBe(true);
    expect(result).toMatchObject({ startIndex: 2, endIndex: 6, topSpacer: 100 });
    heights.set("2", 80);
    act(() => observer.emit(row));

    expect(container.scrollTop).toBe(180);
    expect(result).toMatchObject({
      startIndex: 2,
      endIndex: 6,
      topSpacer: 100,
      totalHeight: 1_030,
    });

    act(() => result.reportHeight("2", 90));
    expect(container.scrollTop).toBe(190);
    expect(result).toMatchObject({ topSpacer: 100, totalHeight: 1_040 });
  });

  it("scrolls to an unmounted key, exposes pending focus, then focuses on mount", () => {
    let result!: UseVirtualCollectionResult<Item>;
    const view = render(
      <Harness
        items={makeItems(100)}
        getItemKey={getItemKey}
        estimateHeight={50}
        threshold={10}
        overscan={0}
        scrollOwner="self"
        focusable
        prepareContainer={prepareSelf(0, 100, 5_000)}
        onResult={(next) => {
          result = next;
        }}
      />,
    );
    const container = view.getByTestId("container");
    container.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
      const top = typeof options === "number" ? options : (options?.top ?? 0);
      container.scrollTop = top;
      container.dispatchEvent(new Event("scroll"));
    });

    let found = false;
    act(() => {
      found = result.scrollToKey("50", { align: "start", behavior: "smooth", focus: true });
    });
    expect(found).toBe(true);
    expect(result.pendingFocusKey).toBe("50");
    expect(view.queryByTestId("item-50")).toBeNull();
    expect(frameCallbacks.size).toBe(1);

    flushFrames();
    const target = view.getByTestId("item-50").querySelector("button");
    expect(document.activeElement).toBe(target);
    expect(result.pendingFocusKey).toBeNull();
    expect(container.scrollTop).toBe(2_500);

    act(() => result.scrollToKey("0", { focus: true }));
    expect(document.activeElement).toBe(view.getByTestId("item-0").querySelector("button"));
    expect(result.scrollToKey("missing", { focus: true })).toBe(false);
  });

  it("can cancel a pending keyed focus before the target mounts", () => {
    let result!: UseVirtualCollectionResult<Item>;
    render(
      <Harness
        items={makeItems(100)}
        getItemKey={getItemKey}
        estimateHeight={50}
        threshold={10}
        overscan={0}
        scrollOwner="self"
        focusable
        prepareContainer={prepareSelf(0, 100, 5_000)}
        onResult={(next) => {
          result = next;
        }}
      />,
    );
    const container = document.querySelector<HTMLElement>("[data-testid='container']")!;
    container.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
      container.scrollTop = typeof options === "number" ? options : (options?.top ?? 0);
      container.dispatchEvent(new Event("scroll"));
    });

    act(() => result.scrollToKey("50", { behavior: "smooth", focus: true }));
    expect(result.pendingFocusKey).toBe("50");
    act(() => result.clearPendingFocus());
    flushFrames();
    expect(result.pendingFocusKey).toBeNull();
    expect(document.activeElement).not.toBe(
      document.querySelector("[data-testid='item-50'] button"),
    );
  });

  it("clamps owner scroll and extent after a filter removes the anchor", () => {
    let result!: UseVirtualCollectionResult<Item>;
    const props = {
      getItemKey,
      estimateHeight: 100,
      threshold: 1,
      overscan: 0,
      scrollOwner: "self" as const,
      prepareContainer: prepareSelf(0, 100, 2_000),
      onResult: (next: UseVirtualCollectionResult<Item>) => {
        result = next;
      },
    };
    const view = render(<Harness {...props} items={makeItems(20)} />);
    const container = view.getByTestId("container");

    act(() => {
      result.scrollToKey("15", { align: "start" });
    });
    expect(container.scrollTop).toBe(1_500);
    expect(result).toMatchObject({ startIndex: 15, endIndex: 16, topSpacer: 1_500 });

    view.rerender(<Harness {...props} items={makeItems(3)} />);
    expect(container.scrollTop).toBe(200);
    expect(result).toMatchObject({
      itemCount: 3,
      startIndex: 2,
      endIndex: 3,
      totalHeight: 300,
      topSpacer: 200,
      bottomSpacer: 0,
    });
  });

  it("clamps the owner when a measured item shrinks the collection extent", () => {
    let result!: UseVirtualCollectionResult<Item>;
    render(
      <Harness
        items={makeItems(5)}
        getItemKey={getItemKey}
        estimateHeight={100}
        threshold={1}
        overscan={1}
        scrollOwner="self"
        prepareContainer={prepareSelf(300, 100, 500)}
        onResult={(next) => {
          result = next;
        }}
      />,
    );
    const container = document.querySelector<HTMLElement>("[data-testid='container']")!;
    expect(container.scrollTop).toBe(300);
    expect(result).toMatchObject({ startIndex: 2, endIndex: 5, totalHeight: 500 });

    act(() => {
      result.reportHeight("3", 10);
      result.reportHeight("4", 10);
    });
    expect(container.scrollTop).toBe(220);
    expect(result).toMatchObject({
      totalHeight: 320,
      bottomSpacer: 0,
    });
  });

  it("drops pending focus when a filter removes the requested key", () => {
    let result!: UseVirtualCollectionResult<Item>;
    const props = {
      getItemKey,
      estimateHeight: 50,
      threshold: 10,
      overscan: 0,
      scrollOwner: "self" as const,
      focusable: true,
      prepareContainer: prepareSelf(0, 100, 5_000),
      onResult: (next: UseVirtualCollectionResult<Item>) => {
        result = next;
      },
    };
    const view = render(<Harness {...props} items={makeItems(100)} />);
    const container = view.getByTestId("container");
    container.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
      container.scrollTop = typeof options === "number" ? options : (options?.top ?? 0);
      container.dispatchEvent(new Event("scroll"));
    });

    act(() => result.scrollToKey("50", { align: "start", behavior: "smooth", focus: true }));
    expect(result.pendingFocusKey).toBe("50");
    view.rerender(<Harness {...props} items={makeItems(3)} />);
    expect(result.pendingFocusKey).toBeNull();
  });

  it("keeps small collections in normal flow while keyed scroll/focus still works", () => {
    let result!: UseVirtualCollectionResult<Item>;
    const view = render(
      <Harness
        items={makeItems(3)}
        getItemKey={getItemKey}
        estimateHeight={100}
        threshold={3}
        scrollOwner="self"
        focusable
        prepareContainer={prepareSelf(0, 100, 300)}
        onResult={(next) => {
          result = next;
        }}
      />,
    );

    expect(result).toMatchObject({
      active: false,
      startIndex: 0,
      endIndex: 3,
      totalHeight: 0,
      topSpacer: 0,
      bottomSpacer: 0,
    });
    expect(observerInstances).toHaveLength(0);
    expect(view.getAllByTestId(/^item-/)).toHaveLength(3);

    act(() => result.scrollToKey("2", { focus: true }));
    expect(view.getByTestId("container").scrollTop).toBe(200);
    expect(document.activeElement).toBe(view.getByTestId("item-2").querySelector("button"));
  });

  it("tears down observers, listeners, and pending frames on unmount", () => {
    const view = render(
      <Harness
        items={makeItems(100)}
        getItemKey={getItemKey}
        estimateHeight={20}
        threshold={10}
        scrollOwner="self"
        prepareContainer={prepareSelf(0, 100, 2_000)}
      />,
    );
    const container = view.getByTestId("container");
    const observer = observerInstances[0];
    const removeContainerListener = vi.spyOn(container, "removeEventListener");
    const removeWindowListener = vi.spyOn(window, "removeEventListener");
    const cancel = cancelFrameMock;

    act(() => {
      container.scrollTop = 100;
      container.dispatchEvent(new Event("scroll"));
    });
    expect(frameCallbacks.size).toBe(1);

    view.unmount();
    expect(observer.disconnect).toHaveBeenCalledOnce();
    expect(removeContainerListener).toHaveBeenCalledWith("scroll", expect.any(Function));
    expect(removeWindowListener).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(cancel).toHaveBeenCalled();
    expect(frameCallbacks.size).toBe(0);
  });

  it("keeps StrictMode effect cleanup balanced", () => {
    const addWindowListener = vi.spyOn(window, "addEventListener");
    const removeWindowListener = vi.spyOn(window, "removeEventListener");
    const view = render(
      <StrictMode>
        <Harness
          items={makeItems(20)}
          getItemKey={getItemKey}
          estimateHeight={20}
          threshold={5}
          scrollOwner="self"
          prepareContainer={prepareSelf()}
        />
      </StrictMode>,
    );

    expect(observerInstances.length).toBeGreaterThanOrEqual(2);
    expect(observerInstances[0].disconnect).toHaveBeenCalledOnce();
    expect(observerInstances[observerInstances.length - 1].disconnect).not.toHaveBeenCalled();
    const resizeAdds = addWindowListener.mock.calls.filter(([type]) => type === "resize");
    const resizeRemoves = removeWindowListener.mock.calls.filter(([type]) => type === "resize");
    expect(resizeAdds.length - resizeRemoves.length).toBe(1);

    view.unmount();
    expect(observerInstances[observerInstances.length - 1].disconnect).toHaveBeenCalledOnce();
  });

  it("still supports manual measurement when ResizeObserver is unavailable", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    let result!: UseVirtualCollectionResult<Item>;
    render(
      <Harness
        items={makeItems(3)}
        getItemKey={getItemKey}
        estimateHeight={20}
        threshold={1}
        overscan={0}
        scrollOwner="self"
        prepareContainer={prepareSelf(0, 40, 100)}
        onResult={(next) => {
          result = next;
        }}
      />,
    );

    act(() => result.reportHeight("0", 30));
    expect(result).toMatchObject({ startIndex: 0, endIndex: 2, totalHeight: 70 });
  });
});
