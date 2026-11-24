import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  useVirtualCollection,
  type UseVirtualCollectionOptions,
} from "../../hooks/useVirtualCollection";

export interface VirtualGridRow<TItem> {
  key: string;
  items: TItem[];
}

/** Resolve the same auto-fill column count used by the CSS grid. */
export function useVirtualGridColumns(
  containerRef: RefObject<HTMLDivElement | null>,
  fallbackColumns: number,
  enabled = true,
): number {
  const [columns, setColumns] = useState(fallbackColumns);

  useLayoutEffect(() => {
    if (!enabled) return;
    const element = containerRef.current;
    if (!element) return;

    const measure = () => {
      const width = element.clientWidth;
      if (width <= 0) return;
      const probe = element.querySelector<HTMLElement>("[data-virtual-grid-probe]");
      const minWidth = probe?.getBoundingClientRect().width || 0;
      if (minWidth <= 0) return;
      const style = getComputedStyle(
        element.querySelector<HTMLElement>("[data-virtual-grid-row]") ?? element,
      );
      const gap = Number.parseFloat(style.columnGap) || 0;
      setColumns(Math.max(1, Math.floor((width + gap) / (minWidth + gap))));
    };

    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    const probe = element.querySelector<HTMLElement>("[data-virtual-grid-probe]");
    if (probe) observer.observe(probe);
    return () => observer.disconnect();
  }, [containerRef, enabled]);

  return columns;
}

export function makeVirtualGridRows<TItem>(
  items: readonly TItem[],
  columns: number,
  getItemKey: (item: TItem) => string,
): VirtualGridRow<TItem>[] {
  const size = Math.max(1, columns);
  const rows: VirtualGridRow<TItem>[] = [];
  for (let start = 0; start < items.length; start += size) {
    const rowItems = items.slice(start, start + size);
    rows.push({ key: getItemKey(rowItems[0]), items: rowItems });
  }
  return rows;
}

interface VirtualGridRowsProps<TItem> extends Pick<
  UseVirtualCollectionOptions<VirtualGridRow<TItem>>,
  "estimateHeight" | "resetKey" | "containerKey" | "overscan"
> {
  items: readonly TItem[];
  columns: number;
  getItemKey: (item: TItem) => string;
  itemThreshold: number;
  className: string;
  rowClassName: string;
  minWidthVar: string;
  fallbackMinWidth: number;
  containerRef?: RefObject<HTMLDivElement | null>;
  renderItem: (item: TItem) => ReactNode;
}

/**
 * A CSS-grid-compatible keyed window. Each mounted collection item is one
 * complete grid row, so measured row heights and spacers retain the desktop
 * grid's geometry while only a bounded number of cards mount.
 */
export function VirtualGridRows<TItem>({
  items,
  columns,
  getItemKey,
  itemThreshold,
  className,
  rowClassName,
  minWidthVar,
  fallbackMinWidth,
  estimateHeight,
  resetKey,
  containerKey,
  overscan = 2,
  containerRef: externalContainerRef,
  renderItem,
}: VirtualGridRowsProps<TItem>) {
  const rows = useMemo(
    () => makeVirtualGridRows(items, columns, getItemKey),
    [items, columns, getItemKey],
  );
  const collection = useVirtualCollection({
    items: rows,
    getItemKey: (row) => row.key,
    estimateHeight,
    threshold: Math.max(1, Math.floor(itemThreshold / Math.max(1, columns))),
    overscan,
    resetKey,
    containerKey,
  });
  const setContainerRef = useCallback(
    (element: HTMLDivElement | null) => {
      collection.containerRef.current = element;
      if (externalContainerRef) externalContainerRef.current = element;
    },
    [collection.containerRef, externalContainerRef],
  );
  const probeStyle: CSSProperties = {
    width: `var(${minWidthVar}, ${fallbackMinWidth}px)`,
  };

  return (
    <div
      ref={setContainerRef}
      className={className}
      data-virtualized={collection.active ? "true" : "false"}
    >
      <div
        data-virtual-grid-probe
        aria-hidden="true"
        className="virtual-grid-probe"
        style={probeStyle}
      />
      {collection.topSpacer > 0 && (
        <div aria-hidden="true" style={{ height: collection.topSpacer }} />
      )}
      {collection.visibleItems.map((row) => (
        <div
          key={row.key}
          ref={collection.registerItem(row.key)}
          className={rowClassName}
          data-virtual-grid-row
        >
          {row.items.map((item) => (
            <div key={getItemKey(item)} className="virtual-grid-cell">
              {renderItem(item)}
            </div>
          ))}
        </div>
      ))}
      {collection.bottomSpacer > 0 && (
        <div aria-hidden="true" style={{ height: collection.bottomSpacer }} />
      )}
    </div>
  );
}
