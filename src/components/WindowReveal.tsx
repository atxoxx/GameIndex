import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useGamesHydrated } from "../context/GameContext";
import { logBootReady } from "../utils/bootPerf";
import { markShellRevealed } from "../utils/reveal";
import { preloadOnce } from "../utils/preload";
import { deferToIdle } from "../utils/idle";

/**
 * Renderless gate that reveals the main window once the library has
 * hydrated, instead of after a fixed delay. The wait after hydration is
 * frame-based (capped at a short hold) so the hydrated library has painted
 * before the swap, and a hard fallback timer reveals the window even if
 * hydration never settles (e.g. backend error on a fresh profile) so the app
 * can never strand the user behind the splash.
 */
const MIN_HOLD_MS = 250;
const FALLBACK_MS = 6000;

export default function WindowReveal() {
  const gamesHydrated = useGamesHydrated();
  const revealedRef = useRef(false);

  const reveal = useCallback(() => {
    if (revealedRef.current) return;
    revealedRef.current = true;
    try {
      logBootReady();
    } catch {
      // Boot-timing marks are diagnostic-only; a missing mark (or an
      // exotic `performance` implementation) must never stall the reveal.
    }
    void (async () => {
      try {
        await invoke("close_splashscreen");
      } catch {
        // No Tauri shell (plain `npm run dev`) — nothing to reveal, but the
        // request has settled and deferred boot work may proceed.
      } finally {
        markShellRevealed();
        // The launch splash is now inline in this window. Warm its chunk on
        // the first idle slice after the reveal so its fetch/parse never
        // lands on the frames that paint the freshly revealed shell; the
        // idle deadline still bounds the wait well before a first Play click
        // could normally happen.
        deferToIdle(() =>
          preloadOnce("launch-splashscreen", () => import("./Splashscreen")),
        );
      }
    })();
  }, []);

  // Reveal once the library data is ready, after the hydrated tree has had a
  // frame to paint. A fixed 250 ms hold used to gate this even on a warm boot
  // where the commit lands immediately, adding a quarter second to every
  // launch; two animation-frame hops are the actual "hydrated frame is on
  // screen" signal. The timer stays as a cap: a frame loop can be suppressed
  // for a window that has never been mapped (the documented WebKitGTK case,
  // and a Chromium window that boots hidden with throttling disabled), and
  // the reveal must never depend on rAF firing.
  useEffect(() => {
    if (!gamesHydrated) return;
    // Real boot milestone for the splash percentage (best-effort: the
    // close_splashscreen call in reveal() reports 100% right after).
    void invoke("__boot_progress", { pct: 90 }).catch(() => {});
    let first = 0;
    let second = 0;
    const cap = setTimeout(reveal, MIN_HOLD_MS);
    first = requestAnimationFrame(() => {
      second = requestAnimationFrame(reveal);
    });
    return () => {
      clearTimeout(cap);
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [gamesHydrated, reveal]);

  // Safety net: never sit behind the splash forever. Stays armed until
  // the reveal above actually runs (revealedRef is only set inside
  // `reveal`), so a stalled hydration or suppressed rAF can never
  // strand the user behind the splash.
  useEffect(() => {
    const fallback = setTimeout(reveal, FALLBACK_MS);
    return () => clearTimeout(fallback);
  }, [reveal]);

  return null;
}
