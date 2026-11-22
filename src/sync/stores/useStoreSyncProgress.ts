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
import { createCommitCoalescer } from "../../utils/coalesce";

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

    // The backend reports once per synced item (a 500-game Steam sync emits
    // ~500 events). Each raw event used to be its own React commit for this
    // hook *and* a task-row update in the activity centre. Keep the newest
    // payload and commit at most once per frame; while the window is hidden
    // nothing renders at all and only the last payload is applied on return.
    const commitProgress = createCommitCoalescer<StoreSyncProgress>(
      (next) => {
        setProgress((prev) => {
          if (
            prev &&
            prev.store === next.store &&
            prev.phase === next.phase &&
            prev.completed === next.completed &&
            prev.total === next.total &&
            prev.current === next.current
          ) {
            // Same phase/percentage/current item: nothing the tile paints
            // changed, so skip the render entirely.
            return prev;
          }
          return next;
        });
      },
      { deferWhileHidden: true },
    );

    listen<StoreSyncProgress>("store-sync-progress", (event) => {
      if (event.payload?.store !== store) return;
      commitProgress.push(event.payload);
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
      commitProgress.cancel();
      unlisten?.();
    };
  }, [store, active]);

  return progress;
}
