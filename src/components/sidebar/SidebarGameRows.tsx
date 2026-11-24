import { memo, useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { useWindowedRows } from "../../hooks/useWindowedRows";
import type { Game } from "../../types/game";
import type { SidebarDensity } from "./types";

const SIDEBAR_WINDOW_THRESHOLD = 50;
const SIDEBAR_OVERSCAN = 6;

interface SidebarGameRowsProps {
  games: Game[];
  /** Stable section prefix. A row key is `${rowKeyPrefix}:${game.id}`. */
  rowKeyPrefix: string;
  className: string;
  density: SidebarDensity;
  /** Changes when the row box model can change (density or icon-rail mode). */
  layoutKey: string;
  renderRow: (game: Game, rowKey: string) => ReactNode;
  focusTargetKey: string | null;
  onFocusTargetMounted: (rowKey: string, element: HTMLElement) => void;
}

function measureSidebarRow(element: HTMLElement) {
  const row = element.querySelector<HTMLElement>("[data-sidebar-row-key]");
  if (!row) return;
  const rowHeight = row.getBoundingClientRect().height;
  if (rowHeight <= 0) return;
  const marginBottom = Number.parseFloat(getComputedStyle(row).marginBottom) || 0;
  return { rowHeight, gap: marginBottom, cols: 1 };
}

/**
 * Window one sidebar section while leaving its header, neighbouring sections
 * and dividers in the `.sidebar-list` flow. The shared hook supplies the scroll
 * sensor and flat row range; this component translates that range into top and
 * bottom spacers around the mounted rows.
 */
function SidebarGameRowsBase({
  games,
  rowKeyPrefix,
  className,
  density,
  layoutKey,
  renderRow,
  focusTargetKey,
  onFocusTargetMounted,
}: SidebarGameRowsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const windowed = useWindowedRows<HTMLDivElement>({
    containerRef,
    itemCount: games.length,
    threshold: SIDEBAR_WINDOW_THRESHOLD,
    overscan: SIDEBAR_OVERSCAN,
    containerKey: `${rowKeyPrefix}:${layoutKey}:${density}`,
    measure: measureSidebarRow,
    observeTargets: (element) =>
      Array.from(element.querySelectorAll<HTMLElement>("[data-sidebar-row-key]")),
  });

  const firstRow = windowed.active ? windowed.firstRow : 0;
  const lastRow = windowed.active ? windowed.lastRow : games.length - 1;
  const visibleGames = games.slice(firstRow, lastRow + 1);
  const rowStride = windowed.rowStride;
  // Every rendered row owns its measured bottom margin. Reserving a full stride
  // for hidden rows preserves that margin instead of accumulating the hook's
  // grid-style trailing-gap subtraction across the window.
  const topSpace = windowed.active ? firstRow * rowStride : 0;
  const bottomSpace = windowed.active
    ? Math.max(0, (games.length - lastRow - 1) * rowStride)
    : 0;

  const restorePendingFocus = useCallback(() => {
    if (!focusTargetKey || firstRow > lastRow) return;
    const target = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>("[data-sidebar-row-key]") ?? [],
    ).find((element) => element.dataset.sidebarRowKey === focusTargetKey);
    if (target) onFocusTargetMounted(focusTargetKey, target);
  }, [focusTargetKey, firstRow, lastRow, onFocusTargetMounted]);

  // A keyboard move can cross a window boundary. The target does not exist
  // during the keydown render, so focus it only after its section mounts it.
  useLayoutEffect(restorePendingFocus);

  return (
    <div
      ref={containerRef}
      className={className}
      data-sidebar-rows-key={rowKeyPrefix}
      data-sidebar-windowed={windowed.active ? "true" : "false"}
    >
      {topSpace > 0 && (
        <div
          className="sidebar-row-spacer"
          data-sidebar-spacer="top"
          aria-hidden="true"
          style={{ height: topSpace }}
        />
      )}
      {visibleGames.map((game) => {
        const rowKey = `${rowKeyPrefix}:${game.id}`;
        return renderRow(game, rowKey);
      })}
      {bottomSpace > 0 && (
        <div
          className="sidebar-row-spacer"
          data-sidebar-spacer="bottom"
          aria-hidden="true"
          style={{ height: bottomSpace }}
        />
      )}
    </div>
  );
}

export const SidebarGameRows = memo(SidebarGameRowsBase);
export default SidebarGameRows;
