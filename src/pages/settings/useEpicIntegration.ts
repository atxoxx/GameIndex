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
import type { EpicAuthState, EpicSyncedGame, EpicSyncResult } from "../../types/epic";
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
 *  run (the Settings banner reads it off `epicSyncResult`). */
export type EpicSyncResultWithLinkedCount = EpicSyncResult & { linkedCount?: number };

/** localStorage toggles (read fresh each sync so Settings writes apply
 *  without a remount). Playtime defaults on; achievements default off. */
function epicToggle(key: string, defaultOn: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultOn;
    return raw === "true";
  } catch {
    return defaultOn;
  }
}

/** Epic composite store id used in `storeLinks`: namespace/catalogItemId. */
function epicStoreId(entry: { namespace: string; catalogItemId: string }): string {
  return `${entry.namespace}/${entry.catalogItemId}`;
}

/** Playtime minutes from a sync entry, tolerating the backend's newer
 *  `epicPlaytime` field alongside the existing `playtimeMinutes`. */
function epicEntryPlaytimeMinutes(entry: EpicSyncedGame): number | undefined {
  const value =
    (entry as EpicSyncedGame & { epicPlaytime?: number }).epicPlaytime ??
    entry.playtimeMinutes;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Shared shape of the "may we delete library rows?" guard for account
 *  stores whose sync result can be partial. */
interface StoreRemovalGuard {
  /** Backend confirmed the whole account library was fetched. */
  libraryComplete: boolean | undefined;
  cancelled: boolean | undefined;
  /** Entries present in this sync result. Zero means the response is unusable. */
  syncedCount: number;
  /** Store-linked rows in the library before this sync. */
  previousStoreGames: number;
  /** Rows missing from the result that would be deleted. */
  missingCount: number;
}

/**
 * Whether a completed Epic sync may remove library entries. Reconciliation is
 * destructive, so every cheap signal of an incomplete response must veto it.
 */
export function shouldReconcileEpicRemovals(guard: StoreRemovalGuard): boolean {
  if (guard.libraryComplete !== true || guard.cancelled === true) return false;
  if (guard.syncedCount === 0 || guard.missingCount === 0) return false;
  // A partial page fetch can make most of the account look absent. Deleting
  // more rows than the store ever had can only mean a broken response.
  if (guard.missingCount > guard.previousStoreGames) return false;
  return true;
}

/** Compact summary persisted after an Epic sync (see `syncStatus`). */
export function summarizeEpicSyncResult(
  result: EpicSyncResult,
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
 * Every field an Epic sync writes onto a library row, shared by the
 * store-id-matched refresh and the title-based link pass.
 *
 * `syncPlaytime` (`gamelib-epic-sync-playtime`, default on) gates every
 * playtime write — `epicPlaytime`, the display `playTime`, and
 * `lastPlayed` together — while identity/install fields always apply.
 * When on, display playtime is monotonic: it becomes the max of the
 * locally tracked minutes and all per-store numeric fields, so a sync
 * can raise it but never lower it.
 */
function epicLibraryPatch(
  game: Game,
  entry: EpicSyncedGame,
  syncPlaytime = true,
): Partial<Game> {
  const patch: Partial<Game> = {};
  if (!game.epicNamespace || !game.epicCatalogItemId) {
    patch.epicNamespace = entry.namespace;
    patch.epicCatalogItemId = entry.catalogItemId;
  }
  if (game.installed !== entry.isInstalled) patch.installed = entry.isInstalled;
  if (entry.installPath && entry.installPath !== game.path) patch.path = entry.installPath;
  if (entry.sizeBytes !== undefined) {
    patch.sizeBytes = entry.sizeBytes;
    patch.sizeRootPath = entry.sizeRootPath;
    patch.sizeDetectedAt = new Date().toISOString();
  }
  const incomingMinutes = epicEntryPlaytimeMinutes(entry);
  const existingLink = findStoreLink(game, "epic");
  const linkPlaytime = syncPlaytime
    ? (incomingMinutes ?? existingLink?.playtimeMinutes)
    : existingLink?.playtimeMinutes;
  patch.storeLinks = upsertStoreLink(game.storeLinks, {
    store: "epic",
    storeId: epicStoreId(entry),
    ...(linkPlaytime !== undefined ? { playtimeMinutes: linkPlaytime } : {}),
    lastSeenAt: Date.now(),
  });
  if (syncPlaytime) {
    const syncedLastPlayed = entry.lastPlayed ? entry.lastPlayed * 1000 : undefined;
    if (syncedLastPlayed && (!game.lastPlayed || syncedLastPlayed > game.lastPlayed)) {
      patch.lastPlayed = syncedLastPlayed;
    }
    if (incomingMinutes !== undefined && game.epicPlaytime !== incomingMinutes) {
      patch.epicPlaytime = incomingMinutes;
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
 * useEpicIntegration — owns every piece of Epic state on the Settings
 * page: the auth probe, the OAuth connect / sync / disconnect handlers,
 * the one-click keychain-recovery banner state, and the sync-to-library
 * import pipeline.
 *
 * `active` defaults to true for direct Settings mounts; the boot-owned
 * provider gates the keychain probe until reveal or first demand.
 */
export function useEpicIntegration(active = true) {
  const { showToast } = useToast();
  const { getGames, addGames, patchGames, removeGames } = useGameActions();
  const { syncEpicAchievements } = useAchievements();
  const { t } = useLanguage();

  const [epicAuth, setEpicAuth] = useState<EpicAuthState>({ isAuthenticated: false });
  const [epicSyncResult, setEpicSyncResult] = useState<EpicSyncResult | null>(null);
  const [isEpicLoggingIn, setIsEpicLoggingIn] = useState(false);
  const [isEpicSyncing, setIsEpicSyncing] = useState(false);
  const [lastStatus, setLastStatus] = useState<StoredStoreSyncStatus | null>(
    () => (active ? loadStoreSyncStatus("epic") : null),
  );
  const statusLoadedRef = useRef(active);
  useEffect(() => {
    if (!active || statusLoadedRef.current) return;
    statusLoadedRef.current = true;
    setLastStatus(loadStoreSyncStatus("epic"));
  }, [active]);
  const syncProgress = useStoreSyncProgress("epic", isEpicSyncing);
  const syncInFlight = useRef(false);
  // Tracks a "previous session is unreachable" state where the OS keychain
  // entry was wiped externally but localStorage still holds a legacy
  // refresh token. Surfaced as a one-click recovery banner.
  const [epicStaleSession, setEpicStaleSession] = useState<{
    refreshToken: string;
    accountId: string;
    displayName?: string;
  } | null>(null);
  const [isEpicRecovering, setIsEpicRecovering] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    (async () => {
      try {
        const authenticated: boolean = await invoke("epic_is_authenticated");
        if (cancelled) return;
        setEpicAuth({ isAuthenticated: authenticated });
        if (!authenticated) {
          const savedRaw = localStorage.getItem("gamelib-epic-sync-info");
          if (savedRaw) {
            try {
              const info = JSON.parse(savedRaw);
              if (info?.refreshToken && info?.accountId) {
                setEpicStaleSession({
                  refreshToken: info.refreshToken,
                  accountId: info.accountId,
                  displayName: info.displayName,
                });
                return;
              }
            } catch { /* malformed legacy entry — ignore */ }
          }
        }
        if (authenticated) {
          const saved = localStorage.getItem("gamelib-epic-sync-info");
          if (saved) {
            try {
              const info = JSON.parse(saved);
              setEpicAuth((prev) => ({ ...prev, ...info }));
            } catch { /* ignore */ }
          }
        }
      } catch { /* not authenticated */ }
    })();

    return () => {
      cancelled = true;
    };
  }, [active]);

  async function handleEpicLogin() {
    setIsEpicLoggingIn(true);
    try {
      showToast(t("settings.epicLoginHint"), "info");
      const authCode: string = await invoke("epic_start_login");

      const tokens = await invoke<{ accountId: string; displayName?: string }>("epic_finish_login", { authCode });
      setEpicAuth({
        isAuthenticated: true,
        accountId: tokens.accountId,
        displayName: tokens.displayName,
      });
      // Persist ONLY the metadata-only shape. The full OAuth tokens
      // belong in the OS keychain, which epic_finish_login wrote via
      // save_tokens. localStorage is js-readable, never store bearer
      // tokens there.
      localStorage.setItem(
        "gamelib-epic-sync-info",
        JSON.stringify({
          accountId: tokens.accountId,
          displayName: tokens.displayName,
          lastSync: Math.floor(Date.now() / 1000),
        })
      );
      showToast(t("settings.epicConnected", { display: tokens.displayName ? ` as ${tokens.displayName}` : "" }), "success");
      await handleEpicSync();
    } catch (err) {
      showToast(t("settings.epicConnectFailed", { error: err }), "error");
    } finally {
      setIsEpicLoggingIn(false);
    }
  }

  async function handleEpicSync(options: { silent?: boolean } = {}) {
    const { silent = false } = options;
    if (syncInFlight.current) return;
    syncInFlight.current = true;
    setIsEpicSyncing(true);
    setEpicSyncResult(null);
    const warnings: string[] = [];
    let addedCount = 0;
    let linkedCount = 0;
    let excludedSkipped = 0;
    try {
      const result: EpicSyncResult = await invoke("epic_sync_library");
      setEpicSyncResult(result);
      let resultForStatus: EpicSyncResultWithLinkedCount = result;
      warnings.push(...(result.warnings ?? []));
      if (result.success) {
        // `errors` are non-fatal when `success` is true (a page or a metadata
        // row failed); they belong in the warnings disclosure, not the error.
        warnings.push(...(result.errors ?? []));
        // Push the freshly-synced ownership list into the backend
        // `StoreChecker` (namespace:catalogItemId composite ids) so
        // DownloadModal's "you own this" pills have real data.
        const ownedIds = (result.syncedGames ?? []).map(
          (g) => `${g.namespace}:${g.catalogItemId}`
        );
        invoke("set_epic_owned", { ids: ownedIds }).catch(() => undefined);
        const syncPlaytime = epicToggle("gamelib-epic-sync-playtime", true);
        let separateLinkMode = false;
        try {
          separateLinkMode = localStorage.getItem("gamelib-store-link-mode") === "separate";
        } catch { /* storage unavailable — title linking stays on */ }
        // User import exclusions: never import (or refresh) these titles.
        // They still count as synced for missing-game reconciliation, so
        // an excluded row already in the library is left untouched.
        const visibleEntries = (result.syncedGames ?? []).filter((entry) => {
          if (
            isImportExcluded("epic", epicStoreId(entry)) ||
            isImportExcluded("epic", entry.catalogItemId)
          ) {
            excludedSkipped += 1;
            return false;
          }
          return true;
        });
        if (excludedSkipped > 0) {
          warnings.push(
            `Skipped ${excludedSkipped} excluded Epic game${excludedSkipped === 1 ? "" : "s"}.`
          );
        }
        const games = getGames();
        const existingEpicIds = new Set(
          games
            .filter((gm) => gm.epicNamespace && gm.epicCatalogItemId)
            .map((gm) => `${gm.epicNamespace}-${gm.epicCatalogItemId}`)
        );
        const newGames: Game[] = [];
        const linkedPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        const linkedIds = new Set<string>();
        const achievementTargets: AchievementSyncTarget[] = [];
        const achievementGameIds = new Set<string>();
        const rememberAchievementTarget = (gameId: string, entry: EpicSyncedGame) => {
          if (achievementGameIds.has(gameId)) return;
          achievementGameIds.add(gameId);
          achievementTargets.push({
            gameId,
            storeId:
              (entry as EpicSyncedGame & { appName?: string }).appName ?? entry.catalogItemId,
            namespace: entry.namespace,
          });
        };
        for (const entry of visibleEntries) {
          if (existingEpicIds.has(`${entry.namespace}-${entry.catalogItemId}`)) continue;
          const incomingMinutes = epicEntryPlaytimeMinutes(entry);
          const incoming: Game = {
            id: entry.id,
            name: entry.title,
            path: entry.installPath ?? "",
            platform: "Epic",
            installed: entry.isInstalled,
            playTime: syncPlaytime ? formatPlayTime(incomingMinutes ?? 0) : "0h",
            addedAt: Date.now(),
            epicNamespace: entry.namespace,
            epicCatalogItemId: entry.catalogItemId,
            epicPlaytime: syncPlaytime ? incomingMinutes : undefined,
            storeLinks: [
              {
                store: "epic",
                storeId: epicStoreId(entry),
                ...(syncPlaytime && incomingMinutes !== undefined
                  ? { playtimeMinutes: incomingMinutes }
                  : {}),
                lastSeenAt: Date.now(),
              },
            ],
            coverArtUrl: entry.coverUrl,
            sizeBytes: entry.sizeBytes,
            sizeRootPath: entry.sizeRootPath,
            sizeDetectedAt: entry.sizeBytes !== undefined ? new Date().toISOString() : undefined,
            lastPlayed:
              syncPlaytime && entry.lastPlayed ? entry.lastPlayed * 1000 : undefined,
          };
          // With playtime sync off, the merge source must not smuggle
          // Epic playtime in through the numeric fields or the link.
          const mergeSource: Game = syncPlaytime
            ? incoming
            : {
                ...incoming,
                playTime: "",
                epicPlaytime: undefined,
                storeLinks: incoming.storeLinks?.map((link) => ({
                  ...link,
                  playtimeMinutes: undefined,
                })),
              };
          // Second pass: link to a row that already carries this title but no
          // Epic id (local import / another store) instead of adding a row.
          // "Separate" link mode disables title matching (exact id only).
          const candidate = separateLinkMode
            ? null
            : pickSameTitleCandidate(
                games,
                incoming,
                (game) =>
                  Boolean(game.epicNamespace && game.epicCatalogItemId) ||
                  Boolean(findStoreLink(game, "epic")),
              );
          if (candidate && !linkedIds.has(candidate.id)) {
            linkedIds.add(candidate.id);
            clearRemoved("epic", candidate.id);
            rememberAchievementTarget(candidate.id, entry);
            linkedPatches.push({
              id: candidate.id,
              patch: applyLinkedStorePatch(
                candidate,
                mergeStoreFields(candidate, [mergeSource]),
                epicLibraryPatch(candidate, entry, syncPlaytime),
              ),
            });
            continue;
          }
          // Tombstone from an earlier grace-period delete: the title is
          // back, so restore the snapshot row (original id and user
          // fields included) merged with the fresh Epic fields.
          const tombstone = listRemoved("epic").find(
            (candidateEntry) =>
              candidateEntry.snapshot.epicNamespace === entry.namespace &&
              candidateEntry.snapshot.epicCatalogItemId === entry.catalogItemId,
          );
          if (tombstone) {
            const restored: Game = {
              ...tombstone.snapshot,
              ...applyLinkedStorePatch(
                tombstone.snapshot,
                mergeStoreFields(tombstone.snapshot, [mergeSource]),
                epicLibraryPatch(tombstone.snapshot, entry, syncPlaytime),
              ),
            };
            newGames.push(restored);
            clearRemoved("epic", tombstone.snapshot.id);
            rememberAchievementTarget(restored.id, entry);
            continue;
          }
          newGames.push(incoming);
          rememberAchievementTarget(incoming.id, entry);
        }
        linkedCount = linkedPatches.length;
        if (linkedPatches.length > 0) patchGames(linkedPatches);
        if (newGames.length > 0) {
          addedCount = newGames.length;
          addGames(newGames);
          if (!silent) {
            showToast(t("settings.epicSyncedNew", { games: result.gamesImported, new: newGames.length }), "success");
          }
        } else if (!silent) {
          showToast(t("settings.epicSyncedAll", { imported: result.gamesImported }), "success");
        }

        const existingPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        for (const entry of visibleEntries) {
          const existingId = `${entry.namespace}-${entry.catalogItemId}`;
          if (!existingEpicIds.has(existingId)) continue;
          const game = games.find(
            (g) => g.epicNamespace === entry.namespace && g.epicCatalogItemId === entry.catalogItemId
          );
          if (!game) continue;
          // Seen again: any grace-period tombstone for this row is done.
          clearRemoved("epic", game.id);
          rememberAchievementTarget(game.id, entry);
          const patch = epicLibraryPatch(game, entry, syncPlaytime);
          if (Object.keys(patch).length > 0) {
            existingPatches.push({ id: game.id, patch });
          }
        }
        if (existingPatches.length > 0) patchGames(existingPatches);

        // Achievements are opt-in (`gamelib-epic-sync-achievements`,
        // default off) and best-effort — a failure must not turn a good
        // library sync into an error.
        if (
          epicToggle("gamelib-epic-sync-achievements", false) &&
          achievementTargets.length > 0 &&
          syncEpicAchievements
        ) {
          try {
            await syncEpicAchievements(achievementTargets);
          } catch (err) {
            warnings.push(String(err));
          }
        }

        // The account no longer lists some owned titles: snapshot the rows
        // this complete sync did not see and hard-delete only on the
        // second consecutive complete-sync miss (tombstone grace). A
        // first miss keeps the row untouched so one flaky page fetch can
        // never wipe user fields.
        const syncedKeys = new Set(
          (result.syncedGames ?? []).map(
            (entry) => `${entry.namespace}:${entry.catalogItemId}`
          )
        );
        const storeGames = games.filter(
          (game) => game.epicNamespace && game.epicCatalogItemId
        );
        const missing = storeGames.filter(
          (game) =>
            !syncedKeys.has(`${game.epicNamespace}:${game.epicCatalogItemId}`)
        );
        if (
          shouldReconcileEpicRemovals({
            libraryComplete: result.libraryComplete,
            cancelled: result.cancelled,
            syncedCount: result.syncedGames?.length ?? 0,
            previousStoreGames: storeGames.length,
            missingCount: missing.length,
          })
        ) {
          snapshotRemovedGames("epic", missing);
          const hardDeleted = missing.filter(
            (game) => bumpMissing("epic", game.id) >= 2,
          );
          if (hardDeleted.length > 0) {
            const missingIds = new Set(hardDeleted.map((game) => game.id));
            removeGames((game) => missingIds.has(game.id));
            const message = t("storeSync.removedMissing", {
              count: hardDeleted.length,
              plural: hardDeleted.length === 1 ? "" : "s",
              store: t("settings.integration.epicGames"),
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
        setEpicSyncResult(resultForStatus);

        setEpicAuth((prev) => ({ ...prev, lastSync: result.lastSync }));
        // Merge `lastSync` into the existing entry instead of rewriting it:
        // right after a login the `epicAuth` closure is still the pre-login
        // value, so a full overwrite would clobber the account metadata the
        // login handler just persisted.
        try {
          const info = JSON.parse(
            localStorage.getItem("gamelib-epic-sync-info") || "{}"
          );
          localStorage.setItem(
            "gamelib-epic-sync-info",
            JSON.stringify({ ...info, lastSync: result.lastSync })
          );
        } catch { /* malformed entry — ignore */ }
      }

      const status = summarizeEpicSyncResult(resultForStatus, {
        warnings,
        newGames: addedCount,
        now: Math.floor(Date.now() / 1000),
      });
      setLastStatus(status);
      saveStoreSyncStatus("epic", status);
      if (!silent) {
        if (result.cancelled) {
          showToast(t("storeSync.cancelled"), "info");
        } else if (!result.success) {
          showToast(
            t("settings.epicSyncFailed", {
              error: result.errors?.[0] ?? t("settings.sync.failed"),
            }),
            "error",
          );
        }
      }
    } catch (err) {
      setEpicSyncResult({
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
      saveStoreSyncStatus("epic", status);
      if (!silent) {
        showToast(t("settings.epicSyncFailed", { error: err }), "error");
      }
    } finally {
      syncInFlight.current = false;
      setIsEpicSyncing(false);
    }
  }

  async function disconnectEpic() {
    try {
      await invoke("epic_logout");
      // Clear the backend ownership set so stale Epic titles stop
      // counting as owned after the account is disconnected.
      invoke("set_epic_owned", { ids: [] }).catch(() => undefined);
      setEpicAuth({ isAuthenticated: false });
      setEpicSyncResult(null);
      setLastStatus(null);
      clearStoreSyncStatus("epic");
      localStorage.removeItem("gamelib-epic-sync-info");
      showToast(t("settings.epicDisconnected"), "info");
      setEpicStaleSession(null);
    } catch (err) {
      showToast(t("settings.failed", { error: err }), "error");
    }
  }

  // One-click recovery from a wiped keychain entry. The Rust side
  // epic_login_with_refresh_token re-exchanges the localStorage
  // refresh_token for fresh tokens.
  async function handleEpicRecover() {
    const stale = epicStaleSession;
    if (!stale) return;
    setIsEpicRecovering(true);
    try {
      const fresh = await invoke<{ accountId: string; displayName?: string }>(
        "epic_login_with_refresh_token",
        {
          refreshToken: stale.refreshToken,
          accountId: stale.accountId,
          displayName: stale.displayName,
        }
      );
      setEpicAuth({
        isAuthenticated: true,
        accountId: fresh.accountId,
        displayName: fresh.displayName,
      });
      localStorage.setItem(
        "gamelib-epic-sync-info",
        JSON.stringify({
          accountId: fresh.accountId,
          displayName: fresh.displayName,
          lastSync: Math.floor(Date.now() / 1000),
        })
      );
      setEpicStaleSession(null);
      showToast(
        t("settings.epicRecovered", { display: fresh.displayName ? ` as ${fresh.displayName}` : "" }),
        "success"
      );
      await handleEpicSync();
    } catch (err) {
      showToast(t("settings.gogRecoveryFailed", { error: err }), "error");
      setEpicStaleSession(null);
      try {
        const raw = localStorage.getItem("gamelib-epic-sync-info");
        if (raw) {
          const info = JSON.parse(raw);
          if (info?.refreshToken) {
            localStorage.setItem(
              "gamelib-epic-sync-info",
              JSON.stringify({
                accountId: info.accountId,
                displayName: info.displayName,
              })
            );
          }
        }
      } catch { /* ignore */ }
    } finally {
      setIsEpicRecovering(false);
    }
  }

  /** Ask the backend to stop the in-flight Epic sync; partial data is kept. */
  async function cancelSync() {
    try {
      await invoke<boolean>("store_sync_cancel", { store: "epic" });
    } catch {
      /* the sync may have finished between the click and the invoke */
    }
  }

  return {
    epicAuth,
    epicSyncResult,
    isEpicLoggingIn,
    isEpicSyncing,
    epicStaleSession,
    isEpicRecovering,
    lastStatus,
    syncProgress,
    handleEpicLogin,
    handleEpicSync,
    cancelSync,
    disconnectEpic,
    handleEpicRecover,
  };
}
