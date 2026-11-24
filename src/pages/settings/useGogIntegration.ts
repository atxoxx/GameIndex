import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useToast } from "../../context/ToastContext";
import { useGameActions } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import {
  clearStoreSyncStatus,
  loadStoreSyncStatus,
  saveStoreSyncStatus,
} from "../../sync/stores/syncStatus";
import { useStoreSyncProgress } from "../../sync/stores/useStoreSyncProgress";
import { formatPlayTime, formatSyncedPlayTime, type Game } from "../../types/game";
import type { GogAuthState, GogSyncedGame, GogSyncResult } from "../../types/gog";
import type { StoredStoreSyncStatus } from "../../types/storeSync";
import {
  applyLinkedStorePatch,
  mergeStoreFields,
  pickSameTitleCandidate,
} from "../../utils/storeIdentity";

/** See `shouldReconcileEpicRemovals` — same guard, GOG's own identifiers. */
export interface GogRemovalGuard {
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
 */
function gogLibraryPatch(game: Game, entry: GogSyncedGame): Partial<Game> {
  const patch: Partial<Game> = {};
  if (!game.gogGameId) patch.gogGameId = entry.gogGameId;
  if (game.installed !== entry.isInstalled) patch.installed = entry.isInstalled;
  if (entry.installPath && entry.installPath !== game.path) patch.path = entry.installPath;
  if (entry.sizeBytes !== undefined) {
    patch.sizeBytes = entry.sizeBytes;
    patch.sizeRootPath = entry.sizeRootPath;
    patch.sizeDetectedAt = new Date().toISOString();
  }
  const syncedLastPlayed = entry.lastPlayed ? entry.lastPlayed * 1000 : undefined;
  if (syncedLastPlayed && (!game.lastPlayed || syncedLastPlayed > game.lastPlayed)) {
    patch.lastPlayed = syncedLastPlayed;
  }
  // Store playtime is authoritative: overwrite whatever value the game was
  // imported with. A store reporting no playtime leaves the existing value
  // alone rather than blanking it to "0h".
  const syncedPlayTime = formatSyncedPlayTime(entry.playtimeMinutes);
  if (syncedPlayTime && game.playTime !== syncedPlayTime) {
    patch.playTime = syncedPlayTime;
  }
  if (
    entry.playtimeMinutes !== undefined &&
    entry.playtimeMinutes > 0 &&
    game.gogPlaytime !== entry.playtimeMinutes
  ) {
    patch.gogPlaytime = entry.playtimeMinutes;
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
    try {
      const result: GogSyncResult = await invoke("gog_sync_library");
      setGogSyncResult(result);
      warnings.push(...(result.warnings ?? []));
      if (result.success) {
        // `errors` are non-fatal when `success` is true (pages/metadata that
        // failed); they belong in the warnings disclosure, not the error.
        warnings.push(...(result.errors ?? []));
        const games = getGames();
        const existingGogIds = new Set(
          games.filter((gm) => gm.gogGameId).map((gm) => gm.gogGameId)
        );
        const newGames: Game[] = [];
        const linkedPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        const linkedIds = new Set<string>();
        for (const entry of result.syncedGames ?? []) {
          if (existingGogIds.has(entry.gogGameId)) continue;
          const incoming: Game = {
            id: entry.id,
            name: entry.title,
            path: entry.installPath ?? "",
            platform: "GOG",
            installed: entry.isInstalled,
            playTime: formatPlayTime(entry.playtimeMinutes ?? 0),
            addedAt: Date.now(),
            gogGameId: entry.gogGameId,
            gogPlaytime: entry.playtimeMinutes,
            coverArtUrl: entry.coverUrl,
            sizeBytes: entry.sizeBytes,
            sizeRootPath: entry.sizeRootPath,
            sizeDetectedAt:
              entry.sizeBytes !== undefined ? new Date().toISOString() : undefined,
            lastPlayed: entry.lastPlayed ? entry.lastPlayed * 1000 : undefined,
          };
          // Second pass: link to a row that already carries this title but no
          // GOG id (local import / another store) instead of adding a row.
          const candidate = pickSameTitleCandidate(
            games,
            incoming,
            (game) => Boolean(game.gogGameId),
          );
          if (candidate && !linkedIds.has(candidate.id)) {
            linkedIds.add(candidate.id);
            linkedPatches.push({
              id: candidate.id,
              patch: applyLinkedStorePatch(
                candidate,
                mergeStoreFields(candidate, [incoming]),
                gogLibraryPatch(candidate, entry),
              ),
            });
            continue;
          }
          newGames.push(incoming);
        }
        if (linkedPatches.length > 0) patchGames(linkedPatches);

        const existingPatches: Array<{ id: string; patch: Partial<Game> }> = [];
        for (const entry of result.syncedGames ?? []) {
          if (!existingGogIds.has(entry.gogGameId)) continue;
          const game = games.find((g) => g.gogGameId === entry.gogGameId);
          if (!game) continue;
          const patch = gogLibraryPatch(game, entry);
          if (Object.keys(patch).length > 0) {
            existingPatches.push({ id: game.id, patch });
          }
        }
        if (existingPatches.length > 0) patchGames(existingPatches);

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

        // Titles GOG no longer reports are removed, behind the completeness
        // guards — a partial page fetch must never wipe the library.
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
          const missingIds = new Set(missing.map((game) => game.id));
          removeGames((game) => missingIds.has(game.id));
          const message = t("storeSync.removedMissing", {
            count: missing.length,
            plural: missing.length === 1 ? "" : "s",
            store: t("settings.integration.gogGalaxy"),
          });
          warnings.push(message);
          showToast(message, "info");
        }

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

      const status = summarizeGogSyncResult(result, {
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
