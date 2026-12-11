import { useCallback, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Game } from "../../types/game";
import type { ToastType } from "../ToastContext";
import { syncWatcherIndex } from "./watcherIndexSync";
import { isSteamAutoDetectEnabled } from "./steamAutoDetect";

interface SteamInstallChangedEvent {
  appId: number;
  installed: boolean;
  exePath?: string;
}

export function useWatcherIndex(options: {
  gamesRef: React.MutableRefObject<Game[]>;
  untrackedGameIdsRef: React.MutableRefObject<Set<string>>;
  setGames: React.Dispatch<React.SetStateAction<Game[]>>;
  showToast: (message: string, type: ToastType) => void;
  t: (key: string, params?: Record<string, unknown>) => string;
  /** Ref to GameContext's `removeGames`. Passed by ref (instead of the
   *  function itself) because `removeGames` depends on
   *  `scheduleWatcherIndexRebuild`, which this hook produces — a ref
   *  breaks the circular dependency while keeping the listener stable. */
  removeGamesRef: React.MutableRefObject<((predicate: (game: Game) => boolean) => void) | null>;
}) {
  const { gamesRef, untrackedGameIdsRef, setGames, showToast, t, removeGamesRef } = options;

  // ── Watcher process index ──────────────────────────────────────
  // The Rust GameWatcher passively detects running games by matching
  // process exe paths against an index we push via
  // `rebuild_watcher_index` (see `toWatcherRefs`). The initial hydration push
  // is deferred until after shell reveal/idle by `usePersistence`; the
  // mutation/event rebuild below deliberately stays live even before reveal
  // so installs, uninstalls and edits are never lost. Every library mutation
  // must refresh it too — otherwise a game added via Store/import/edit stays
  // invisible to passive detection until restart, and a removed game's exe
  // keeps matching, so running it emits `game-started` for a deleted gameId
  // (a phantom running entry that only clears when the process exits). A
  // short trailing debounce coalesces burst mutations (Steam sync imports,
  // batch removals) into a single rebuild; the refs are snapshotted from
  // `gamesRef` at fire time so they always reflect the post-mutation library.
  const watcherRebuildTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleWatcherIndexRebuild = useCallback(() => {
    if (watcherRebuildTimerRef.current) return;
    watcherRebuildTimerRef.current = setTimeout(() => {
      watcherRebuildTimerRef.current = null;
      syncWatcherIndex(gamesRef.current, untrackedGameIdsRef.current);
    }, 500);
  }, [gamesRef, untrackedGameIdsRef]);

  // Listen for Steam installation state changes (game downloaded / installed / uninstalled)
  useEffect(() => {
    const unlisten = listen<SteamInstallChangedEvent>("steam-install-changed", (event) => {
      // The setting is read per event (not captured at mount) so toggling
      // it takes effect immediately. The gate lives in the renderer
      // because the Rust watcher is a passive event source: it keeps
      // emitting install changes regardless, and only the renderer mutates
      // the library (uninstall removal, install path/installed refresh,
      // toasts) when the user has opted in.
      if (!isSteamAutoDetectEnabled()) return;

      const { appId, installed, exePath } = event.payload;

      // The backend only emits `installed: false` when the appmanifest
      // disappears from disk — a genuine uninstall via the Steam client
      // (an in-progress update keeps the manifest, so it never fires
      // here). Mirror the in-app uninstall flow and drop the entry from
      // the library instead of keeping a stale "not installed" row.
      if (!installed) {
        const removed = gamesRef.current.find(
          (g) => g.steamAppId === appId && g.platform === "Steam"
        );
        // Only drop entries the library believed were installed. An owned
        // game that was never installed is absent from the backend's
        // uninstall baseline in the first place, but guard here too so a
        // stray event can't remove a deliberately-kept not-installed game.
        if (removed && removed.installed) {
          removeGamesRef.current?.((g) => g.steamAppId === appId && g.platform === "Steam");
          showToast(t("game.uninstalledToast", { name: removed.name }), "info");
        }
        return;
      }

      setGames((prev) => {
        let updated = false;
        let updatedGameName = "";

        const next = prev.map((g) => {
          if (g.steamAppId !== appId || g.platform !== "Steam") return g;
          if (g.installed === installed && (!exePath || g.path === exePath)) return g;
          updated = true;
          updatedGameName = g.name;
          return {
            ...g,
            installed,
            ...(exePath ? { path: exePath } : {}),
          };
        });

        if (updated) {
          if (installed && updatedGameName) {
            showToast(t("game.installedToast", { name: updatedGameName }), "success");
          }
          // Refresh watcher process index so process detection works immediately
          syncWatcherIndex(next, untrackedGameIdsRef.current);
          return next;
        }
        // Nothing matched or already had these values: keep the previous
        // array identity instead of waking every library subscriber.
        return prev;
      });
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [setGames, showToast, t, gamesRef, untrackedGameIdsRef, removeGamesRef]);

  return { scheduleWatcherIndexRebuild };
}
