import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useOverlay } from "../context/OverlayContext";
import OverlayTicker from "../components/overlay/OverlayTicker";
import OverlayPanel from "../components/overlay/OverlayPanel";
import { useVisibleInterval } from "../hooks/useVisibleInterval";

/** The simplified fade control always uses a five-second idle delay. */
const IDLE_FADE_SECONDS = 5;

/** How often the idle clock is checked (ms). */
const IDLE_TICK_MS = 500;

function clampOpacity(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isOverlayElement(target: EventTarget | null): target is Element {
  return (
    target instanceof Element &&
    Boolean(target.closest(".overlay-ticker, .overlay-panel"))
  );
}

/**
 * OverlayPage — the overlay's ticker ↔ panel switcher.
 *
 * Collapsed shows the compact ticker (click to expand); expanded shows the
 * interactive panel. Esc collapses while the panel is open.
 *
 * Both presentations can fade after five seconds without hover or input.
 * Hovering or interacting restores normal opacity immediately; moving away
 * starts a fresh five-second timer. Fading never hides the HUD.
 */
export default function OverlayPage() {
  const { collapsed, collapse, settings, providerReady } = useOverlay();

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
  const normalOpacity = clampOpacity(settings.opacity);
  const fadedOpacity = Math.min(
    normalOpacity,
    Math.max(0.1, settings.tickerAutoDimOpacity ?? 0.45),
  );
  const hoverRef = useRef(false);
  const fadedRef = useRef(false);
  const nativeFadeRef = useRef<boolean | null>(null);
  const fadeRequestRef = useRef(0);
  const appliedOpacityRef = useRef<number | null>(null);
  const lastActivityRef = useRef(0);

  const applyOpacity = useCallback((value: number) => {
    const next = clampOpacity(value);
    appliedOpacityRef.current = next;
    document.documentElement.style.setProperty("--overlay-opacity", next.toFixed(3));
  }, []);

  /**
   * Fade by changing the native window alpha where available. Native alpha
   * fades the entire surface, including the dark window backing; CSS opacity
   * alone can leave that backing visible as a black rectangle.
   */
  const applyFade = useCallback(
    (faded: boolean) => {
      const request = ++fadeRequestRef.current;
      const cssFallback = () => {
        if (request !== fadeRequestRef.current) return;
        applyOpacity(faded ? fadedOpacity : normalOpacity);
      };

      if (nativeFadeRef.current === false) {
        cssFallback();
        return;
      }

      // Keep the element at its normal opacity while native alpha does the fade.
      applyOpacity(normalOpacity);
      const ratio =
        normalOpacity > 0 ? clampOpacity(faded ? fadedOpacity / normalOpacity : 1) : 1;
      void invoke<boolean>("overlay_set_opacity", {
        opacity: faded ? ratio : 1,
      })
        .then((supported) => {
          if (nativeFadeRef.current === null) nativeFadeRef.current = supported;
          if (!supported) cssFallback();
        })
        .catch(() => {
          nativeFadeRef.current = false;
          cssFallback();
        });
    },
    [applyOpacity, fadedOpacity, normalOpacity],
  );

  const bump = useCallback(() => {
    lastActivityRef.current = performance.now();
    if (fadedRef.current) {
      fadedRef.current = false;
      applyFade(false);
    }
  }, [applyFade]);

  useEffect(() => {
    fadedRef.current = false;

    // Leaving the idle mode (toggle off, presentation change) must clear the
    // dimming this effect applied last time.
    if (!fadeEnabled) {
      applyFade(false);
      return;
    }

    lastActivityRef.current = performance.now();
    hoverRef.current = Boolean(
      document.querySelector(".overlay-ticker, .overlay-panel")?.matches(":hover"),
    );

    const onPointerOver = (event: PointerEvent) => {
      if (!isOverlayElement(event.target)) return;
      hoverRef.current = true;
      bump();
    };
    const onPointerOut = (event: PointerEvent) => {
      if (isOverlayElement(event.relatedTarget)) return;
      hoverRef.current = false;
      bump();
    };
    window.addEventListener("pointerover", onPointerOver);
    window.addEventListener("pointerout", onPointerOut);
    window.addEventListener("pointermove", bump);
    window.addEventListener("pointerdown", bump);
    window.addEventListener("keydown", bump);
    // The global toggle hotkey is the peek; re-showing the window resets the
    // timers, otherwise a huge elapsed time would instantly re-hide it.
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        hoverRef.current = Boolean(
          document.querySelector(".overlay-ticker, .overlay-panel")?.matches(":hover"),
        );
        bump();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    applyFade(false);

    return () => {
      window.removeEventListener("pointerover", onPointerOver);
      window.removeEventListener("pointerout", onPointerOut);
      window.removeEventListener("pointermove", bump);
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("keydown", bump);
      document.removeEventListener("visibilitychange", onVisibility);
      // Always restore full opacity for whatever runs next.
      applyFade(false);
    };
  }, [collapsed, fadeEnabled, bump, applyFade]);

  // The idle clock stops entirely while the HUD window is hidden instead of
  // waking twice a second just to read document.hidden.
  useVisibleInterval(
    () => {
      if (hoverRef.current) {
        if (fadedRef.current) {
          fadedRef.current = false;
          applyFade(false);
        }
        return;
      }

      const elapsed = (performance.now() - lastActivityRef.current) / 1000;
      const shouldFade = fadeEnabled && elapsed >= IDLE_FADE_SECONDS;
      if (shouldFade === fadedRef.current) {
        // A live opacity-slider edit should repaint an already-faded HUD without
        // waiting for the next leave/hover transition.
        if (shouldFade && appliedOpacityRef.current !== fadedOpacity) {
          applyFade(true);
        }
        return;
      }
      fadedRef.current = shouldFade;
      applyFade(shouldFade);
    },
    IDLE_TICK_MS,
    fadeEnabled,
  );

  // Hit shape for click-through: while collapsed with click-through on, tell
  // the backend the ticker/card bounds so clicks inside pass to the game only
  // outside the card. Cleared ([] ) when the panel opens or click-through is
  // off. Debounced 150 ms; guarded for older backends without the command.
  useEffect(() => {
    const sendRects = (rects: unknown[]) => {
      try {
        void invoke("overlay_set_hit_shape", { rects }).catch(() => {
          /* older backend: command unavailable */
        });
      } catch {
        /* no Tauri runtime */
      }
    };
    if (!collapsed || !settings.tickerClickThrough) {
      sendRects([]);
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (disposed) return;
        const el = document.querySelector(".overlay-ticker");
        if (!el) {
          sendRects([]);
          return;
        }
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        const rect = {
          x: Math.round(r.left),
          y: Math.round(r.top),
          left: Math.round(r.left),
          top: Math.round(r.top),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          width: Math.round(r.width),
          height: Math.round(r.height),
        };
        sendRects([rect]);
      }, 150);
    };
    schedule();
    const el = document.querySelector(".overlay-ticker");
    const observer =
      el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (el && observer) observer.observe(el);
    window.addEventListener("resize", schedule);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      sendRects([]);
    };
  }, [collapsed, settings.tickerClickThrough, providerReady]);

  if (!providerReady) {
    return (
      <div className="overlay-ticker" data-testid="overlay-loading" role="status">
        <span className="overlay-ticker__chip">Loading…</span>
      </div>
    );
  }

  return collapsed ? <OverlayTicker /> : <OverlayPanel />;
}
