// Defer non-critical work until the main thread is idle so boot-time
// hydration (session history, hardware detection, …) never competes with
// the first paint / splash-reveal path. Falls back to a plain timer where
// `requestIdleCallback` is unavailable, and the idle timeout keeps the
// task running even under continuous load.
//
// The returned callback cancels a task that has not started yet. Providers
// that unmount (secondary windows, StrictMode's double mount, a window that
// closes mid-boot) use it so a deferred read can never land on a torn-down
// component or outlive the surface that asked for it.
export function deferToIdle(task: () => void, timeoutMs = 2000): () => void {
  if (typeof window === "undefined") {
    task();
    return () => {};
  }
  let cancelled = false;
  const run = () => {
    if (cancelled) return;
    cancelled = true;
    task();
  };
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(run, { timeout: timeoutMs });
    return () => {
      cancelled = true;
      window.cancelIdleCallback?.(handle);
    };
  }
  const handle = window.setTimeout(run, Math.min(timeoutMs, 1000));
  return () => {
    cancelled = true;
    window.clearTimeout(handle);
  };
}
