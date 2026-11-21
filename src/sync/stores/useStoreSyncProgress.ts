// Live progress for one store's library sync.
//
// The backend emits a single `store-sync-progress` event stream carrying every
// store; a Settings tile only cares about its own store, so this hook filters
// the stream and drops the value again as soon as the sync ends. Without that
// reset a finished store would keep showing the last phase until some unrelated
// event arrived.
import { useEffect, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { StoreSyncProgress, StoreSyncStore } from "../../types/storeSync";

/**
 * Latest progress tick for `store`, or `null` when no sync is running.
 *
 * `active` is the store's own `isSyncing` flag: flipping it false clears the
 * last phase so a stale bar can never outlive the sync that produced it.
 */
export function useStoreSyncProgress(
  store: StoreSyncStore,
  active = true,
): StoreSyncProgress | null {
  const [progress, setProgress] = useState<StoreSyncProgress | null>(null);

  useEffect(() => {
    // A new run starts from a clean slate; the first event of the run will
    // replace this before the tile paints a percentage.
    setProgress(null);
    if (!active) return;

    let disposed = false;
    let unlisten: UnlistenFn | null = null;

    listen<StoreSyncProgress>("store-sync-progress", (event) => {
      if (event.payload?.store !== store) return;
      setProgress(event.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* no event bridge (isolated tests / web preview) — progress stays null */
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [store, active]);

  return progress;
}
