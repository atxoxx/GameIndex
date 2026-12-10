import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useAchievementActions,
  useAchievementOverview,
} from "../../context/AchievementContext";
import { useOptionalGames } from "../../context/GameContext";
import type {
  AchievementSource,
  Game,
  SteamAchievement,
} from "../../types/game";

/**
 * useGameAchievementSummary — the one shared summary for a single game.
 *
 * Hero, the achievements tab and the activity pulse card used to each derive
 * counts their own way (multi-source summary first, legacy
 * `game.steamAchievements` fallback). This hook unifies them:
 *
 *   1. The backend multi-source summary (`AchievementSummary`) wins when
 *      present — including GOG/Epic sources, which are surfaced honestly
 *      instead of silently defaulting to Steam.
 *   2. Otherwise the legacy per-game `steamAchievements` array (passed in or
 *      read from the library) is counted, with `source: "steam"`.
 *   3. Otherwise counts are zero and `source` is `null`.
 *
 * Signature is deliberately just `(gameId, legacyAchievements?)` so every
 * surface can call `useGameAchievementSummary(game.id)`; callers that already
 * hold the game record may pass `game.steamAchievements` to avoid relying on
 * the library lookup fallback.
 */
export interface GameAchievementSummary {
  /** Completion percentage 0–100 (0 when there is no data). */
  percent: number;
  unlocked: number;
  total: number;
  /** Active source, or null when no source has data. Legacy data is Steam. */
  source: AchievementSource | null;
  /** Unix-ms timestamp of the last sync, or null when unknown. */
  lastSyncedAt: number | null;
  isLoading: boolean;
  error: string | null;
  /** Re-sync from the active source (or Steam when only legacy data exists). */
  resync: () => Promise<void>;
}

function countLegacy(legacy: SteamAchievement[] | undefined) {
  if (!legacy || legacy.length === 0) return { unlocked: 0, total: 0 };
  return {
    unlocked: legacy.filter((a) => a.achieved).length,
    total: legacy.length,
  };
}

export function useGameAchievementSummary(
  gameId: string,
  legacyAchievements?: SteamAchievement[],
): GameAchievementSummary {
  const { getAchievementSummary, overview, refreshOverview } = useAchievementOverview();
  const {
    syncGameAchievements,
    syncLocalAchievements,
    syncRetroAchievements,
    syncManualAchievements,
    syncGogAchievements,
    syncEpicAchievements,
  } = useAchievementActions();
  // Optional (null-safe) library read for the legacy fallback + resync target.
  const gamesCtx = useOptionalGames();

  const summary = getAchievementSummary(gameId);
  const game: Game | undefined = gamesCtx?.getGame(gameId);

  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const resyncingRef = useRef(false);

  // The overview is the summary source of truth; ask for it once when it has
  // not loaded yet (deduplicated by the provider's own refresh).
  useEffect(() => {
    setSettled(false);
    setError(null);
    if (overview) {
      setSettled(true);
      return;
    }
    let cancelled = false;
    void refreshOverview()
      .then(() => {
        if (!cancelled) setSettled(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setSettled(true);
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
    // Only the mount/game change drives the ask; `overview` flipping to
    // non-null settles loading through the render path below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  const legacy = useMemo(
    () => countLegacy(legacyAchievements ?? game?.steamAchievements),
    [legacyAchievements, game?.steamAchievements],
  );

  const resync = useCallback(async () => {
    if (resyncingRef.current) return;
    resyncingRef.current = true;
    setError(null);
    try {
      const source = summary?.source;
      if (source === "retro") {
        await syncRetroAchievements(gameId);
      } else if (source === "manual") {
        await syncManualAchievements(gameId);
      } else if (source === "gog") {
        const [result] = await syncGogAchievements([
          { gameId, storeId: game?.gogGameId ?? null },
        ]);
        if (!result?.data) {
          throw new Error(result?.error ?? "GOG sync failed");
        }
      } else if (source === "epic") {
        const [result] = await syncEpicAchievements([
          { gameId, namespace: game?.epicNamespace ?? null },
        ]);
        if (!result?.data) {
          throw new Error(result?.error ?? "Epic sync failed");
        }
      } else {
        const appId = summary?.steamAppId || game?.steamAppId;
        if (appId) {
          try {
            await syncGameAchievements(gameId, appId);
          } catch {
            await syncLocalAchievements(gameId, appId);
          }
        } else {
          await refreshOverview();
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      throw err instanceof Error ? err : new Error(message);
    } finally {
      resyncingRef.current = false;
    }
  }, [
    game?.epicNamespace,
    game?.gogGameId,
    game?.steamAppId,
    gameId,
    summary?.source,
    summary?.steamAppId,
    syncEpicAchievements,
    syncGameAchievements,
    syncGogAchievements,
    syncLocalAchievements,
    syncManualAchievements,
    syncRetroAchievements,
    refreshOverview,
  ]);

  const total = summary?.total ?? legacy.total;
  const unlocked = summary?.unlocked ?? legacy.unlocked;
  const source: AchievementSource | null =
    summary?.source ??
    (legacy.total > 0 ? "steam" : null);
  // GOG/Epic summaries keep their honest source above (never coerced to Steam).

  return {
    percent: total > 0 ? Math.round((unlocked / total) * 100) : 0,
    unlocked,
    total,
    source,
    lastSyncedAt: summary?.lastSynced ?? null,
    isLoading: !overview && !settled,
    error,
    resync,
  };
}

export default useGameAchievementSummary;
