import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown, HardDrive } from "lucide-react";
import type { Game } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";
import { useVirtualCollection } from "../../hooks/useVirtualCollection";
import ContextMenu from "../../components/ui/ContextMenu";
import { GameRow, type GameRowMenuState } from "./GameRow";
import { StorageEmpty } from "./StorageEmpty";
import type { StorageSort, StorageSortColumn, TableColumn } from "./utils";

interface Props {
  games: Game[];
  staleMap: Map<string, boolean>;
  maxBytes: number;
  columns: Set<TableColumn>;
  sort: StorageSort;
  onSortChange: (column: StorageSortColumn) => void;
  selectMode: boolean;
  selected: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  allSelected: boolean;
  onSizeUpdated: (id: string) => void;
  onOpenFolder: (game: Game) => void;
  onMove: (game: Game) => void;
  onUninstall: (game: Game) => void;
  onLaunch: (game: Game) => void;
  emptyTitle: string;
  emptyDescription: string;
  /** Reset/clear-search action shown in the empty state when filters hide rows. */
  emptyAction?: React.ReactNode;
}

interface ColumnDef {
  key: StorageSortColumn | null;
  id: string;
  label: string;
  numeric?: boolean;
}

const VIRTUALIZE_AFTER = 40;
const ROW_ESTIMATE = 49;

/**
 * GamesTable — the library as a real table.
 *
 * A sticky header and click-to-sort columns replace the sort dropdown. Each
 * game is one `<tbody>` so its visible row and optional detail row form a
 * single measured slot; spacer `<tbody>`/`<tr>` adapters represent rows outside
 * the window. Expansion and the context menu live above the window so scrolling
 * a row away cannot reset either.
 */
export function GamesTable({
  games,
  staleMap,
  maxBytes,
  columns,
  sort,
  onSortChange,
  selectMode,
  selected,
  onToggleSelect,
  onToggleSelectAll,
  allSelected,
  onSizeUpdated,
  onOpenFolder,
  onMove,
  onUninstall,
  onLaunch,
  emptyTitle,
  emptyDescription,
  emptyAction,
}: Props) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<GameRowMenuState | null>(null);
  const focusedGameIdRef = useRef<string | null>(null);

  const getItemKey = useCallback((game: Game) => game.id, []);
  const virtual = useVirtualCollection({
    items: games,
    getItemKey,
    estimateHeight: ROW_ESTIMATE,
    threshold: VIRTUALIZE_AFTER,
    overscan: 5,
    containerKey: "storage-games",
  });

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const openMenu = useCallback((state: GameRowMenuState) => setMenu(state), []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const rememberFocus = useCallback((id: string) => {
    focusedGameIdRef.current = id;
  }, []);

  // A focused row can leave the virtual window during scroll. When it mounts
  // again, restore focus without scrolling the page away from the user's place.
  useLayoutEffect(() => {
    const key = focusedGameIdRef.current;
    if (!key || document.activeElement !== document.body) return;
    const rows = virtual.containerRef.current?.querySelectorAll<HTMLElement>("[data-game-id]");
    const target = rows ? [...rows].find((row) => row.dataset.gameId === key) : null;
    target?.focus({ preventScroll: true });
  });

  // Clicking outside the table is a deliberate focus change; do not reclaim it.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && virtual.containerRef.current?.contains(target)) return;
      focusedGameIdRef.current = null;
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [virtual.containerRef]);

  useEffect(() => {
    if (!menu) return;
    if (games.some((game) => game.id === menu.game.id)) return;
    setMenu(null);
  }, [games, menu]);

  const columnDefs: ColumnDef[] = useMemo(
    () => [
      { key: "name", id: "name", label: t("storage.table.name") },
      ...(columns.has("platform")
        ? [{ key: "platform" as const, id: "platform", label: t("storage.columns.platform") }]
        : []),
      ...(columns.has("drive")
        ? [{ key: "drive" as const, id: "drive", label: t("storage.columns.drive") }]
        : []),
      { key: "size", id: "size", label: t("storage.columns.size"), numeric: true },
      ...(columns.has("mods")
        ? [{ key: "mods" as const, id: "mods", label: t("storage.columns.mods"), numeric: true }]
        : []),
      ...(columns.has("lastPlayed")
        ? [{ key: "lastPlayed" as const, id: "lastPlayed", label: t("storage.columns.lastPlayed") }]
        : []),
      ...(columns.has("measuredAt")
        ? [{ key: "measuredAt" as const, id: "measuredAt", label: t("storage.columns.measuredAt") }]
        : []),
    ],
    [columns, t],
  );

  const colSpan = 3 + columns.size + (selectMode ? 1 : 0);
  const visibleGames = virtual.active
    ? virtual.visibleItems
    : games;

  const head = (
    <tr>
      {selectMode && (
        <th className="gt-head gt-head--check" scope="col">
          <label className="gt-check">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={onToggleSelectAll}
              aria-label={t("storage.selectAll")}
            />
          </label>
        </th>
      )}
      {columnDefs.map((column) => {
        const active = column.key != null && sort.column === column.key;
        const direction = active ? sort.direction : null;
        const ariaSort = active
          ? direction === "asc"
            ? "ascending"
            : "descending"
          : "none";
        return (
          <th
            key={column.id}
            scope="col"
            className={[
              "gt-head",
              column.numeric ? "gt-head--num" : "",
              active ? "is-sorted" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-sort={ariaSort}
          >
            {column.key ? (
              <button
                type="button"
                className="gt-sort"
                onClick={() => onSortChange(column.key as StorageSortColumn)}
              >
                {column.label}
                <span className="gt-sort__icon" aria-hidden="true">
                  {direction === "asc" ? (
                    <ArrowUp />
                  ) : direction === "desc" ? (
                    <ArrowDown />
                  ) : (
                    <ChevronsUpDown />
                  )}
                </span>
              </button>
            ) : (
              column.label
            )}
          </th>
        );
      })}
      <th className="gt-head gt-head--chev" scope="col" aria-label={t("storage.table.actions")} />
    </tr>
  );

  if (games.length === 0) {
    return (
      <StorageEmpty
        icon={<HardDrive />}
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    );
  }

  return (
    <>
      <div className="games-table" ref={virtual.containerRef}>
        <table className="gt">
          <thead className="gt-head-row">{head}</thead>
          {virtual.active && virtual.topSpacer > 0 && (
            <tbody className="gt-spacer" aria-hidden="true">
              <tr>
                <td colSpan={colSpan} style={{ height: virtual.topSpacer }} />
              </tr>
            </tbody>
          )}
          {visibleGames.map((game) => (
            <tbody
              key={game.id}
              className="gt-group"
              ref={virtual.registerItem(game.id)}
              onFocusCapture={() => rememberFocus(game.id)}
            >
              <GameRow
                game={game}
                stale={staleMap.get(game.id) === true}
                maxBytes={maxBytes}
                columns={columns}
                selectMode={selectMode}
                selected={selected.has(game.id)}
                expanded={expanded.has(game.id)}
                onToggleExpanded={toggleExpanded}
                onToggleSelect={onToggleSelect}
                onSizeUpdated={() => onSizeUpdated(game.id)}
                onOpenFolder={onOpenFolder}
                onMove={onMove}
                onUninstall={onUninstall}
                onLaunch={onLaunch}
                onMenuOpen={openMenu}
                onMenuClose={closeMenu}
              />
            </tbody>
          ))}
          {virtual.active && virtual.bottomSpacer > 0 && (
            <tbody className="gt-spacer" aria-hidden="true">
              <tr>
                <td colSpan={colSpan} style={{ height: virtual.bottomSpacer }} />
              </tr>
            </tbody>
          )}
        </table>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          onClose={closeMenu}
          ariaLabel={menu.game.displayName || menu.game.name}
          header={
            <>
              <span
                className="context-menu-title"
                title={menu.game.displayName || menu.game.name}
              >
                {menu.game.displayName || menu.game.name}
              </span>
              <span className="ctx-badge">{menu.game.platform}</span>
            </>
          }
        />
      )}
    </>
  );
}
