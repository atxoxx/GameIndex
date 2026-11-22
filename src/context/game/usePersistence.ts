import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { dedupeGamesById, type Game } from "../../types/game";
import { normalizeGameArtworkUrls } from "../../utils/artworkUrl";
import { deferToIdle } from "../../utils/idle";
import { planGameSave } from "./savePlanner";
import { syncWatcherIndex } from "./watcherIndexSync";
import { getPrimedLibrarySummary } from "./librarySummaryBoot";

export function usePersistence(options: {
  games: Game[];
  setGames: React.Dispatch<React.SetStateAction<Game[]>>;
  gamesRef: React.MutableRefObject<Game[]>;
  untrackedGameIdsRef: React.MutableRefObject<Set<string>>;
  /** True when a game's full record has been fetched (see `loadGameDetail`). */
  isDetailLoaded: (id: string) => boolean;
  /** Called once the initial summary read has settled (success or
   *  failure) so the provider can flip its hydration flag. Page shells use
   *  it to avoid flashing an "empty library" while the async load runs. */
  onLoaded?: () => void;
  /** Drains ids the user explicitly deleted via removeGame/removeGames.
   *  Deletions not in this set are ignored: a truncated snapshot must never
   *  be mistaken for a mass deletion and wipe the library on disk. */
  consumeExplicitRemovals?: () => Set<string>;
}) {
  const { games, setGames, untrackedGameIdsRef, isDetailLoaded, onLoaded, consumeExplicitRemovals } = options;

  const loadedRef = useRef(false);
  // Arrays `load_games` handed to state. The first `[games]` effect run
  // after one of them renders is not a user change, so it must not
  // trigger a full-library `save_games` rewrite (which sent ~80 MB back
  // to Rust on every boot, right as the window was being revealed). A
  // WeakSet (not a single ref) because React StrictMode can run the load
  // effect twice, producing two distinct arrays before the first paint.
  const hydratedGamesRef = useRef<WeakSet<Game[]>>(new WeakSet());

  // The array whose contents are known to be on disk. `planGameSave` diffs
  // against it to choose between a targeted `save_game` upsert and a full
  // `save_games` rewrite.
  const lastSavedGamesRef = useRef<Game[] | null>(null);

  // Load persisted game summaries on mount. The library carries every
  // presentational/launch field but omits the heavy IGDB/media arrays,
  // which detail surfaces fetch on demand via `get_game_detail`.
  //
  // `main.tsx` primes this read before importing the App chunk, so the
  // request is usually already in flight (and ahead of every other provider's
  // boot IPC) by the time this effect runs. Await that promise when it exists
  // and fall back to a normal invoke otherwise (secondary windows, tests).
  useEffect(() => {
    const load = getPrimedLibrarySummary() ?? invoke<Game[]>("load_games_summary");
    let cancelled = false;
    let cancelThumbnails = () => {};

    load
      .then((data) => {
        if (cancelled) return;
        if (data.length > 0) {
          // Legacy rows may carry `file://` artwork URLs (written before
          // the asset protocol was enabled); the webview refuses to load
          // those, so convert them back to asset-protocol URLs on load.
          const normalized = dedupeGamesById(data.map(normalizeGameArtworkUrls));
          hydratedGamesRef.current.add(normalized);
          lastSavedGamesRef.current = normalized;
          setGames(normalized);
          // Populate the watcher's process index for passive detection.
          // Pass game refs so the background poll loop can match
          // running processes to known games (excluding untracked ones).
          syncWatcherIndex(normalized, untrackedGameIdsRef.current);
          // Backfill grid thumbnails for covers written before the artwork
          // store generated them. Idempotent; a failure is non-fatal.
          //
          // This walks the artwork directory and decodes/re-encodes every
          // cover that has no `_thumb` sibling — too much fs + image work to
          // run on the frames between hydration and the splash reveal. Hold it
          // a few seconds, then run it on the first idle slice.
          const timer = window.setTimeout(() => {
            cancelThumbnails = deferToIdle(() => {
              void invoke("ensure_artwork_thumbnails").catch(() => undefined);
            }, 2000);
          }, 4000);
          cancelThumbnails = () => window.clearTimeout(timer);
        }
      })
      .catch((err) => console.error("Failed to load games:", err))
      .finally(() => {
        // A cancelled run (StrictMode's discarded first mount, or a window
        // that closed) must not flip hydration: the surviving run's own
        // resolution is the one that decides when the library is usable.
        if (cancelled) return;
        loadedRef.current = true;
        onLoaded?.();
      });

    return () => {
      cancelled = true;
      cancelThumbnails();
    };
  }, [setGames, untrackedGameIdsRef]);

  // Persist whenever games change (skip initial empty state before load).
  //
  // Writes are always targeted now. `planGameSave` diffs the pending array
  // against the last array known to be on disk by id: changed rows are
  // upserted, removed ids deleted. Detail-loaded rows are written whole;
  // summary-only rows go through the merge-safe `patch_game` so their
  // unloaded heavy columns are preserved. There is no full-library rewrite,
  // so a summary row can never overwrite another game's metadata.
  //
  // The serialization and scheduling below are load-bearing:
  //
  //  1. RACE: firing an un-serialized write per change let older (smaller)
  //     snapshots complete AFTER newer ones — Tauri runs commands
  //     concurrently — so a stale write could clobber the just-fetched
  //     cover/banner/logo URLs. That's why scrolled-in images looked fine
  //     in-session but vanished on next boot. We serialize writes through an
  //     in-flight guard + dirty flag so only one runs at a time and the
  //     trailing (latest, complete) snapshot is always the last to disk.
  //
  //  2. STARVATION: a naive reset-on-every-change debounce never fires while
  //     a scroll keeps mutating `games` faster than the delay, so a burst
  //     that ends with an app close never persists. We use a LEADING-window
  //     timer that is *not* reset by later changes, so it always fires
  //     within `SAVE_DEBOUNCE_MS` of the first change in a burst; the chain
  //     then re-saves the final state once the burst settles.
  const SAVE_DEBOUNCE_MS = 300;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef(false);
  const saveDirtyRef = useRef(false);
  const pendingGamesRef = useRef<Game[]>(games);

  const flushSaveRef = useRef<() => void>(() => {});
  flushSaveRef.current = () => {
    if (saveInFlightRef.current) {
      // A save is already running with an earlier snapshot; mark dirty so
      // it re-runs with the latest state when it settles.
      saveDirtyRef.current = true;
      return;
    }
    saveInFlightRef.current = true;
    saveDirtyRef.current = false;

    const snapshot = pendingGamesRef.current;
    const plan = planGameSave(lastSavedGamesRef.current, snapshot);
    if (plan.kind === "skip") {
      saveInFlightRef.current = false;
      return;
    }

    // Targeted writes only:
    //  • detail-loaded rows are written whole via `save_games_subset`;
    //  • summary-only rows use the merge-safe `patch_game`, which updates
    //    only the fields present — heavy columns are never touched;
    //  • removed ids are deleted explicitly.
    const writes: Promise<unknown>[] = [];
    const fullRows = plan.rows.filter((game) => isDetailLoaded(game.id));
    if (fullRows.length > 0) {
      writes.push(invoke("save_games_subset", { games: fullRows }));
    }
    for (const game of plan.rows) {
      if (!isDetailLoaded(game.id)) {
        writes.push(invoke("patch_game", { id: game.id, patch: game }));
      }
    }
    if (plan.removedIds.length > 0) {
      const explicit = consumeExplicitRemovals?.() ?? new Set<string>();
      const safeToDelete = plan.removedIds.filter((id) => explicit.has(id));
      const ignored = plan.removedIds.length - safeToDelete.length;
      if (ignored > 0) {
        console.warn(
          `[persistence] refusing ${ignored} unrequested deletion(s) from a truncated snapshot; library on disk was preserved`,
        );
      }
      if (safeToDelete.length > 0) {
        writes.push(invoke("delete_games", { ids: safeToDelete }));
      }
    }

    Promise.all(writes)
      .then(() => {
        // On failure this stays put, so the next flush re-diffs and retries
        // the same rows instead of treating them as already persisted.
        lastSavedGamesRef.current = snapshot;
      })
      .catch((err) => console.error("Failed to save games:", err))
      .finally(() => {
        saveInFlightRef.current = false;
        if (saveDirtyRef.current) flushSaveRef.current();
      });
  };

  useEffect(() => {
    if (!loadedRef.current) return;
    // The array handed over by `load_games` is the persisted state — only
    // an actual mutation (enrichment, edit, session end) should schedule
    // a write.
    if (hydratedGamesRef.current.has(games)) {
      hydratedGamesRef.current.delete(games);
      return;
    }
    pendingGamesRef.current = games;
    // Leading-window debounce: schedule once and let it fire; do NOT reset an
    // already-pending timer, otherwise a continuous scroll starves the save.
    if (saveTimerRef.current) return;
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      flushSaveRef.current();
    }, SAVE_DEBOUNCE_MS);
  }, [games]);

  // Flush any pending/coalesced save synchronously-ish when the window is
  // about to close, so a cover fetched moments before quit still persists.
  useEffect(() => {
    const flushNow = () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (loadedRef.current) flushSaveRef.current();
    };
    window.addEventListener("beforeunload", flushNow);
    return () => window.removeEventListener("beforeunload", flushNow);
  }, []);
}
