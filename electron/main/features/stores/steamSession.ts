/**
 * Steam account session + owned-games sync.
 *
 * Port of `src-tauri/src/steam/auth.rs` (session validation) and
 * `steam/sync.rs` (owned games + local install enrichment).
 *
 * Sessions are persisted so `steam_get_session` works after a restart. The API
 * key is encrypted with Electron's `safeStorage` (DPAPI on Windows) whenever
 * the platform offers it; the stored document says which mode was used so a
 * profile moved between machines with different keyring availability degrades
 * to "reconnect" instead of crashing.
 *
 * `STEAM_API_KEY` from the build environment is only a fallback for the key;
 * the SteamID must come from the session (or the caller). Ownership is never
 * inferred from a name when the id is missing.
 */
import { safeStorage } from "electron";
import path from "node:path";
import { deleteDocument, readDocumentText, writeDocumentText } from "../../state/db/documents";
import { fetchOwnedGames, fetchPlayerSummaries, fallbackSteamApiKey } from "./steamApi";
import { steamInstallScan as steamInstallScanRaw, steamOwnedGameFields } from "./steamSync";
import type { SteamPlaytimeFields } from "./types";
import { resolveExecutable } from "./exe";
import {
  SyncCancelledError,
  reportSyncProgress,
  throwIfCancelled,
  type SyncJob,
} from "./syncProgress";

export interface SteamSession {
  steamId: string;
  apiKey: string;
  displayName?: string;
  /** Full-size avatar URL from `GetPlayerSummaries` at connect time. */
  avatarUrl?: string;
  /** Persona state (0 offline … 6 looking-to-play) at connect time. */
  personaState?: number;
}

interface StoredSession {
  version: number;
  encrypted: boolean;
  /** Base64 ciphertext, or plain JSON when encryption is unavailable. */
  payload: string;
  savedAt: string;
}

const SESSION_DOCUMENT = "steam-session";

function readStoredSession(): string {
  return readDocumentText("kv", SESSION_DOCUMENT, "");
}

export function loadSteamSession(): SteamSession | null {
  let stored: StoredSession;
  try {
    stored = JSON.parse(readStoredSession()) as StoredSession;
  } catch {
    return null;
  }
  if (!stored || typeof stored.payload !== "string") return null;
  try {
    let json: string;
    if (stored.encrypted) {
      if (!safeStorage.isEncryptionAvailable()) {
        console.warn("[steam] stored session is encrypted but no OS keyring is available");
        return null;
      }
      json = safeStorage.decryptString(Buffer.from(stored.payload, "base64"));
    } else {
      json = stored.payload;
    }
    const parsed = JSON.parse(json) as SteamSession;
    if (!parsed || typeof parsed.apiKey !== "string" || typeof parsed.steamId !== "string") {
      return null;
    }
    return parsed;
  } catch (error) {
    console.warn("[steam] could not decrypt the stored session:", error);
    return null;
  }
}

interface SteamSessionSaveInput {
  steamId: string;
  /** Empty/missing keeps the existing stored key (renderer never re-reads it). */
  apiKey?: string;
  displayName?: string;
  avatarUrl?: string;
  personaState?: number;
}

export function saveSteamSession(input: SteamSessionSaveInput): void {
  const existing = loadSteamSession();
  const provided = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const apiKey = provided || existing?.apiKey || "";
  const avatarUrl = input.avatarUrl ?? existing?.avatarUrl;
  const personaState = input.personaState ?? existing?.personaState;
  const session: SteamSession = {
    steamId: input.steamId,
    apiKey,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(personaState !== undefined ? { personaState } : {}),
  };
  const json = JSON.stringify(session);
  const canEncrypt = safeStorage.isEncryptionAvailable();
  const document: StoredSession = {
    version: 1,
    encrypted: canEncrypt,
    payload: canEncrypt
      ? safeStorage.encryptString(json).toString("base64")
      : json,
    savedAt: new Date().toISOString(),
  };
  writeDocumentText("kv", SESSION_DOCUMENT, JSON.stringify(document, null, 2));
}

export function clearSteamSession(): void {
  deleteDocument("kv", SESSION_DOCUMENT);
}

/** `steam_connect`: validate the pair against GetPlayerSummaries. */
export async function connectSteam(
  apiKey: string,
  steamId: string,
): Promise<SteamSession> {
  const key = apiKey.trim() || loadSteamSession()?.apiKey?.trim() || "";
  const id = steamId.trim();
  if (!/^\d{17}$/.test(id)) {
    throw new Error(
      `Invalid Steam ID "${id}" — it must be the 17-digit SteamID64 shown on your Steam profile.`,
    );
  }
  if (!key) throw new Error("A Steam Web API key is required.");
  if (!/^[0-9A-Fa-f]{32}$/.test(key)) {
    throw new Error(
      "Invalid Steam Web API key format — it is a 32-character hexadecimal string from https://steamcommunity.com/dev/apikey.",
    );
  }

  let displayName: string | undefined;
  let avatarUrl: string | undefined;
  let personaState: number | undefined;
  try {
    const players = await fetchPlayerSummaries(key, [id]);
    displayName = players[0]?.personaname;
    avatarUrl = players[0]?.avatarfull || undefined;
    const state = Number(players[0]?.personastate);
    personaState = Number.isFinite(state) ? state : undefined;
  } catch (error) {
    throw new Error(
      `Steam rejected the API key or Steam ID — ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const session: SteamSession = {
    steamId: id,
    apiKey: key,
    displayName,
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(personaState !== undefined ? { personaState } : {}),
  };
  saveSteamSession(session);
  return session;
}

export interface SteamSyncedGame extends SteamPlaytimeFields {
  appid: number;
  name: string;
  playtimeForever: number;
  exePath?: string;
  sizeBytes?: number;
  sizeRootPath?: string;
  rtimeLastPlayed?: number;
  familySharedBy?: string;
}

export interface SteamSyncResult {
  success: boolean;
  gamesSynced: number;
  playtimeUpdated: number;
  achievementsSynced: number;
  syncedGames: SteamSyncedGame[];
  installedAppids: number[];
  manifestAppids: number[];
  error?: string;
  /** Non-fatal local-scan problems worth showing under a successful sync. */
  warnings?: string[];
  /** True when the user cancelled; partial data must not reconcile removals. */
  cancelled?: boolean;
  /** True when the owned-games call succeeded but returned zero games —
   *  the profile's game details are private. The renderer turns this into
   *  the privacy hint under the tile. */
  profilePrivate?: boolean;
}

/**
 * The manifest scan tolerates unreadable manifests/libraries by reporting them
 * instead of failing. Read them defensively so this module also works with a
 * scan implementation that does not (yet) expose `errors`.
 */
function scanWarnings(scan: unknown): string[] {
  if (!scan || typeof scan !== "object") return [];
  const errors = (scan as { errors?: unknown }).errors;
  return Array.isArray(errors)
    ? errors.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/**
 * `steam_sync_games`. Achievements live in the achievements workstream, so the
 * flag is accepted and reported as zero rather than silently failing.
 */
export async function syncSteamGames(options: {
  session?: SteamSession | null;
  includePlaytime: boolean;
  includeAchievements: boolean;
  includeFamilySharing: boolean;
  job?: SyncJob | null;
}): Promise<SteamSyncResult> {
  const job = options.job ?? null;
  const session = options.session ?? loadSteamSession();
  if (!session) {
    throw new Error(
      "Steam is not connected — add your Steam Web API key and SteamID64 in Settings → Integrations first.",
    );
  }
  const apiKey = session.apiKey || fallbackSteamApiKey();
  if (!apiKey) {
    throw new Error(
      "No Steam Web API key is available — enter one in Settings or set STEAM_API_KEY in the environment.",
    );
  }

  let installedAppids: number[] = [];
  let manifestAppids: number[] = [];
  let total = 0;
  let results: Array<SteamSyncedGame | undefined> = [];
  const warnings: string[] = [];
  let cancelled = false;

  try {
    reportSyncProgress("steam", "library", 0, 0);
    const owned = await fetchOwnedGames(apiKey, session.steamId);
    throwIfCancelled(job);

    // The disk scan itself is deliberately not cancellable: it is bounded and
    // touching a half-read manifest is worse than letting it finish.
    const scan = await steamInstallScanRaw();
    warnings.push(...scanWarnings(scan));
    // Keep what the completed scan found; a cancel that arrived while the scan
    // ran should still return the arrays it collected.
    installedAppids = [...scan.installedAppids].sort((a, b) => a - b);
    manifestAppids = [...scan.manifestAppids].sort((a, b) => a - b);
    throwIfCancelled(job);

    const installedSet = new Set(installedAppids);

    // Disk work (exe + size) is bounded, the same way the Rust fan-out is.
    const ownedEntries = owned.slice();
    total = ownedEntries.length;
    results = new Array<SteamSyncedGame | undefined>(total);
    let completed = 0;
    let cursor = 0;

    const worker = async (): Promise<void> => {
      for (;;) {
        // Stop picking new entries on cancel; the in-flight item finishes so the
        // partial result is stable before the caller returns it.
        if (job?.cancelled) return;
        const index = cursor;
        cursor += 1;
        if (index >= ownedEntries.length) return;
        const game = ownedEntries[index];
        reportSyncProgress("steam", "installs", completed, total, game.name);
        const entry: SteamSyncedGame = {
          appid: game.appid,
          name: game.name,
          playtimeForever: options.includePlaytime ? (game.playtime_forever ?? 0) : 0,
          ...steamOwnedGameFields(game),
        };
        if (game.rtime_last_played && game.rtime_last_played > 0) {
          entry.rtimeLastPlayed = game.rtime_last_played;
        }
        if (installedSet.has(game.appid)) {
          const manifest = scan.manifests.get(game.appid);
          if (manifest) {
            const installedPath = path.join(
              manifest.libraryRoot,
              "steamapps",
              "common",
              manifest.installDir,
            );
            const exe = await resolveExecutable(installedPath, game.name);
            if (exe) entry.exePath = exe;
            const size = scan.sizes.get(game.appid);
            if (size !== undefined) {
              entry.sizeBytes = size;
              entry.sizeRootPath = installedPath;
            }
            if (manifest.lastOwner && manifest.lastOwner !== "0" && manifest.lastOwner !== session.steamId) {
              entry.familySharedBy = manifest.lastOwner;
            }
          }
        }
        results[index] = entry;
        completed += 1;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(6, Math.max(1, ownedEntries.length)) }, () => worker()),
    );
    throwIfCancelled(job);
  } catch (error) {
    if (!(error instanceof SyncCancelledError)) throw error;
    cancelled = true;
  }

  const synced = results.filter(
    (entry): entry is SteamSyncedGame => entry !== undefined,
  );

  reportSyncProgress("steam", "finishing", synced.length, total);

  const playtimeUpdated = options.includePlaytime
    ? synced.filter((entry) => entry.playtimeForever > 0).length
    : 0;

  return {
    success: !cancelled,
    gamesSynced: synced.length,
    playtimeUpdated,
    achievementsSynced: 0,
    syncedGames: synced,
    installedAppids,
    manifestAppids,
    warnings: warnings.length > 0 ? warnings : undefined,
    cancelled: cancelled ? true : undefined,
    profilePrivate: !cancelled && synced.length === 0 ? true : undefined,
  };
}
