/**
 * Sync results for the non-Steam stores.
 *
 * These stores cannot be authenticated without a browser flow in this build
 * (GOG/Humble/Epic sign-in are WebView capture flows owned by the surfaces
 * workstream). What the local disk *can* answer — what is installed right
 * now — is returned in the exact DTO shapes the Settings tiles consume, so a
 * sync is useful today and simply reports no owned-but-uninstalled titles.
 *
 * No ownership is ever fabricated: `gamesImported` counts real installs, and
 * the auth-required commands answer with an explicit "not configured" error.
 */
import { createSqliteStore } from "../../state/sqliteStore";
import type { EpicSyncResult } from "../../../../src/types/epic";
import type { GogSyncResult } from "../../../../src/types/gog";
import type { HumbleSettings, HumbleSyncResult } from "../../../../src/types/humble";
import type { RockstarSyncResult } from "../../../../src/types/rockstar";
import type { UplaySettings, UplaySyncResult } from "../../../../src/types/uplay";
import { gogOwnedFromGalaxyDb, scanGog } from "./gog";
import { scanEpic } from "./epic";
import { scanHumble } from "./misc";
import { detectRockstarClient, scanRockstarInstalls } from "./rockstar";
import { detectUplayClient, loadUplayCache, scanUplay } from "./uplay";
import { unixNow } from "./types";
import {
  SyncCancelledError,
  reportSyncProgress,
  type SyncJob,
} from "./syncProgress";
import { epicIsAuthenticated } from "../integrations/epicAuth";
import { gogIsAuthenticated } from "../integrations/gogAuth";
import {
  fetchHumbleCloudLibrary,
  humbleIsAuthenticated,
  type HumbleCloudEntitlement,
} from "../integrations/humbleAuth";
import { fetchEpicLibrary } from "../integrations/epicLibrary";
import { fetchGogLibrary } from "../integrations/gogLibrary";

interface StoreSettingsDocument {
  version: number;
  uplay: UplaySettings;
  humble: HumbleSettings;
}

const settingsStore = createSqliteStore<StoreSettingsDocument>({
  domain: "kv",
  document: "store-settings",
  createDefault: () => ({
    version: 1,
    uplay: { importInstalledGames: true, importUninstalledGames: true },
    humble: {
      connectAccount: true,
      ignoreThirdPartyStoreGames: false,
      importThirdPartyDrmFree: false,
      importGeneralLibrary: true,
      importGameExtras: false,
      importTroveGames: false,
      launchViaHumbleApp: false,
    },
  }),
  normalize: (value) => ({
    version: 1,
    uplay: {
      importInstalledGames: value.uplay?.importInstalledGames !== false,
      importUninstalledGames: value.uplay?.importUninstalledGames !== false,
    },
    humble: {
      // Unset means on (the toggle only ever wrote an explicit false);
      // an explicit false is preserved.
      connectAccount: value.humble?.connectAccount !== false,
      ignoreThirdPartyStoreGames: value.humble?.ignoreThirdPartyStoreGames === true,
      importThirdPartyDrmFree: value.humble?.importThirdPartyDrmFree === true,
      importGeneralLibrary: value.humble?.importGeneralLibrary !== false,
      importGameExtras: value.humble?.importGameExtras === true,
      importTroveGames: value.humble?.importTroveGames === true,
      launchViaHumbleApp: value.humble?.launchViaHumbleApp === true,
    },
  }),
});

export function getUplaySettings(): UplaySettings {
  return settingsStore.read().uplay;
}

export function saveUplaySettings(settings: UplaySettings): UplaySettings {
  const normalized: UplaySettings = {
    importInstalledGames: settings?.importInstalledGames !== false,
    importUninstalledGames: settings?.importUninstalledGames !== false,
  };
  settingsStore.update((current) => ({ ...current, uplay: normalized }));
  return normalized;
}

export function getHumbleSettings(): HumbleSettings {
  return settingsStore.read().humble;
}

export function saveHumbleSettings(settings: HumbleSettings): HumbleSettings {
  const current = settingsStore.read().humble;
  const normalized: HumbleSettings = {
    // A partial settings blob must not silently turn account sync off:
    // keep the stored value when the caller did not send a boolean.
    connectAccount:
      typeof settings?.connectAccount === "boolean"
        ? settings.connectAccount
        : current.connectAccount,
    ignoreThirdPartyStoreGames:
      settings?.ignoreThirdPartyStoreGames ?? current.ignoreThirdPartyStoreGames,
    importThirdPartyDrmFree:
      settings?.importThirdPartyDrmFree ?? current.importThirdPartyDrmFree,
    importGeneralLibrary: settings?.importGeneralLibrary !== false,
    importGameExtras: settings?.importGameExtras === true,
    importTroveGames: settings?.importTroveGames === true,
    launchViaHumbleApp: settings?.launchViaHumbleApp === true,
  };
  settingsStore.update((store) => ({ ...store, humble: normalized }));
  return normalized;
}

/** `gog_sync_library`: account library when connected, plus local installs. */
export async function syncGogLibrary(
  job?: SyncJob | null,
): Promise<GogSyncResult> {
  const scan = await scanGog();
  const installedById = new Map(
    scan.installs.map((install) => [install.storeId, install] as const),
  );
  const errors = [...scan.errors];

  const syncedById = new Map<string, GogSyncResult["syncedGames"][number]>();

  const owned = await gogOwnedFromGalaxyDb();
  for (const entry of owned) {
    syncedById.set(entry.gameId, {
      id: `gog-${entry.gameId}`,
      title: entry.title,
      gogGameId: entry.gameId,
      isInstalled: installedById.has(entry.gameId),
      installPath: installedById.get(entry.gameId)?.exePath ?? undefined,
      installDir: installedById.get(entry.gameId)?.installDir ?? undefined,
      sizeBytes: installedById.get(entry.gameId)?.sizeBytes,
      sizeRootPath: installedById.get(entry.gameId)?.installDir ?? undefined,
    });
  }

  let cancelled = job?.cancelled === true;
  let libraryComplete = false;
  const warnings: string[] = [];

  if (!cancelled && gogIsAuthenticated()) {
    try {
      const cloud = await fetchGogLibrary(job);
      errors.push(...cloud.errors);
      // Non-fatal cloud/metadata messages are repeated under `warnings` so a
      // successful sync can still show them without looking failed.
      warnings.push(...cloud.errors);
      for (const game of cloud.games) {
        const installed = installedById.get(game.gogGameId);
        const local = syncedById.get(game.gogGameId);
        syncedById.set(game.gogGameId, {
          ...local,
          ...game,
          title: game.title || local?.title || `GOG Game ${game.gogGameId}`,
          isInstalled: Boolean(installed),
          installPath: installed?.exePath ?? undefined,
          installDir: installed?.installDir ?? undefined,
          sizeBytes: installed?.sizeBytes,
          sizeRootPath: installed?.installDir ?? undefined,
        });
      }
      // An empty owned list means the cloud read cannot be trusted as complete.
      libraryComplete = cloud.games.length > 0 && cloud.libraryComplete;
    } catch (error) {
      if (error instanceof SyncCancelledError) {
        cancelled = true;
      } else {
        errors.push(
          `GOG account library could not be fetched: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  } else if (!cancelled && !scan.available) {
    errors.push(
      "GOG is not installed and no account is connected — connect your GOG account in Settings to import owned games.",
    );
  }

  for (const install of scan.installs) {
    if (syncedById.has(install.storeId)) continue;
    syncedById.set(install.storeId, {
      id: `gog-${install.storeId}`,
      title: install.name,
      gogGameId: install.storeId,
      isInstalled: true,
      installPath: install.exePath ?? undefined,
      installDir: install.installDir ?? undefined,
      sizeBytes: install.sizeBytes,
      sizeRootPath: install.installDir ?? undefined,
    });
  }

  // A cancel that lands at the very end must not be reported as a complete sync.
  if (job?.cancelled) {
    cancelled = true;
    libraryComplete = false;
  }

  const syncedGames = [...syncedById.values()];
  reportSyncProgress("gog", "finishing", syncedGames.length, syncedGames.length);
  return {
    success: !cancelled,
    gamesImported: syncedGames.length,
    // The local scan does not count de-duplicated rows; kept at 0 like before.
    gamesSkipped: 0,
    errors,
    lastSync: unixNow(),
    syncedGames,
    warnings: cancelled
      ? [...errors]
      : warnings.length > 0
        ? warnings
        : undefined,
    cancelled: cancelled ? true : undefined,
    libraryComplete,
  };
}

/** `epic_sync_library`: account library when connected, plus local installs. */
export async function syncEpicLibrary(
  job?: SyncJob | null,
): Promise<EpicSyncResult> {
  const scan = await scanEpic();
  const errors = [...scan.errors];
  const syncedById = new Map<string, EpicSyncResult["syncedGames"][number]>();

  for (const install of scan.installs) {
    const key = `${install.namespace ?? ""}:${install.catalogItemId ?? install.storeId}`;
    syncedById.set(key, {
      id: `epic-${install.namespace ?? "unknown"}-${install.catalogItemId ?? install.storeId}`,
      title: install.name,
      namespace: install.namespace ?? "",
      catalogItemId: install.catalogItemId ?? "",
      isInstalled: install.installed,
      installPath: install.exePath ?? undefined,
      sizeBytes: install.sizeBytes,
      sizeRootPath: install.installDir ?? undefined,
    });
  }

  let cancelled = job?.cancelled === true;
  let libraryComplete = false;
  const warnings: string[] = [];

  if (!cancelled && epicIsAuthenticated()) {
    try {
      const cloud = await fetchEpicLibrary(job);
      errors.push(...cloud.errors);
      warnings.push(...cloud.errors);
      for (const game of cloud.games) {
        const key = `${game.namespace}:${game.catalogItemId}`;
        const local = syncedById.get(key);
        syncedById.set(key, {
          ...local,
          ...game,
          title: game.title || local?.title || game.catalogItemId,
          isInstalled: Boolean(local?.isInstalled),
          installPath: local?.installPath,
          sizeBytes: local?.sizeBytes,
          sizeRootPath: local?.sizeRootPath,
        });
      }
      // A truncated cursor walk (50-page cap) must not read as complete —
      // the renderer would reconcile the missing tail as removed games.
      libraryComplete = cloud.libraryComplete && cloud.games.length > 0;
    } catch (error) {
      if (error instanceof SyncCancelledError) {
        cancelled = true;
      } else {
        errors.push(
          `Epic account library could not be fetched: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  } else if (!cancelled && !scan.available) {
    errors.push(
      "Epic Games Launcher is not installed and no account is connected — connect your Epic account in Settings to import owned games.",
    );
  }

  // A cancel that lands at the very end must not be reported as a complete sync.
  if (job?.cancelled) {
    cancelled = true;
    libraryComplete = false;
  }

  const syncedGames = [...syncedById.values()];
  reportSyncProgress("epic", "finishing", syncedGames.length, syncedGames.length);
  return {
    success: !cancelled,
    gamesImported: syncedGames.length,
    // The local scan does not count de-duplicated rows; kept at 0 like before.
    gamesSkipped: 0,
    errors,
    lastSync: unixNow(),
    syncedGames,
    warnings: cancelled
      ? [...errors]
      : warnings.length > 0
        ? warnings
        : undefined,
    cancelled: cancelled ? true : undefined,
    libraryComplete,
  };
}

/** `uplay_sync_library`: registry installs + product-cache library. */
export async function syncUplayLibrary(): Promise<UplaySyncResult> {
  // Client probe, install scan and cache parse are independent walks
  // (the cache payload itself is memoized across the scan/sync reads).
  const [client, scan, cache] = await Promise.all([
    detectUplayClient(),
    scanUplay(),
    loadUplayCache().catch(() => null),
  ]);
  const settings = getUplaySettings();
  const errors = [...scan.errors, ...(cache?.errors ?? [])];
  if (!client.clientInstalled) {
    errors.push(
      "Ubisoft Connect is not installed — install the client, sign in once, then sync again.",
    );
  }

  const syncedById = new Map<string, UplaySyncResult["syncedGames"][number]>();
  const installedIds = new Set(scan.installs.map((install) => install.storeId));

  if (settings.importInstalledGames) {
    for (const install of scan.installs) {
      const extra = install.extra ?? {};
      syncedById.set(install.storeId, {
        id: `uplay-${install.storeId}`,
        title: install.name,
        uplayId: install.storeId,
        isInstalled: true,
        installDir: install.installDir ?? undefined,
        backgroundImage: typeof extra.backgroundImage === "string" ? extra.backgroundImage : undefined,
        coverImage: typeof extra.coverImage === "string" ? extra.coverImage : undefined,
        iconImage: typeof extra.iconImage === "string" ? extra.iconImage : undefined,
        sizeBytes: install.sizeBytes,
        sizeRootPath: install.installDir ?? undefined,
      });
    }
  }

  // Owned-but-not-installed titles come from the product cache. DLC,
  // third-party-platform entries and entries without a start executable
  // were already filtered by the cache parser; ownership (when readable)
  // narrows the list to what this account actually owns. Favourites/hidden
  // parsed from the client settings ride along on the cache products but
  // have no field on `UplaySyncedGame` yet, so they cannot be forwarded.
  if (settings.importUninstalledGames && cache) {
    for (const product of cache.products) {
      if (installedIds.has(product.id)) continue;
      if (
        cache.ownedIds &&
        !cache.ownedIds.has(product.id) &&
        !cache.ownedIds.has(product.installId)
      ) {
        continue;
      }
      syncedById.set(product.id, {
        id: `uplay-${product.id}`,
        title: product.name,
        uplayId: product.id,
        isInstalled: false,
        backgroundImage: product.backgroundImage,
        coverImage: product.coverImage,
        iconImage: product.iconImage,
      });
    }
  }

  const syncedGames = [...syncedById.values()];
  return {
    success: true,
    gamesImported: syncedGames.length,
    gamesSkipped: cache?.filteredCount ?? 0,
    errors,
    lastSync: unixNow(),
    clientInstalled: client.clientInstalled,
    clientPath: client.clientPath,
    syncedGames,
  };
}

/** `rockstar_sync_library`: pure local scan (no cloud library exists). */
export async function syncRockstarLibrary(): Promise<RockstarSyncResult> {
  // Probe and install scan concurrently; the installs-only scan avoids the
  // extra client probe `scanRockstar` would run for its `available` flag.
  const [client, scan] = await Promise.all([
    detectRockstarClient(),
    scanRockstarInstalls(),
  ]);
  const errors = [...scan.errors];
  if (!client.clientInstalled) {
    errors.push(
      "Rockstar Games Launcher is not installed — install it, then sync again.",
    );
  }

  return {
    success: true,
    gamesImported: scan.installs.length,
    gamesSkipped: 0,
    errors,
    lastSync: unixNow(),
    clientInstalled: client.clientInstalled,
    clientPath: client.clientPath,
    syncedGames: scan.installs.map((install) => ({
      id: `rockstar-${install.storeId}`,
      title: install.name,
      titleId: install.storeId,
      isInstalled: true,
      installPath: install.exePath ?? undefined,
      installDir: install.installDir ?? undefined,
      iconPath:
        typeof install.extra?.iconPath === "string" ? install.extra.iconPath : undefined,
      sizeBytes: install.sizeBytes,
      sizeRootPath: install.installDir ?? undefined,
    })),
  };
}

/** True when a third-party-store key entitlement matches a DRM-free product. */
function humbleHasThirdPartyKey(
  product: HumbleCloudEntitlement,
  keyItems: HumbleCloudEntitlement[],
): boolean {
  const title = product.title;
  if (!title) return false;
  const escape = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return keyItems.some((item) => {
    if (!item.title) return false;
    return (
      item.title.toLowerCase() === title.toLowerCase() ||
      new RegExp(`${escape}.+\\skey$`, "i").test(item.title) ||
      new RegExp(`${escape}.*\\s\\(?steam\\)?$`, "i").test(item.title) ||
      item.title.toLowerCase().endsWith(title.toLowerCase())
    );
  });
}

/**
 * `humble_sync_library`: cloud entitlements (via the auth webview session)
 * merged with local Humble App installs. Any cloud failure falls back to
 * the local scan alone — it never regresses below the old behaviour.
 */
export async function syncHumbleLibrary(): Promise<HumbleSyncResult> {
  const settings = getHumbleSettings();
  const scan = await scanHumble();
  const errors = [...scan.errors];

  // Local rows keep the bare `machineName` id existing library games were
  // imported under; cloud rows use `{machine_name}_{human_name}` and merge
  // onto a local row by `contentId` (the former machine_name) when present.
  const syncedById = new Map<string, HumbleSyncResult["syncedGames"][number]>();
  const localByMachine = new Map<string, HumbleSyncResult["syncedGames"][number]>();
  for (const install of scan.installs) {
    const row: HumbleSyncResult["syncedGames"][number] = {
      id: `humble-${install.storeId}`,
      title: install.name,
      humbleGameId: install.storeId,
      isTrove: false,
      isInstalled: true,
      installPath: install.exePath ?? undefined,
      installDir: install.installDir ?? undefined,
      sizeBytes: install.sizeBytes,
      sizeRootPath: install.installDir ?? undefined,
      isExtra: false,
    };
    syncedById.set(install.storeId, row);
    localByMachine.set(install.storeId, row);
  }

  let cloudAttempted = false;
  let cloudFailed = false;
  let cloudOk = false;
  if (settings.connectAccount && humbleIsAuthenticated()) {
    cloudAttempted = true;
    try {
      const cloud = await fetchHumbleCloudLibrary();
      cloudOk = true;
      if (settings.importGeneralLibrary) {
        const drmFree = cloud.items.filter(
          (item) => item.type === "download_drm_free" && item.contentId && item.title,
        );
        const keyItems = cloud.items.filter(
          (item) => item.itemType === "content-entitlement" && item.type !== "download_drm_free",
        );
        const purchasesWithKeys = new Set(
          keyItems.map((item) => item.productEntitlementId).filter(Boolean),
        );
        const seenTitles = new Set<string>();
        let skippedThirdParty = 0;
        for (const product of drmFree) {
          if (seenTitles.has(product.title)) continue;
          seenTitles.add(product.title);
          if (
            settings.ignoreThirdPartyStoreGames &&
            !settings.importThirdPartyDrmFree &&
            product.productEntitlementId &&
            purchasesWithKeys.has(product.productEntitlementId) &&
            humbleHasThirdPartyKey(product, keyItems)
          ) {
            skippedThirdParty += 1;
            continue;
          }
          const local = localByMachine.get(product.contentId);
          if (local) {
            // Already emitted as the bare-id local row above — no duplicate.
            continue;
          }
          const cloudId = `${product.contentId}_${product.title}`;
          if (syncedById.has(cloudId)) continue;
          syncedById.set(cloudId, {
            id: `humble-${cloudId}`,
            title: product.title,
            humbleGameId: cloudId,
            isTrove: false,
            isInstalled: false,
            isExtra: false,
          });
        }
        if (skippedThirdParty > 0) {
          errors.push(
            `Humble cloud: skipped ${skippedThirdParty} DRM-free titles that also have a third-party store key.`,
          );
        }
        // Per-purchase platform availability lives on detail pages (one
        // request per purchase); without it, titles with no Windows
        // download cannot be told apart. Only warn when the user asked
        // for that filtering, so a plain successful sync stays quiet.
        if (settings.ignoreThirdPartyStoreGames && drmFree.length > 0) {
          errors.push(
            `Humble cloud: per-purchase platform checks were skipped for ${drmFree.length} purchases — titles without a Windows download may be included.`,
          );
        }
      }
      if (settings.importGameExtras) {
        errors.push(
          "Humble cloud: game extras (soundtracks, artbooks) are not available on the redesigned humblebundle.com — extras were skipped.",
        );
      }
      if (settings.importTroveGames) {
        errors.push(
          "Humble cloud: Trove (Vault) import is not available in this build — Trove games were skipped.",
        );
      }
    } catch (error) {
      cloudFailed = true;
      errors.push(
        `Humble cloud library could not be fetched (${error instanceof Error ? error.message : String(error)}) — showing locally installed Humble App games only.`,
      );
    }
  }

  const syncedGames = [...syncedById.values()];
  const success = syncedGames.length > 0 || scan.available || cloudOk;
  if (!success) {
    if (!settings.connectAccount) {
      errors.push(
        "Humble account sync is disabled and no Humble App installs were found — enable “Connect account” or install the Humble App.",
      );
    } else if (!humbleIsAuthenticated() && !cloudAttempted) {
      errors.push(
        "Connect your Humble account (or install the Humble App) to import your Humble library.",
      );
    } else if (!cloudFailed) {
      errors.push("No Humble games were found in your account or on this machine.");
    }
  }

  return {
    success,
    gamesImported: syncedGames.length,
    gamesSkipped: 0,
    errors,
    lastSync: unixNow(),
    syncedGames,
  };
}
