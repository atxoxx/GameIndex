import { useCallback, useMemo } from "react";

/**
 * How long a cover takes to fade up once its bitmap is decoded. Matching
 * `--duration-reveal` (theme.css): long enough that a poster arriving
 * mid-scroll does not snap, short enough that it never reads as lag.
 */
const DECODE_FADE_MS = 160;

let reducedMotionQuery: MediaQueryList | null = null;

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  reducedMotionQuery ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return reducedMotionQuery.matches;
}

/**
 * Hook for cover images rendered in long lists (store grid, game relations).
 * Returns a tuple of `[loadedUrl, refCallback]`:
 * - `loadedUrl` is the source URL itself — images load straight from the
 *   remote URL and the browser's HTTP cache serves repeat visits.
 * - `refCallback` attaches the element, marks it `decoding = "async"` so
 *   WebKitGTK / WebView2 rasterize the bitmap off the main thread, and fades
 *   the bitmap up when it finishes decoding.
 *
 * The fade is done imperatively with the Web Animations API on the `<img>`
 * node rather than React state: a grid of covers must never re-render just
 * because a poster finished downloading, and a per-image `setState` would do
 * exactly that (hundreds of renders during a fast scroll). The animation is
 * opacity-only, runs on the compositor, is skipped when the image is already
 * painted at attach time (cache hit) and when the user prefers reduced
 * motion, and is cancelled on unmount. Nothing is hidden by CSS, so a
 * failed/aborted load can never leave a cover invisible.
 *
 * Historical note: this hook used to invoke `download_image` (Rust) for every
 * element that entered the viewport, but the returned base64 data URL was
 * always discarded — `loadedUrl` stayed the remote URL. Each call was a full
 * network fetch + base64 encode + IPC round-trip per card for nothing, and a
 * fast scroll through a store grid fired dozens of them at once. The observer
 * and invoke are gone; the decode hint and reveal are the only real work the
 * hook does, and neither schedules a render.
 */
export function useProgressiveImage(
  url: string | null
): [string | null, (node: HTMLElement | null) => void | (() => void)] {
  const refCallback = useCallback((node: HTMLElement | null) => {
    if (!(node instanceof HTMLImageElement)) return;
    node.decoding = "async";

    // A cached image is already decoded and painted on the first frame; a
    // fade would dim visible content rather than reveal new content.
    if (node.complete && node.naturalWidth > 0) return;

    let cancelled = false;
    let animation: Animation | null = null;

    const reveal = () => {
      if (cancelled || typeof node.animate !== "function") return;
      if (prefersReducedMotion()) return;
      animation = node.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: DECODE_FADE_MS, easing: "ease-out" }
      );
    };

    node.addEventListener("load", reveal, { once: true });

    // React 19 ref cleanup: drop the listener and any in-flight animation
    // when the element unmounts or the ref moves to a different node.
    return () => {
      cancelled = true;
      node.removeEventListener("load", reveal);
      animation?.cancel();
    };
  }, []);

  return useMemo(
    () => [url, refCallback] as [string | null, (node: HTMLElement | null) => void | (() => void)],
    [url, refCallback]
  );
}
