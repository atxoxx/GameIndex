import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useToast } from "../../context/ToastContext";
import { useGameActions } from "../../context/GameContext";
import { useAchievements } from "../../context/AchievementContext";
import { useLanguage } from "../../context/LanguageContext";
import {
  clearStoreSyncStatus,
  loadStoreSyncStatus,
  saveStoreSyncStatus,
} from "../../sync/stores/syncStatus";
import { useStoreSyncProgress } from "../../sync/stores/useStoreSyncProgress";
import {
  formatPlayTime,
  parsePlayTime,
  type AchievementSyncTarget,
  type Game,
} from "../../types/game";
import type { GogAuthState, GogSyncedGame, GogSyncResult } from "../../types/gog";
import type { StoredStoreSyncStatus } from "../../types/storeSync";
import {
  applyLinkedStorePatch,
  findStoreLink,
  isImportExcluded,
  mergeStoreFields,
  pickSameTitleCandidate,
  upsertStoreLink,
} from "../../utils/storeIdentity";
import {
  bumpMissing,
  clearRemoved,
  listRemoved,
  snapshotRemovedGames,
} from "../../utils/removedStoreGames";

/** Backend sync result plus renderer-computed title-link count for this
 *  run (the Settings banner reads it off `gogSyncResult`). */
export type GogSyncResultWithLinkedCount = GogSyncResult & { linkedCount?: number };

/** localStorage toggles (read fresh each sync so Settings writes apply
 *  without a remount). Playtime defaults on; achievements default off. */
function gogToggle(key: string, defaultOn: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultOn;
    return raw === "true";
  } catch {
    return defaultOn;
  }
}

/** Playtime minutes from a sync entry, tolerating a future
 *  `gogPlaytime` field alongside the existing `playtimeMinutes`. */
function gogEntryPlaytimeMinutes(entry: GogSyncedGame): number | undefined {
  const value =
    (entry as GogSyncedGame & { gogPlaytime?: number }).gogPlaytime ??
    entry.playtimeMinutes;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** See `shouldReconcileEpicRemovals` — same guard, GOG's own identifiers. */
interface GogRemovalGuard {
  libraryComplete: boolean | undefined;
  cancelled: boolean | undefined;
  syncedCount: number;
  previousStoreGames: number;
  missingCount: number;
}

/**
 * Whether a completed GOG sync may remove library entries. Destructive, so a
 * partial/cancelled response (or an empty one) vetoes reconciliation.
 */
export function shouldReconcileGogRemovals(guard: GogRemovalGuard): boolean {
  if (guard.libraryComplete !== true || guard.cancelled === true) return false;
  if (guard.syncedCount === 0 || guard.missingCount === 0) return false;
  if (guard.missingCount > guard.previousStoreGames) return false;
  return true;
}

/** Compact summary persisted after a GOG sync (see `syncStatus`). */
export function summarizeGogSyncResult(
  result: GogSyncResult,
  context: { warnings: string[]; newGames: number; now: number },
): StoredStoreSyncStatus {
  const cancelled = result.cancelled === true;
  return {
    lastSync: result.lastSync > 0 ? result.lastSync : context.now,
    success: result.success && !cancelled,
    cancelled: cancelled || undefined,
    games: result.gamesImported,
    newGames: context.newGames,
    skipped: result.gamesSkipped,
    warnings: [...new Set(context.warnings)],
    error: result.success || cancelled ? undefined : result.errors?.[0],
  };
}

/**
 * Every field a GOG sync writes onto a library row, shared by the
 * store-id-matched refresh and the title-based link pass.
 *
 * `syncPlaytime` (`gamelib-gog-sync-playtime`, default on) gates every
 * playtime write — `gogPlaytime`, the display `playTime`, and
 * `lastPlayed` together — while identity/install fields always apply.
 * When on, display playtime is monotonic: it becomes the max of the
 * locally tracked minutes and all per-store numeric fields, so a sync
 * can raise it but never lower it.
 */
function gogLibraryPatch(
  game: Game,
  entry: GogSyncedGame,
  syncPlaytime = true,
): Partial<Game> {
  const patch: Partial<Game> = {};
  if (!game.gogGameId) patch.gogGameId = entry.gogGameId;
  if (game.installed !== entry.isInstalled) patch.installed = entry.isInstalled;
  if (entry.installPath && entry.installPath !== game.path) patch.path = entry.installPath;
  if (entry.sizeBytes !== undefined) {
    patch.sizeBytes = entry.sizeBytes;
    patch.sizeRootPath = entry.sizeRootPath;
    patch.sizeDetectedAt = new Date().toISOString();
  }
  const incomingMinutes = gogEntryPlaytimeMinutes(entry);
  const existingLink = findStoreLink(game, "gog");
  const linkPlaytime = syncPlaytime
    ? (incomingMinutes ?? existingLink?.playtimeMinutes)
    : existingLink?.playtimeMinutes;
  patch.storeLinks = upsertStoreLink(game.storeLinks, {
    store: "gog",
    storeId: String(entry.gogGameId),
    ...(linkPlaytime !== undefined ? { playtimeMinutes: linkPlaytime } : {}),
    lastSeenAt: Date.now(),
  });
  if (syncPlaytime) {
    const syncedLastPlayed = entry.lastPlayed ? entry.lastPlayed * 1000 : undefined;
    if (syncedLastPlayed && (!game.lastPlayed || syncedLastPlayed > game.lastPlayed)) {
      patch.lastPlayed = syncedLastPlayed;
    }
    if (incomingMinutes !== undefined && game.gogPlaytime !== incomingMinutes) {
      patch.gogPlaytime = incomingMinutes;
    }
    const localMinutes = parsePlayTime(game.playTime ?? "");
    const displayMinutes = Math.max(
      localMinutes,
      game.steamPlaytime ?? 0,
      game.gogPlaytime ?? 0,
      game.epicPlaytime ?? 0,
      existingLink?.playtimeMinutes ?? 0,
      incomingMinutes ?? 0,
    );
    if (displayMinutes > localMinutes) {
      patch.playTime = formatPlayTime(displayMinutes);
    }
  }
  return patch;
}

/**
 * useGogIntegration — owns every piece of GOG Galaxy state on the
 * Settings page: the auth probe, the single-phase WebView connect,
 * the sync / disconnect handlers, and the sync-to-library import
 * pipeline.
 *
 * `active` defaults to true for direct Settings mounts; the boot-owned
 * provider gates the keychain probe until reveal or first demand.
 */
export function useGogIntegration(active = true) {
  const { showToast } = useToast();
  const { getGames, addGames, patchGames, removeGames } = useGameActions();
  const { syncGogAchievements } = useAchievements();
  const { t } = useLanguage();

  const [gogAuth, setGogAuth] = useState<GogAuthState>({ isAuthenticated: false });
  const [gogSyncResult, setGogSyncResult] = useState<GogSyncResult | null>(null);
  const [isGogLoggingIn, setIsGogLoggingIn] = useState(false);
  const [isGogSyncing, setIsGogSyncing] = useState(false);
  const [lastStatus, setLastStatus] = useState<StoredStoreSyncStatus | null>(
    () => (active ? loadStoreSyncStatus("gog") : null),
  );
  const statusLoadedRef = useRef(active);
  useEffect(() => {
    if (!active || statusLoadedRef.current) return;
    statusLoadedRef.current = true;
    setLastStatus(loadStoreSyncStatus("gog"));
  }, [active]);
  const syncProgress = useStoreSyncProgress("gog", isGogSyncing);
  const syncInFlight = useRef(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    (async () => {
      try {
        const authenticated: boolean = await invoke("gog_is_authenticated");
        if (cancelled) return;
        setGogAuth({ isAuthenticated: authenticated });
        if (authenticated) {
          const saved = localStorage.getItem("gamelib-gog-sync-info");
          if (saved) {
            try {
              const info = JSON.parse(saved);
              setGogAuth((prev) => ({ ...prev, ...info }));
            } catch { /* ignore */ }
          }
        }
      } catch { /* not authenticated */ }
    })();

    return () => {
      cancelled = true;
    };
  }, [active]);

  async function handleGogLogin() {
    setIsGogLoggingIn(true);
    try {
      showToast(t("settings.gogLoginHint"), "info");
      const session = await invoke<{ userId: string; username: string }>(
        "gog_start_login"
      );
      setGogAuth({
        isAuthenticated: true,
        userId: session.userId,
        username: session.username,
      });
      localStorage.setItem(
        "gamelib-gog-sync-info",
        JSON.stringify(session)
      );
      showToast(
        t("settings.gogConnected", { display: session.username ? ` as ${session.username}` : "" }),
        "success"
      );
      await handleGogSync();
    } catch (err) {
      showToast(t("settings.gogConnectFailed", { error: err }), "error");
    } finally {
      setIsGogLoggingIn(false);
    }
  }

  async function handleGogSync(options: { silent?: boolean } = {}) {
    const { silent = false } = options;
    if (syncInFlight.current) return;
    syncInFlight.current = true;
    setIsGogSyncing(true);
    setGogSyncResult(null);
    const warnings: string[] = [];
    let addedCount = 0;
    let linkedCount = 0;
    let excludedSkipped = 0;
    try {
      const result: GogSyncResult = await invoke("gog_sync_library");
      setGogSyncResult(result);
      let resultForStatus: GogSyncResultWithLinkedCount = result;
      warnings.push(...(result.warnings ?? []));
      if (result.success) {
        // `errors` are non-fatal when `success` is true (pages/metadata that
        // failed); they belong in the warnings disclosure, not the error.
        warnings.push(...(result.errors ?? []));
        const syncPlaytime = gogToggle("gamelib-gog-sync-playtime", true);
        let separateLinkMode = false;
        try {
          separateLinkMode = localStorage.getItem("gamelib-store-link-mode") === "separate";
        } catch { /* storage unavailable — title linking stays on */ }
        // User import exclusions: never import (or refresh) these titles.
        // They still count as synced for missing-game reconciliation, so
        // an excluded row already in the library is left untouched.
        const visibleEntries = (result.syncedGames ?? []).filter((entry) => {
          if (isImportExcluded("gog", String(entry.gogGameId))) {
            excludedSkipped += 1;
            return false;
          }
          return true;
        });
        if (excludedSkipped > 0) {
          warnings.push(
            `Skipped ${excludedSkipped} excluded GOG game${excludedSkipped === 1 ? "" : "s"}.`
          );
        }
        const games = getGames();
        const existingGogIds = new Set(
          games.filter((gm) => gm.gogGameId).map((gm) => gm.gogGameId)
        );
        const newGames: Game[] = [];
        const linkedPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        const linkedIds = new Set<string>();
        const achievementTargets: AchievementSyncTarget[] = [];
        const achievementGameIds = new Set<string>();
        const rememberAchievementTarget = (gameId: string, entry: GogSyncedGame) => {
          if (achievementGameIds.has(gameId)) return;
          achievementGameIds.add(gameId);
          achievementTargets.push({
            gameId,
            storeId: String(entry.gogGameId),
          });
        };
        for (const entry of visibleEntries) {
          if (existingGogIds.has(entry.gogGameId)) continue;
          const incomingMinutes = gogEntryPlaytimeMinutes(entry);
          const incoming: Game = {
            id: entry.id,
            name: entry.title,
            path: entry.installPath ?? "",
            platform: "GOG",
            installed: entry.isInstalled,
            playTime: syncPlaytime ? formatPlayTime(incomingMinutes ?? 0) : "0h",
            addedAt: Date.now(),
            gogGameId: entry.gogGameId,
            gogPlaytime: syncPlaytime ? incomingMinutes : undefined,
            storeLinks: [
              {
                store: "gog",
                storeId: String(entry.gogGameId),
                ...(syncPlaytime && incomingMinutes !== undefined
                  ? { playtimeMinutes: incomingMinutes }
                  : {}),
                lastSeenAt: Date.now(),
              },
            ],
            coverArtUrl: entry.coverUrl,
            sizeBytes: entry.sizeBytes,
            sizeRootPath: entry.sizeRootPath,
            sizeDetectedAt:
              entry.sizeBytes !== undefined ? new Date().toISOString() : undefined,
            lastPlayed:
              syncPlaytime && entry.lastPlayed ? entry.lastPlayed * 1000 : undefined,
          };
          // With playtime sync off, the merge source must not smuggle
          // GOG playtime in through the numeric fields or the link.
          const mergeSource: Game = syncPlaytime
            ? incoming
            : {
                ...incoming,
                playTime: "",
                gogPlaytime: undefined,
                storeLinks: incoming.storeLinks?.map((link) => ({
                  ...link,
                  playtimeMinutes: undefined,
                })),
              };
          // Second pass: link to a row that already carries this title but no
          // GOG id (local import / another store) instead of adding a row.
          // "Separate" link mode disables title matching (exact id only).
          const candidate = separateLinkMode
            ? null
            : pickSameTitleCandidate(
                games,
                incoming,
                (game) => Boolean(game.gogGameId) || Boolean(findStoreLink(game, "gog")),
              );
          if (candidate && !linkedIds.has(candidate.id)) {
            linkedIds.add(candidate.id);
            clearRemoved("gog", candidate.id);
            rememberAchievementTarget(candidate.id, entry);
            linkedPatches.push({
              id: candidate.id,
              patch: applyLinkedStorePatch(
                candidate,
                mergeStoreFields(candidate, [mergeSource]),
                gogLibraryPatch(candidate, entry, syncPlaytime),
              ),
            });
            continue;
          }
          // Tombstone from an earlier grace-period delete: the title is
          // back, so restore the snapshot row (original id and user
          // fields included) merged with the fresh GOG fields.
          const tombstone = listRemoved("gog").find(
            (candidateEntry) =>
              candidateEntry.snapshot.gogGameId !== undefined &&
              String(candidateEntry.snapshot.gogGameId) === String(entry.gogGameId),
          );
          if (tombstone) {
            const restored: Game = {
              ...tombstone.snapshot,
              ...applyLinkedStorePatch(
                tombstone.snapshot,
                mergeStoreFields(tombstone.snapshot, [mergeSource]),
                gogLibraryPatch(tombstone.snapshot, entry, syncPlaytime),
              ),
            };
            newGames.push(restored);
            clearRemoved("gog", tombstone.snapshot.id);
            rememberAchievementTarget(restored.id, entry);
            continue;
          }
          newGames.push(incoming);
          rememberAchievementTarget(incoming.id, entry);
        }
        linkedCount = linkedPatches.length;
        if (linkedPatches.length > 0) patchGames(linkedPatches);

        const existingPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        for (const entry of visibleEntries) {
          if (!existingGogIds.has(entry.gogGameId)) continue;
          const game = games.find((g) => g.gogGameId === entry.gogGameId);
          if (!game) continue;
          // Seen again: any grace-period tombstone for this row is done.
          clearRemoved("gog", game.id);
          rememberAchievementTarget(game.id, entry);
          const patch = gogLibraryPatch(game, entry, syncPlaytime);
          if (Object.keys(patch).length > 0) {
            existingPatches.push({ id: game.id, patch });
          }
        }
        if (existingPatches.length > 0) patchGames(existingPatches);

        // Achievements are opt-in (`gamelib-gog-sync-achievements`,
        // default off) and best-effort — a failure must not turn a good
        // library sync into an error.
        if (
          gogToggle("gamelib-gog-sync-achievements", false) &&
          achievementTargets.length > 0 &&
          syncGogAchievements
        ) {
          try {
            await syncGogAchievements(achievementTargets);
          } catch (err) {
            warnings.push(String(err));
          }
        }

        if (newGames.length > 0) {
          addedCount = newGames.length;
          addGames(newGames);
          if (!silent) {
            showToast(
              t("settings.gogSyncedNew", { games: result.gamesImported, new: newGames.length }),
              "success"
            );
          }
        } else if (!silent) {
          showToast(
            t("settings.gogSyncedAll", { games: result.gamesImported }),
            "success"
          );
        }

        // Titles GOG no longer reports are snapshotted and hard-deleted
        // only on the second consecutive complete-sync miss (tombstone
        // grace), behind the completeness guards — a partial page fetch
        // must never wipe the library.
        const syncedGogIds = new Set(
          (result.syncedGames ?? []).map((entry) => entry.gogGameId)
        );
        const storeGames = games.filter((game) => game.gogGameId);
        const missing = storeGames.filter(
          (game) => !syncedGogIds.has(game.gogGameId as string)
        );
        if (
          shouldReconcileGogRemovals({
            libraryComplete: result.libraryComplete,
            cancelled: result.cancelled,
            syncedCount: result.syncedGames?.length ?? 0,
            previousStoreGames: storeGames.length,
            missingCount: missing.length,
          })
        ) {
          snapshotRemovedGames("gog", missing);
          const hardDeleted = missing.filter(
            (game) => bumpMissing("gog", game.id) >= 2,
          );
          if (hardDeleted.length > 0) {
            const missingIds = new Set(hardDeleted.map((game) => game.id));
            removeGames((game) => missingIds.has(game.id));
            const message = t("storeSync.removedMissing", {
              count: hardDeleted.length,
              plural: hardDeleted.length === 1 ? "" : "s",
              store: t("settings.integration.gogGalaxy"),
            });
            warnings.push(message);
            showToast(message, "info");
          }
        }

        resultForStatus = {
          ...result,
          gamesSkipped: result.gamesSkipped + excludedSkipped,
          linkedCount,
        };
        setGogSyncResult(resultForStatus);

        setGogAuth((prev) => ({ ...prev, lastSync: result.lastSync }));
        // Merge `lastSync` into the existing entry instead of rewriting it:
        // right after a login the `gogAuth` closure is still the pre-login
        // value, so a full overwrite would clobber the account metadata the
        // login handler just persisted.
        try {
          const info = JSON.parse(
            localStorage.getItem("gamelib-gog-sync-info") || "{}"
          );
          localStorage.setItem(
            "gamelib-gog-sync-info",
            JSON.stringify({ ...info, lastSync: result.lastSync })
          );
        } catch { /* malformed entry — ignore */ }
      }

      const status = summarizeGogSyncResult(resultForStatus, {
        warnings,
        newGames: addedCount,
        now: Math.floor(Date.now() / 1000),
      });
      setLastStatus(status);
      saveStoreSyncStatus("gog", status);
      if (!silent) {
        if (result.cancelled) {
          showToast(t("storeSync.cancelled"), "info");
        } else if (!result.success) {
          showToast(
            t("settings.gogSyncFailed", {
              error: result.errors?.[0] ?? t("settings.sync.failed"),
            }),
            "error",
          );
        }
      }
    } catch (err) {
      setGogSyncResult({
        success: false,
        gamesImported: 0,
        gamesSkipped: 0,
        errors: [String(err)],
        lastSync: 0,
        syncedGames: [],
      });
      const status: StoredStoreSyncStatus = {
        lastSync: Math.floor(Date.now() / 1000),
        success: false,
        warnings,
        error: String(err),
      };
      setLastStatus(status);
      saveStoreSyncStatus("gog", status);
      if (!silent) {
        showToast(t("settings.gogSyncFailed", { error: err }), "error");
      }
    } finally {
      syncInFlight.current = false;
      setIsGogSyncing(false);
    }
  }

  async function disconnectGog() {
    try {
      await invoke("gog_logout");
      setGogAuth({ isAuthenticated: false });
      setGogSyncResult(null);
      setLastStatus(null);
      clearStoreSyncStatus("gog");
      localStorage.removeItem("gamelib-gog-sync-info");
      showToast(t("settings.gogDisconnected"), "info");
    } catch (err) {
      showToast(t("settings.failed", { error: err }), "error");
    }
  }

  /** Ask the backend to stop the in-flight GOG sync; partial data is kept. */
  async function cancelSync() {
    try {
      await invoke<boolean>("store_sync_cancel", { store: "gog" });
    } catch {
      /* the sync may have finished between the click and the invoke */
    }
  }

  return {
    gogAuth,
    gogSyncResult,
    isGogLoggingIn,
    isGogSyncing,
    lastStatus,
    syncProgress,
    handleGogLogin,
    handleGogSync,
    cancelSync,
    disconnectGog,
  };
}
