import { useCallback, useEffect, useRef, type RefObject } from "react";

interface GuardedLoadMoreOptions {
  enabled: boolean;
  loading: boolean;
  loadingMore: boolean;
  resetKey?: string | number;
}

/**
 * Synchronously coalesce repeated load-more requests.
 *
 * The browser can fire the sentinel check and a button click in the same frame,
 * before the feed has painted `loadingMore`. The ref closes that window; it is
 * released only when the parent reports a settled page or a new result set.
 */
export function useGuardedLoadMore(
  onLoadMore: () => void,
  { enabled, loading, loadingMore, resetKey }: GuardedLoadMoreOptions,
): () => void {
  const callbackRef = useRef(onLoadMore);
  callbackRef.current = onLoadMore;
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (loading || loadingMore) {
      inFlightRef.current = true;
      return;
    }
    inFlightRef.current = false;
  }, [loading, loadingMore, resetKey]);

  return useCallback(() => {
    if (!enabled || loading || loadingMore || inFlightRef.current) return;
    inFlightRef.current = true;
    callbackRef.current();
  }, [enabled, loading, loadingMore]);
}

interface RemoteModPaginationOptions extends GuardedLoadMoreOptions {
  sentinelRef: RefObject<HTMLElement | null>;
  onLoadMore: () => void;
  distance?: number;
}

/**
 * The single auto-pagination path for Discover results.
 *
 * One rAF-throttled scroll listener replaces the old IntersectionObserver plus
 * scroll-check pair. Both that listener and the manual button call the same
 * guarded request.
 */
export function useRemoteModPagination({
  sentinelRef,
  enabled,
  loading,
  loadingMore,
  onLoadMore,
  resetKey,
  distance = 600,
}: RemoteModPaginationOptions): () => void {
  const request = useGuardedLoadMore(onLoadMore, {
    enabled,
    loading,
    loadingMore,
    resetKey,
  });

  useEffect(() => {
    if (!enabled) return;
    const node = sentinelRef.current;
    if (!node) return;

    let frame = 0;
    const check = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const viewport = window.innerHeight || document.documentElement.clientHeight;
      if (rect.top <= viewport + distance) request();
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(check);
    };

    let scroller: EventTarget = window;
    let parent = node.parentElement;
    while (parent) {
      const { overflowY } = getComputedStyle(parent);
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
        scroller = parent;
        break;
      }
      parent = parent.parentElement;
    }

    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [distance, enabled, request, resetKey, sentinelRef]);

  return request;
}
