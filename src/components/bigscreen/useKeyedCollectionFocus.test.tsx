import { useCallback, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { useKeyedCollectionFocus } from "./useKeyedCollectionFocus";
import type { ScrollToKeyOptions } from "../../hooks/useVirtualCollection";

const resolveFocusKey = (focusKey: string) =>
  focusKey.startsWith("news:") ? focusKey.slice("news:".length) : null;

function Harness({
  items,
  pathname = "/news",
}: {
  items: string[];
  pathname?: string;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollToKey = useCallback(
    (key: string, options: ScrollToKeyOptions = {}) => {
      const target = rootRef.current?.querySelector<HTMLElement>(
        `[data-virtual-key="${key}"]`,
      );
      if (!target) return false;
      if (options.focus) target.focus({ preventScroll: true });
      return true;
    },
    [],
  );

  useKeyedCollectionFocus({
    pathname,
    resolveFocusKey,
    scrollToKey,
    itemsKey: items.join("|"),
  });

  return (
    <div ref={rootRef}>
      {items.map((item) => (
        <button key={item} type="button" data-virtual-key={item}>
          {item}
        </button>
      ))}
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useKeyedCollectionFocus", () => {
  it("claims a key before data arrives, then focuses the card when it mounts", async () => {
    const view = render(<Harness items={[]} />);

    const event = new CustomEvent("bigscreen:focus-key", {
      detail: "news:a",
      cancelable: true,
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);

    view.rerender(<Harness items={["a", "b"]} />);

    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.container.querySelector('[data-virtual-key="a"]'),
      ),
    );
  });

  it("leaves unrelated keys for the shell's normal focus fallback", () => {
    render(<Harness items={["a"]} />);
    const event = new CustomEvent("bigscreen:focus-key", {
      detail: "download:other",
      cancelable: true,
    });

    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });
});
