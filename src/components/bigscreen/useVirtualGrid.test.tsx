import { useCallback } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  useVirtualGrid,
  type UseVirtualGridResult,
} from "./useVirtualGrid";

interface Item {
  id: string;
}

const items: Item[] = Array.from({ length: 100 }, (_, index) => ({
  id: String(index),
}));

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

function prepareSelf(element: HTMLDivElement): void {
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    value: 100,
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 5_000,
  });
  element.getBoundingClientRect = () => makeRect(0, 100);
}

function Harness({
  onResult,
}: {
  onResult: (result: UseVirtualGridResult<Item>) => void;
}) {
  const virtual = useVirtualGrid({
    items,
    getItemKey: (item) => item.id,
    itemThreshold: 6,
    estimateRowHeight: 50,
    fallbackColumns: 3,
    overscan: 0,
    scrollOwner: "self",
  });
  onResult(virtual);
  const containerCallback = useCallback(
    (element: HTMLDivElement | null) => {
      virtual.containerRef.current = element;
      if (element) prepareSelf(element);
    },
    [virtual.containerRef],
  );

  return (
    <div ref={containerCallback} data-testid="container">
      {virtual.active ? <div style={{ height: virtual.topSpacer }} /> : null}
      {virtual.visibleRows.map((row) => (
        <div
          key={row.key}
          ref={virtual.registerItem(row.key)}
          data-virtual-grid-row
          style={{ display: "grid", gridTemplateColumns: "100px 100px 100px" }}
        >
          {row.items.map((item) => (
            <button key={item.id} type="button" data-virtual-key={item.id}>
              {item.id}
            </button>
          ))}
        </div>
      ))}
      {virtual.active ? <div style={{ height: virtual.bottomSpacer }} /> : null}
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useVirtualGrid keyed focus", () => {
  it("scrolls by row geometry but focuses the restored item card, not its row", () => {
    let result!: UseVirtualGridResult<Item>;
    const view = render(<Harness onResult={(next) => (result = next)} />);

    act(() => {
      expect(result.scrollToKey("50", { focus: true, align: "start" })).toBe(true);
    });

    expect(result.pendingFocusKey).toBeNull();
    const target = view.container.querySelector<HTMLElement>(
      '[data-virtual-key="50"]',
    );
    expect(target).not.toBeNull();
    expect(document.activeElement).toBe(target);
    expect((document.activeElement as HTMLElement).hasAttribute("data-virtual-grid-row")).toBe(
      false,
    );
    expect(view.getByTestId("container").scrollTop).toBeGreaterThan(0);
  });
});
