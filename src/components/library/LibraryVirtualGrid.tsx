import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Game, LibraryDensity } from "../../types/game";
import { PLAY_STATUS_DETAILS } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";
import { useWindowedRows } from "../../hooks/useWindowedRows";
import type { LibrarySort } from "../../hooks/libraryFilters";
import type { LibraryGroupBy } from "./LibraryGroupMenu";

const COLLAPSED_GROUPS_KEY = "gamelib:library:collapsed-groups:v1";

function loadCollapsedGroups(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_GROUPS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true || v === false) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

const VIRTUALIZE_THRESHOLD = 24;

interface LibraryVirtualGridProps {
  items: Game[];
  density: LibraryDensity;
  isBigScreen: boolean;
  groupBy?: LibraryGroupBy;
  resetKey?: string;
  renderItem: (game: Game, index: number) => React.ReactNode;
  /** Active sort, so list-view column headers can act as sort controls. */
  sort?: LibrarySort;
  sortDirection?: "asc" | "desc";
  onSortColumn?: (sort: LibrarySort) => void;
}

interface GameGroup {
  id: string;
  title: string;
  count: number;
  games: Game[];
}

interface GridMetrics {
  cols: number;
  rowStride: number;
  rowGap: number;
  headerHeight: number;
  headerGap: number;
  sectionGap: number;
}

interface GroupLayout {
  group: GameGroup;
  collapsed: boolean;
  cardsTop: number;
  cardsHeight: number;
  rows: number;
  firstRow: number;
  lastRow: number;
  topSpace: number;
  bottomSpace: number;
}

function sameMetrics(a: GridMetrics, b: GridMetrics): boolean {
  return (
    a.cols === b.cols &&
    a.rowStride === b.rowStride &&
    a.rowGap === b.rowGap &&
    a.headerHeight === b.headerHeight &&
    a.headerGap === b.headerGap &&
    a.sectionGap === b.sectionGap
  );
}

/** Rich visual icons for groups based on grouping type & key */
function renderGroupIcon(groupBy: LibraryGroupBy, id: string): ReactNode {
  const norm = id.toLowerCase();

  if (groupBy === "platform") {
    if (norm.includes("steam")) {
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true">
          <path d="M12 2a10 10 0 0 0-10 10c0 4.7 3.25 8.64 7.63 9.71l2.45-3.55a3.67 3.67 0 0 1-.08-.73c0-.18.02-.35.05-.53l-3.32-2.37a2.53 2.53 0 1 1 3.52-3.4l2.36 3.32c.17-.03.35-.05.53-.05 2.03 0 3.67 1.64 3.67 3.67s-1.64 3.67-3.67 3.67c-.24 0-.48-.03-.7-.08l-3.53 2.45A10 10 0 1 0 12 2z" />
        </svg>
      );
    }
    if (norm.includes("gog")) {
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M8 12a4 4 0 1 0 4-4H8v4z" fill="var(--color-bg-primary)" />
        </svg>
      );
    }
    if (norm.includes("epic")) {
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true">
          <path d="M12 2L3 5v14l9 3 9-3V5l-9-3zm0 2.2l6.8 2.3v10.9L12 19.6l-6.8-2.2V6.5L12 4.2z" />
        </svg>
      );
    }
    if (norm.includes("local")) {
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      );
    }
    if (norm.includes("playstation") || norm.includes("ps4") || norm.includes("ps5")) {
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true">
          <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 14.5v-9l7 4.5-7 4.5z" />
        </svg>
      );
    }
    if (norm.includes("xbox")) {
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="var(--color-bg-primary)" strokeWidth="2.5" />
        </svg>
      );
    }
    if (norm.includes("nintendo") || norm.includes("switch")) {
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true">
          <rect x="4" y="4" width="7" height="16" rx="3" />
          <rect x="13" y="4" width="7" height="16" rx="3" />
          <circle cx="7.5" cy="8.5" r="1.5" fill="var(--color-bg-primary)" />
          <circle cx="16.5" cy="15.5" r="1.5" fill="var(--color-bg-primary)" />
        </svg>
      );
    }
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
        <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </svg>
    );
  }

  if (groupBy === "playStatus") {
    if (norm === "playing") {
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true">
          <polygon points="5 3 19 12 5 21 5 3" />
        </svg>
      );
    }
    if (norm === "completed") {
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    }
    if (norm === "backlog") {
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
        </svg>
      );
    }
    if (norm === "on_hold") {
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
          <line x1="10" y1="4" x2="10" y2="20" />
          <line x1="14" y1="4" x2="14" y2="20" />
        </svg>
      );
    }
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
      </svg>
    );
  }

  if (groupBy === "releaseYear") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </svg>
    );
  }

  if (groupBy === "genre") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
    );
  }

  // Alphabetical
  return (
    <span className="lib-group-letter-badge" aria-hidden="true">
      {id.charAt(0)}
    </span>
  );
}

function LibraryVirtualGrid({
  items,
  density,
  isBigScreen,
  groupBy = "none",
  resetKey = "",
  renderItem,
  sort,
  sortDirection = "asc",
  onSortColumn,
}: LibraryVirtualGridProps) {
  const { t } = useLanguage();
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(loadCollapsedGroups);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(collapsedGroups));
    } catch {
      /* storage unavailable */
    }
  }, [collapsedGroups]);
  const [gridMetrics, setGridMetrics] = useState<GridMetrics | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isList = density === "list";
  const useGrouping = groupBy !== "none";

  // Row heights drive both the CSS grid (`gridAutoRows`) and the virtual
  // window, so the two can never drift. This pure resolver is used with
  // the painted element's own width by the shared hook and with the
  // measured width by the render pass.
  const geometryFor = useCallback(
    (width: number) => {
      const narrow = width > 0 && width <= 950;
      const ultraWide = width >= 2200;
      const rowHeight = isList
        ? 68
        : density === "compact"
          ? narrow
            ? 216
            : ultraWide
              ? 264
              : 236
          : narrow
            ? 322
            : ultraWide
              ? 396
              : 348;
      const gap = isList ? 6 : density === "compact" ? (narrow ? 10 : ultraWide ? 16 : 12) : narrow ? 12 : ultraWide ? 20 : 16;
      const minCol = density === "compact" ? (narrow ? 112 : ultraWide ? 152 : 128) : isList ? 99999 : narrow ? 148 : ultraWide ? 214 : 176;
      return { rowHeight, gap, minCol, narrow, ultraWide };
    },
    [density, isList],
  );

  // One windowing implementation for both shells. The grid itself does
  // not scroll, so the hook walks up to the nearest scroll owner. Density
  // is part of containerKey: geometryFor depends on it, and a density swap
  // alone changes no element size, so no ResizeObserver would re-measure.
  const {
    active: useVirtual,
    scrollTop,
    viewportH,
    containerW,
    firstRow,
    lastRow,
    totalHeight,
    rowStride,
  } = useWindowedRows<HTMLDivElement>({
    containerRef: scrollRef,
    itemCount: items.length,
    threshold: VIRTUALIZE_THRESHOLD,
    overscan: 4,
    resetKey,
    containerKey: `${useGrouping ? "grouped" : "flat"}:${density}`,
    measure: (el) => {
      const width = el.clientWidth || el.getBoundingClientRect().width;
      const { rowHeight, gap, minCol } = geometryFor(width);
      return {
        rowHeight,
        gap,
        cols: Math.max(1, Math.floor((width + gap) / (minCol + gap))),
      };
    },
  });

  const { rowHeight, gap, minCol } = geometryFor(containerW);

  // Build grouped structure when groupBy is active
  const groups: GameGroup[] = useMemo(() => {
    if (!useGrouping) return [];

    const map = new Map<string, { title: string; games: Game[] }>();

    // Dynamic year buckets derived from the years actually present:
    // wide spans use decades, medium spans 5-year ranges, narrow spans
    // single years — no hard-coded 2024–2026 / pre-2000 buckets.
    let yearBucketSize = 10;
    let yearMinPresent: number | null = null;
    if (groupBy === "releaseYear") {
      const years: number[] = [];
      for (const g of items) {
        const y = g.releaseDate ? parseInt(g.releaseDate.substring(0, 4), 10) : NaN;
        if (Number.isFinite(y) && y >= 1970 && y <= 2100) years.push(y);
      }
      if (years.length > 0) {
        yearMinPresent = Math.min(...years);
        const span = Math.max(...years) - yearMinPresent;
        yearBucketSize = span > 30 ? 10 : span > 12 ? 5 : 1;
      }
    }

    for (const g of items) {
      let key = "other";
      let title = t("library.groupBy.other");

      if (groupBy === "platform") {
        key = g.platform || "Other";
        title = key;
      } else if (groupBy === "playStatus") {
        key = g.playStatus || "backlog";
        const meta = PLAY_STATUS_DETAILS[g.playStatus || "backlog"];
        title = meta ? t(meta.labelKey) : key;
      } else if (groupBy === "genre") {
        const firstGenre = g.genres && g.genres.length > 0 ? g.genres[0] : null;
        key = firstGenre || "none";
        title = firstGenre || t("library.groupBy.noGenre");
      } else if (groupBy === "releaseYear") {
        const y = g.releaseDate ? parseInt(g.releaseDate.substring(0, 4), 10) : null;
        if (!y || isNaN(y) || y < 1970 || y > 2100) {
          key = "unknown";
          title = t("library.groupBy.noYear");
        } else {
          const start = Math.floor(y / yearBucketSize) * yearBucketSize;
          const end = start + yearBucketSize - 1;
          key = `year-${start}`;
          title = yearBucketSize === 10 ? `${start}s` : yearBucketSize === 1 ? `${start}` : `${start}–${end}`;
          void yearMinPresent;
        }
      } else if (groupBy === "alphabetical") {
        const firstChar = (g.name || "").trim().charAt(0).toUpperCase();
        if (/[A-Z]/.test(firstChar)) {
          key = firstChar;
          title = firstChar;
        } else {
          key = "#";
          title = t("library.groupBy.symbols");
        }
      }

      if (!map.has(key)) {
        map.set(key, { title, games: [] });
      }
      map.get(key)!.games.push(g);
    }

    // Convert map to sorted groups
    const result: GameGroup[] = [];
    map.forEach((value, id) => {
      result.push({
        id,
        title: value.title,
        count: value.games.length,
        games: value.games,
      });
    });

    if (groupBy === "alphabetical" || groupBy === "platform" || groupBy === "genre") {
      result.sort((a, b) => a.title.localeCompare(b.title));
    } else if (groupBy === "releaseYear") {
      const startOf = (id: string) => {
        const n = parseInt(id.replace("year-", ""), 10);
        return Number.isFinite(n) ? n : -1;
      };
      result.sort((a, b) => startOf(b.id) - startOf(a.id));
    }

    return result;
  }, [items, groupBy, useGrouping, t]);

  const toggleGroup = (id: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const useVirtualFlat = !useGrouping && useVirtual;
  const useVirtualGrouped = useGrouping && useVirtual;

  const fallbackCols = density === "list" ? 1 : Math.max(1, Math.floor((containerW + gap) / (minCol + gap)));

  // Grouped mode keeps the browser's own `auto-fill` column layout, so the
  // virtual window has to measure what the grid actually resolved to rather
  // than trusting the flat-grid constants. Approximations cover first paint.
  const metrics = useMemo<GridMetrics>(
    () =>
      gridMetrics ?? {
        cols: fallbackCols,
        rowStride: rowHeight + gap,
        rowGap: gap,
        headerHeight: 50,
        headerGap: 8,
        sectionGap: 24,
      },
    [gridMetrics, fallbackCols, rowHeight, gap]
  );

  const readMetrics = useCallback((): GridMetrics | null => {
    const root = scrollRef.current;
    if (!root) return null;
    const card = root.querySelector<HTMLElement>(".lib-card");
    const cards = card?.closest<HTMLElement>(".lib-cards") ?? null;
    const section = cards?.closest<HTMLElement>(".lib-group-section") ?? null;
    const header = section?.querySelector<HTMLElement>(".lib-group-header");
    if (!card || !cards || !header) return null;

    const num = (value: string) => {
      const parsed = parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    const cardsStyle = getComputedStyle(cards);
    const rowGap = num(cardsStyle.rowGap);
    const rowStride = card.getBoundingClientRect().height + num(getComputedStyle(card).marginBottom) + rowGap;
    const cols = cardsStyle.gridTemplateColumns.split(/\s+/).filter(Boolean).length;
    const headerHeight = header.getBoundingClientRect().height;
    if (rowStride <= 0 || cols <= 0 || headerHeight <= 0) return null;

    const headerGap = section ? num(getComputedStyle(section).rowGap) : 0;
    const sectionGap = num(getComputedStyle(root).rowGap);

    return {
      cols,
      rowStride,
      rowGap,
      headerHeight,
      headerGap: headerGap || 8,
      sectionGap: sectionGap || 24,
    };
  }, []);

  useLayoutEffect(() => {
    if (!useVirtualGrouped) return;
    const next = readMetrics();
    if (!next) return;
    setGridMetrics((prev) => (prev && sameMetrics(prev, next) ? prev : next));
  }, [useVirtualGrouped, readMetrics, containerW, density, isBigScreen, groups, collapsedGroups]);

  // Flatten the groups into a single ordered row timeline. Headers stay in the
  // normal flow so their markup and spacing are untouched; only the game rows
  // inside each group are windowed.
  const groupLayouts = useMemo<GroupLayout[]>(() => {
    if (!useVirtualGrouped) return [];
    const { cols, rowStride, rowGap, headerHeight, headerGap, sectionGap } = metrics;
    const viewportBottom = scrollTop + viewportH;
    const overscanPx = rowStride * 2;

    let cursor = 0;
    return groups.map((group) => {
      const collapsed = collapsedGroups[group.id] || false;
      cursor += headerHeight;
      const cardsTop = cursor;
      let rows = 0;
      let cardsHeight = 0;
      if (!collapsed) {
        cursor += headerGap;
        rows = Math.ceil(group.games.length / cols);
        cardsHeight = rows * rowStride - rowGap;
        cursor += cardsHeight;
      }
      cursor += sectionGap;

      let firstRow = 0;
      let lastRow = rows - 1;
      if (rows > 0) {
        const intersects =
          cardsTop + cardsHeight >= scrollTop - overscanPx && cardsTop <= viewportBottom + overscanPx;
        if (intersects) {
          firstRow = Math.min(
            rows - 1,
            Math.max(0, Math.floor((scrollTop - overscanPx - cardsTop) / rowStride))
          );
          lastRow = Math.min(rows - 1, Math.ceil((viewportBottom + overscanPx - cardsTop) / rowStride) - 1);
          if (lastRow < firstRow) lastRow = firstRow;
        } else {
          // Nothing visible: a single top spacer reserves the group's height.
          firstRow = rows;
          lastRow = rows - 1;
        }
      }

      const topSpace = firstRow > 0 ? firstRow * rowStride - rowGap : 0;
      const hiddenBelow = rows - 1 - lastRow;
      const bottomSpace = hiddenBelow > 0 ? hiddenBelow * rowStride - rowGap : 0;

      return { group, collapsed, cardsTop, cardsHeight, rows, firstRow, lastRow, topSpace, bottomSpace };
    });
  }, [useVirtualGrouped, groups, collapsedGroups, metrics, scrollTop, viewportH]);

  // List view table header: real clickable sort controls with aria-sort.
  const renderListHeader = () => {
    const th = (label: string, sortKey: LibrarySort | null, className: string) => {
      const active = sortKey !== null && sort === sortKey;
      const ariaSort: "ascending" | "descending" | "none" = active
        ? sortDirection === "desc"
          ? "descending"
          : "ascending"
        : "none";
      return (
        <div className={className} role="columnheader" aria-sort={ariaSort}>
          {sortKey && onSortColumn ? (
            <button
              type="button"
              className="lib-th-sort-btn"
              onClick={() => onSortColumn(sortKey)}
              title={active ? (sortDirection === "desc" ? t("sidebar.sortDirection.ascending") : t("sidebar.sortDirection.descending")) : label}
            >
              <span>{label}</span>
              {active && <span aria-hidden="true">{sortDirection === "desc" ? " ↓" : " ↑"}</span>}
            </button>
          ) : (
            <span>{label}</span>
          )}
        </div>
      );
    };
    return (
      <div className="lib-list-table-header" role="row">
        <div className="lib-th-thumb" role="columnheader" aria-sort="none" />
        {th(t("library.table.title"), "alphabetical", "lib-th-title")}
        {th(t("library.table.platform"), "platform", "lib-th-platform")}
        {th(t("library.table.status"), "completion", "lib-th-status")}
        {th(t("library.table.playtime"), "most_played", "lib-th-playtime")}
        {th(t("library.table.rating"), "rating", "lib-th-rating")}
        {th(t("library.table.lastPlayed"), "recently_played", "lib-th-last-played")}
        <div className="lib-th-actions" role="columnheader" aria-sort="none">{t("library.table.actions")}</div>
      </div>
    );
  };

  const renderGroupHeader = (group: GameGroup, isCollapsed: boolean) => (
    <div
      className={`lib-group-header${isCollapsed ? " is-collapsed" : ""}`}
      onClick={() => toggleGroup(group.id)}
      role="button"
      tabIndex={0}
      aria-expanded={!isCollapsed}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          toggleGroup(group.id);
        }
      }}
    >
      <div className="lib-group-header-left">
        <span className="lib-group-icon-badge" aria-hidden="true">
          {renderGroupIcon(groupBy, group.id)}
        </span>
        <h3 className="lib-group-title">{group.title}</h3>
        <span className="lib-group-count-pill">{group.count}</span>
      </div>

      <div className="lib-group-divider-line" aria-hidden="true" />

      <div className="lib-group-header-right">
        <span className="lib-group-toggle-text" aria-hidden="true">
          {isCollapsed ? t("common.show") : t("common.hide")}
        </span>
        <span className={`lib-group-toggle-icon${isCollapsed ? " is-collapsed" : ""}`} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" width="14" height="14">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </div>
    </div>
  );

  const cardsClassName = `lib-cards density-${density}${isBigScreen ? " bigscreen-cards" : ""}${isList ? " lib-cards--list" : ""}`;
  const gridStyle = { ["--lib-row-h" as string]: `${rowHeight}px`, gap: `${gap}px` };

  // Grouped Mode — small libraries keep the original fully-mounted layout.
  if (useGrouping && !useVirtualGrouped) {
    return (
      <div className="lib-grouped-container">
        {isList && renderListHeader()}

        {groups.map((group) => {
          const isCollapsed = collapsedGroups[group.id] || false;

          return (
            <section key={group.id} className="lib-group-section">
              {renderGroupHeader(group, isCollapsed)}

              {!isCollapsed && (
                <div className={cardsClassName} style={gridStyle}>
                  {group.games.map((g, i) => renderItem(g, i))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    );
  }

  // Grouped Mode — large libraries window each group's rows. Headers stay in
  // the document flow; spacers reserve the rows that scroll out of view.
  if (useGrouping && useVirtualGrouped) {
    const { cols } = metrics;
    return (
      <div className="lib-grouped-container" ref={scrollRef}>
        {isList && renderListHeader()}

        {groupLayouts.map((layout) => {
          const { group, collapsed, firstRow, lastRow, rows, topSpace, bottomSpace } = layout;
          // A spacer only reserves its space if it spans as many fixed-height
          // grid tracks as the rows it replaces — a single-track item with a
          // tall `height` overflows instead of pushing the cards below it.
          const hiddenRows = Math.max(0, rows - 1 - lastRow);
          const sliceStart = firstRow * cols;
          const visibleGames = collapsed
            ? []
            : group.games.slice(sliceStart, (lastRow + 1) * cols);

          return (
            <section key={group.id} className="lib-group-section">
              {renderGroupHeader(group, collapsed)}

              {!collapsed && (
                <div className={cardsClassName} style={gridStyle}>
                  {topSpace > 0 && (
                    <div
                      className="lib-group-row-spacer"
                      aria-hidden="true"
                      style={{ gridColumn: "1 / -1", gridRow: `span ${Math.max(1, firstRow)}`, height: topSpace }}
                    />
                  )}
                  {visibleGames.map((g, i) => renderItem(g, sliceStart + i))}
                  {bottomSpace > 0 && (
                    <div
                      className="lib-group-row-spacer"
                      aria-hidden="true"
                      style={{ gridColumn: "1 / -1", gridRow: `span ${Math.max(1, hiddenRows)}`, height: bottomSpace }}
                    />
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    );
  }

  // Non-virtual flat mode
  if (!useVirtualFlat) {
    return (
      <div className="lib-grid-container">
        {isList && renderListHeader()}
        <div className={cardsClassName} style={gridStyle}>
          {items.map((g, i) => renderItem(g, i))}
        </div>
      </div>
    );
  }

  // Virtualized flat grid — the row range and total extent come from the
  // shared hook; this component only renders cards into it.
  const cols = fallbackCols;

  const visible: React.ReactNode[] = [];
  for (let r = firstRow; r <= lastRow; r++) {
    const start = r * cols;
    const rowItems = items.slice(start, start + cols);
    rowItems.forEach((g, i) => visible.push(renderItem(g, start + i)));
  }

  return (
    <div className="lib-grid-container">
      {isList && renderListHeader()}
      <div className="lib-grid-scroll" ref={scrollRef}>
        <div className="lib-grid-spacer" style={{ height: totalHeight }}>
          <div
            className={`${cardsClassName} lib-cards--virtual`}
            style={{
              ...gridStyle,
              transform: `translateY(${firstRow * rowStride}px)`,
              gridTemplateColumns: isList ? "1fr" : `repeat(${cols}, minmax(0, 1fr))`,
            }}
          >
            {visible}
          </div>
        </div>
      </div>
    </div>
  );
}

// Every prop from LibraryPage is memoised (items, resetKey, renderItem) or a
// primitive, so unrelated page state — filters drawer, context menu, modal,
// selected game — used to rebuild all visible card elements for nothing.
//
// `onSortColumn` is deliberately excluded from the comparison: the sole
// production caller (LibraryPage) passes it as an inline closure over the
// current `sort` plus the filter context's stable `setSort` /
// `toggleSortDirection` setters (both `useCallback([])` with functional
// updates). A sort change changes the compared `sort` prop and forces a
// re-render with the fresh closure, so retaining the previous one while
// `sort`/`sortDirection` are unchanged is behaviour-identical — and it keeps
// urgent LibraryPage renders (search keystrokes before the deferred filter
// settles, menus, modals) from rebuilding the whole grid. `renderItem` is
// NOT excluded: selection/running state reaches the cards only through that
// closure, so its identity must keep forcing a re-render.
export default memo(LibraryVirtualGrid, (prev, next) => {
  return (
    prev.items === next.items &&
    prev.density === next.density &&
    prev.isBigScreen === next.isBigScreen &&
    prev.groupBy === next.groupBy &&
    prev.resetKey === next.resetKey &&
    prev.renderItem === next.renderItem &&
    prev.sort === next.sort &&
    prev.sortDirection === next.sortDirection
  );
});
