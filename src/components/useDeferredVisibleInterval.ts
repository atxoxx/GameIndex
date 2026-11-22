import { useEffect, useRef } from "react";

/**
 * `useVisibleInterval` variant that must not fire an immediate tick when the
 * timer starts or the document becomes visible again.
 *
 * Carousels, slideshows, tip rotators and elapsed counters rely on the first
 * advance waiting a full interval — the eager tick in `useVisibleInterval`
 * would skip the first slide/second. Everything else (pause while hidden,
 * latest callback, resume on return) matches `useVisibleInterval`. Pass
 * `resetKey` when a restart should also restart the interval's countdown.
 *
 * Lives beside the components that need it: `src/hooks/**` is owned by the
 * shared-hook lane, so this stays a component-scoped helper until it has more
 * than these call sites.
 */
export function useDeferredVisibleInterval(
  fn: () => void,
  ms: number,
  enabled = true,
  resetKey?: unknown,
): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;

    const start = () => {
      if (timer === undefined) {
        timer = window.setInterval(() => fnRef.current(), ms);
      }
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };

    if (!document.hidden) start();
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        start();
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms, enabled, resetKey]);
}
