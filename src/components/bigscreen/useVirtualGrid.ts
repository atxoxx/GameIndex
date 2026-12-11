import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import {
  useVirtualCollection,
  type ScrollToKeyOptions,
  type UseVirtualCollectionResult,
} from "../../hooks/useVirtualCollection";
import type { VirtualCollectionKey } from "../../utils/virtualCollection";

export interface VirtualGridRow<TItem> {
  key: string;
  items: TItem[];
}

interface UseVirtualGridOptions<TItem> {
  items: readonly TItem[];
  getItemKey: (item: TItem, index: number) => VirtualCollectionKey;
  /** Virtualization starts when the item count is greater than this value. */
  itemThreshold: number;
  estimateRowHeight: number;
  /** Used only until the first real grid row can be measured. */
  fallbackColumns?: number;
  overscan?: number;
  scrollOwner?: "self" | "ancestor";
  resetKey?: string | number;
}

export interface UseVirtualGridResult<TItem>
  extends Omit<
    UseVirtualCollectionResult<VirtualGridRow<TItem>>,
    "scrollToKey" | "pendingFocusKey" | "clearPendingFocus"
  > {
  columns: number;
  visibleRows: readonly VirtualGridRow<TItem>[];
  /** Geometry is row-based, but callers scroll/focus by stable item key. */
  scrollToKey: (key: VirtualCollectionKey, options?: ScrollToKeyOptions) => boolean;
  /** The item card waiting to mount and receive focus. */
  pendingFocusKey: VirtualCollectionKey | null;
  clearPendingFocus: () => void;
}

function gridColumnCount(element: HTMLElement | null): number {
  if (!element) return 0;
  const template = getComputedStyle(element).gridTemplateColumns;
  if (!template || template === "none") return 0;
  return template.split(" ").filter(Boolean).length;
}

function measureGridRow(element: HTMLElement): number {
  const rect = element.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  const gap = Number.parseFloat(getComputedStyle(element).rowGap) || 0;
  return rect.height + gap;
}

function findVirtualTarget(
  container: HTMLElement,
  key: VirtualCollectionKey,
): HTMLElement | null {
  const keyText = String(key);
  return (
    Array.from(container.querySelectorAll<HTMLElement>("[data-virtual-key]")).find(
      (candidate) => candidate.dataset.virtualKey === keyText,
    ) ?? null
  );
}

/**
 * Row-window adapter for responsive CSS grids.
 *
 * `useVirtualCollection` models vertical slots. This adapter groups items into
 * measured grid rows while preserving item-keyed scrolling and focus, so a
 * remembered card can be restored even when its row is not mounted. Row keys
 * remain the collection geometry keys; the pending focus is tracked locally by
 * item key and applied once that card is inside the rendered row window.
 */
export function useVirtualGrid<TItem>(
  options: UseVirtualGridOptions<TItem>,
): UseVirtualGridResult<TItem> {
  const {
    items,
    getItemKey,
    itemThreshold,
    estimateRowHeight,
    fallbackColumns = 4,
    overscan,
    scrollOwner,
    resetKey,
  } = options;
  const [columns, setColumns] = useState(Math.max(1, fallbackColumns));
  const [pendingFocusKey, setPendingFocusKey] =
    useState<VirtualCollectionKey | null>(null);

  const rows = useMemo<VirtualGridRow<TItem>[]>(() => {
    const result: VirtualGridRow<TItem>[] = [];
    for (let start = 0; start < items.length; start += columns) {
      const rowItems = items.slice(start, start + columns);
      const firstKey = getItemKey(rowItems[0], start);
      const lastKey = getItemKey(rowItems[rowItems.length - 1], start + rowItems.length - 1);
      result.push({
        key: `row:${columns}:${rowItems.length}:${firstKey}:${lastKey}`,
        items: rowItems,
      });
    }
    return result;
  }, [columns, getItemKey, items]);

  // Stable identity: `useVirtualCollection` memoises its key list on
  // `getItemKey`, so an inline arrow would rebuild it on every render.
  const getRowKey = useCallback((row: VirtualGridRow<TItem>) => row.key, []);
  const collection = useVirtualCollection({
    items: rows,
    getItemKey: getRowKey,
    estimateHeight: estimateRowHeight,
    threshold: Math.max(1, Math.floor(itemThreshold / Math.max(1, columns))),
    overscan,
    scrollOwner,
    resetKey,
    measureItem: measureGridRow,
  });

  const rowByItemKey = useMemo(() => {
    const result = new Map<VirtualCollectionKey, VirtualCollectionKey>();
    let index = 0;
    for (const row of rows) {
      for (const item of row.items) {
        result.set(getItemKey(item, index), row.key);
        index += 1;
      }
    }
    return result;
  }, [getItemKey, items, rows]);

  const clearPendingFocus = useCallback(() => setPendingFocusKey(null), []);

  useEffect(() => {
    setPendingFocusKey(null);
  }, [resetKey]);

  const scrollToKey = useCallback(
    (key: VirtualCollectionKey, scrollOptions: ScrollToKeyOptions = {}) => {
      const rowKey = rowByItemKey.get(key);
      if (!rowKey) return false;
      const found = collection.scrollToKey(rowKey, {
        ...scrollOptions,
        focus: false,
      });
      if (found && scrollOptions.focus) setPendingFocusKey(key);
      return found;
    },
    [collection.scrollToKey, rowByItemKey],
  );

  // Apply the pending item-keyed focus after the scroll geometry has mounted
  // the card. A smooth scroll may need several row-window commits; the pending
  // key survives until its card appears.
  useLayoutEffect(() => {
    if (pendingFocusKey === null) return;
    if (!rowByItemKey.has(pendingFocusKey)) {
      setPendingFocusKey(null);
      return;
    }
    const container = collection.containerRef.current;
    if (!container) return;
    const target = findVirtualTarget(container, pendingFocusKey);
    if (!target) return;
    target.focus({ preventScroll: true });
    const activeElement = target.ownerDocument.activeElement;
    if (activeElement === target || target.contains(activeElement)) {
      setPendingFocusKey(null);
    }
  }, [collection.containerRef, collection.visibleItems, pendingFocusKey, rowByItemKey]);

  const measureColumns = useCallback(() => {
    const row =
      collection.containerRef.current?.querySelector<HTMLElement>(
        "[data-virtual-grid-row]",
      ) ?? null;
    const next = gridColumnCount(row);
    if (next > 0) setColumns((current) => (current === next ? current : next));
  }, [collection.containerRef]);

  useLayoutEffect(() => {
    measureColumns();
    const container = collection.containerRef.current;
    if (!container || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measureColumns);
    observer.observe(container);
    return () => observer.disconnect();
  }, [collection.containerRef, measureColumns]);

  return {
    ...collection,
    columns,
    visibleRows: collection.visibleItems,
    scrollToKey,
    pendingFocusKey,
    clearPendingFocus,
  };
}
