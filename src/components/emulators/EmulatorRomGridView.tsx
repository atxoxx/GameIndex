import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { useVirtualCollection } from "../../hooks/useVirtualCollection";
import type { Game } from "../../types/game";
import { thumbVariantUrl } from "../../utils/artworkUrl";
import { formatBytesShort } from "../../types/download";
import { ArtworkImage } from "../ui/ArtworkImage";

interface RomGridViewProps {
  games: Game[];
  selectedGameIds: Set<string>;
  runningGameIds: string[];
  accentColor: string;
  /** System glyph used on generated tiles when a ROM has no artwork. */
  glyph?: string;
  /** System logo rendered on generated tiles when known. */
  logo?: string;
  /** Representative game id → number of discs in its set. */
  discCounts?: Record<string, number>;
  /** Stable index in the unfiltered system list, retained for navigation. */
  originalIndexById?: ReadonlyMap<string, number>;
  resetKey?: string;
  onToggleSelect: (id: string) => void;
  onLaunch: (game: Game) => void;
  onOpenLocation: (path: string) => void;
  onRename: (game: Game) => void;
  onDelete: (game: Game) => void;
  onInspect: (game: Game) => void;
  onContextMenu?: (e: React.MouseEvent, game: Game) => void;
}

interface RomGridRow {
  key: string;
  games: Game[];
}

const ROM_WINDOW_THRESHOLD = 60;

const ICON = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

function useRomGridColumns(
  containerRef: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
): number {
  const [columns, setColumns] = useState(4);
  useLayoutEffect(() => {
    if (!enabled) return;
    const element = containerRef.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      if (width <= 0) return;
      const probe = element.querySelector<HTMLElement>("[data-rom-grid-probe]");
      const minWidth = probe?.getBoundingClientRect().width || 0;
      if (minWidth <= 0) return;
      const row = element.querySelector<HTMLElement>("[data-rom-grid-row]");
      const gap = Number.parseFloat(getComputedStyle(row ?? element).columnGap) || 0;
      setColumns(Math.max(1, Math.floor((width + gap) / (minWidth + gap))));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [containerRef, enabled]);
  return columns;
}

function makeRows(games: Game[], columns: number): RomGridRow[] {
  const size = Math.max(1, columns);
  const rows: RomGridRow[] = [];
  for (let start = 0; start < games.length; start += size) {
    const rowGames = games.slice(start, start + size);
    rows.push({ key: rowGames[0].id, games: rowGames });
  }
  return rows;
}

function EmulatorRomGridViewBase({
  games,
  selectedGameIds,
  runningGameIds,
  accentColor,
  glyph,
  logo,
  discCounts,
  originalIndexById,
  resetKey = "roms",
  onToggleSelect,
  onLaunch,
  onOpenLocation,
  onRename,
  onDelete,
  onInspect,
  onContextMenu,
}: RomGridViewProps) {
  const { t } = useLanguage();
  const runningSet = useMemo(() => new Set(runningGameIds), [runningGameIds]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const columns = useRomGridColumns(containerRef, games.length > 0);
  const rows = useMemo(() => makeRows(games, columns), [games, columns]);
  const collection = useVirtualCollection({
    items: rows,
    getItemKey: (row) => row.key,
    estimateHeight: 330,
    threshold: Math.max(1, Math.floor(ROM_WINDOW_THRESHOLD / Math.max(1, columns))),
    overscan: 2,
    resetKey,
    containerKey: "emulator-rom-grid",
  });
  const setContainerRef = useCallback(
    (element: HTMLDivElement | null) => {
      collection.containerRef.current = element;
      containerRef.current = element;
    },
    [collection.containerRef],
  );

  return (
    <div
      ref={setContainerRef}
      className="emu-rom-grid emu-virtual-rom-grid"
      data-virtualized={collection.active ? "true" : "false"}
    >
      <div
        data-rom-grid-probe
        aria-hidden="true"
        className="virtual-grid-probe"
        style={{ width: "var(--emu-rom-grid-min, 180px)" }}
      />
      {collection.topSpacer > 0 && (
        <div aria-hidden="true" style={{ height: collection.topSpacer }} />
      )}
      {collection.visibleItems.map((row) => (
        <div
          key={row.key}
          ref={collection.registerItem(row.key)}
          className="emu-rom-grid emu-rom-grid-row"
          data-rom-grid-row
        >
          {row.games.map((g) => {
            const isSelected = selectedGameIds.has(g.id);
            const isRunning = runningSet.has(g.id);
            const rawCover = g.coverArtUrl || g.iconUrl;
            const cover = thumbVariantUrl(rawCover) ?? rawCover;
            const discCount = discCounts?.[g.id] ?? 0;

            return (
              <div
                key={g.id}
                className={`emu-rom-card${isSelected ? " is-selected" : ""}${
                  isRunning ? " is-running" : ""
                }`}
                style={{ ["--emu-accent" as string]: accentColor }}
                data-rom-index={originalIndexById?.get(g.id)}
                onContextMenu={onContextMenu ? (e) => onContextMenu(e, g) : undefined}
              >
                <div className="emu-rom-card-topbar">
                  <label className="emu-rom-card-check" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => onToggleSelect(g.id)}
                      aria-label={t("emulators.games.selectOne", { name: g.name })}
                    />
                  </label>
                  {discCount > 1 && (
                    <span
                      className="emu-rom-disc-pill"
                      title={t("emulators.roms.discSet", { count: discCount })}
                    >
                      {t("emulators.roms.discSet", { count: discCount })}
                    </span>
                  )}
                  {isRunning && (
                    <span className="emu-rom-running-pill">
                      <span className="emu-running-dot" />
                      {t("game.running")}
                    </span>
                  )}
                </div>

                <div
                  className="emu-rom-card-cover-wrap"
                  data-virtual-key={`rom:${g.id}`}
                  onClick={() => onInspect(g)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onInspect(g);
                    }
                  }}
                >
                  {cover ? (
                    <ArtworkImage src={cover} alt={g.name} className="emu-rom-card-cover-img" />
                  ) : (
                    <div className="emu-rom-card-cover-fallback">
                      {logo ? (
                        <ArtworkImage className="emu-rom-fallback-logo" src={logo} alt="" />
                      ) : (
                        <span className="emu-rom-fallback-glyph">{glyph ?? "🎮"}</span>
                      )}
                      <span className="emu-rom-fallback-platform">{g.platform}</span>
                      <span className="emu-rom-fallback-title">{g.name}</span>
                    </div>
                  )}

                  <div className="emu-rom-card-overlay">
                    <button
                      type="button"
                      className="emu-rom-play-btn"
                      title={t("emulators.games.launch")}
                      onClick={(e) => {
                        e.stopPropagation();
                        onLaunch(g);
                      }}
                      disabled={isRunning}
                    >
                      <svg {...ICON}>
                        <polygon points="5 3 19 12 5 21 5 3" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div className="emu-rom-card-body">
                  <div className="emu-rom-card-title-row">
                    <h4
                      className="emu-rom-card-title"
                      title={g.name}
                      onClick={() => onInspect(g)}
                    >
                      {g.name}
                    </h4>
                  </div>

                  <div className="emu-rom-card-meta">
                    <span className="emu-rom-card-size">
                      {g.sizeBytes ? formatBytesShort(g.sizeBytes) : "—"}
                      {g.modsSizeBytes ? (
                        <span className="emu-game-mods" title={t("emulators.games.hasMods")}>
                          {" +"}
                          {formatBytesShort(g.modsSizeBytes)}
                        </span>
                      ) : null}
                    </span>

                    {g.playTime && g.playTime !== "0h" && (
                      <span className="emu-rom-card-playtime">
                        <svg {...ICON}>
                          <circle cx="12" cy="12" r="10" />
                          <polyline points="12 6 12 12 16 14" />
                        </svg>
                        {g.playTime}
                      </span>
                    )}
                  </div>

                  <div className="emu-rom-card-actions">
                    <button
                      type="button"
                      className="emu-icon-btn"
                      title={t("emulators.games.openLocation")}
                      aria-label={t("emulators.games.openLocation")}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (g.romPath) onOpenLocation(g.romPath);
                      }}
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
                      onClick={(e) => {
                        e.stopPropagation();
                        onRename(g);
                      }}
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
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(g);
                      }}
                    >
                      <svg {...ICON}>
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ))}
      {collection.bottomSpacer > 0 && (
        <div aria-hidden="true" style={{ height: collection.bottomSpacer }} />
      )}
    </div>
  );
}

export default memo(EmulatorRomGridViewBase);
