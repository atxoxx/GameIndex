export interface SteamSession {
  /** 64-bit Steam ID (SteamID64) of the user the API key belongs to. */
  steamId: string;
  /** Steam Web API key — obtained from https://steamcommunity.com/dev/apikey.
   *  Passed as the `key=` query parameter to all Steam Web API calls. The key
   *  is tied to a Steam account registration and does not expire until the
   *  owner revokes it from the dev/apikey page. */
  apiKey: string;
  /** True when a key is stored backend-side. Renderer-facing session
   *  payloads omit `apiKey` and set this instead (see `steam_get_session`). */
  hasApiKey?: boolean;
  /** Display name pulled from ISteamUser/GetPlayerSummaries at connect time. */
  displayName?: string;
}

export interface SteamLoginResult {
  session: SteamSession;
}

/** Auth state for the Settings UI. */
export interface SteamAuthState {
  isAuthenticated: boolean;
  session?: SteamSession;
  lastSync?: number;
}

export interface SteamGame {
  appid: number;
  name: string;
  /** Total playtime in minutes */
  playtimeForever: number;
  /** Windows-specific playtime in minutes */
  playtimeWindowsForever: number;
  /** Whether the game has publicly visible stats (achievements) */
  hasCommunityVisibleStats: boolean;
  /** Unix timestamp of last played */
  rtimeLastPlayed?: number;
}

export interface SteamSyncResult {
  success: boolean;
  gamesSynced: number;
  playtimeUpdated: number;
  achievementsSynced: number;
  error?: string;
  /** Non-fatal scan/metadata problems worth showing under a successful sync. */
  warnings?: string[];
  /** True when the user cancelled; partial data must not reconcile removals. */
  cancelled?: boolean;
  /** Mapped game entries ready to be added to the library */
  syncedGames: SyncedGameEntry[];
  /** Steam AppIDs that are currently installed on disk */
  installedAppids: number[];
  /** Steam AppIDs that have an appmanifest on disk right now (installed
   *  OR mid-download/update). Manifest presence is what distinguishes
   *  "uninstalled via Steam" (manifest deleted) from "just updating"
   *  (manifest present, StateFlags not fully-installed) — used to remove
   *  uninstalled games from the library without nuking games mid-update. */
  manifestAppids?: number[];
}

export interface SyncedGameEntry {
  appid: number;
  name: string;
  playtimeForever: number;
  /** Resolved path to the main game executable (if installed locally) */
  exePath?: string;
  /** Total disk footprint of the install dir, measured by the Rust
   *  sync flow right after `resolve_main_exe` returns. `undefined`
   *  when the game is uninstalled, exe resolution failed, or the
   *  disk walk errored out. */
  sizeBytes?: number;
  /** Folder the size was measured against (= parent of `exePath`).
   *  Auditable from the Storage tab so users can re-link if the
   *  default install dir is wrong. */
  sizeRootPath?: string;
  /** Unix timestamp (seconds) of the last Steam play session. The
   *  frontend converts this to milliseconds for `Game.lastPlayed`. */
  rtimeLastPlayed?: number;
  /** SteamID64 or account info of owner if shared via Steam Family Sharing */
  familySharedBy?: string;
}

/** A single launch action/executable Steam offers for a game (from the
 *  `steam_launch_options` Tauri command, best-effort). */
export interface SteamLaunchOption {
  /** Index of the launch action within Steam's config. */
  index: number;
  /** Human-readable description of the launch action (may be empty). */
  description: string;
  /** Executable path for the launch action. */
  executable: string;
}

export interface SteamSettings {
  autoSyncOnLaunch: boolean;
  syncPlaytime: boolean;
  syncAchievements: boolean;
  /** Import games that are only accessible through Steam Family Sharing.
   *  When off, family-shared entries are skipped by the sync; when on they
   *  are imported like owned titles and labelled with their owner. */
  syncFamilySharing: boolean;
  /**
   * DEPRECATED (kept for backward-compat reads of older localStorage blobs).
   */
  autoFetchMetadata?: boolean;
}

/** localStorage key for Steam settings */
export const STEAM_SETTINGS_KEY = "gamelib-steam-settings";

export interface SteamFamilyMember {
  steamId: string;
  accountId: number;
  role: number;
  personaName?: string;
  avatarUrl?: string;
  profileUrl?: string;
  isCurrentUser: boolean;
}

export interface SteamFamilyGroup {
  groupId: string;
  name: string;
  role: number;
  members: SteamFamilyMember[];
}

export interface SteamFamilyShareInfo {
  isShared: boolean;
  ownerSteamId?: string;
  ownerName?: string;
  ownerAvatarUrl?: string;
  familyGroupName?: string;
}

export interface SteamDlcItem {
  appId: number;
  name: string;
  headerImage?: string;
  priceFormatted?: string;
  initialPriceFormatted?: string;
  discountPercent?: number;
  /** Final price in the store's smallest currency unit (cents). */
  finalPriceCents?: number;
  /** Pre-discount price in the store's smallest currency unit. */
  initialPriceCents?: number;
  isFree: boolean;
  releaseDate?: string;
  shortDescription?: string;
  isOwned: boolean;
  isInstalled: boolean;
  /** Manual watchlist flag from the DLC tab. */
  isWatched?: boolean;
}

export interface SteamGameDlcsResult {
  appId: number;
  totalDlcs: number;
  totalAvailable?: number;
  ownedCount: number;
  installedCount: number;
  dlcs: SteamDlcItem[];
  familyShare?: SteamFamilyShareInfo;
}

