// GameGrid — windowed console game grid for Big Screen Mode.
//
// Port of the LibraryVirtualGrid windowing pattern (see
// src/components/library/LibraryVirtualGrid.tsx) for the
// controller-first library: renders a fixed-height spacer that
// preserves the full scroll extent and absolutely-positions the
// visible row window inside it, translated by the current scroll
// offset. Only the visible rows of cards are mounted at any time, so
// multi-thousand-game libraries stay responsive without an external
// virtualization dependency (knowledge.md: no react-window).
//
// Row strides are measured at runtime from a painted card (the
// rem-scaled density pass shrinks cards to 9.25rem wide at some
// viewports), falling back to the base 2:3 card height until the
// first measurement lands.
//
// Focus restore
// ─────────────
// When the `games` list changes, the grid keeps the previously
// focused game focused if it is still in the list, otherwise it
// restores focus to the first item. The restore is skipped while a
// dialog/drawer is open (`isBigScreenOverlayOpen`) or while the user
// is typing in the search field, so focus is never yanked out of the
// filter drawer or the search box mid-interaction. Restores land on
// the real DOM element, which the GamepadProvider's `registerAction`
// focus listener picks up (it syncs `focusedRef` on native focus), so
// spatial navigation keeps working after a restore.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { Game } from "../../types/game";
import BigScreenGameCard from "../library/BigScreenGameCard";
import { isBigScreenOverlayOpen } from "../../context/BigScreenContext";
import { scrollElementIntoViewControlled, scrollMargins } from "../../hooks/gamepad/gamepadUtils";
import { useLongPress } from "../../hooks/bigscreen/useLongPress";
import { parseFocusGameKey, recallFocus } from "../../utils/focusMemory";
import "../../library.css";

const VIRTUALIZE_THRESHOLD = 36;

/** Fallbacks used until the painted grid reports its real geometry. */
const FALLBACK_COL_WIDTH = 170;
const FALLBACK_GAP = 28;
/** Default 2:3 card height at 170px wide; re-measured at runtime. */
const DEFAULT_CARD_HEIGHT = 255;
/** Rows of overscan mounted above/below the visible window. */
const OVERSCAN = 2;

interface GameGridProps {
  /** Filtered/sorted games to render in the grid. */
  games: Game[];
  /** Invoked when the user activates a card. */
  onSelect: (game: Game) => void;
  /** Rendered in place of the grid when `games` is empty. */
  emptyState?: ReactNode;
  /**
   * Owning focus rail. Defaults to `library-grid`; pages that mount a
   * second grid (the Switch home's all-software wall) name it so
   * `bigscreen:focus-game` restores into the right rail.
   */
  railId?: string;
  /**
   * Marks the first painted card `data-bs-autofocus`, so route entry
   * lands on a game instead of the filter chips above the grid.
   */
  autoFocusFirst?: boolean;
  /**
   * Press-and-hold (touch) action for a card, usually the game action
   * sheet. Omitted on controller-only pages.
   */
  onLongPress?: (game: Game) => void;
}

export default function GameGrid({
  games,
  onSelect,
  emptyState,
  railId = "library-grid",
  autoFocusFirst = false,
  onLongPress,
}: GameGridProps) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(0);
  const [containerW, setContainerW] = useState(0);
  const [cardH, setCardH] = useState(DEFAULT_CARD_HEIGHT);
  const [colW, setColW] = useState(FALLBACK_COL_WIDTH);
  const [gap, setGap] = useState(FALLBACK_GAP);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastFocusedIdRef = useRef<string | null>(null);
  const prevKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(false);
  const didInitialFocusRef = useRef(false);
  const location = useLocation();

  const useVirtual = games.length > VIRTUALIZE_THRESHOLD;

  // Touch long-press for the handheld preset. `BigScreenGameCard` owns
  // its own DOM and takes no pointer props, so the gesture is delegated
  // from the grid element: the pointerdown resolves the card under the
  // finger, and the capture-phase click guard swallows the trailing
  // click a long press leaves behind (it would otherwise open the game
  // page behind the action sheet). Keyboard/controller activation never
  // sets the flag, so it is untouched.
  const pressedGameRef = useRef<Game | null>(null);
  const longPress = useLongPress({
    onLongPress: () => {
      const pressed = pressedGameRef.current;
      pressedGameRef.current = null;
      if (pressed) onLongPress?.(pressed);
    },
    disabled: !onLongPress,
  });

  const findGameForTarget = useCallback(
    (target: EventTarget | null): Game | null => {
      if (!(target instanceof Element)) return null;
      const id = target.closest<HTMLElement>("[data-game-id]")?.dataset.gameId;
      if (!id) return null;
      return games.find((game) => game.id === id) ?? null;
    },
    [games],
  );

  const gridGestureHandlers = onLongPress
    ? {
        onPointerDown: (event: React.PointerEvent) => {
          const pressed = findGameForTarget(event.target);
          pressedGameRef.current = pressed;
          if (!pressed) return;
          longPress.handlers.onPointerDown(event);
        },
        onPointerMove: longPress.handlers.onPointerMove,
        onPointerUp: longPress.handlers.onPointerUp,
        onPointerCancel: longPress.handlers.onPointerCancel,
        onContextMenu: longPress.handlers.onContextMenu,
        onClickCapture: (event: React.MouseEvent) => {
          if (!longPress.longPressFired.current) return;
          longPress.longPressFired.current = false;
          event.preventDefault();
          event.stopPropagation();
        },
      }
    : {};

  // Identity of the current list - focus restore keys off this so
  // unrelated `games` array churn (running-state flips, playtime
  // ticks) doesn't fight the user's scroll position. Compare ids with an
  // early-out instead of rebuilding a large joined string on every patch.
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

  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setViewportH(rect.height);
    setContainerW(rect.width);

    // Read the painted grid instead of assuming a card size: the
    // layout preset owns the column width, gap and aspect ratio, so a
    // preset swap re-shapes the grid without touching this file.
    const grid = el.querySelector<HTMLElement>(".bigscreen-library-grid");
    if (grid) {
      const cs = getComputedStyle(grid);
      const columnGap = parseFloat(cs.columnGap) || FALLBACK_GAP;
      const rowGap = parseFloat(cs.rowGap) || columnGap;
      const firstTrack = parseFloat((cs.gridTemplateColumns || "").split(" ")[0] ?? "");
      if (Number.isFinite(firstTrack) && firstTrack > 0) setColW(firstTrack);
      setGap(rowGap);
    }

    const card = el.querySelector<HTMLElement>(".bigscreen-game-card");
    if (card) {
      const h = card.getBoundingClientRect().height;
      if (h > 0) setCardH(h);
    }
  }, []);

  // Window tracking: the grid container is itself the scroll owner
  // (`.bigscreen-library-grid-container { overflow-y: auto }`), so we
  // read scrollTop straight off it — no ancestor walk needed.
  useEffect(() => {
    if (!useVirtual) return;
    const el = scrollRef.current;
    if (!el) return;

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // The cards resize with the layout preset (aspect + column width),
    // and the preset can change without the container resizing.
    const grid = el.querySelector<HTMLElement>(".bigscreen-library-grid");
    if (grid) ro.observe(grid);

    const onScroll = () => setScrollTop(Math.max(0, el.scrollTop));
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [useVirtual, measure]);

  // Track the last card that actually received focus so a list change
  // can restore to it. Focus events bubble in React (focusin-backed),
  // so capturing at the container catches every card.
  const handleFocusCapture = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    const card = target.closest<HTMLElement>("[data-game-id]");
    if (card?.dataset.gameId) lastFocusedIdRef.current = card.dataset.gameId;
  }, []);

  const focusCard = useCallback(
    (id: string) => {
      const root = scrollRef.current;
      if (!root) return;
      const selector = `[data-game-id="${CSS.escape(id)}"]`;
      const el = root.querySelector<HTMLElement>(selector);
      if (el) {
        el.focus({ preventScroll: true });
        scrollElementIntoViewControlled(el);
        return;
      }
      // Virtualized out of the window — jump the scroll position to
      // its row first, then focus once the row has mounted.
      if (!useVirtual) return;
      const idx = games.findIndex((g) => g.id === id);
      if (idx < 0) return;
      const cols = Math.max(1, Math.floor((containerW + gap) / (colW + gap)));
      const rowStride = cardH + gap;
      const row = Math.floor(idx / cols);
      root.scrollTop = Math.max(0, row * rowStride - scrollMargins().top);
      requestAnimationFrame(() => {
        const mounted = root.querySelector<HTMLElement>(selector);
        mounted?.focus({ preventScroll: true });
        if (mounted) scrollElementIntoViewControlled(mounted);
      });
    },
    [games, useVirtual, containerW, cardH, colW, gap],
  );

  // Focus restore on list change.
  useEffect(() => {
    if (games.length === 0) return;
    const key = gamesKey;
    if (prevKeyRef.current === key) return;
    const wasMounted = mountedRef.current;
    prevKeyRef.current = key;
    if (!wasMounted) {
      mountedRef.current = true;
      return;
    }
    // Overlays (filter drawer, lightbox) own focus while open, and a
    // focused search input is the user typing — back off in both cases.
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
    const targetId = games.some((g) => g.id === lastFocusedIdRef.current)
      ? lastFocusedIdRef.current
      : games[0].id;
    if (!targetId) return;
    focusCard(targetId);
  }, [gamesKey, games, focusCard]);

  // One-shot initial focus. Only a grid that declared itself the page's
  // entry point (`autoFocusFirst`, the library) grabs the controller on
  // mount; a secondary wall (Switch home's all-software grid) must let
  // the page's own entry element win. The list-change restore above
  // deliberately skips the first mount, which used to leave the shell's
  // route-change fallback to land on the first focusable in the content
  // area — the library search chip — instead of a game. Skipped when the
  // shell has a remembered focus for this route: it restores that element
  // itself via `bigscreen:focus-game`, so returning from a game still
  // lands on the card the user left.
  useEffect(() => {
    if (!autoFocusFirst) return;
    if (didInitialFocusRef.current) return;
    if (games.length === 0) return;
    // The virtualized grid needs its stride measured before it can
    // scroll/focus a card; wait for the first measurement pass.
    if (useVirtual && (viewportH === 0 || containerW === 0)) return;
    didInitialFocusRef.current = true;
    if (recallFocus(location.pathname)) return;
    focusCard(games[0].id);
  }, [autoFocusFirst, games, useVirtual, viewportH, containerW, focusCard, location.pathname]);

  // Route-return focus restore: the shell remembers which card the user
  // was on before drilling into a game page and fires this event when
  // the grid remounts. The card may be virtualized out, so `focusCard`
  // scrolls its row into view before focusing.
  useEffect(() => {
    const onFocusGame = (event: Event) => {
      const parsed = parseFocusGameKey(
        `game:${(event as CustomEvent<string>).detail}`,
      );
      if (!parsed) return;
      // Rail-scoped memories are handled by the owning rail; this grid
      // is itself a rail (`library-grid` by default), so it also accepts
      // its own scoped key plus unscoped ones.
      if (parsed.railId && parsed.railId !== railId) return;
      if (!games.some((g) => g.id === parsed.gameId)) return;
      focusCard(parsed.gameId);
    };
    window.addEventListener("bigscreen:focus-game", onFocusGame);
    return () => window.removeEventListener("bigscreen:focus-game", onFocusGame);
  }, [games, focusCard, railId]);

  if (games.length === 0) {
    return (
      <div
        className="bigscreen-library-grid-container"
        ref={scrollRef}
        data-rail-id={railId}
      >
        {emptyState}
      </div>
    );
  }

  if (!useVirtual) {
    return (
      <div
        className="bigscreen-library-grid-container"
        ref={scrollRef}
        data-rail-id={railId}
        onFocusCapture={handleFocusCapture}
      >
        <div className="bigscreen-library-grid" {...gridGestureHandlers}>
          {games.map((game, index) => (
            <BigScreenGameCard
              key={game.id}
              game={game}
              onClick={() => onSelect(game)}
              autoFocus={autoFocusFirst && index === 0}
            />
          ))}
        </div>
      </div>
    );
  }

  const cols = Math.max(1, Math.floor((containerW + gap) / (colW + gap)));
  const rowStride = cardH + gap;
  const rowCount = Math.ceil(games.length / cols);
  const totalHeight = rowCount * cardH + (rowCount - 1) * gap;

  const firstRow = Math.max(0, Math.floor(scrollTop / rowStride) - OVERSCAN);
  const visibleRows = Math.ceil(viewportH / rowStride) + OVERSCAN * 2;
  const lastRow = Math.min(rowCount - 1, firstRow + visibleRows);

  const visible: ReactNode[] = [];
  for (let r = firstRow; r <= lastRow; r++) {
    const start = r * cols;
    const rowItems = games.slice(start, start + cols);
    rowItems.forEach((g, i) =>
      visible.push(
        <BigScreenGameCard
          key={g.id}
          game={g}
          onClick={() => onSelect(g)}
          autoFocus={autoFocusFirst && start + i === 0}
        />,
      ),
    );
  }

  return (
    <div
      className="bigscreen-library-grid-container"
      ref={scrollRef}
      data-rail-id={railId}
      onFocusCapture={handleFocusCapture}
    >
      <div style={{ position: "relative", height: totalHeight }}>
        <div
          className="bigscreen-library-grid"
          {...gridGestureHandlers}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            transform: `translateY(${firstRow * rowStride}px)`,
          }}
        >
          {visible}
        </div>
      </div>
    </div>
  );
}
