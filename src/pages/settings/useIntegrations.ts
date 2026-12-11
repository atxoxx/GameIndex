import { useRef } from "react";
import { useGameActions } from "../../context/GameContext";
import { useToast } from "../../context/ToastContext";
import { useLanguage } from "../../context/LanguageContext";
import { useStoreSync } from "../../sync/stores/StoreSyncContext";
import { useHumbleIntegration } from "./useHumbleIntegration";
import { useRockstarIntegration } from "./useRockstarIntegration";
import { useUplayIntegration } from "./useUplayIntegration";
import { useBetaIntegration } from "./useBetaIntegration";

/**
 * useIntegrations — the single source of truth for every store
 * integration on the Settings page. Steam/Epic/GOG come from
 * `StoreSyncProvider` (so they stay mounted and can be scheduled in the
 * background); the launcher and beta hooks are local because the Settings
 * page is the only consumer. Adds:
 *  - `connectedIntegrations`: live count driving the sidebar badge.
 *  - `connectionStatus`: anchor-id → connected map for the sidebar dots.
 *  - `removeIntegrationGames`: one-click wipe of every game imported
 *    from a given platform (confirmation is the tab's responsibility).
 *
 * `active` defaults to true for direct consumers. Settings passes false on
 * tabs that do not display integration state so their probes stay idle.
 */
export function useIntegrations(active = true) {
  const { showToast } = useToast();
  const { getGames, removeGames } = useGameActions();
  const { t } = useLanguage();

  const { steam, epic, gog } = useStoreSync();
  const humble = useHumbleIntegration(active);
  const rockstar = useRockstarIntegration(active);
  const uplay = useUplayIntegration(active);
  // Beta stores share one hook, parameterized by key + platform label.
  const battlenet = useBetaIntegration("battlenet", "Battle.net", active);
  const ea = useBetaIntegration("ea", "EA", active);
  const xbox = useBetaIntegration("xbox", "Xbox", active);
  const itch = useBetaIntegration("itch", "itch.io", active);

  // Live count of connected integrations — drives the badge on the
  // Integrations pill in the sidebar. Counts first-party stores plus the
  // beta ones so a beta-only user still sees a non-zero count.
  const connectedIntegrations =
    (steam.steamAuth.isAuthenticated ? 1 : 0) +
    (epic.epicAuth.isAuthenticated ? 1 : 0) +
    (gog.gogAuth.isAuthenticated ? 1 : 0) +
    (humble.humbleAuth.isAuthenticated ? 1 : 0) +
    (battlenet.auth.isAuthenticated ? 1 : 0) +
    (ea.auth.isAuthenticated ? 1 : 0) +
    (xbox.auth.isAuthenticated ? 1 : 0) +
    (itch.auth.isAuthenticated ? 1 : 0);

  const connectionStatus: Record<string, boolean> = {
    "integration-steam": steam.steamAuth.isAuthenticated,
    "integration-epic": epic.epicAuth.isAuthenticated,
    "integration-gog": gog.gogAuth.isAuthenticated,
    "integration-humble": humble.humbleAuth.isAuthenticated,
    "integration-battlenet": battlenet.auth.isAuthenticated,
    "integration-ea": ea.auth.isAuthenticated,
    "integration-xbox": xbox.auth.isAuthenticated,
    "integration-itch": itch.auth.isAuthenticated,
  };

  // Per-platform game counts, cached against the games array identity.
  // `getGames()` returns GameContext's stable ref array, so the cache only
  // rebuilds when the library actually changes — instead of re-filtering
  // the whole library for every tile on every render.
  const platformCountCacheRef = useRef<{
    games: ReturnType<typeof getGames>;
    counts: Map<string, number>;
  } | null>(null);

  /** Number of library games imported from a given store platform. */
  function platformGameCount(platform: string) {
    const games = getGames();
    const cache = platformCountCacheRef.current;
    if (!cache || cache.games !== games) {
      const counts = new Map<string, number>();
      for (const game of games) {
        counts.set(game.platform, (counts.get(game.platform) ?? 0) + 1);
      }
      platformCountCacheRef.current = { games, counts };
      return counts.get(platform) ?? 0;
    }
    return cache.counts.get(platform) ?? 0;
  }

  /** Wipe every game imported from a given integration in one click. */
  function removeIntegrationGames(platform: string) {
    const count = platformGameCount(platform);
    if (count === 0) {
      showToast(t("settings.integrations.noGamesToRemove", { platform }), "info");
      return;
    }
    removeGames((g) => g.platform === platform);
    showToast(t("settings.integrations.removedGames", { count, platform }), "success");
  }

  return {
    steam,
    epic,
    gog,
    humble,
    rockstar,
    uplay,
    battlenet,
    ea,
    xbox,
    itch,
    connectedIntegrations,
    connectionStatus,
    platformGameCount,
    removeIntegrationGames,
  };
}
