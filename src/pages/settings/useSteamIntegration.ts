import { useContext, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useToast } from "../../context/ToastContext";
import { useGameActions } from "../../context/GameContext";
import { useAchievements } from "../../context/AchievementContext";
import { useLanguage } from "../../context/LanguageContext";
import { WishlistContext } from "../../context/WishlistContext";
import {
  clearStoreSyncStatus,
  loadStoreSyncStatus,
  saveStoreSyncStatus,
} from "../../sync/stores/syncStatus";
import { useStoreSyncProgress } from "../../sync/stores/useStoreSyncProgress";
import {
  formatPlayTime,
  formatSyncedPlayTime,
  resolveSteamAppId,
  type Game,
  type StoreGameSummary,
  type StoreLink,
} from "../../types/game";
import type {
  SteamAuthState,
  SteamFamilyGroup,
  SteamFriendPresence,
  SteamSession,
  SteamSettings,
  SteamSyncResult,
  SteamWishlistEntry,
  SyncedGameEntry,
} from "../../types/steam";
import { STEAM_SETTINGS_KEY } from "../../types/steam";
import type { StoredStoreSyncStatus } from "../../types/storeSync";
import {
  applyLinkedStorePatch,
  isImportExcluded,
  mergeStoreFields,
  pickSameTitleCandidate,
  upsertStoreLink,
} from "../../utils/storeIdentity";
import { clearRemovedSteamGame, getRemovedSteamGame } from "../../utils/removedSteamGames";

const STEAM_SYNC_INFO_KEY = "gamelib-steam-sync-info";

/**
 * Resolve whatever the user pasted into the SteamID field — a 17-digit
 * SteamID64, a bare vanity name, or a steamcommunity.com profile URL — to a
 * canonical SteamID64. Numeric/profile inputs resolve locally; vanity names
 * go through the `steam_resolve_vanity` command (`{ input, apiKey }`, the
 * same object-arg shape as `steam_connect`). Throws with a user-facing
 * message when the input cannot be resolved.
 */
async function resolveSteamIdInput(raw: string, apiKey: string): Promise<string> {
  const input = raw.trim();
  if (/^\d{17}$/.test(input)) return input;
  const profileMatch = input.match(/profiles\/(\d{17})(?!\d)/);
  if (profileMatch) return profileMatch[1];

  const vanityLike =
    /(?:^|\/)id\/[A-Za-z0-9_-]+/.test(input) || /^[A-Za-z0-9_-]{2,64}$/.test(input);
  if (!vanityLike) {
    throw new Error(
      "Enter a 17-digit SteamID64, a vanity name, or a steamcommunity.com profile URL.",
    );
  }

  const resolved = await invoke<{ steamId?: string; resolved?: boolean; message?: string }>(
    "steam_resolve_vanity",
    { input, apiKey },
  );
  if (!resolved?.resolved || !resolved.steamId) {
    throw new Error(resolved?.message || "Could not resolve that Steam profile.");
  }
  return resolved.steamId;
}

/** The store-link row every Steam-synced game carries. */
function steamStoreLink(entry: SyncedGameEntry): StoreLink {
  return {
    store: "steam",
    storeId: String(entry.appid),
    playtimeMinutes: entry.playtimeForever,
  };
}

/**
 * useSteamIntegration — owns every piece of Steam state on the Settings
 * page: the keychain session probe, the API-key + SteamID64 paste-in
 * inputs, the connect / sync / disconnect handlers, the sync-to-library
 * import pipeline, and the one-shot auto-reconnect on mount.
 *
 * `active` defaults to true for direct Settings mounts. StoreSyncProvider
 * passes false until shell reveal (or first consumer demand) so boot does not
 * pay for keychain probes or secondary reads.
 */
/**
 * Decide whether a library Steam entry should be REMOVED after a sync.
 * A game is genuinely uninstalled when the library marks it installed,
 * Steam no longer reports it installed, AND its appmanifest is gone
 * from disk. The manifest-presence guard is what keeps a game that is
 * merely mid-update (manifest present, `StateFlags` temporarily not
 * "fully installed") in the library — only a real uninstall deletes
 * the manifest.
 */
export function shouldRemoveSteamLibraryEntry(
  gameInstalled: boolean,
  isInstalledOnDisk: boolean,
  manifestPresent: boolean,
): boolean {
  return gameInstalled && !isInstalledOnDisk && !manifestPresent;
}

/**
 * Whether a synced Steam entry should be skipped because it is only available
 * through Family Sharing and the user turned family-share syncing off. Entries
 * the user actually owns (`familySharedBy` unset) are never skipped.
 */
export function shouldSkipFamilySharedEntry(
  syncFamilySharing: boolean,
  familySharedBy: string | undefined,
): boolean {
  return !syncFamilySharing && Boolean(familySharedBy);
}

/**
 * Compact summary persisted after a Steam sync so the Settings tile can show
 * the result after a navigation or reload. Achievement failures are collected
 * as warnings by the caller and must not turn a successful library sync into a
 * failure.
 */
export function summarizeSteamSyncResult(
  result: SteamSyncResult,
  context: {
    warnings: string[];
    newGames: number;
    now: number;
    achievements?: number;
    /** Synced entries skipped by the import exclusion list. */
    skipped?: number;
  },
): StoredStoreSyncStatus {
  const cancelled = result.cancelled === true;
  return {
    lastSync: context.now,
    success: result.success && !cancelled,
    cancelled: cancelled || undefined,
    games: result.gamesSynced,
    newGames: context.newGames,
    playtime: result.playtimeUpdated,
    achievements: context.achievements ?? result.achievementsSynced,
    skipped: context.skipped,
    warnings: [...new Set(context.warnings)],
    error: result.success || cancelled ? undefined : result.error,
  };
}

/**
 * Every field a Steam sync writes onto a library row, shared by the
 * AppID-matched refresh and the title-based link pass so both paths store the
 * same Steam identity, install state and playtime. Store playtime stays
 * behind the user's `syncPlaytime` toggle.
 */
function steamLibraryPatch(
  game: Game,
  entry: SyncedGameEntry,
  isInstalled: boolean,
  syncPlaytime: boolean,
): Partial<Game> {
  const patch: Partial<Game> = {};
  if (!game.steamAppId) patch.steamAppId = entry.appid;
  if (game.platform !== "Steam") patch.platform = "Steam";
  if (game.installed !== isInstalled) patch.installed = isInstalled;
  if (entry.exePath && entry.exePath !== game.path) patch.path = entry.exePath;
  if (entry.sizeBytes !== undefined) {
    patch.sizeBytes = entry.sizeBytes;
    patch.sizeRootPath = entry.sizeRootPath;
    patch.sizeDetectedAt = new Date().toISOString();
  }
  const syncedLastPlayed = entry.rtimeLastPlayed ? entry.rtimeLastPlayed * 1000 : undefined;
  if (syncedLastPlayed && (!game.lastPlayed || syncedLastPlayed > game.lastPlayed)) {
    patch.lastPlayed = syncedLastPlayed;
  }
  if (entry.familySharedBy !== undefined && entry.familySharedBy !== game.familySharedBy) {
    patch.familySharedBy = entry.familySharedBy;
  }
  // Store identity is additive: upsert the Steam link (never drop links to
  // other stores) and carry the community-stats flag so achievement syncs
  // can skip games Steam will never answer for.
  const linkPatch = patch as Partial<Game> & {
    storeLinks?: StoreLink[];
    hasCommunityVisibleStats?: boolean;
  };
  const currentLinks = (game as Game & { storeLinks?: StoreLink[] }).storeLinks;
  linkPatch.storeLinks = upsertStoreLink(currentLinks, steamStoreLink(entry));
  if (entry.hasCommunityVisibleStats !== undefined) {
    linkPatch.hasCommunityVisibleStats = entry.hasCommunityVisibleStats;
  }
  if (syncPlaytime) {
    const syncedPlayTime = formatSyncedPlayTime(entry.playtimeForever);
    if (syncedPlayTime && game.playTime !== syncedPlayTime) patch.playTime = syncedPlayTime;
    if (entry.playtimeForever > 0 && game.steamPlaytime !== entry.playtimeForever) {
      patch.steamPlaytime = entry.playtimeForever;
    }
  }
  return patch;
}

export function useSteamIntegration(active = true) {
  const { showToast } = useToast();
  const { getGames, addGames, patchGames, removeGames, enqueueEnrichBatch } = useGameActions();
  const { syncAllAchievements, syncProgress: achievementSyncProgress } = useAchievements();
  const { t } = useLanguage();

  // Tracks whether the initial Steam-session probe has resolved.
  // Starts false so the API-key + SteamID inputs don't flash in with
  // hydrated localStorage values on remount BEFORE the keychain probe
  // confirms they're actually still connected via Connect Steam.
  const [steamAuthReady, setSteamAuthReady] = useState(false);
  const [steamAuth, setSteamAuth] = useState<SteamAuthState>({ isAuthenticated: false });
  const [familyGroup, setFamilyGroup] = useState<SteamFamilyGroup | null>(null);
  const [isLoadingFamily, setIsLoadingFamily] = useState(false);
  const [isSteamLoggingIn, setIsSteamLoggingIn] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<SteamSyncResult | null>(null);
  /** Last sync succeeded (summaries unreachable=false) with zero owned games. */
  const [profilePrivate, setProfilePrivate] = useState(false);
  /** Friends currently in a game; refreshed on connect/mount, never polled. */
  const [friendsPlaying, setFriendsPlaying] = useState<SteamFriendPresence[]>([]);
  /** Existing rows title-linked (merged) by the most recent sync. */
  const [linkedCount, setLinkedCount] = useState(0);
  /** Synced entries skipped by the import exclusion list in the last sync. */
  const [skippedCount, setSkippedCount] = useState(0);
  // Nullable on purpose: the hook must also work outside a WishlistProvider
  // (tests, isolated mounts) — wishlist import then simply no-ops.
  const wishlistCtx = useContext(WishlistContext);
  // Last sync summary, hydrated from localStorage so it survives leaving
  // Settings (or restarting the app). Kept in sync with `syncResult` by
  // `handleSyncNow`.
  const [lastStatus, setLastStatus] = useState<StoredStoreSyncStatus | null>(
    () => (active ? loadStoreSyncStatus("steam") : null),
  );
  const statusLoadedRef = useRef(active);
  useEffect(() => {
    if (!active || statusLoadedRef.current) return;
    statusLoadedRef.current = true;
    setLastStatus(loadStoreSyncStatus("steam"));
  }, [active]);
  const backendProgress = useStoreSyncProgress("steam", isSyncing);
  // The achievement bulk sync runs after the library sync command returns, so
  // the backend progress stream has already stopped. Use the achievement
  // context's own counter while that phase is active.
  const [achievementPhaseActive, setAchievementPhaseActive] = useState(false);
  const syncProgress = achievementPhaseActive && achievementSyncProgress
    ? {
        store: "steam" as const,
        phase: "achievements" as const,
        completed: achievementSyncProgress.current,
        total: achievementSyncProgress.total,
      }
    : backendProgress;
  // Synchronous re-entrancy guard: state lags by a render, so two triggers
  // (manual click + interval tick) could otherwise start two backend syncs.
  const syncInFlight = useRef(false);
  const [steamSettings, setSteamSettings] = useState<SteamSettings>({
    autoSyncOnLaunch: true,
    syncPlaytime: true,
    syncAchievements: false,
    syncFamilySharing: true,
  });

  const refreshFamilyGroup = async () => {
    setIsLoadingFamily(true);
    try {
      const group: SteamFamilyGroup | null = await invoke("steam_get_family_group");
      setFamilyGroup(group);
    } catch (err) {
      console.warn("Failed to fetch steam family group:", err);
      setFamilyGroup(null);
    } finally {
      setIsLoadingFamily(false);
    }
  };

  /**
   * One-shot friends-presence refresh (mount/connect only — no polling).
   * The backend returns every friend; only friends currently in a game are
   * exposed. Failures degrade to an empty list.
   */
  async function refreshFriendsPresence(
    sessionArg?: SteamSession,
    apiKeyOverride?: string,
  ): Promise<void> {
    const s = sessionArg ?? steamAuth.session;
    if (!s) {
      setFriendsPlaying([]);
      return;
    }
    try {
      const all = await invoke<SteamFriendPresence[]>("steam_get_friends_presence", {
        apiKey: apiKeyOverride ?? "",
        steamId: s.steamId,
      });
      setFriendsPlaying((all ?? []).filter((friend) => Boolean(friend.gameId)));
    } catch (err) {
      console.warn("Failed to fetch Steam friends presence:", err);
      setFriendsPlaying([]);
    }
  }
  // The user gets their API key from
  // https://steamcommunity.com/dev/apikey and their SteamID64 from
  // https://steamid.pro/ (both linked from the inputs in the tab).
  // Both fields are persisted to localStorage on every keystroke and
  // re-hydrated on mount, so navigating away — or a reboot — doesn't
  // wipe them. The keychain still owns the verified SteamSession blob.
  const [steamApiKey, setSteamApiKey] = useState("");
  const [steamId, setSteamId] = useState("");
  const [hasApiKey, setHasApiKey] = useState(false);

  // Hydrate the SteamID64 input from localStorage. The API key is no
  // longer persisted there: the backend keychain owns it (see the
  // session probe's one-time legacy migration below).
  useEffect(() => {
    if (!active) return;
    try {
      setSteamId(localStorage.getItem("gamelib-steam-steamid") || "");
    } catch (e) {
      console.error("Failed to load Steam credentials from localStorage:", e);
    }
  }, [active]);

  // Load persisted Steam sync-behaviour toggles. Merge over the defaults so
  // settings added after a blob was written (e.g. `syncFamilySharing`) keep
  // their default instead of reading back as `undefined`.
  useEffect(() => {
    if (!active) return;
    try {
      const saved = localStorage.getItem(STEAM_SETTINGS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<SteamSettings>;
        setSteamSettings((prev) => ({ ...prev, ...parsed }));
      }
    } catch { /* keep defaults */ }
  }, [active]);

  // Probe the keychain for an existing verified session.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    (async () => {
      try {
        const session: (SteamSession & { hasApiKey?: boolean }) | null =
          await invoke("steam_get_session");
        if (cancelled) return;
        setHasApiKey(Boolean(session?.hasApiKey));
        try {
          const legacyKey = localStorage.getItem("gamelib-steam-apikey");
          if (legacyKey) {
            const legacySteamId =
              localStorage.getItem("gamelib-steam-steamid");
            if (!session?.hasApiKey && legacySteamId) {
              const resolvedLegacyId = await resolveSteamIdInput(
                legacySteamId,
                legacyKey,
              ).catch(() => legacySteamId);
              await invoke("steam_connect", {
                apiKey: legacyKey,
                steamId: resolvedLegacyId,
              }).catch(() => undefined);
            }
            localStorage.removeItem("gamelib-steam-apikey");
          }
        } catch {
          /* ignore legacy migration failures */
        }
        if (session) {
          setSteamAuth({ isAuthenticated: true, session });
          void refreshFamilyGroup();
          void refreshFriendsPresence(session);
          const saved = localStorage.getItem("gamelib-steam-sync-info");
          if (saved) {
            try {
              const info = JSON.parse(saved);
              setSteamAuth((prev) => ({ ...prev, lastSync: info.lastSync }));
            } catch { /* ignore */ }
          }
        }
      } catch { /* no session yet */ }
      finally {
        // Reveal the form only after the probe resolves (success OR error).
        if (!cancelled) setSteamAuthReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [active]);

  // Auto-reconnect on mount if we have local credentials but the
  // keychain probe didn't find a verified session. Runs exactly once:
  // `steamAuthReady` only flips false→true after the initial probe.
  useEffect(() => {
    if (!active || !steamAuthReady) return;

    if (steamAuth.isAuthenticated) return;
    if ((!steamApiKey.trim() && !hasApiKey) || !steamId.trim()) return;

    void handleSteamLogin({ autoSync: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, steamAuthReady]);

  async function handleSteamLogin(options: { autoSync?: boolean } = {}) {
    const { autoSync = true } = options;
    if (!steamId.trim() || (!steamApiKey.trim() && !hasApiKey)) {
      showToast(t("settings.apiKeyRequired"), "error");
      return;
    }
    setIsSteamLoggingIn(true);
    try {
      const typedKey = steamApiKey.trim();
      // Accept a SteamID64, a vanity name, or a profile URL in the ID field.
      const resolvedId = await resolveSteamIdInput(steamId, typedKey).catch((err) => {
        throw new Error(
          err instanceof Error && err.message ? err.message : t("settings.integration.steamInvalidId"),
        );
      });
      if (resolvedId !== steamId.trim()) {
        setSteamId(resolvedId);
        try {
          localStorage.setItem("gamelib-steam-steamid", resolvedId);
        } catch {
          /* ignore */
        }
      }
      const session: SteamSession = await invoke("steam_connect", {
        ...(typedKey ? { apiKey: typedKey } : {}),
        steamId: resolvedId,
      });
      setHasApiKey(true);
      try {
        localStorage.removeItem("gamelib-steam-apikey");
      } catch {
        /* ignore */
      }

      setSteamAuth({ isAuthenticated: true, session });
      void refreshFamilyGroup();
      void refreshFriendsPresence(session, typedKey);

      localStorage.setItem("gamelib-steam-sync-info", JSON.stringify({
        displayName: session.displayName,
      }));
      showToast(t("settings.steamConnected", { display: session.displayName ? ` as ${session.displayName}` : "" }), "success");

      if (autoSync) {
        void handleSyncNow(session);
      }
    } catch (err) {
      showToast(t("settings.steamConnectFailed", { error: err }), "error");
    } finally {
      setIsSteamLoggingIn(false);
    }
  }

  async function handleSyncNow(
    session?: SteamSession,
    options: { silent?: boolean } = {},
  ) {
    const { silent = false } = options;
    const s = session ?? steamAuth.session;
    if (!s || syncInFlight.current) return;
    syncInFlight.current = true;
    setIsSyncing(true);
    setSyncResult(null);
    setProfilePrivate(false);
    setLinkedCount(0);
    setSkippedCount(0);
    const warnings: string[] = [];
    let achievementsSynced = 0;
    try {
      const result: SteamSyncResult = await invoke("steam_sync_games", {
        session: s,
        includePlaytime: steamSettings.syncPlaytime,
        includeAchievements: steamSettings.syncAchievements,
        includeFamilySharing: steamSettings.syncFamilySharing,
      });
      setSyncResult(result);
      warnings.push(...(result.warnings ?? []));
      // A successful sync (the session was validated against GetPlayerSummaries
      // at connect, and GetOwnedGames just answered) with zero owned games
      // means the profile's game details are private — say so plainly instead
      // of reporting an empty-but-successful sync.
      const isProfilePrivate =
        result.success &&
        !result.cancelled &&
        (result.profilePrivate ?? (result.syncedGames?.length ?? 0) === 0);
      if (isProfilePrivate) {
        setProfilePrivate(true);
        const hint = t("settings.integration.steamPrivateHint");
        if (!warnings.includes(hint)) warnings.push(hint);
      }
      const now = Math.floor(Date.now() / 1000);
      if (result.success) {
        // Push the freshly-synced ownership list into the backend
        // `StoreChecker` so DownloadModal's "you own this" pills have
        // real data (the name-based fallback alone can't confirm
        // Steam ownership). Family-shared titles are excluded — the user
        // does not own them, they are only borrowing them.
        const ownedAppIds = (result.syncedGames ?? [])
          .filter((g) => !g.familySharedBy)
          .map((g) => g.appid);
        invoke("set_steam_owned", { appids: ownedAppIds }).catch(() => undefined);
        const g = result.gamesSynced ?? 0;
        const p = result.playtimeUpdated ?? 0;

        // Read the library at action time, not through a render subscription.
        // This includes edits made while the backend sync was in flight.
        const games = getGames();
        // Persist synced games to the library, skipping duplicates by Steam AppID
        const existingAppIds = new Set(
          games.map((gm) => resolveSteamAppId(gm)).filter((id): id is number => id != null),
        );
        const installedSet = new Set(result.installedAppids ?? []);
        // Manifest presence = the game is still registered with Steam
        // (installed or mid-update). Absent + not installed = uninstalled
        // via the Steam client → the library entry gets removed below.
        const manifestSet = new Set(result.manifestAppids ?? []);
        const newGames: Game[] = [];
        const linkedPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        const linkedIds = new Set<string>();
        const missingGenreGames: { id: string; name: string; steamAppId?: number }[] = [];
        // "separate" link mode: never title-link — only exact SteamID matches
        // patch existing rows, everything else imports as its own row.
        let linkModeSeparate = false;
        try {
          linkModeSeparate = localStorage.getItem("gamelib-store-link-mode") === "separate";
        } catch {
          /* default is merge */
        }
        let importSkipped = 0;
        for (const entry of result.syncedGames ?? []) {
          if (shouldSkipFamilySharedEntry(steamSettings.syncFamilySharing, entry.familySharedBy)) continue;
          if (isImportExcluded("steam", String(entry.appid))) {
            importSkipped += 1;
            continue;
          }
          if (existingAppIds.has(entry.appid)) continue;
          const isInstalled = installedSet.has(entry.appid) || !!entry.exePath;
          const steamCdnCover = `https://cdn.akamai.steamstatic.com/steam/apps/${entry.appid}/library_600x900_2x.jpg`;
          const steamCdnHero  = `https://cdn.akamai.steamstatic.com/steam/apps/${entry.appid}/library_hero.jpg`;
          const incoming: Game = {
            id: `steam-${entry.appid}`,
            name: entry.name,
            path: entry.exePath ?? "",
            platform: "Steam",
            installed: isInstalled,
            playTime: formatPlayTime(entry.playtimeForever),
            addedAt: Date.now(),
            steamAppId: entry.appid,
            steamPlaytime: entry.playtimeForever,
            storeSource: "steam" as const,
            coverArtUrl: steamCdnCover,
            bannerUrl: steamCdnHero,
            sizeBytes: entry.sizeBytes,
            sizeRootPath: entry.sizeRootPath,
            sizeDetectedAt: entry.sizeBytes !== undefined ? new Date().toISOString() : undefined,
            lastPlayed: entry.rtimeLastPlayed ? entry.rtimeLastPlayed * 1000 : undefined,
            familySharedBy: entry.familySharedBy,
            storeLinks: upsertStoreLink(undefined, steamStoreLink(entry)),
          };
          if (entry.hasCommunityVisibleStats !== undefined) {
            (incoming as Game & { hasCommunityVisibleStats?: boolean }).hasCommunityVisibleStats =
              entry.hasCommunityVisibleStats;
          }
          // Second pass: the same title may already be in the library from
          // another store or a local import. Link it instead of adding a
          // second row for this game, and keep the user's own fields (notes,
          // rating, history) on the row they already have.
          const candidate = linkModeSeparate
            ? null
            : pickSameTitleCandidate(
                games,
                incoming,
                (game) => resolveSteamAppId(game) != null,
              );
          if (candidate && !linkedIds.has(candidate.id)) {
            linkedIds.add(candidate.id);
            // `syncPlaytime` is off: still fill gaps from the entry, but do
            // not let the merge import Steam's playtime totals.
            const mergeSource: Game = steamSettings.syncPlaytime
              ? incoming
              : { ...incoming, playTime: "", steamPlaytime: undefined };
            linkedPatches.push({
              id: candidate.id,
              patch: applyLinkedStorePatch(
                candidate,
                mergeStoreFields(candidate, [mergeSource]),
                steamLibraryPatch(candidate, entry, isInstalled, steamSettings.syncPlaytime),
              ),
            });
            if (!candidate.genres || candidate.genres.length === 0) {
              missingGenreGames.push({
                id: candidate.id,
                name: candidate.name,
                steamAppId: candidate.steamAppId ?? entry.appid,
              });
            }
            continue;
          }
          // Tombstone from an earlier removal (uninstall / library delete):
          // while the game is still off disk it must not resurrect as a
          // fresh row at every launch sync. Once installed again, restore
          // the snapshot — original id included, so shelf memberships,
          // sessions and notes keyed by it reattach — merged with the fresh
          // Steam fields instead of treating the game as new.
          const removed = getRemovedSteamGame(entry.appid);
          if (removed) {
            if (!isInstalled) continue;
            const restored: Game = {
              ...removed.game,
              ...applyLinkedStorePatch(
                removed.game,
                mergeStoreFields(removed.game, [incoming]),
                steamLibraryPatch(removed.game, entry, isInstalled, steamSettings.syncPlaytime),
              ),
            };
            restored.installed = true;
            if (entry.exePath) restored.path = entry.exePath;
            newGames.push(restored);
            clearRemovedSteamGame(entry.appid);
            if (!restored.genres || restored.genres.length === 0) {
              missingGenreGames.push({
                id: restored.id,
                name: restored.name,
                steamAppId: entry.appid,
              });
            }
            continue;
          }
          newGames.push(incoming);
        }
        if (linkedPatches.length > 0) patchGames(linkedPatches);
        setLinkedCount(linkedPatches.length);
        setSkippedCount(importSkipped);
        setSyncResult({ ...result, linkedCount: linkedPatches.length });

        if (steamSettings.syncAchievements) {
          // Replaces the old cache-only reload: a bulk sync now actually
          // fetches per-game achievements for the merged library.
          setAchievementPhaseActive(true);
          try {
            achievementsSynced = await syncAllAchievements([...games, ...newGames]);
          } catch (err) {
            // Best effort — a rate limit or private profile must not turn a
            // successful library sync into a failure. Surface it as a warning.
            warnings.push(String(err));
          } finally {
            setAchievementPhaseActive(false);
          }
        }

        // Refresh existing Steam entries from the sync result — flip
        // `installed` / path / size when the local-install scan reports
        // a different install state, and REMOVE entries whose game was
        // uninstalled via the Steam client (see
        // `shouldRemoveSteamLibraryEntry`).
        const removedAppIds: number[] = [];
        const existingPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        for (const entry of result.syncedGames ?? []) {
          if (shouldSkipFamilySharedEntry(steamSettings.syncFamilySharing, entry.familySharedBy)) continue;
          if (isImportExcluded("steam", String(entry.appid))) continue;
          if (!existingAppIds.has(entry.appid)) continue;
          const game = games.find((g) => resolveSteamAppId(g) === entry.appid);
          if (!game) continue;
          const isInstalled = installedSet.has(entry.appid) || !!entry.exePath;
          if (shouldRemoveSteamLibraryEntry(game.installed, isInstalled, manifestSet.has(entry.appid))) {
            removedAppIds.push(entry.appid);
            continue;
          }
          // Store playtime is authoritative: overwrite whatever value the
          // game was imported with. A store reporting no playtime leaves
          // the existing value alone rather than blanking it to "0h".
          const patch = steamLibraryPatch(game, entry, isInstalled, steamSettings.syncPlaytime);
          if (Object.keys(patch).length > 0) {
            existingPatches.push({ id: game.id, patch });
          }
          if (!game.genres || game.genres.length === 0) {
            missingGenreGames.push({
            id: game.id,
            name: game.name,
            steamAppId: game.steamAppId ?? entry.appid,
          });
          }
        }
        if (existingPatches.length > 0) patchGames(existingPatches);

        if (missingGenreGames.length > 0) {
          enqueueEnrichBatch(missingGenreGames);
        }

        if (removedAppIds.length > 0) {
          const syncedCount = result.syncedGames?.length ?? 0;
          // A failed local install scan makes every previously-installed game
          // look uninstalled. If the "removed" set is implausibly large — more
          // than the whole sync result — treat it as a scan failure and keep
          // the library instead of deleting hundreds of games.
          if (removedAppIds.length > 50 && removedAppIds.length > syncedCount) {
            console.warn(
              `[steam] refusing to drop ${removedAppIds.length} entries: local install scan likely failed (sync returned ${syncedCount} games)`,
            );
          } else {
            removeGames((g) => {
              const appId = resolveSteamAppId(g);
              return appId != null && removedAppIds.includes(appId);
            });
            showToast(t("settings.steamUninstalledRemoved", { count: removedAppIds.length, plural: removedAppIds.length === 1 ? "" : "s" }), "info");
          }
        }

        const achMsg = steamSettings.syncAchievements ? ` · ${achievementsSynced} games achievements synced` : "";
        if (newGames.length > 0) {
          addGames(newGames);
          if (!silent) {
            showToast(t("settings.steamSyncedNew", { games: g, playtime: p, achievements: achMsg, new: newGames.length }), "success");
          }
        } else if (!silent) {
          showToast(t("settings.steamSyncedAll", { games: g, playtime: p, achievements: achMsg }), "success");
        }

        const status = summarizeSteamSyncResult(result, {
          warnings,
          newGames: newGames.length,
          now,
          achievements: achievementsSynced,
          skipped: importSkipped,
        });
        setLastStatus(status);
        saveStoreSyncStatus("steam", status);

        // Record the last-sync time for the tile. `steamAuth.lastSync` is the
        // live value; the `gamelib-steam-sync-info` blob keeps it across
        // restarts (the session probe hydrates it on mount).
        setSteamAuth((prev) => ({ ...prev, lastSync: now }));
        try {
          const info = JSON.parse(localStorage.getItem(STEAM_SYNC_INFO_KEY) || "{}");
          localStorage.setItem(
            STEAM_SYNC_INFO_KEY,
            JSON.stringify({ ...info, lastSync: now }),
          );
        } catch { /* malformed entry — ignore */ }
      } else {
        const status = summarizeSteamSyncResult(result, {
          warnings,
          newGames: 0,
          now,
        });
        setLastStatus(status);
        saveStoreSyncStatus("steam", status);
        if (!silent) {
          if (result.cancelled) {
            showToast(t("storeSync.cancelled"), "info");
          } else {
            showToast(
              t("settings.steamSyncFailed", {
                error: result.error ?? t("settings.sync.failed"),
              }),
              "error",
            );
          }
        }
      }
    } catch (err) {
      // A sync started outside this hook instance is not a failure — the
      // running job owns the outcome, so don't record a failed status or
      // toast over it.
      if (String(err).includes("already running")) return;
      setSyncResult({ success: false, gamesSynced: 0, playtimeUpdated: 0, achievementsSynced: 0, syncedGames: [], installedAppids: [], error: String(err) });
      const status: StoredStoreSyncStatus = {
        lastSync: Math.floor(Date.now() / 1000),
        success: false,
        warnings,
        error: String(err),
      };
      setLastStatus(status);
      saveStoreSyncStatus("steam", status);
      if (!silent) {
        showToast(t("settings.steamSyncFailed", { error: err }), "error");
      }
    } finally {
      syncInFlight.current = false;
      setIsSyncing(false);
    }
  }

  /**
   * Import the Steam wishlist into the local wishlist. Additive only: an
   * empty/private wishlist warns and returns 0 — the existing wishlist is
   * never wiped or decremented. Returns the number of entries added.
   */
  async function syncWishlist(): Promise<number> {
    const s = steamAuth.session;
    if (!s) {
      showToast(t("settings.apiKeyRequired"), "error");
      return 0;
    }
    if (!wishlistCtx) return 0;

    let items: SteamWishlistEntry[];
    try {
      items =
        (await invoke<SteamWishlistEntry[]>("steam_get_wishlist", {
          apiKey: steamApiKey.trim(),
          steamId: s.steamId,
        })) ?? [];
    } catch (err) {
      showToast(t("settings.steamConnectFailed", { error: err }), "error");
      return 0;
    }

    if (items.length === 0) {
      showToast(t("settings.integration.steamWishlistEmpty"), "info");
      return 0;
    }

    const games = getGames();
    const knownSlugs = new Set(wishlistCtx.wishlist.map((entry) => entry.slug));
    let added = 0;

    for (const item of items) {
      const appid = Number(item?.appid);
      if (!Number.isFinite(appid) || appid <= 0) continue;
      const slug = String(appid);
      if (knownSlugs.has(slug) || wishlistCtx.isWishlisted(slug)) continue;

      // Name: owned library row first, then the appdetails-backed stats
      // helper, then an appid placeholder (the CDN cover still identifies it).
      let name = games.find((game) => resolveSteamAppId(game) === appid)?.name;
      if (!name) {
        try {
          const stats = await invoke<{ details?: { name?: string } | null }>(
            "get_steam_game_stats",
            { appId: appid },
          );
          name = stats?.details?.name || undefined;
        } catch {
          /* fall through to the placeholder */
        }
      }

      const summary: StoreGameSummary = {
        id: appid,
        name: name || `Steam app ${appid}`,
        slug,
        summary: null,
        rating: null,
        aggregatedRating: null,
        coverUrl: `https://cdn.akamai.steamstatic.com/steam/apps/${appid}/library_600x900_2x.jpg`,
        logoUrl: null,
        genres: [],
        platforms: ["Steam"],
        firstReleaseDate: null,
        totalRatingCount: 0,
        hypes: 0,
      };
      wishlistCtx.toggle(summary);
      knownSlugs.add(slug);
      added += 1;
    }

    if (added > 0) {
      showToast(t("settings.integration.steamWishlistSynced", { count: added }), "success");
    }
    return added;
  }

  async function disconnectSteam() {
    try {
      await invoke("steam_logout");
      // Clear the backend ownership set so stale Steam titles stop
      // counting as owned after the account is disconnected.
      invoke("set_steam_owned", { appids: [] }).catch(() => undefined);
      setSteamAuth({ isAuthenticated: false });
      setFamilyGroup(null);
      setFriendsPlaying([]);
      setProfilePrivate(false);
      setLinkedCount(0);
      setSkippedCount(0);
      setSyncResult(null);
      setLastStatus(null);
      clearStoreSyncStatus("steam");
      localStorage.removeItem(STEAM_SYNC_INFO_KEY);
      // Intentionally NOT clearing `gamelib-steam-apikey` /
      // `gamelib-steam-steamid` here: the requirement is for the
      // user's pasted input to persist, so reconnecting shouldn't
      // force them to re-paste the 32-char key and 17-digit ID.
      showToast(t("settings.steamDisconnected"), "info");
    } catch (err) {
      showToast(t("settings.failed", { error: err }), "error");
    }
  }

  /** Ask the backend to stop the in-flight Steam sync; partial data is kept. */
  async function cancelSync() {
    try {
      await invoke<boolean>("store_sync_cancel", { store: "steam" });
    } catch {
      /* the sync may have finished between the click and the invoke */
    }
  }

  // Snapshot count (getGames() is the same action-time read the sync uses):
  // owned on Steam but not installed on this machine.
  const ownedNotInstalledCount = getGames().filter(
    (game) => resolveSteamAppId(game) != null && !game.installed,
  ).length;

  return {
    steamAuthReady,
    steamAuth,
    avatarUrl: steamAuth.session?.avatarUrl,
    personaState: steamAuth.session?.personaState,
    profilePrivate,
    friendsPlaying,
    refreshFriendsPresence,
    syncWishlist,
    ownedNotInstalledCount,
    linkedCount,
    skippedCount,
    familyGroup,
    isLoadingFamily,
    refreshFamilyGroup,
    isSteamLoggingIn,
    isSyncing,
    syncResult,
    lastStatus,
    syncProgress,
    steamSettings,
    setSteamSettings,
    steamApiKey,
    setSteamApiKey,
    hasApiKey,
    steamId,
    setSteamId,
    handleSteamLogin,
    handleSyncNow,
    cancelSync,
    disconnectSteam,
  };
}
