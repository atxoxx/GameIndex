// Headless row windowing for large flat grids.
//
// Shared by the desktop LibraryVirtualGrid and the Big Screen GameGrid so
// the two no longer carry slightly different copies of the same algorithm
// (they used to disagree on the virtualize threshold and on how the scroll
// owner is found). The hook owns measurement, scroll tracking and the row
// window; callers keep only their card renderer and focus handling.
//
// The `measure` callback resolves grid-specific geometry from the painted
// DOM and returns it; the hook stores it and recomputes the window whenever
// it changes (e.g. after a layout-preset swap reshapes the cards).

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

export interface RowGeometry {
  /** Height of one card row in px. */
  rowHeight: number;
  /** Gap between rows in px. */
  gap: number;
  /** Number of columns the grid resolved to. */
  cols: number;
}

export interface WindowedRowsOptions<T extends HTMLElement = HTMLElement> {
  /** Element whose size is measured (the grid's scroll/container root). */
  containerRef: RefObject<T | null>;
  /** Total number of items in the flat list. */
  itemCount: number;
  /** Virtualization kicks in above this many items. */
  threshold: number;
  /** Rows mounted above and below the visible window. Defaults to 2. */
  overscan?: number;
  /** Resolve grid geometry from the painted element. */
  measure?: (el: T) => RowGeometry | void;
  /**
   * `self` when the measured element scrolls itself; `ancestor` walks up
   * to the nearest scroll owner and falls back to `window`. Defaults to
   * `ancestor`.
   */
  scrollOwner?: "self" | "ancestor";
  /** Reset the scroll owner to the top whenever this value changes. */
  resetKey?: string;
  /**
   * Identity of the measured DOM node. Callers whose render branches
   * swap the container element (e.g. flat vs grouped grid) must change
   * this so the listeners rebind to the live node.
   */
  containerKey?: string;
  /** Extra elements whose resize should trigger a re-measure. */
  observeTargets?: (el: T) => Element[];
}

export interface WindowedRows {
  /** True once `itemCount > threshold`. */
  active: boolean;
  /** Measured scroll offset of the grid, relative to its scroll owner. */
  scrollTop: number;
  /** Measured viewport height of the scroll owner. */
  viewportH: number;
  /** Measured width of the container element. */
  containerW: number;
  /** Latest geometry reported by `measure`. */
  geometry: RowGeometry;
  firstRow: number;
  lastRow: number;
  rowCount: number;
  totalHeight: number;
  rowStride: number;
  /** Force a measurement (also called automatically on resize/scroll setup). */
  refresh: () => void;
}

const FALLBACK_GEOMETRY: RowGeometry = { rowHeight: 0, gap: 0, cols: 1 };

function isWindow(target: HTMLElement | Window): target is Window {
  return target === window;
}

function findScrollContainer(el: HTMLElement): HTMLElement | Window {
  let node: HTMLElement | null = el.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(style.overflowY)) return node;
    node = node.parentElement;
  }
  return window;
}

/**
 * Track a flat grid's visible row range without rendering anything.
 * Scroll updates are throttled with rAF and only committed when the
 * windowed row actually changes, so wheel frames don't re-render the
 * cards when the DOM would be identical.
 */
export function useWindowedRows<T extends HTMLElement = HTMLElement>({
  containerRef,
  itemCount,
  threshold,
  overscan = 2,
  measure,
  scrollOwner = "ancestor",
  resetKey,
  containerKey,
  observeTargets,
}: WindowedRowsOptions<T>): WindowedRows {
  const active = itemCount > threshold;
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(0);
  const [containerW, setContainerW] = useState(0);
  const [geometry, setGeometry] = useState<RowGeometry>(FALLBACK_GEOMETRY);

  const ownerRef = useRef<HTMLElement | Window | null>(null);
  const strideRef = useRef(0);
  const lastWindowedRowRef = useRef(-1);
  const resetKeyStateRef = useRef<{ initialized: boolean; key: string | undefined }>({
    initialized: false,
    key: undefined,
  });
  // Keep callbacks in refs so the listeners are installed once per mode,
  // not on every caller render (both callers pass inline functions).
  const measureRef = useRef(measure);
  measureRef.current = measure;
  const observeTargetsRef = useRef(observeTargets);
  observeTargetsRef.current = observeTargets;

  strideRef.current = geometry.rowHeight + geometry.gap;

  const refresh = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nextW = el.clientWidth || rect.width;
    // Equality guard is load-bearing: refresh() runs from ResizeObserver, and
    // writing an unchanged width would re-render -> relayout -> fire the RO
    // again -> infinite loop that freezes the page.
    setContainerW((prev) => (prev === nextW ? prev : nextW));
    const owner = ownerRef.current ?? el;
    const height = isWindow(owner)
      ? window.innerHeight
      : owner === el
        ? rect.height
        : owner.clientHeight;
    if (height > 0) setViewportH(height);
    const next = measureRef.current?.(el);
    if (next) {
      setGeometry((prev) =>
        prev.rowHeight === next.rowHeight &&
        prev.gap === next.gap &&
        prev.cols === next.cols
          ? prev
          : next,
      );
    }
  }, [containerRef]);

  useEffect(() => {
    if (!active) return;
    const el = containerRef.current;
    if (!el) return;

    const owner = scrollOwner === "self" ? el : findScrollContainer(el);
    ownerRef.current = owner;
    lastWindowedRowRef.current = -1;

    const readScroll = () => {
      const elRect = el.getBoundingClientRect();
      let relativeTop: number;
      if (isWindow(owner)) {
        relativeTop = Math.max(0, -elRect.top);
      } else if (owner === el) {
        relativeTop = Math.max(0, el.scrollTop);
      } else {
        relativeTop = Math.max(0, owner.getBoundingClientRect().top - elRect.top);
      }
      const stride = strideRef.current > 0 ? strideRef.current : 1;
      const row = Math.floor(relativeTop / stride);
      if (row !== lastWindowedRowRef.current) {
        lastWindowedRowRef.current = row;
        setScrollTop(relativeTop);
      }
    };

    refresh();
    readScroll();

    const ro = new ResizeObserver(() => refresh());
    ro.observe(el);
    if (!isWindow(owner)) ro.observe(owner);
    for (const target of observeTargetsRef.current?.(el) ?? []) ro.observe(target);
    window.addEventListener("resize", refresh);

    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        readScroll();
      });
    };
    owner.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", refresh);
      owner.removeEventListener("scroll", onScroll);
      ownerRef.current = null;
    };
  }, [active, containerRef, scrollOwner, containerKey, refresh]);

  useEffect(() => {
    const state = resetKeyStateRef.current;
    // Only a post-mount change resets: resetting on mount would undo a
    // restored scroll position (MainContent's POP restore lands in a layout
    // effect, before this passive effect's rAF fires).
    if (!state.initialized) {
      state.initialized = true;
      state.key = resetKey;
      return;
    }
    if (!resetKey || Object.is(state.key, resetKey)) return;
    // Inactive there is no window to reset; keep the stale key so activation
    // under this resetKey still lands at the top.
    if (!active) return;
    state.key = resetKey;
    requestAnimationFrame(() => {
      const owner = ownerRef.current;
      if (!owner) return;
      if (isWindow(owner)) window.scrollTo({ top: 0 });
      else owner.scrollTop = 0;
    });
  }, [active, resetKey]);

  const cols = Math.max(1, geometry.cols);
  const rowStride = geometry.rowHeight + geometry.gap;
  const rowCount = Math.ceil(itemCount / cols);
  const totalHeight =
    rowCount > 0
      ? rowCount * geometry.rowHeight + (rowCount - 1) * geometry.gap
      : 0;
  const visibleRows =
    rowStride > 0 ? Math.ceil(viewportH / rowStride) + overscan * 2 : overscan * 2;
  const firstRow =
    rowStride > 0 ? Math.max(0, Math.floor(scrollTop / rowStride) - overscan) : 0;
  const lastRow = Math.min(rowCount - 1, firstRow + visibleRows);

  return {
    active,
    scrollTop,
    viewportH,
    containerW,
    geometry,
    firstRow,
    lastRow,
    rowCount,
    totalHeight,
    rowStride,
    refresh,
  };
}
