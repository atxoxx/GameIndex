/**
 * Beta store integrations (Battle.net, EA app, Xbox, itch.io).
 *
 * These four share one wire protocol with the renderer
 * (`src/pages/settings/useBetaIntegration.ts`): `<key>_is_authenticated`,
 * `<key>_get_settings`, `<key>_save_settings`, `<key>_start_login`,
 * `<key>_sync_library`, `<key>_logout`.
 *
 * Sign-in runs through the embedded auth window (`betaAuth.ts`). Sync is
 * local-first: the scanners in `features/stores/misc.ts` read each client's
 * own install database/registry, and where an account path exists it is
 * merged on top — itch.io's official API when an API key is stored, Xbox
 * TitleHub play history when the token chain produced a token. Cloud
 * failures degrade to the local scan with a warning in the sync note;
 * nothing is fabricated.
 */
import {
  betaLogout,
  betaStartLogin,
  clearStoredItchApiKey,
  getStoredItchApiKey,
  getXboxAuthorization,
  hasStoredItchApiKey,
  signXboxRequest,
  storeItchApiKey,
} from "./betaAuth";
import { httpText } from "../../lib/http";
import { fetchItchOwnedGamesViaApi } from "../itch/browse";
import { createSqliteStore } from "../../state/sqliteStore";
import {
  scanBattlenet,
  scanEa,
  scanItch,
  scanXbox,
} from "../stores/misc";
import type { DetectedInstall, StoreScanResult } from "../stores/types";

export type BetaKey = "battlenet" | "ea" | "xbox" | "itch";

export const BETA_KEYS: BetaKey[] = ["battlenet", "ea", "xbox", "itch"];

const DISPLAY_NAMES: Record<BetaKey, string> = {
  battlenet: "Battle.net",
  ea: "EA app",
  xbox: "Xbox / Microsoft Store",
  itch: "itch.io",
};

const scanners: Record<BetaKey, () => Promise<StoreScanResult>> = {
  battlenet: scanBattlenet,
  ea: scanEa,
  xbox: scanXbox,
  itch: scanItch,
};

export interface BetaSettings {
  connectAccount: boolean;
  importInstalledGames: boolean;
  importUninstalledGames: boolean;
  /**
   * itch.io API key. Write-only from the renderer's perspective: present in
   * `save_settings` payloads, stored encrypted via `secureDocument` (see
   * `betaAuth`), and never persisted in this settings document nor returned
   * by `getBetaSettings` — `hasApiKey` reports presence instead.
   */
  apiKey?: string;
  /** True when an itch.io API key is stored encrypted. Derived, not persisted. */
  hasApiKey?: boolean;
}

const DEFAULT_SETTINGS: BetaSettings = {
  connectAccount: true,
  importInstalledGames: true,
  importUninstalledGames: true,
};

interface BetaSession {
  username: string;
  loggedInAt: number;
  lastSync?: number;
}

interface BetaRecord {
  session: BetaSession | null;
  settings: BetaSettings;
}

interface BetaDocument {
  stores: Partial<Record<BetaKey, BetaRecord>>;
}

const store = createSqliteStore<BetaDocument>({
  domain: "kv",
  document: "beta-integrations",
  createDefault: () => ({ stores: {} }),
  normalize: (doc) => {
    if (!doc.stores || typeof doc.stores !== "object") doc.stores = {};
    // The itch.io API key must never live in this plaintext document.
    for (const rec of Object.values(doc.stores)) {
      if (rec?.settings) {
        delete rec.settings.apiKey;
        delete rec.settings.hasApiKey;
      }
    }
    return doc;
  },
});

function record(key: BetaKey): BetaRecord {
  return store.read().stores[key] ?? { session: null, settings: { ...DEFAULT_SETTINGS } };
}

function write(key: BetaKey, next: BetaRecord): void {
  store.update((doc) => {
    doc.stores[key] = next;
    return doc;
  });
}

export function getBetaSettings(key: BetaKey): BetaSettings {
  const settings: BetaSettings = { ...DEFAULT_SETTINGS, ...record(key).settings };
  // Never expose a stored API key (or a stale persisted copy of the flag).
  delete settings.apiKey;
  delete settings.hasApiKey;
  if (key === "itch") {
    settings.hasApiKey = hasStoredItchApiKey();
  }
  return settings;
}

export function saveBetaSettings(key: BetaKey, patch: unknown): BetaSettings {
  const incoming = (patch ?? {}) as Partial<BetaSettings>;
  const next: BetaSettings = {
    connectAccount:
      typeof incoming.connectAccount === "boolean"
        ? incoming.connectAccount
        : DEFAULT_SETTINGS.connectAccount,
    importInstalledGames:
      typeof incoming.importInstalledGames === "boolean"
        ? incoming.importInstalledGames
        : DEFAULT_SETTINGS.importInstalledGames,
    importUninstalledGames:
      typeof incoming.importUninstalledGames === "boolean"
        ? incoming.importUninstalledGames
        : DEFAULT_SETTINGS.importUninstalledGames,
  };
  // itch.io API key: only an explicitly present `apiKey` field touches the
  // encrypted secret (non-empty stores it, empty string clears it). Toggle
  // saves omit the field entirely and must leave a stored key untouched.
  if (key === "itch" && Object.prototype.hasOwnProperty.call(incoming, "apiKey")) {
    if (typeof incoming.apiKey === "string" && incoming.apiKey.trim()) {
      storeItchApiKey(incoming.apiKey);
    } else if (incoming.apiKey === "") {
      clearStoredItchApiKey();
    }
  }
  write(key, { ...record(key), settings: next });
  return getBetaSettings(key);
}

export function isBetaAuthenticated(key: BetaKey): boolean {
  return record(key).session !== null;
}

interface BetaSessionResult {
  username: string;
  loggedInAt: number;
  beta: true;
}

export async function startBetaLogin(key: BetaKey): Promise<BetaSessionResult> {
  const auth = await betaStartLogin(key);
  const now = Math.floor(auth.loggedInAt / 1000);
  const username = `${DISPLAY_NAMES[key]} account`;
  write(key, { ...record(key), session: { username, loggedInAt: now } });
  return { username, loggedInAt: now, beta: true };
}

export function logoutBeta(key: BetaKey): void {
  betaLogout(key);
  write(key, { ...record(key), session: null });
}

export interface BetaSyncedGame {
  id: string;
  title: string;
  storeGameId?: string;
  isInstalled: boolean;
  installPath?: string;
  coverUrl?: string;
  playtimeMinutes?: number;
  lastPlayed?: number;
}

export interface BetaSyncResult {
  success: boolean;
  gamesImported: number;
  gamesSkipped: number;
  errors: string[];
  lastSync: number;
  syncedGames: BetaSyncedGame[];
  note?: string;
}

function toSyncedGame(key: BetaKey, install: DetectedInstall): BetaSyncedGame {
  return {
    id: `${key}-${install.storeId}`,
    title: install.name,
    storeGameId: install.storeId,
    isInstalled: install.installed,
    installPath: install.exePath ?? install.installDir ?? undefined,
  };
}

/** One TitleHub play-history entry, before merging with the local scan. */
interface XboxCloudGame {
  game: BetaSyncedGame;
  titleId: string;
  pfn?: string;
  productId?: string;
}

/**
 * Xbox cloud library via TitleHub play history
 * (`GET /users/xuid(<xuid>)/titles/titlehistory/decoration/detail,image,scid`,
 * OpenXbox `TitlehubProvider` shape). Signed per-request like the Nexorious
 * #752 spike found necessary. Returns null (with a warning appended) on any
 * failure so sync falls back to the local XboxGames scan unchanged.
 *
 * Deliberately NOT implemented here:
 *  - `collections.mp.microsoft.com/.../b2bLicensePreview` (owned-but-unplayed):
 *    the spike confirmed only an empty `200`; the non-empty item shape and
 *    the required catalog ProductId→title resolution remain unverified.
 *  - Achievements: the beta sync DTO (`BetaSyncedGame`) has no achievements
 *    channel, so fetching them would produce data nothing can consume.
 */
async function fetchXboxCloudGames(
  warnings: string[],
): Promise<XboxCloudGame[] | null> {
  try {
    const authorization = await getXboxAuthorization("http://xboxlive.com");
    if (!authorization) {
      warnings.push(
        "Xbox account import is unavailable (no usable sign-in token) — showing locally installed games only.",
      );
      return null;
    }
    const url =
      `https://titlehub.xboxlive.com/users/xuid(${authorization.xuid})` +
      "/titles/titlehistory/decoration/detail,image,scid?maxItems=2000";
    const signature = signXboxRequest(
      "GET",
      url,
      "",
      authorization.authorizationHeader,
    );
    const response = await httpText(url, {
      headers: {
        authorization: authorization.authorizationHeader,
        signature,
        accept: "application/json",
        "x-xbl-contract-version": "2",
        "x-xbl-client-name": "XboxApp",
        "x-xbl-client-type": "UWA",
        "x-xbl-client-version": "39.39.22001.0",
      },
      timeoutMs: 30_000,
      maxBytes: 16 * 1024 * 1024,
    });
    if (response.status < 200 || response.status >= 300) {
      warnings.push(
        `Xbox account import failed (HTTP ${response.status}) — showing locally installed games only.`,
      );
      return null;
    }
    let payload: { titles?: unknown };
    try {
      payload = JSON.parse(response.text) as { titles?: unknown };
    } catch {
      warnings.push(
        "Xbox account import returned an unreadable response — showing locally installed games only.",
      );
      return null;
    }
    const titles = Array.isArray(payload.titles) ? payload.titles : [];
    const games: XboxCloudGame[] = [];
    for (const entry of titles as Array<Record<string, unknown>>) {
      const title = typeof entry.name === "string" ? entry.name.trim() : "";
      const titleId =
        entry.titleId === undefined || entry.titleId === null
          ? ""
          : String(entry.titleId);
      if (!title || !titleId) continue;

      const detail = entry.detail as
        | { availabilities?: Array<Record<string, unknown>> }
        | undefined;
      let productId: string | undefined;
      if (Array.isArray(detail?.availabilities)) {
        for (const availability of detail.availabilities) {
          const candidate = availability.ProductId ?? availability.productId;
          if (candidate !== undefined && candidate !== null && String(candidate)) {
            productId = String(candidate);
            break;
          }
        }
      }

      let lastPlayed: number | undefined;
      const history = entry.titleHistory as
        | { lastTimePlayed?: unknown }
        | undefined;
      if (typeof history?.lastTimePlayed === "string") {
        const millis = Date.parse(history.lastTimePlayed);
        // Guard the zero-time sentinel ("0001-01-01T…") TitleHub emits.
        if (Number.isFinite(millis) && millis > 0) {
          lastPlayed = Math.floor(millis / 1000);
        }
      }

      const images = Array.isArray(entry.images)
        ? (entry.images as Array<Record<string, unknown>>)
        : [];
      const displayImage =
        typeof entry.displayImage === "string" ? entry.displayImage : "";
      const firstImageUrl =
        typeof images[0]?.url === "string" ? images[0].url : "";
      const coverUrl = displayImage || firstImageUrl || undefined;

      games.push({
        titleId,
        pfn: typeof entry.pfn === "string" ? entry.pfn : undefined,
        productId,
        game: {
          id: `xbox-${titleId}`,
          title,
          storeGameId: titleId,
          isInstalled: false,
          coverUrl,
          lastPlayed,
        },
      });
    }
    return games;
  } catch (error) {
    warnings.push(
      `Xbox account import failed (${
        error instanceof Error ? error.message : String(error)
      }) — showing locally installed games only.`,
    );
    return null;
  }
}

export async function syncBetaLibrary(key: BetaKey): Promise<BetaSyncResult> {
  const current = record(key);
  if (!current.session) {
    throw new Error(`Connect ${DISPLAY_NAMES[key]} first.`);
  }

  const now = Math.floor(Date.now() / 1000);
  const settings = { ...DEFAULT_SETTINGS, ...current.settings };
  if (!settings.connectAccount) {
    write(key, { ...current, session: { ...current.session, lastSync: now } });
    return {
      success: true,
      gamesImported: 0,
      gamesSkipped: 0,
      errors: [],
      lastSync: now,
      syncedGames: [],
      note: `${DISPLAY_NAMES[key]} is disconnected in Settings.`,
    };
  }

  const scan = await scanners[key]();
  const synced: BetaSyncedGame[] = [];
  let skipped = 0;
  // Cloud failures are warnings (surfaced via `note`), not `errors`: the
  // local-scan fallback must still import local games, which the renderer
  // only does for a successful result.
  const warnings: string[] = [];

  let note =
    scan.installs.length === 0
      ? `No ${DISPLAY_NAMES[key]} games were found on this PC.`
      : "Only locally installed games can be detected without an account sign-in.";

  /** Apply the import toggles to one local install; returns the pushed entry. */
  function pushLocalInstall(install: DetectedInstall): BetaSyncedGame | null {
    if (install.installed && !settings.importInstalledGames) {
      skipped += 1;
      return null;
    }
    if (!install.installed && !settings.importUninstalledGames) {
      skipped += 1;
      return null;
    }
    if (!install.installed && !install.installDir && !install.exePath) {
      // An uninstalled entry with no identity cannot be imported usefully.
      skipped += 1;
      return null;
    }
    const entry = toSyncedGame(key, install);
    synced.push(entry);
    return entry;
  }

  function applyLocalScan(): void {
    for (const install of scan.installs) pushLocalInstall(install);
  }

  if (key === "itch" && getStoredItchApiKey()) {
    try {
      const feed = await fetchItchOwnedGamesViaApi(getStoredItchApiKey() as string);
      const localIndexByStoreId = new Map<string, number>();
      scan.installs.forEach((install, index) => {
        const storeKey = install.storeId.toLowerCase();
        if (!localIndexByStoreId.has(storeKey)) localIndexByStoreId.set(storeKey, index);
      });
      const usedLocal = new Set<number>();
      for (const apiGame of feed.games) {
        const localIndex = localIndexByStoreId.get(apiGame.id.toLowerCase());
        if (localIndex !== undefined) {
          usedLocal.add(localIndex);
          const local = scan.installs[localIndex];
          const entry = pushLocalInstall(local);
          if (entry && apiGame.coverUrl) entry.coverUrl = apiGame.coverUrl;
        } else {
          // Owned via the account but not installed here (butler.db has no
          // copy): gated by the uninstalled-import toggle, like any other
          // uninstalled entry, despite having no install path.
          if (!settings.importUninstalledGames) {
            skipped += 1;
            continue;
          }
          synced.push({
            id: `itch-${apiGame.id}`,
            title: apiGame.title,
            storeGameId: apiGame.id,
            isInstalled: false,
            coverUrl: apiGame.coverUrl ?? undefined,
          });
        }
      }
      // Installed copies the account list did not mention still import.
      scan.installs.forEach((install, index) => {
        if (!usedLocal.has(index)) pushLocalInstall(install);
      });
      note =
        "itch.io library imported from your account; locally installed copies keep their install paths.";
    } catch (error) {
      warnings.push(
        `itch.io account import failed (${
          error instanceof Error ? error.message : String(error)
        }) — showing locally installed games only.`,
      );
      applyLocalScan();
    }
  } else if (key === "xbox") {
    const cloud = await fetchXboxCloudGames(warnings);
    if (cloud) {
      const usedCloud = new Set<number>();
      const matchCloudIndex = (install: DetectedInstall): number => {
        const storeKey = install.storeId.toLowerCase();
        const titleKey = install.name.toLowerCase();
        return cloud.findIndex((candidate, index) => {
          if (usedCloud.has(index)) return false;
          return (
            candidate.titleId.toLowerCase() === storeKey ||
            candidate.pfn?.toLowerCase() === storeKey ||
            candidate.productId?.toLowerCase() === storeKey ||
            candidate.game.title.toLowerCase() === titleKey
          );
        });
      };
      for (const install of scan.installs) {
        const cloudIndex = matchCloudIndex(install);
        if (cloudIndex >= 0) usedCloud.add(cloudIndex);
        const entry = pushLocalInstall(install);
        if (entry && cloudIndex >= 0) {
          const cloudGame = cloud[cloudIndex].game;
          entry.coverUrl ??= cloudGame.coverUrl;
          entry.lastPlayed ??= cloudGame.lastPlayed;
        }
      }
      cloud.forEach((candidate, index) => {
        if (usedCloud.has(index)) return;
        if (!settings.importUninstalledGames) {
          skipped += 1;
          return;
        }
        synced.push(candidate.game);
      });
      note =
        "Xbox library imported from your account play history; locally installed titles keep their install paths.";
    } else {
      applyLocalScan();
    }
  } else {
    applyLocalScan();
  }

  write(key, { ...current, session: { ...current.session, lastSync: now } });

  const errors = [...scan.errors];
  if (warnings.length > 0) {
    note = `${warnings.join(" ")} ${note}`;
  }

  return {
    success: errors.length === 0,
    gamesImported: synced.length,
    gamesSkipped: skipped,
    errors,
    lastSync: now,
    syncedGames: synced,
    note,
  };
}
