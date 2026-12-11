// Windowed game grid for the layout libraries.
//
// The responsive CSS grid is virtualized by row through the shared keyed
// collection adapter. Row keys stay the geometry identity, while focus and
// route restoration resolve back to the game card's stable id.

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { Game } from "../../../../types/game";
import { isBigScreenOverlayOpen } from "../../../../context/BigScreenContext";
import {
  scrollElementIntoViewControlled,
} from "../../../../hooks/gamepad/gamepadUtils";
import {
  parseFocusGameKey,
  recallFocus,
} from "../../../../utils/focusMemory";
import { GameTile, type TileVariant } from "../shared";
import { useVirtualGrid } from "../../useVirtualGrid";
import { useKeyedCollectionFocus } from "../../useKeyedCollectionFocus";

const VIRTUALIZE_THRESHOLD = 36;

interface TileGridProps {
  games: Game[];
  onSelect: (game: Game) => void;
  railId: string;
  variant?: TileVariant;
  autoFocusFirst?: boolean;
  empty?: ReactNode;
  className?: string;
  /** Forwarded to every tile's press-and-hold action. */
  onLongPress?: (game: Game) => void;
}

export default function TileGrid({
  games,
  onSelect,
  railId,
  variant = "poster",
  autoFocusFirst = false,
  empty,
  className,
  onLongPress,
}: TileGridProps) {
  const location = useLocation();
  const lastFocusedIdRef = useRef<string | null>(null);
  const prevKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(false);
  const didInitialFocusRef = useRef(false);

  // Same early-out as GameGrid: a fresh `games` array with the same ids
  // (running-state flips, playtime ticks) must not rebuild the joined
  // key string for a multi-thousand-game library.
  const gamesKeyRef = useRef<{ ids: string[]; key: string }>({ ids: [], key: "" });
  const gamesKey = useMemo(() => {
    const prev = gamesKeyRef.current;
    if (
      prev.ids.length === games.length &&
      games.every((game, index) => game.id === prev.ids[index])
    ) {
      return prev.key;
    }
    const ids = games.map((game) => game.id);
    const key = ids.join("|");
    gamesKeyRef.current = { ids, key };
    return key;
  }, [games]);
  const getGameKey = useCallback((game: Game) => game.id, []);
  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    games.forEach((game, index) => map.set(game.id, index));
    return map;
  }, [games]);

  const virtual = useVirtualGrid({
    items: games,
    getItemKey: getGameKey,
    itemThreshold: VIRTUALIZE_THRESHOLD,
    estimateRowHeight: 300,
    fallbackColumns: 5,
    overscan: 2,
    // This grid is the scroll container itself (see
    // `bigscreen-library-grid-container`), so an ancestor lookup would bind to
    // the fixed Big Screen shell/window and the window would never advance.
    scrollOwner: "self",
  });

  const focusCard = useCallback(
    (id: string) => {
      const root = virtual.containerRef.current;
      if (!root) return;
      const selector = `[data-game-id="${CSS.escape(id)}"]`;
      const existing = root.querySelector<HTMLElement>(selector);
      if (existing) {
        existing.focus({ preventScroll: true });
        scrollElementIntoViewControlled(existing);
        return;
      }
      virtual.scrollToKey(id, { focus: true, align: "center" });
    },
    [virtual.containerRef, virtual.scrollToKey],
  );

  const resolveFocusKey = useCallback(
    (focusKey: string) => {
      const parsed = parseFocusGameKey(focusKey);
      if (!parsed) return null;
      if (parsed.railId && parsed.railId !== railId) return null;
      return parsed.gameId || null;
    },
    [games, railId],
  );

  useKeyedCollectionFocus({
    pathname: location.pathname,
    resolveFocusKey,
    scrollToKey: virtual.scrollToKey,
    itemsKey: gamesKey,
  });

  const handleFocusCapture = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      const card = (event.target as Element).closest<HTMLElement>("[data-game-id]");
      if (card?.dataset.gameId) lastFocusedIdRef.current = card.dataset.gameId;
    },
    [],
  );

  // Focus restore when the filtered list changes underneath the user.
  useEffect(() => {
    if (games.length === 0) return;
    if (prevKeyRef.current === gamesKey) return;
    const wasMounted = mountedRef.current;
    prevKeyRef.current = gamesKey;
    if (!wasMounted) {
      mountedRef.current = true;
      return;
    }
    if (isBigScreenOverlayOpen()) return;
    const active = document.activeElement;
    if (
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        (active as HTMLElement).isContentEditable)
    ) {
      return;
    }
    const target = games.some((game) => game.id === lastFocusedIdRef.current)
      ? lastFocusedIdRef.current
      : games[0]?.id;
    if (target) focusCard(target);
  }, [gamesKey, games, focusCard]);

  useEffect(() => {
    if (!autoFocusFirst) return;
    if (didInitialFocusRef.current) return;
    if (games.length === 0) return;
    didInitialFocusRef.current = true;
    if (recallFocus(location.pathname)) return;
    focusCard(games[0].id);
  }, [autoFocusFirst, focusCard, games, location.pathname]);

  // Legacy shelves still dispatch the rail-qualified game event.
  useEffect(() => {
    const onFocusGame = (event: Event) => {
      const parsed = parseFocusGameKey(
        `game:${(event as CustomEvent<string>).detail}`,
      );
      if (!parsed) return;
      if (parsed.railId && parsed.railId !== railId) return;
      if (!games.some((game) => game.id === parsed.gameId)) return;
      focusCard(parsed.gameId);
    };
    window.addEventListener("bigscreen:focus-game", onFocusGame);
    return () => window.removeEventListener("bigscreen:focus-game", onFocusGame);
  }, [focusCard, games, railId]);

  if (games.length === 0) {
    return (
      <div
        className={`bigscreen-library-grid-container bst-grid-scroll ${className ?? ""}`}
        ref={virtual.containerRef}
        data-rail-id={railId}
      >
        {empty}
      </div>
    );
  }

  return (
    <div
      className={`bigscreen-library-grid-container bst-grid-scroll ${className ?? ""}`}
      ref={virtual.containerRef}
      data-rail-id={railId}
      onFocusCapture={handleFocusCapture}
      data-virtual-collection="library"
    >
      {virtual.active ? <div style={{ height: virtual.topSpacer }} /> : null}
      {virtual.visibleRows.map((row) => (
        <div
          key={row.key}
          ref={virtual.registerItem(row.key)}
          className="bst-grid"
          data-virtual-grid-row
          style={{ marginBottom: "var(--bs-card-gap)" }}
        >
          {row.items.map((game) => {
            const index = indexById.get(game.id) ?? 0;
            return (
              <GameTile
                key={game.id}
                game={game}
                variant={variant}
                onSelect={onSelect}
                index={index}
                autoFocus={autoFocusFirst && index === 0}
                onLongPress={onLongPress}
                virtualKey={game.id}
              />
            );
          })}
        </div>
      ))}
      {virtual.active ? <div style={{ height: virtual.bottomSpacer }} /> : null}
    </div>
  );
}
