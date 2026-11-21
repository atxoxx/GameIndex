import { useEffect, useRef } from "react";

/**
 * One global scroll listener shared by every subscriber, instead of one
 * `window` listener per component.
 *
 * Library cards listen while hovered: when the grid scrolls under the pointer
 * a hovered card must drop its hover state so no animated poster decodes
 * mid-scroll. With a per-card listener, sweeping the pointer across a large
 * grid installed and tore down a separate capture listener for every card it
 * touched. Here the listener is installed on the first subscriber and removed
 * when the last one leaves, so the cost during scroll is constant.
 *
 * The lifecycle mirrors the other module-level signals in this codebase
 * (`libraryScroll`, `useStoreInstalls`, `useSharedViewportVisibility`).
 */
type ScrollCallback = () => void;

const subscribers = new Set<ScrollCallback>();
let installed = false;

function onScroll(): void {
  // Iterate a snapshot: a callback may unsubscribe (e.g. by clearing hover)
  // and mutate the set while we are delivering the event.
  for (const cb of [...subscribers]) cb();
}

function install(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  // Capture catches scroll events from the app's scroll container, which do
  // not bubble; passive keeps scrolling smooth. Matches the previous
  // per-card listener options exactly.
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
}

function uninstall(): void {
  if (!installed || typeof window === "undefined") return;
  window.removeEventListener("scroll", onScroll, true);
  installed = false;
}

function subscribe(cb: ScrollCallback): () => void {
  if (subscribers.size === 0) install();
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
    if (subscribers.size === 0) uninstall();
  };
}

/**
 * Call `onScroll` on every window scroll while `enabled` is true.
 *
 * The callback is held in a ref so consumers can pass an inline closure
 * without re-subscribing on every render; only `enabled` controls the
 * subscription. Cleanup on unmount keeps StrictMode's mount/unmount/mount
 * cycle refcount-correct.
 */
export function useSharedScroll(enabled: boolean, onScroll: ScrollCallback): void {
  const cbRef = useRef(onScroll);
  cbRef.current = onScroll;

  useEffect(() => {
    if (!enabled) return;
    return subscribe(() => cbRef.current());
  }, [enabled]);
}
