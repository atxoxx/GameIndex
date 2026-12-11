import { useRef } from "react";
import { useGameActions } from "../../context/GameContext";
import { useToast } from "../../context/ToastContext";
import { useLanguage } from "../../context/LanguageContext";
import { useStoreSync } from "../../sync/stores/StoreSyncContext";
import { useHumbleIntegration } from "./useHumbleIntegration";
import { useRockstarIntegration } from "./useRockstarIntegration";
import { useUplayIntegration } from "./useUplayIntegration";
import { useBetaIntegration } from "./useBetaIntegration";
import type { Game } from "../../types/game";

/** Canonical store keys used by storeLinks / exclusion entries. */
export type IntegrationStoreKey =
  | "steam"
  | "epic"
  | "gog"
  | "humble"
  | "rockstar"
  | "uplay"
  | "battlenet"
  | "ea"
  | "xbox"
  | "itch";

export interface ImportExclusion {
  store: string;
  storeId: string;
}

export const IMPORT_EXCLUSIONS_KEY = "gamelib-import-exclusions";

export function readImportExclusions(): ImportExclusion[] {
  try {
    const raw = localStorage.getItem(IMPORT_EXCLUSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is ImportExclusion =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as ImportExclusion).store === "string" &&
        typeof (entry as ImportExclusion).storeId === "string" &&
        (entry as ImportExclusion).storeId.length > 0,
    );
  } catch {
    return [];
  }
}

export function writeImportExclusions(exclusions: ImportExclusion[]): ImportExclusion[] {
  const seen = new Set<string>();
  const deduped = exclusions.filter((entry) => {
    const key = `${entry.store}\u0000${entry.storeId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  try {
    localStorage.setItem(IMPORT_EXCLUSIONS_KEY, JSON.stringify(deduped));
  } catch {
    /* storage unavailable — exclusions are best-effort */
  }
  return deduped;
}

export function addImportExclusions(additions: ImportExclusion[]): ImportExclusion[] {
  return writeImportExclusions([...readImportExclusions(), ...additions]);
}

/** Library platform label → canonical store key. */
const PLATFORM_TO_STORE: Record<string, IntegrationStoreKey> = {
  Steam: "steam",
  Epic: "epic",
  GOG: "gog",
  Humble: "humble",
  Rockstar: "rockstar",
  Ubisoft: "uplay",
  Uplay: "uplay",
  "Battle.net": "battlenet",
  BattleNet: "battlenet",
  EA: "ea",
  Xbox: "xbox",
  "itch.io": "itch",
  Itch: "itch",
};

/** Canonical store key → library platform label. */
const STORE_TO_PLATFORM: Record<IntegrationStoreKey, string> = {
  steam: "Steam",
  epic: "Epic",
  gog: "GOG",
  humble: "Humble",
  rockstar: "Rockstar",
  uplay: "Ubisoft",
  battlenet: "Battle.net",
  ea: "EA",
  xbox: "Xbox",
  itch: "itch.io",
};

export const INTEGRATION_PLATFORMS = Object.values(STORE_TO_PLATFORM);

export function storeKeyForPlatform(platform: string): IntegrationStoreKey | undefined {
  return PLATFORM_TO_STORE[platform];
}

export function platformForStoreKey(storeKey: string): string {
  const known = STORE_TO_PLATFORM[storeKey as IntegrationStoreKey];
  return known ?? storeKey;
}

/** Normalise a free-form store name ("Ubisoft", "Epic Games", "itch.io")
 *  to a canonical store key, tolerating the spelling variants different
 *  slices of the codebase use for `storeLinks[].store`. */
export function normalizeStoreKey(raw: string): IntegrationStoreKey | undefined {
  const compact = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
  switch (compact) {
    case "steam": return "steam";
    case "epic":
    case "epicgames":
    case "epicgamesstore": return "epic";
    case "gog":
    case "goggalaxy": return "gog";
    case "humble":
    case "humblebundle": return "humble";
    case "rockstar":
    case "rockstargames":
    case "rockstargameslauncher": return "rockstar";
    case "uplay":
    case "ubisoft":
    case "ubisoftconnect": return "uplay";
    case "battlenet":
    case "battle.net": return "battlenet";
    case "ea":
    case "electronicarts": return "ea";
    case "xbox":
    case "xboxgamepass": return "xbox";
    case "itch":
    case "itchio": return "itch";
    default: return undefined;
  }
}

interface StoreLinkLike {
  store: string;
  storeId: string;
}

function storeLinksOf(game: Game): StoreLinkLike[] {
  const links = (game as { storeLinks?: unknown }).storeLinks;
  if (!Array.isArray(links)) return [];
  return links.filter(
    (link): link is StoreLinkLike =>
      Boolean(link) &&
      typeof link === "object" &&
      typeof (link as StoreLinkLike).store === "string" &&
      typeof (link as StoreLinkLike).storeId === "string" &&
      (link as StoreLinkLike).storeId.length > 0,
  );
}

/** Every store identity attached to a row: the modern `storeLinks` list
 *  plus the legacy per-store id fields, which predate it. */
export function gameStoreLinks(game: Game): Array<{ store: IntegrationStoreKey; storeId: string }> {
  const byStore = new Map<IntegrationStoreKey, string>();
  for (const link of storeLinksOf(game)) {
    const key = normalizeStoreKey(link.store);
    if (key && !byStore.has(key)) byStore.set(key, link.storeId);
  }
  const legacy = (game as unknown as Record<string, unknown>);
  const setLegacy = (key: IntegrationStoreKey, value: unknown) => {
    if (!byStore.has(key) && value !== undefined && value !== null && value !== "") {
      byStore.set(key, String(value));
    }
  };
  setLegacy("steam", game.steamAppId);
  if (game.epicNamespace && game.epicCatalogItemId) {
    // Matches storeIdentity's composite Epic id format.
    setLegacy("epic", `${game.epicNamespace}/${game.epicCatalogItemId}`);
  } else {
    setLegacy("epic", game.epicNamespace ?? game.epicCatalogItemId);
  }
  setLegacy("gog", game.gogGameId);
  setLegacy("humble", game.humbleGameId);
  setLegacy("rockstar", game.rockstarTitleId);
  setLegacy("uplay", game.uplayGameId);
  // Beta stores have no typed Game fields yet; read defensively.
  setLegacy("itch", legacy.itchGameId);
  setLegacy("xbox", legacy.xboxTitleId);
  setLegacy("battlenet", legacy.battlenetProductCode);
  return [...byStore.entries()].map(([store, storeId]) => ({ store, storeId }));
}

/** Whether a row belongs to (or is linked to) the given platform's store. */
export function gameHasStore(game: Game, platform: string): boolean {
  if (game.platform === platform) return true;
  const key = storeKeyForPlatform(platform) ?? normalizeStoreKey(platform);
  if (!key) return false;
  return gameStoreLinks(game).some((link) => link.store === key);
}

/** The store-local id for a platform on a row, if it has one. */
export function storeIdForGame(game: Game, platform: string): string | undefined {
  const key = storeKeyForPlatform(platform) ?? normalizeStoreKey(platform);
  if (!key) return undefined;
  return gameStoreLinks(game).find((link) => link.store === key)?.storeId;
}

/** Patch clearing one store's id fields from a row (best-effort unlink). */
function clearStorePatch(storeKey: IntegrationStoreKey): Partial<Game> {
  switch (storeKey) {
    case "steam": return { steamAppId: undefined, steamPlaytime: undefined };
    case "epic": return { epicNamespace: undefined, epicCatalogItemId: undefined, epicPlaytime: undefined };
    case "gog": return { gogGameId: undefined, gogPlaytime: undefined };
    case "humble": return { humbleGameId: undefined, humbleIsTrove: undefined, humbleIsExtra: undefined };
    case "rockstar": return { rockstarTitleId: undefined };
    case "uplay": return { uplayGameId: undefined, uplayIsConnect: undefined };
    default: {
      // No typed fields exist for the beta stores; games imported by older
      // stubs can only be removed wholesale, never unlinked.
      const patch: Record<string, unknown> = {};
      if (storeKey === "itch") patch.itchGameId = undefined;
      if (storeKey === "xbox") patch.xboxTitleId = undefined;
      if (storeKey === "battlenet") patch.battlenetProductCode = undefined;
      return patch as Partial<Game>;
    }
  }
}

/**
 * useIntegrations — the single source of truth for every store
 * integration on the Settings page. Steam/Epic/GOG come from
 * `StoreSyncProvider` (so they stay mounted and can be scheduled in the
 * background); the launcher and beta hooks are local because the Settings
 * page is the only consumer. Adds:
 *  - `connectedIntegrations`: live count driving the sidebar badge.
 *  - `connectionStatus`: anchor-id → connected map for the sidebar dots.
 *  - `removeIntegrationGames`: link-aware wipe of every game imported
 *    from a given platform (confirmation is the tab's responsibility).
 *    Games linked to other stores are only unlinked from this store;
 *    games with no remaining store link are deleted. Optionally records
 *    the removed store ids in the import-exclusion list.
 *
 * `active` defaults to true for direct consumers. Settings passes false on
 * tabs that do not display integration state so their probes stay idle.
 */
export function useIntegrations(active = true) {
  const { showToast } = useToast();
  const { getGames, removeGames, patchGames } = useGameActions();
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
  // the whole library for every tile on every render. Counts are
  // link-aware: a row counts for a store when its primary platform matches
  // OR it carries a link to that store.
  const platformCountCacheRef = useRef<{
    games: ReturnType<typeof getGames>;
    counts: Map<string, number>;
  } | null>(null);

  /** Number of library games belonging to a given store platform. */
  function platformGameCount(platform: string) {
    const games = getGames();
    const cache = platformCountCacheRef.current;
    if (!cache || cache.games !== games) {
      const counts = new Map<string, number>();
      for (const game of games) {
        const linkedStores = new Set(gameStoreLinks(game).map((link) => link.store));
        for (const known of INTEGRATION_PLATFORMS) {
          const key = storeKeyForPlatform(known);
          if (game.platform === known || (key !== undefined && linkedStores.has(key))) {
            counts.set(known, (counts.get(known) ?? 0) + 1);
          }
        }
        // Unknown platforms (manual imports etc.) still count for themselves.
        if (!storeKeyForPlatform(game.platform)) {
          counts.set(game.platform, (counts.get(game.platform) ?? 0) + 1);
        }
      }
      platformCountCacheRef.current = { games, counts };
      return counts.get(platform) ?? 0;
    }
    return cache.counts.get(platform) ?? 0;
  }

  /**
   * Remove every game belonging to a store, link-aware: rows still linked
   * to another store are unlinked from this one and kept; rows with no
   * remaining store link are deleted. With `exclude`, each removed store
   * id is recorded in the import-exclusion list so a later sync does not
   * re-import it.
   */
  function removeIntegrationGames(
    platform: string,
    options: { exclude?: boolean } = {},
  ) {
    const games = getGames();
    const targets = games.filter((game) => gameHasStore(game, platform));
    if (targets.length === 0) {
      showToast(t("settings.integrations.noGamesToRemove", { platform }), "info");
      return;
    }

    const storeKey = storeKeyForPlatform(platform) ?? normalizeStoreKey(platform);

    if (options.exclude && storeKey) {
      const additions: ImportExclusion[] = [];
      for (const game of targets) {
        const storeId = storeIdForGame(game, platform) ?? game.id;
        if (storeId) additions.push({ store: storeKey, storeId });
      }
      if (additions.length > 0) addImportExclusions(additions);
    }

    const deleteIds = new Set<string>();
    const patches: Array<{ id: string; patch: Partial<Game> }> = [];
    for (const game of targets) {
      const remaining = gameStoreLinks(game).filter((link) => link.store !== storeKey);
      const remainingLinks = (() => {
        const links = storeLinksOf(game).filter(
          (link) => normalizeStoreKey(link.store) !== storeKey,
        );
        return links;
      })();
      if (remaining.length === 0 && remainingLinks.length === 0) {
        deleteIds.add(game.id);
        continue;
      }
      const patch: Record<string, unknown> = {
        ...(storeKey ? clearStorePatch(storeKey) : {}),
        // `storeLinks` lands on the Game type with the store-identity slice;
        // write it structurally so this compiles either way.
        storeLinks: remainingLinks,
      };
      if (game.platform === platform && remaining.length > 0) {
        patch.platform = platformForStoreKey(remaining[0].store);
      }
      patches.push({ id: game.id, patch: patch as Partial<Game> });
    }

    if (patches.length > 0) patchGames(patches);
    if (deleteIds.size > 0) removeGames((game) => deleteIds.has(game.id));
    showToast(
      t("settings.integrations.removedGames", { count: targets.length, platform }),
      "success",
    );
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
