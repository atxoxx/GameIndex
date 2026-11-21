import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import type { Game } from "../types/game";
import {
  SplashContext,
  type LaunchStep,
  type SplashContextType,
  type SplashRecord,
  type SplashStatus,
} from "../context/SplashContext";
import { LanguageProvider } from "../context/LanguageContext";
import { ThemeProvider } from "../context/ThemeContext";
import Splashscreen from "./Splashscreen";
// Only the styles the splash actually needs — the full App.css barrel would
// drag every page stylesheet into this short-lived window.
import "../styles/theme.css";
import "../styles/themes.css";
import "../styles/splashscreen.css";
import "../styles/platform-linux.css";

// This window mounts neither SettingsProvider nor the App.css barrel, so the
// platform-scoped Linux overrides have to be opted into here. A synchronous
// UA sniff (the same rule SettingsContext uses) sets the attribute before the
// first paint, where an IPC round-trip would let a blurred frame show first.
function detectPlatform(): string {
  const ua = (navigator.userAgent || "").toLowerCase();
  const plat = (navigator.platform || "").toLowerCase();
  if (plat.includes("win") || ua.includes("windows")) return "windows";
  if (plat.includes("linux") || ua.includes("linux")) return "linux";
  if (plat.includes("mac") || ua.includes("macintosh") || ua.includes("macos")) {
    return "macos";
  }
  return "windows";
}

if (typeof document !== "undefined") {
  document.documentElement.dataset.platform = detectPlatform();
}

/** Snapshot mirrored from Rust (`launch_splash::LaunchSplashSnapshot`). */
export interface LaunchSplashState {
  gameId: string;
  status: SplashStatus;
  errorMessage: string | null;
  startedAt: number;
  payload: Game;
}

/** Later statuses win when folding an out-of-order snapshot in. */
const STATUS_RANK: Record<SplashStatus, number> = {
  launching: 0,
  error: 1,
  started: 2,
};

/**
 * Fold a backend snapshot into the record the splash renders. A stale
 * `get_launch_splash_state` response must not rewind a `started`/`error`
 * splash back to `launching`, and a snapshot from a previous launch is
 * ignored. The animated `launchStep` survives status flips within the
 * same launch so an error doesn't restart the step sequence.
 */
export function mergeSplashRecord(
  prev: SplashRecord | null,
  state: LaunchSplashState,
  retry: () => void
): SplashRecord {
  if (prev && prev.startedAt > state.startedAt) return prev;

  if (prev && prev.startedAt === state.startedAt) {
    if (STATUS_RANK[state.status] < STATUS_RANK[prev.status]) return prev;
    return {
      ...prev,
      game: state.payload,
      status: state.status,
      errorMessage: state.status === "error" ? state.errorMessage ?? null : null,
      retry: state.status === "error" ? retry : undefined,
    };
  }

  return {
    game: state.payload,
    status: state.status,
    startedAt: state.startedAt,
    launchStep: 0,
    errorMessage: state.status === "error" ? state.errorMessage ?? null : null,
    retry: state.status === "error" ? retry : undefined,
  };
}

function LaunchSplashHost() {
  const [record, setRecord] = useState<SplashRecord | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const shownRef = useRef(false);

  /**
   * The window is created hidden at a fixed default size and then sized to the
   * card before it is shown, so there is no empty margin around the card. That
   * matters on Windows configurations where the compositor paints a transparent
   * window's uncovered area black.
   */
  const fitToCard = useCallback(async () => {
    const card = document.querySelector<HTMLElement>(".splashscreen-card");
    if (!card) return;
    const width = Math.ceil(card.offsetWidth);
    const height = Math.ceil(card.offsetHeight);
    if (width < 1 || height < 1) return;
    if (
      Math.abs(width - window.innerWidth) <= 1 &&
      Math.abs(height - window.innerHeight) <= 1
    ) {
      return;
    }
    try {
      const win = getCurrentWindow();
      await win.setSize(new LogicalSize(width, height));
      await win.center();
    } catch {
      /* keep the default size if the verb is unavailable */
    }
  }, []);

  const retry = useCallback(() => {
    void invoke("retry_launch_splash").catch(() => {});
  }, []);
  const retryRef = useRef(retry);
  retryRef.current = retry;

  const close = useCallback(() => {
    setRecord(null);
    void invoke("close_launch_splash").catch(() => {});
  }, []);

  const updateStatus = useCallback(
    (status: SplashStatus, errorMessage?: string) => {
      setRecord((prev) =>
        prev ? { ...prev, status, errorMessage: errorMessage ?? null } : prev
      );
    },
    []
  );

  const updateLaunchStep = useCallback((step: LaunchStep) => {
    setRecord((prev) => (prev ? { ...prev, launchStep: step } : prev));
  }, []);

  // This window is display-only; the main window owns opening.
  const open = useCallback(() => {}, []);

  // The Electron window is transparent, so the page must be too or the
  // body/App.css background would paint the whole rectangle around the card.
  // The class covers the stylesheet path; the inline styles are the last word
  // (they outrank every stylesheet, including a late UI pack) so the window
  // cannot end up showing an opaque box if the splash CSS rule is missing.
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previousHtmlBackground = html.style.background;
    const previousBodyBackground = body.style.background;
    body.classList.add("launch-splash-window");
    html.style.background = "transparent";
    body.style.background = "transparent";
    return () => {
      body.classList.remove("launch-splash-window");
      html.style.background = previousHtmlBackground;
      body.style.background = previousBodyBackground;
    };
  }, []);

  // Subscribe before hydrating so an update emitted while the webview
  // boots is never lost — the fetch then folds in without rewinding it.
  useEffect(() => {
    let disposed = false;
    const unlisten = listen<LaunchSplashState>("launch-splash-state", (event) => {
      setRecord((prev) => mergeSplashRecord(prev, event.payload, retryRef.current));
    });
    invoke<LaunchSplashState | null>("get_launch_splash_state")
      .then((state) => {
        if (disposed) return;
        if (state) {
          setRecord((prev) => mergeSplashRecord(prev, state, retryRef.current));
        }
        setHydrated(true);
      })
      .catch(() => {
        if (!disposed) setHydrated(true);
      });
    return () => {
      disposed = true;
      void unlisten.then((unlisten) => unlisten());
    };
  }, []);

  // Follow the card's size while the window is up (error state, extra rows) so
  // the window never grows a margin after the first fit.
  useEffect(() => {
    if (!record) return;
    const card = document.querySelector<HTMLElement>(".splashscreen-card");
    if (!card || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        void fitToCard();
      });
    });
    observer.observe(card);
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [record, fitToCard]);

  // Reveal once there is something to render. A snapshot that is already
  // gone (window built after teardown) closes instead of lingering hidden.
  useEffect(() => {
    if (!hydrated || shownRef.current) return;
    if (!record) {
      void invoke("close_launch_splash").catch(() => {});
      return;
    }
    shownRef.current = true;
    void (async () => {
      // Web fonts change the card height; size the window once they settle so
      // the first visible frame already has the final bounds.
      try {
        await document.fonts.ready;
      } catch {
        /* no font loading API: measure with what is available */
      }
      await fitToCard();
      void invoke("show_launch_splash_window").catch(() => {});
    })();
  }, [hydrated, record, fitToCard]);

  const value = useMemo<SplashContextType>(
    () => ({
      visible: record !== null,
      inline: true,
      record,
      open,
      updateStatus,
      updateLaunchStep,
      close,
    }),
    [record, open, updateStatus, updateLaunchStep, close]
  );

  return (
    <SplashContext.Provider value={value}>
      <Splashscreen variant="window" />
    </SplashContext.Provider>
  );
}

/**
 * Entry mounted by the `launch-splash` webview. It renders the same
 * `Splashscreen` used by the inline fallback, fed from the Rust snapshot
 * instead of the main window's `SplashProvider`.
 */
export default function LaunchSplashWindow() {
  return (
    <ThemeProvider>
      <LanguageProvider>
        <LaunchSplashHost />
      </LanguageProvider>
    </ThemeProvider>
  );
}
