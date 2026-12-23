import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

/**
 * Subscribe to the main process's hidden-window memory-purge signal.
 *
 * `memoryPurge.ts` sends `gi:purge-memory` after a window has been hidden long
 * enough, alongside its Blink/V8 cleanup. Renderers use the same signal to drop
 * DOM/cache state that is expensive to rebuild eagerly but pointless to keep
 * while the window is in the tray or behind a game.
 */
export function useMemoryPurge(onPurge: () => void): void {
  const callbackRef = useRef(onPurge);
  callbackRef.current = onPurge;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen("gi:purge-memory", () => callbackRef.current())
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
