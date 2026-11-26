import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import type { Game } from "../types/game";
import { PLAY_STATUS_DETAILS, gameDisplayName } from "../types/game";
import { useLanguage } from "../context/LanguageContext";
import { useGameCardArt } from "../hooks/useGameCardArt";
import { formatDate } from "../utils/localeFormat";

/**
 * Relative-time helper. e.g. "just now", "5m ago", "3h ago",
 * "2d ago", "Mar 14". Caps at 60d so the value stays short on
 * the dense sidebar preview card.
 *
 * Returns "Never" for undefined / non-finite / zero timestamps so
 * the row stays legible without a conditional on every caller.
 */
function formatRelative(
  unixMs: number | undefined,
  t: (k: string, v?: Record<string, string | number>) => string,
  locale?: string,
): string {
  if (!unixMs || !Number.isFinite(unixMs)) return t("sidebarHover.never");
  const delta = Math.max(0, Date.now() - unixMs);
  const s = Math.floor(delta / 1000);
  if (s < 60) return t("sidebarHover.justNow");
  const m = Math.floor(s / 60);
  if (m < 60) return t("sidebarHover.minutesAgo", { count: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("sidebarHover.hoursAgo", { count: h });
  const d = Math.floor(h / 24);
  if (d < 60) return t("sidebarHover.daysAgo", { count: d });
  try {
    return formatDate(unixMs, locale, { month: "short", day: "numeric" });
  } catch {
    return t("sidebarHover.daysAgo", { count: d });
  }
}

/** Parse `YYYY-MM-DD…` → `YYYY` for compact display. */
function parseYear(releaseDate: string | undefined | null): number | null {
  if (!releaseDate) return null;
  const head = releaseDate.substring(0, 4);
  const y = parseInt(head, 10);
  if (!Number.isFinite(y) || y < 1970 || y > 2100) return null;
  return y;
}

/**
 * Old surfaced-edge escape for an arbitrary `id` so a malicious /
 * weird game id (e.g. `{ } . # &`) can't break out of an `[id="…"]`
 * selector. We don't expect user-supplied ids, but the rendered
 * card would silently drift if CSS parsing failed — easier to be
 * defensive at the edge.
 */
function cssEscape(value: string): string {
  // CSS.escape is widely supported in Chromium 46+ which Tauri ships
  // with (WebView2 = Edge Chromium). Fall back to a safe substitute
  // only if the runtime doesn't expose it.
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_\-]/g, "\\$&");
}

interface SidebarHoverPreviewProps {
  /**
   * The hovered game, or `null` when the row is no longer active.
   * When null we render nothing (early return BEFORE any layout
   * effect setup so an inactive preview is zero-cost).
   */
  game: Game | null;
  /**
   * Selector that resolves to the row the preview is anchored
   * against. Stored on the row as `data-sidebar-row-key={rowKey}`
   * so this is `[data-sidebar-row-key="<escaped-key>"]`. The key is
   * section-qualified because genre grouping can render one game in
   * multiple groups.
   */
  anchorSelector: string | null;
  /**
   * Open signal. While `true` the preview is considered for
   * display (gated by an internal delay timer so quick row
   * crossings don't pop a preview for every row touched).
   * `false` forces the preview to dismiss synchronously.
   */
  active: boolean;
  /** Delay (ms) before showing the preview after activation. */
  delay?: number;
}

export function SidebarHoverPreview({
  game: gameProp,
  anchorSelector,
  active,
  delay = 350,
}: SidebarHoverPreviewProps) {
  const previewRef = useRef<HTMLDivElement>(null);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Tracks whether the pointer is currently over the preview card
  // itself. When the user moves the mouse from the row toward the
  // card it crosses a gap; we keep the preview alive while the
  // pointer is on either the row or the card so it doesn't vanish
  // mid-flight.
  const pointerOnPreviewRef = useRef(false);
  // Last known game, retained during the hide-grace window so the
  // card can stay mounted (and the pointer can reach it) even after
  // the hovered row reports leave and `game` goes null.
  const lastGameRef = useRef<Game | null>(gameProp);
  if (gameProp) lastGameRef.current = gameProp;
  const renderGame = gameProp ?? lastGameRef.current;

  // Position state: live screen coords + side flag.
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    placement: "right" | "left";
  } | null>(null);

  // Visible mirror of `active`, gated by the delay.
  const [visible, setVisible] = useState(false);

  function clearShowTimer(): void {
    if (showTimerRef.current === undefined) return;
    clearTimeout(showTimerRef.current);
    showTimerRef.current = undefined;
  }

  function clearHideTimer(): void {
    if (hideTimerRef.current === undefined) return;
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = undefined;
  }

  // Delay timer: schedule a show after `delay` ms, cancel on
  // deactivation. This is what suppresses preview flicker on
  // quick row-swap gestures.
  useEffect(() => {
    clearShowTimer();
    clearHideTimer();
    if (active) {
      showTimerRef.current = setTimeout(() => {
        showTimerRef.current = undefined;
        setVisible(true);
      }, delay);
    } else {
      // Don't dismiss instantly: give the pointer a grace window to
      // reach the preview card before tearing it down. If the pointer
      // enters the card, `pointerOnPreviewRef` is set and we cancel
      // the pending hide. If the row is re-entered, `active` flips
      // back to true and also cancels it.
      hideTimerRef.current = setTimeout(() => {
        hideTimerRef.current = undefined;
        if (!pointerOnPreviewRef.current) setVisible(false);
      }, 120);
    }
    return () => {
      clearShowTimer();
      clearHideTimer();
    };
  }, [active, delay]);

  // Re-position while visible. We bind to a single animation frame
  // schedule (requestAnimationFrame collapses slower scroll events
  // so a fast scroll doesn't pile up). When the anchor disappears
  // (e.g. filter changed while hovering), we dismiss instead of
  // silently drifting to (0,0).
  useEffect(() => {
    if (!visible || !anchorSelector) return;

    let rafHandle: number | undefined;
    let mutationObserver: MutationObserver | undefined;

    function recompute() {
      rafHandle = undefined;
      const anchor = document.querySelector<HTMLElement>(anchorSelector!);
      if (!anchor) {
        // A windowed row can be temporarily absent while scrolling. Keep the
        // preview alive, but drop its stale coordinates until the row mounts
        // again; the observer below retries as soon as the DOM changes.
        setPos((prev) => (prev === null ? prev : null));
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      // Measure the actually-rendered preview so we clamp against its
      // real dimensions instead of a stale estimate. The card is taller
      // than the old 180px guess (cover + body + actions), so without
      // this the lower portion was clipped when a row sat near the
      // bottom of the list and the preview ran past the app's edge.
      const previewEl = previewRef.current;
      const PREVIEW_WIDTH = previewEl ? previewEl.offsetWidth : 260;
      const previewHeight = previewEl ? previewEl.offsetHeight : 0;
      const estimatedHeight = previewHeight || 200;

      const GAP = 8;
      let left: number;
      let placement: "right" | "left";
      if (rect.right + GAP + PREVIEW_WIDTH + 8 <= vw) {
        left = rect.right + GAP;
        placement = "right";
      } else if (rect.left - GAP - PREVIEW_WIDTH - 8 >= 0) {
        left = rect.left - GAP - PREVIEW_WIDTH;
        placement = "left";
      } else {
        const spaceRight = vw - rect.right - GAP;
        const spaceLeft = rect.left - GAP;
        if (spaceRight >= spaceLeft) {
          left = Math.max(8, rect.right + GAP);
          placement = "right";
        } else {
          left = Math.max(8, rect.left - GAP - PREVIEW_WIDTH);
          placement = "left";
        }
      }

      // Vertically center on the row, then clamp so the whole card
      // stays within the viewport (8px gutter). Using the measured
      // height keeps the bottom edge on-screen when the row is low.
      const targetTop = rect.top + rect.height / 2 - estimatedHeight / 2;
      const top = Math.min(
        Math.max(8, targetTop),
        Math.max(8, vh - estimatedHeight - 8)
      );
      setPos((prev) =>
        prev?.top === top && prev.left === left && prev.placement === placement
          ? prev
          : { top, left, placement },
      );
    }

    function scheduleRecompute() {
      if (rafHandle != null) return;
      rafHandle = requestAnimationFrame(recompute);
    }

    scheduleRecompute();
    const sidebarRegion = document.querySelector<HTMLElement>(".app-sidebar, .sidebar");
    mutationObserver = new MutationObserver(scheduleRecompute);
    if (sidebarRegion) {
      mutationObserver.observe(sidebarRegion, { childList: true, subtree: true });
    }
    window.addEventListener("resize", scheduleRecompute);
    window.addEventListener("scroll", scheduleRecompute, true);
    // Listen on the sidebar's scroll container so scrolling rows
    // re-pin the preview. `closest('.sidebar-list')` is a stable
    // selector and is what the live `.sidebar-list` scrolls on.
    const list = document.querySelector(".sidebar-list") as HTMLElement | null;
    list?.addEventListener("scroll", scheduleRecompute);

    return () => {
      mutationObserver?.disconnect();
      window.removeEventListener("resize", scheduleRecompute);
      window.removeEventListener("scroll", scheduleRecompute, true);
      list?.removeEventListener("scroll", scheduleRecompute);
      if (rafHandle != null) cancelAnimationFrame(rafHandle);
    };
  }, [visible, anchorSelector, renderGame?.id]);

  // Re-clamp after the preview actually mounts. The first `recompute`
  // runs before the card exists (pos is still null), so it positions
  // against an estimated height. Once the real element is measured we
  // correct top/left so the card can't be clipped past the viewport
  // edge on its very first appearance. Converges in a single pass
  // because the corrected values are stable once measured.
  useLayoutEffect(() => {
    if (!visible || !pos) return;
    const el = previewRef.current;
    if (!el) return;
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    if (!h || !w) return;
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const top = Math.min(Math.max(8, pos.top), Math.max(8, vh - h - 8));
    const left = Math.min(Math.max(8, pos.left), Math.max(8, vw - w - 8));
    if (top !== pos.top || left !== pos.left) {
      setPos({ top, left, placement: pos.placement });
    }
  }, [visible, pos]);

  // Escape dismisses.
  useEffect(() => {
    if (!visible) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setVisible(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible]);

  if (!visible || !pos || !renderGame) return null;

  return createPortal(
    <SidebarHoverPreviewCard
      ref={previewRef}
      game={renderGame}
      pos={pos}
      onPointerEnter={() => {
        pointerOnPreviewRef.current = true;
        clearHideTimer();
      }}
      onPointerLeave={() => {
        pointerOnPreviewRef.current = false;
        clearShowTimer();
        setVisible(false);
      }}
    />,
    document.body
  );
}

interface SidebarHoverPreviewCardProps {
  game: Game;
  pos: { top: number; left: number; placement: "right" | "left" };
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

const SidebarHoverPreviewCard = forwardRef<HTMLDivElement, SidebarHoverPreviewCardProps>(
  function SidebarHoverPreviewCard(
    { game, pos, onPointerEnter, onPointerLeave },
    ref
  ) {
    const { t, language } = useLanguage();
    const navigate = useNavigate();

    const { displayUrl, handleError } = useGameCardArt({
      game,
      isHovered: true,
    });

    const rating =
      typeof game.igdbRating === "number"
        ? Math.round(game.igdbRating)
        : typeof game.criticRating === "number"
          ? Math.round(game.criticRating)
          : null;
    const year = parseYear(game.releaseDate);
    const status = PLAY_STATUS_DETAILS[game.playStatus || "backlog"];
    const lastPlayed = formatRelative(game.lastPlayed, t, language);
    const developer = game.developer || "—";
    const anchorKey = cssEscape(game.id);

    return (
      <div
        ref={ref}
        className={`sidebar-hover-preview sidebar-hover-preview--${pos.placement}`}
        style={{
          position: "fixed",
          top: pos.top,
          left: pos.left,
          zIndex: "var(--z-sidebar-preview)",
        }}
        role="tooltip"
        aria-hidden="true"
        data-preview-anchor-id={anchorKey}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        <div className="sidebar-hover-preview__cover">
          {displayUrl ? (
            <img
              src={displayUrl}
              alt={gameDisplayName(game)}
              draggable={false}
              decoding="async"
              onError={handleError}
            />
          ) : (
            <div className="sidebar-hover-preview__cover-placeholder">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="9" cy="9" r="2" />
                <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
              </svg>
            </div>
          )}
          <div
            className="sidebar-hover-preview__status-pill"
            style={{
              borderColor: status.color,
              color: status.color,
            }}
          >
            {t(status.labelKey)}
          </div>
        </div>

        <div className="sidebar-hover-preview__body">
          <div className="sidebar-hover-preview__name" title={gameDisplayName(game)}>
            {gameDisplayName(game)}
          </div>
          <div className="sidebar-hover-preview__developer">{developer}</div>

          <div className="sidebar-hover-preview__meta-grid">
            <div className="sidebar-hover-preview__meta">
              <span className="sidebar-hover-preview__meta-label">{t("sidebarHover.year")}</span>
              <span className="sidebar-hover-preview__meta-value">
                {year ?? "—"}
              </span>
            </div>
            <div className="sidebar-hover-preview__meta">
              <span className="sidebar-hover-preview__meta-label">{t("sidebarHover.rating")}</span>
              <span className="sidebar-hover-preview__meta-value">
                {rating != null ? `${rating}` : "—"}
              </span>
            </div>
            <div className="sidebar-hover-preview__meta">
              <span className="sidebar-hover-preview__meta-label">{t("sidebarHover.played")}</span>
              <span className="sidebar-hover-preview__meta-value">
                {game.playTime || "0h"}
              </span>
            </div>
            <div className="sidebar-hover-preview__meta">
              <span className="sidebar-hover-preview__meta-label">{t("sidebarHover.last")}</span>
              <span className="sidebar-hover-preview__meta-value">{lastPlayed}</span>
            </div>
          </div>

          <div className="sidebar-hover-preview__actions">
            <button
              type="button"
              className="sidebar-hover-preview__btn"
              onMouseDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                navigate(`/library/${game.id}`);
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12h14" />
                <path d="m12 5 7 7-7 7" />
              </svg>
              {t("sidebarHover.open")}
            </button>
            <button
              type="button"
              className="sidebar-hover-preview__btn sidebar-hover-preview__btn--ghost"
              onMouseDown={async (e) => {
                e.stopPropagation();
                e.preventDefault();
                const text = game.path || game.name;
                let copied = false;
                try {
                  if (typeof navigator !== "undefined" && navigator.clipboard) {
                    await navigator.clipboard.writeText(text);
                    copied = true;
                  }
                } catch {
                  /* permission denied in some sandboxed contexts */
                }
                if (!copied) {
                  try {
                    await invoke("plugin:clipboard-manager|write_text", { label: null, text });
                    copied = true;
                  } catch {
                    /* leave clipboard alone */
                  }
                }
              }}
              title={t("sidebarHover.copyPathTitle", { path: game.path || game.name })}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
              </svg>
              {t("sidebarHover.copyPath")}
            </button>
          </div>
        </div>
      </div>
    );
  }
);

/**
 * Convenience selector builder. Exported so Sidebar.tsx doesn't
 * need to remember the attribute name and avoids duplicating the
 * escape logic. Returns `null` when called with `null` so callers
 * can pass the result directly to `SidebarHoverPreview`'s
 * `anchorSelector` prop without a conditional.
 */
export function buildSidebarAnchorSelector(
  rowKey: string | null | undefined
): string | null {
  if (!rowKey) return null;
  return `[data-sidebar-row-key="${cssEscape(rowKey)}"]`;
}
