import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  addSessionTime,
  LS_UNTRACKED_GAMES,
  type Game,
} from "../../types/game";

interface GameExitEvent {
  gameId: string;
  elapsedSeconds: number;
  /** Unix-millisecond timestamp captured at session-end by the Rust
   *  `GameWatcher.finish_session` hook. Stamped onto the game as
   *  `lastPlayed` so the "Continue Playing" rail can surface recently-
   *  active titles. `0` is treated as "unknown" and skipped (an unset
   *  system clock shouldn't burn the field with a poisoned value). */
  finishedAt?: number;
}

/** Payload for the "game-started" event emitted by the watcher
 *  when a game process is passively detected. */
interface GameStartedEvent {
  gameId: string;
  gameName: string;
  detectedExe?: string;
}

/** Payload for the "game-session-lost" / "game-session-restored" events
 *  emitted by the watcher when a session enters / leaves its grace period. */
interface GameSessionLostEvent {
  gameId: string;
  gameName: string;
}

/** Payload for the periodic "game-progress" playtime heartbeat. */
interface GameProgressEvent {
  gameId: string;
  gameName: string;
  elapsedSeconds: number;
}

function uploadToggleOn(key: string): boolean {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

/**
 * Queue a finished session's playtime with the owning store (Epic / GOG),
 * when that store's upload toggle is on (`gamelib-epic-upload-playtime` /
 * `gamelib-gog-upload-playtime`, both default off). Fire-and-forget: the
 * backend commands are new and may not exist in older builds, so any
 * failure is swallowed. Epic gets both the manifest `artifactId`
 * (appName when the row carries one) and the namespace/catalog pair so
 * the backend can resolve either way; GOG gets its product id under both
 * key spellings.
 */
function queueSessionPlaytimeUpload(
  game: Game | undefined,
  elapsedSeconds: number,
  finishedAt: number | undefined,
): void {
  if (!game) return;
  const minutes = Math.round(elapsedSeconds / 60);
  if (!Number.isFinite(minutes) || minutes < 1) return;
  const endedAtUnix = Math.floor(
    (finishedAt && finishedAt > 0 ? finishedAt : Date.now()) / 1000,
  );
  try {
    if (
      uploadToggleOn("gamelib-epic-upload-playtime") &&
      game.epicNamespace &&
      game.epicCatalogItemId
    ) {
      invoke("epic_queue_playtime", {
        artifactId:
          (game as Game & { epicAppName?: string }).epicAppName ??
          game.epicCatalogItemId,
        namespace: game.epicNamespace,
        catalogItemId: game.epicCatalogItemId,
        minutes,
        endedAtUnix,
      }).catch(() => undefined);
    }
    if (uploadToggleOn("gamelib-gog-upload-playtime") && game.gogGameId) {
      invoke("gog_queue_playtime", {
        productId: game.gogGameId,
        gogGameId: game.gogGameId,
        minutes,
        endedAtUnix,
      }).catch(() => undefined);
    }
  } catch {
    /* best effort — playtime upload must never break session teardown */
  }
}

export function useSessions(options: {
  setGames: React.Dispatch<React.SetStateAction<Game[]>>;
  scheduleWatcherIndexRebuild: () => void;
  untrackedGameIdsRef: React.MutableRefObject<Set<string>>;
  /** Library snapshot for session-end store uploads (optional). */
  gamesRef?: React.MutableRefObject<Game[]>;
}) {
  const { setGames, scheduleWatcherIndexRebuild, untrackedGameIdsRef, gamesRef } = options;

  const [runningGameIds, setRunningGameIds] = useState<string[]>([]);
  const [closingGameIds, setClosingGameIds] = useState<string[]>([]);
  const [liveElapsed, setLiveElapsed] = useState<Record<string, number>>({});
  const [untrackedGameIds, setUntrackedGameIds] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem(LS_UNTRACKED_GAMES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch (e) {
      console.error("Failed to load untracked games from localStorage:", e);
    }
    return new Set();
  });

  // Keep external ref in sync on every render (mirrors original direct assignment)
  untrackedGameIdsRef.current = untrackedGameIds;

  // Local session anchors (epoch ms) so the live timer can tick every second
  // from the session start instead of waiting for the backend's 30s
  // heartbeat. Anchored on `game-started` (receipt time) and re-anchored on
  // each `game-progress` heartbeat (`now - elapsed`), which also corrects
  // any clock skew between the watcher and this renderer.
  const startedAtRef = useRef<Map<string, number>>(new Map());
  const runningIdsRef = useRef<string[]>(runningGameIds);
  runningIdsRef.current = runningGameIds;

  const isGameUntracked = useCallback(
    (gameId: string) => untrackedGameIds.has(gameId),
    [untrackedGameIds]
  );

  const toggleGameTracking = useCallback(
    (gameId: string, forceUntracked?: boolean) => {
      setUntrackedGameIds((prev) => {
        const next = new Set(prev);
        const shouldUntrack =
          forceUntracked !== undefined ? forceUntracked : !next.has(gameId);
        if (shouldUntrack) {
          next.add(gameId);
        } else {
          next.delete(gameId);
        }
        try {
          localStorage.setItem(LS_UNTRACKED_GAMES, JSON.stringify([...next]));
        } catch (e) {
          console.error("Failed to save untracked games to localStorage:", e);
        }
        return next;
      });
      scheduleWatcherIndexRebuild();
    },
    [scheduleWatcherIndexRebuild]
  );

  // Listen for game-exited events from the Rust backend
  useEffect(() => {
    const unlisten = listen<GameExitEvent>("game-exited", (event) => {
      const { gameId, elapsedSeconds, finishedAt } = event.payload;

      // Remove from running games list. Keep the previous array identity
      // when the id is absent (duplicate/stale exit events): a fresh-but-equal
      // array would re-notify every running/closing subscriber for nothing.
      setRunningGameIds((prev) =>
        prev.includes(gameId) ? prev.filter((id) => id !== gameId) : prev
      );

      // Clear any grace-period "closing" state and the live timer for this
      // game — it has fully exited now.
      startedAtRef.current.delete(gameId);
      setClosingGameIds((prev) =>
        prev.includes(gameId) ? prev.filter((id) => id !== gameId) : prev
      );
      setLiveElapsed((prev) => {
        if (!(gameId in prev)) return prev;
        const next = { ...prev };
        delete next[gameId];
        return next;
      });

      // If this game is marked as untracked, do not record playtime or update lastPlayed
      if (untrackedGameIdsRef.current.has(gameId)) {
        return;
      }

      // Session-end store playtime upload (Epic/GOG), toggle-gated and
      // fire-and-forget inside the helper.
      queueSessionPlaytimeUpload(
        gamesRef?.current.find((g) => g.id === gameId),
        elapsedSeconds,
        finishedAt,
      );

      // Update session playtime + lastPlayed (drives the "Continue
      // Playing" rail). Only stamp `lastPlayed` when the Rust payload
      // carries a real timestamp (`finishedAt > 0`) so an unset system
      // clock on the backend never poisons the field with the unix
      // epoch. Persistence is automatic — the `useEffect` watching
      // `games` will fire `save_games` with the new value.
      setGames((prev) =>
        prev.map((g) => {
          if (g.id !== gameId) return g;
          const updates: Partial<Game> = {
            playTime: addSessionTime(g.playTime, elapsedSeconds),
          };
          if (finishedAt && finishedAt > 0) {
            updates.lastPlayed = finishedAt;
          }
          return { ...g, ...updates };
        })
      );

      // Persist lastPlayed straight to the SQLite `games` row. The
      // debounced full-library `save_games` would eventually cover it,
      // but this targeted write is the documented hot path for the
      // session-end stamp.
      if (finishedAt && finishedAt > 0) {
        invoke("update_game_last_played", { gameId, lastPlayedMs: finishedAt }).catch(
          () => undefined
        );
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [setGames, untrackedGameIdsRef, gamesRef]);

  // Listen for game-started events (passive detection by the watcher)
  useEffect(() => {
    const unlisten = listen<GameStartedEvent>("game-started", (event) => {
      const { gameId, detectedExe } = event.payload;

      // Anchor the local elapsed clock at first detection (the watcher
      // start); the first heartbeat re-anchors it precisely.
      if (!startedAtRef.current.has(gameId)) {
        startedAtRef.current.set(gameId, Date.now());
      }

      // Add to running games list so the UI shows "now playing"
      setRunningGameIds((prev) => {
        if (prev.includes(gameId)) return prev;
        return [...prev, gameId];
      });

      // Stamp lastPlayed when the watcher first detects a running game
      // so passively-launched titles show up in "Continue Playing".
      // Also persist the detected exe path if one was found.
      setGames((prev) =>
        prev.map((g) =>
          g.id === gameId
            ? { ...g, lastPlayed: Date.now(), ...(detectedExe ? { detectedExe } : {}) }
            : g
        )
      );
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [setGames]);

  // Listen for the watcher's grace-period transitions so the UI can show a
  // "closing" state during launcher hand-offs instead of flipping straight
  // from running to stopped.
  useEffect(() => {
    const unlistenLost = listen<GameSessionLostEvent>("game-session-lost", (event) => {
      const { gameId } = event.payload;
      setClosingGameIds((prev) => (prev.includes(gameId) ? prev : [...prev, gameId]));
    });
    const unlistenRestored = listen<GameSessionLostEvent>(
      "game-session-restored",
      (event) => {
        const { gameId } = event.payload;
        setClosingGameIds((prev) =>
          prev.includes(gameId) ? prev.filter((id) => id !== gameId) : prev
        );
      }
    );
    return () => {
      unlistenLost.then((fn) => fn());
      unlistenRestored.then((fn) => fn());
    };
  }, []);

  // Listen for the watcher's periodic playtime heartbeat so the UI can show
  // a live session timer and Discord presence elapsed stays fresh.
  useEffect(() => {
    const unlisten = listen<GameProgressEvent>("game-progress", (event) => {
      const { gameId, elapsedSeconds } = event.payload;
      // Re-anchor the local 1s tick to the backend's authoritative elapsed.
      startedAtRef.current.set(gameId, Date.now() - elapsedSeconds * 1000);
      setLiveElapsed((prev) => {
        // A repeated heartbeat (or a slow poll that reports the same second)
        // must not hand consumers a new map: `GameProvider` fans the identity
        // change out to every live-timer subscriber.
        if (prev[gameId] === elapsedSeconds) return prev;
        return { ...prev, [gameId]: elapsedSeconds };
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Local 1s elapsed tick for anchored running games. The backend heartbeat
  // (unchanged, 30s) still drives Discord presence freshness and playtime
  // accounting; this only keeps the on-screen timer smooth. A tick that
  // changes no second returns the previous map identity, so subscribers
  // are not woken spuriously.
  useEffect(() => {
    if (runningGameIds.length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setLiveElapsed((prev) => {
        let next: Record<string, number> | null = null;
        for (const id of runningIdsRef.current) {
          const startedAt = startedAtRef.current.get(id);
          if (startedAt === undefined) continue;
          const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
          if (prev[id] !== elapsed) {
            next ??= { ...prev };
            next[id] = elapsed;
          }
        }
        return next ?? prev;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [runningGameIds]);

  return {
    runningGameIds,
    setRunningGameIds,
    closingGameIds,
    setClosingGameIds,
    liveElapsed,
    setLiveElapsed,
    untrackedGameIds,
    setUntrackedGameIds,
    isGameUntracked,
    toggleGameTracking,
  };
}
