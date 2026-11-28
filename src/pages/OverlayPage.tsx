import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useOverlay } from "../context/OverlayContext";
import OverlayTicker from "../components/overlay/OverlayTicker";
import OverlayPanel from "../components/overlay/OverlayPanel";
import { idleAction, type IdleAction } from "../components/overlay/overlayIdle";
import { useVisibleInterval } from "../hooks/useVisibleInterval";

/** The simplified fade control always uses a five-second idle delay. */
const IDLE_FADE_SECONDS = 5;

/** How often the idle clock is checked (ms). */
const IDLE_TICK_MS = 500;

function clampOpacity(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * OverlayPage — the overlay's ticker ↔ panel switcher.
 *
 * Collapsed shows the compact ticker (click to expand); expanded shows the
 * interactive panel. Esc collapses while the panel is open.
 *
 * Both presentations can fade after five seconds without hover or input.
 * Hovering or interacting restores normal opacity immediately; moving away
 * starts a fresh five-second timer. The collapsed ticker can also hide itself
 * after its separate idle-hide delay, suspended while a game session runs.
 */
export default function OverlayPage() {
  const { collapsed, collapse, settings, session } = useOverlay();

  useEffect(() => {
    if (collapsed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        collapse();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [collapsed, collapse]);

  const fadeEnabled = Math.max(0, Math.floor(settings.tickerAutoDimSeconds ?? 0)) > 0;
  const hideSeconds = Math.max(0, Math.floor(settings.tickerAutoHideSeconds ?? 0));
  const sessionActive = Boolean(session?.gameId);
  const idleEnabled = fadeEnabled || (collapsed && hideSeconds > 0);
  const normalOpacity = clampOpacity(settings.opacity);
  const fadedOpacity = Math.min(
    normalOpacity,
    Math.max(0.1, settings.tickerAutoDimOpacity ?? 0.45),
  );
  const surfaceRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef(false);
  const idleStateRef = useRef<IdleAction>("none");
  const appliedOpacityRef = useRef<number | null>(null);
  const lastActivityRef = useRef(0);

  const applyOpacity = useCallback((value: number) => {
    const next = clampOpacity(value);
    appliedOpacityRef.current = next;
    document.documentElement.style.setProperty("--overlay-opacity", next.toFixed(3));
  }, []);

  const bump = useCallback(() => {
    lastActivityRef.current = performance.now();
    if (idleStateRef.current !== "none") {
      idleStateRef.current = "none";
      applyOpacity(normalOpacity);
    }
  }, [applyOpacity, normalOpacity]);

  useEffect(() => {
    idleStateRef.current = "none";

    // Leaving the idle mode (toggle off, expand, timers cleared) must clear
    // the dimming this effect applied last time.
    if (!idleEnabled) {
      applyOpacity(normalOpacity);
      return;
    }

    lastActivityRef.current = performance.now();
    hoverRef.current = Boolean(surfaceRef.current?.matches(":hover"));

    const onPointerMove = () => {
      hoverRef.current = true;
      bump();
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerdown", bump);
    window.addEventListener("keydown", bump);
    // The global toggle hotkey is the peek; re-showing the window resets the
    // timers, otherwise a huge elapsed time would instantly re-hide it.
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        hoverRef.current = Boolean(surfaceRef.current?.matches(":hover"));
        bump();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    applyOpacity(normalOpacity);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("keydown", bump);
      document.removeEventListener("visibilitychange", onVisibility);
      // Always restore full opacity for whatever runs next.
      applyOpacity(normalOpacity);
    };
  }, [idleEnabled, bump, applyOpacity, normalOpacity]);

  // The idle clock stops entirely while the HUD window is hidden instead of
  // waking twice a second just to read document.hidden.
  useVisibleInterval(
    () => {
      if (hoverRef.current) {
        if (idleStateRef.current !== "none") {
          idleStateRef.current = "none";
          applyOpacity(normalOpacity);
        }
        return;
      }

      const elapsed = (performance.now() - lastActivityRef.current) / 1000;
      const next = idleAction(
        elapsed,
        fadeEnabled ? IDLE_FADE_SECONDS : 0,
        collapsed ? hideSeconds : 0,
        sessionActive,
      );
      if (next === idleStateRef.current) {
        // A live opacity-slider edit should repaint an already-faded HUD without
        // waiting for the next leave/hover transition.
        if (next === "dim" && appliedOpacityRef.current !== fadedOpacity) {
          applyOpacity(fadedOpacity);
        }
        return;
      }
      idleStateRef.current = next;
      if (next === "dim") {
        applyOpacity(fadedOpacity);
      } else if (next === "hide") {
        void invoke("overlay_hide").catch(() => {
          /* no Tauri runtime */
        });
      } else {
        applyOpacity(normalOpacity);
      }
    },
    IDLE_TICK_MS,
    idleEnabled,
  );

  return (
    <div
      ref={surfaceRef}
      className="overlay-surface"
      data-testid="overlay-surface"
      onPointerEnter={() => {
        hoverRef.current = true;
        bump();
      }}
      onPointerLeave={() => {
        hoverRef.current = false;
        bump();
      }}
    >
      {collapsed ? <OverlayTicker /> : <OverlayPanel />}
    </div>
  );
}
