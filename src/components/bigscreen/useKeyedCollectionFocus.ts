import { useCallback, useEffect, useRef } from "react";
import { recallFocus } from "../../utils/focusMemory";
import type { ScrollToKeyOptions } from "../../hooks/useVirtualCollection";
import type { VirtualCollectionKey } from "../../utils/virtualCollection";

interface KeyedCollectionFocusOptions {
  pathname: string;
  /** Map a remembered `data-focus-key` to the collection's item key. */
  resolveFocusKey: (focusKey: string) => VirtualCollectionKey | null;
  scrollToKey: (key: VirtualCollectionKey, options?: ScrollToKeyOptions) => boolean;
  /** Re-attempt a restore after the collection's items arrive or change. */
  itemsKey: string;
  enabled?: boolean;
}

/**
 * Restore a route-remembered item through a virtual collection.
 *
 * The generic `bigscreen:focus-key` event is emitted by the shell after it
 * recalls the route key. A collection claims only keys it recognizes, so the
 * shell can fall back to a regular DOM lookup for other surfaces. When data is
 * still loading, the claim is held until `itemsKey` changes and the target can
 * be scrolled into the mounted window.
 */
export function useKeyedCollectionFocus({
  pathname,
  resolveFocusKey,
  scrollToKey,
  itemsKey,
  enabled = true,
}: KeyedCollectionFocusOptions): void {
  const requestedRef = useRef<string | null>(null);
  const resolveRef = useRef(resolveFocusKey);
  resolveRef.current = resolveFocusKey;
  const scrollRef = useRef(scrollToKey);
  scrollRef.current = scrollToKey;

  const restore = useCallback((focusKey?: string | null): boolean => {
    const key = focusKey ?? requestedRef.current;
    if (!key) return false;
    const itemKey = resolveRef.current(key);
    if (itemKey === null) return false;
    if (!scrollRef.current(itemKey, { focus: true })) return false;
    requestedRef.current = null;
    return true;
  }, []);

  useEffect(() => {
    if (!enabled) {
      requestedRef.current = null;
      return;
    }
    requestedRef.current = recallFocus(pathname);
    if (requestedRef.current) restore();
  }, [enabled, pathname, restore]);

  useEffect(() => {
    if (requestedRef.current) restore();
  }, [itemsKey, restore]);

  useEffect(() => {
    if (!enabled) return;
    const onFocusKey = (event: Event) => {
      const focusKey = (event as CustomEvent<unknown>).detail;
      if (typeof focusKey !== "string" || !focusKey) return;
      if (resolveRef.current(focusKey) === null) return;
      requestedRef.current = focusKey;
      event.preventDefault();
      restore(focusKey);
    };
    window.addEventListener("bigscreen:focus-key", onFocusKey);
    return () => window.removeEventListener("bigscreen:focus-key", onFocusKey);
  }, [enabled, restore]);
}
