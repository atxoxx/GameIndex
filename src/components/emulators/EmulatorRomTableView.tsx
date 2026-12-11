import { memo, useMemo } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { useVirtualCollection } from "../../hooks/useVirtualCollection";
import type { Game } from "../../types/game";
import { formatBytesShort } from "../../types/download";
import { thumbVariantUrl } from "../../utils/artworkUrl";
import { ArtworkImage } from "../ui/ArtworkImage";
import { Button } from "../ui";

interface RomTableViewProps {
  games: Game[];
  selectedGameIds: Set<string>;
  runningGameIds: string[];
  totalSizeBytes: number;
  originalIndexById?: ReadonlyMap<string, number>;
  resetKey?: string;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onLaunch: (game: Game) => void;
  onOpenLocation: (path: string) => void;
  onRename: (game: Game) => void;
  onDelete: (game: Game) => void;
  onInspect: (game: Game) => void;
  onContextMenu?: (e: React.MouseEvent, game: Game) => void;
}

const ROM_WINDOW_THRESHOLD = 60;
const getRomKey = (game: Game) => game.id;

const ICON = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

function truncateMiddle(path: string, max = 60): string {
  if (path.length <= max) return path;
  const head = path.slice(0, max / 2 - 1);
  const tail = path.slice(path.length - (max / 2 - 1));
  return `${head}…${tail}`;
}

interface RomTableRowProps {
  game: Game;
  isSelected: boolean;
  isRunning: boolean;
  originalIndex: number | undefined;
  ariaRowIndex: number;
  rowRef: (element: HTMLDivElement | null) => void;
  onToggleSelect: (id: string) => void;
  onLaunch: (game: Game) => void;
  onOpenLocation: (path: string) => void;
  onRename: (game: Game) => void;
  onDelete: (game: Game) => void;
  onInspect: (game: Game) => void;
  onContextMenu?: (e: React.MouseEvent, game: Game) => void;
}

// Memoized so a selection/running change (or a scroll-driven re-render of
// the table shell) only re-renders the rows whose own state flipped, not
// every mounted row in the virtual window.
const RomTableRow = memo(function RomTableRow({
  game: g,
  isSelected,
  isRunning,
  originalIndex,
  ariaRowIndex,
  rowRef,
  onToggleSelect,
  onLaunch,
  onOpenLocation,
  onRename,
  onDelete,
  onInspect,
  onContextMenu,
}: RomTableRowProps) {
  const { t } = useLanguage();
  const rawIcon = g.iconUrl || g.coverArtUrl;
  const iconSrc = thumbVariantUrl(rawIcon) ?? rawIcon;

  return (
    <div
      className={`emu-game-row${isSelected ? " is-selected" : ""}${
        isRunning ? " is-running" : ""
      }`}
      ref={rowRef}
      data-virtual-key={g.id}
      role="row"
      aria-rowindex={ariaRowIndex}
      data-rom-index={originalIndex}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, g) : undefined}
    >
      <span className="emu-game-check" role="cell">
        <input
          type="checkbox"
          checked={isSelected}
          onChange={() => onToggleSelect(g.id)}
          aria-label={t("emulators.games.selectOne", { name: g.name })}
        />
      </span>

      <span
        className="emu-game-icon"
        role="cell"
        onClick={() => onInspect(g)}
        title={g.name}
      >
        {iconSrc ? (
          <ArtworkImage src={iconSrc} alt="" />
        ) : (
          <span className="emu-game-icon-fallback">🎮</span>
        )}
      </span>

      <span className="emu-game-main" role="cell" onClick={() => onInspect(g)}>
        <div className="emu-game-name-line">
          <span className="emu-game-name" title={g.name}>
            {g.name}
          </span>
          {isRunning && (
            <span className="emu-rom-running-badge">
              <span className="emu-running-dot" />
              {t("game.running")}
            </span>
          )}
        </div>
        <span className="emu-game-path" title={g.romPath}>
          {g.romPath ? truncateMiddle(g.romPath, 64) : t("emulators.games.noRomPath")}
        </span>
      </span>

      <span className="emu-game-size" role="cell">
        {g.sizeBytes ? formatBytesShort(g.sizeBytes) : "—"}
        {g.modsSizeBytes ? (
          <span className="emu-game-mods" title={t("emulators.games.hasMods")}>
            {" +"}
            {formatBytesShort(g.modsSizeBytes)}
          </span>
        ) : null}
      </span>

      <span className="emu-game-actions" role="cell">
        <button
          type="button"
          className="emu-icon-btn"
          title={t("emulators.games.openLocation")}
          aria-label={t("emulators.games.openLocation")}
          onClick={() => g.romPath && onOpenLocation(g.romPath)}
          disabled={!g.romPath}
        >
          <svg {...ICON}>
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          </svg>
        </button>
        <button
          type="button"
          className="emu-icon-btn"
          title={t("emulators.games.rename")}
          aria-label={t("emulators.games.rename")}
          onClick={() => onRename(g)}
        >
          <svg {...ICON}>
            <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
          </svg>
        </button>
        <button
          type="button"
          className="emu-icon-btn emu-icon-btn--danger"
          title={t("emulators.games.deleteRom")}
          aria-label={t("emulators.games.deleteRom")}
          onClick={() => onDelete(g)}
        >
          <svg {...ICON}>
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
          </svg>
        </button>
      </span>

      <Button
        variant="primary"
        size="sm"
        className="emu-game-launch"
        onClick={() => onLaunch(g)}
        disabled={isRunning}
      >
        {isRunning ? "…" : t("emulators.games.launch")}
      </Button>
    </div>
  );
});

function EmulatorRomTableViewBase({
  games,
  selectedGameIds,
  runningGameIds,
  totalSizeBytes,
  originalIndexById,
  resetKey = "roms",
  onToggleSelect,
  onToggleSelectAll,
  onLaunch,
  onOpenLocation,
  onRename,
  onDelete,
  onInspect,
  onContextMenu,
}: RomTableViewProps) {
  const { t } = useLanguage();
  const runningSet = useMemo(() => new Set(runningGameIds), [runningGameIds]);
  const collection = useVirtualCollection({
    items: games,
    getItemKey: getRomKey,
    estimateHeight: 58,
    threshold: ROM_WINDOW_THRESHOLD,
    overscan: 3,
    resetKey,
    containerKey: "emulator-rom-table",
  });

  // One pass over the (possibly large) list, memoized so scroll-driven
  // re-renders of the virtual window don't rescan it.
  const { isAllSelected, isIndeterminate } = useMemo(() => {
    let selectedCount = 0;
    for (const game of games) {
      if (selectedGameIds.has(game.id)) selectedCount += 1;
    }
    const all = games.length > 0 && selectedCount === games.length;
    return { isAllSelected: all, isIndeterminate: !all && selectedCount > 0 };
  }, [games, selectedGameIds]);

  return (
    <div
      className="emu-games-table"
      role="table"
      aria-label={t("emulators.detail.gamesTitle")}
      aria-rowcount={games.length + 1}
    >
      <div className="emu-game-row emu-game-row-head" role="row">
        <span className="emu-game-check" role="columnheader">
          <input
            type="checkbox"
            checked={isAllSelected}
            ref={(el) => {
              if (el) el.indeterminate = isIndeterminate;
            }}
            onChange={onToggleSelectAll}
            aria-label={t("emulators.games.selectAll")}
          />
        </span>
        <span className="emu-game-icon-col" role="columnheader" />
        <span className="emu-game-main-col" role="columnheader">
          {t("emulators.name")}
        </span>
        <span className="emu-game-size-col" role="columnheader">
          {t("emulators.games.size")}
        </span>
        <span className="emu-game-actions-col" role="columnheader" />
        <span className="emu-game-launch-col" role="columnheader" />
      </div>

      <div
        ref={collection.containerRef}
        className="emu-games-table-body"
        role="rowgroup"
        data-virtualized={collection.active ? "true" : "false"}
      >
        {collection.topSpacer > 0 && (
          <div aria-hidden="true" style={{ height: collection.topSpacer }} />
        )}
        {collection.visibleItems.map((g, visibleIndex) => (
          <RomTableRow
            key={g.id}
            game={g}
            isSelected={selectedGameIds.has(g.id)}
            isRunning={runningSet.has(g.id)}
            originalIndex={originalIndexById?.get(g.id)}
            ariaRowIndex={collection.startIndex + visibleIndex + 2}
            rowRef={collection.registerItem(g.id)}
            onToggleSelect={onToggleSelect}
            onLaunch={onLaunch}
            onOpenLocation={onOpenLocation}
            onRename={onRename}
            onDelete={onDelete}
            onInspect={onInspect}
            onContextMenu={onContextMenu}
          />
        ))}
        {collection.bottomSpacer > 0 && (
          <div aria-hidden="true" style={{ height: collection.bottomSpacer }} />
        )}
      </div>

      <div className="emu-games-footer">
        <span className="emu-games-footer-count">
          {t("emulators.detail.gamesCount", { count: games.length })}
        </span>
        <span className="emu-games-footer-size">
          {t("emulators.detail.totalSize")}: {formatBytesShort(totalSizeBytes)}
        </span>
      </div>
    </div>
  );
}

export default memo(EmulatorRomTableViewBase);
