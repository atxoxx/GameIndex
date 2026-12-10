import { getActiveLocale } from "../i18n";
import { stripExecutableExtension } from "../utils/executableTypes";
import type { RomProfile } from "./emulator";

// These helpers run per card render and per sort comparison, so their
// regexes live at module scope instead of being re-allocated on every call.
const SLUG_LOWER_UPPER = /([a-z])([A-Z0-9])/g;
const SLUG_DIGIT_LETTER = /([0-9])([a-zA-Z])/g;
const SLUG_COMBINING_MARKS = /[\u0300-\u036f]/g;
const SLUG_TRADEMARKS = /[™®©]/g;
const SLUG_AMPERSAND = /&/g;
const SLUG_PLUS = /\+/g;
const SLUG_QUOTES = /['’`]/g;
const SLUG_NON_ALNUM = /[^a-z0-9]+/g;
const SLUG_EDGE_DASHES = /^-+|-+$/g;
const WORD_SPLIT = /[^a-z0-9]+/;
const STEAM_URI = /steam:\/\/(?:run|launch|rungameid)\/(\d+)/i;
const STEAM_STORE_APP = /store\.steampowered\.com\/app\/(\d+)/i;
const STEAM_GAME_ID = /^steam[-:](\d+)$/i;
const PLAY_TIME_HOURS = /(\d+)\s*h/;
const PLAY_TIME_MINUTES = /(\d+)\s*m/;

/** Generate a URL-safe slug from a game name (for store navigation and API matching). */
export function slugify(name: string): string {
  if (!name) return "";
  const spaced = name
    .replace(SLUG_LOWER_UPPER, "$1 $2")
    .replace(SLUG_DIGIT_LETTER, "$1 $2");

  return spaced
    .normalize("NFD")
    .replace(SLUG_COMBINING_MARKS, "")
    .replace(SLUG_TRADEMARKS, "")
    .replace(SLUG_AMPERSAND, " and ")
    .replace(SLUG_PLUS, " plus ")
    .replace(SLUG_QUOTES, "")
    .toLowerCase()
    .replace(SLUG_NON_ALNUM, "-")
    .replace(SLUG_EDGE_DASHES, "");
}

/**
 * The label to render for a game: the user's optional display name when
 * set, otherwise the real `name`. Use this for every user-facing game
 * label, sort and search so a renamed game reads consistently, while
 * `name` keeps driving metadata/store/launch identity.
 */
export function gameDisplayName(game: { name: string; displayName?: string }): string {
  const display = game.displayName?.trim();
  return display ? display : game.name;
}

/**
 * Best-effort VR detection from the fields a library game carries: a
 * standalone "VR" token in the real name, or a genre/tag that mentions VR
 * (Steam VR categories and community tags already land in `genres`).
 *
 * Mirrors the backend heuristic in `src-tauri/src/vr.rs`. Used as a
 * fallback for games with no persisted `isVr` flag — e.g. rows imported
 * before VR detection existed, or sources that don't report VR.
 */
export function detectVr(game: { name: string; genres?: string[] }): boolean {
  const name = game.name?.toLowerCase() ?? "";
  if (name.includes("virtual reality")) return true;
  if (name.split(WORD_SPLIT).includes("vr")) return true;
  if (game.genres) {
    for (const genre of game.genres) {
      const lower = genre.toLowerCase();
      if (lower.includes("virtual reality")) return true;
      if (lower.split(WORD_SPLIT).some((t) => t === "vr" || t === "vr2")) return true;
    }
  }
  return false;
}

/**
 * Resolve whether a game is VR. The persisted `isVr` flag wins when
 * present (metadata detection or an explicit user override); otherwise
 * fall back to {@link detectVr}. Use this everywhere the VR badge,
 * filter or grouping is derived so the sources can't drift.
 */
export function gameIsVr(game: Game): boolean {
  return game.isVr ?? detectVr(game);
}

/**
 * Resolve whether a game is a recompilation/decompilation port. The
 * persisted `recomp` flag is the only source — `true` = recomp, `false`
 * = explicitly not, `undefined` = never decided (treated as not a
 * recomp). No heuristics: a port title is not detectable from the name.
 */
export function gameIsRecomp(game: Game): boolean {
  return game.recomp ?? false;
}

export interface Game {
  id: string;
  name: string;
  /**
   * Optional user-chosen label shown across the UI in place of `name`.
   * Purely presentational — `name` stays the canonical identity used for
   * metadata matching, store sync and launch resolution. Empty/undefined
   * falls back to `name` (see `gameDisplayName`).
   */
  displayName?: string;
  path: string; // full path to the game executable
  platform: string; // e.g., "Local", "Steam", "GOG"
  installed: boolean;
  playTime: string;
  addedAt: number; // timestamp
  coverArtUrl?: string; // base64 data URL for cover art image (used in library cards)
  /** Original public https URL the cover was downloaded from. Kept so
   *  Discord Rich Presence can show the poster (Discord fetches images
   *  server-side; the base64 `coverArtUrl` data URI can't be used).
   *  Populated by metadata enrichment alongside `coverArtUrl`; cleared
   *  when the user replaces the cover with custom art. */
  coverSourceUrl?: string;
  iconUrl?: string; // base64 data URL for small square icon (used in sidebar)
  notes?: string; // user notes about the game
  /** Game version string (e.g. "1.0.4", "v2.1", "Build 14820"). Can be user-edited in EditGameModal. */
  version?: string;
  /** Total disk footprint of the game's root folder in bytes (undefined = not yet measured). */
  sizeBytes?: number;
  /** ISO-8601 timestamp of the last successful size detection, used for the "Last seen" staleness UI. */
  sizeDetectedAt?: string;
  /** The folder the size was measured against (or the user picked). Auditable from the size-edit modal. */
  sizeRootPath?: string;
  /** ── Mods size ───────────────────────────────────────────────
   *  When a game has a user-linked mods folder, `modsSizeBytes` is the
   *  on-disk footprint of that folder in bytes and `modsFolder` is the
   *  absolute path measured. Surfaced in the Storage tab as a separate
   *  "Mods" line inside the game's expanded row, and folded into the
   *  row's total (game + mods) so the Storage header stays honest. */
  modsFolder?: string;
  modsSizeBytes?: number;
  modsDetectedAt?: string;
  /** Steam AppID if sourced from Steam (used for sync and store links) */
  steamAppId?: number;
  /** Epic Games Store namespace (used for sync and store links) */
  epicNamespace?: string;
  /** Epic Games Store catalog item ID */
  epicCatalogItemId?: string;
  /** The exe path that the game watcher detected at runtime.
   *  Set when the game was resolved via PE-header analysis during
   *  sync, or discovered dynamically by the passive process poll.
   *  Distinct from `path` (which is user-set or from old sync). */
  detectedExe?: string;
  /** Playtime in minutes reported by Steam (used as fallback for playTime) */
  steamPlaytime?: number;
  /** ── GOG Galaxy integration fields ──────────────────────────
   *  Mirrors the Steam integration shape so the Library page
   *  filter sidebar can tag GOG-synced titles uniformly. */
  /** GOG numeric product id (e.g. `1207658925`). Drives the
   *  gog-`{id}` slug used by the GameRelationsCard and Store
   *  coverage check. Stored as `string` because GOG is inconsistent
   *  about returning the id as JSON number vs stringified integer. */
  gogGameId?: string;
  /** ── Humble Bundle integration fields ─────────────────────────
   *  Mirrors the GOG/Steam shape so the Library filter sidebar can
   *  tag Humble-synced titles uniformly. */
  /** Stable Humble game id: `<machineName>_<humanName>` for orders,
   *  `<machineName>` for Trove, `humble_extras_…` for extras. */
  humbleGameId?: string;
  /** True when sourced from the Humble Trove catalog (subscriber
   *  streaming library) — drives `humble://launch/` behaviour. */
  humbleIsTrove?: boolean;
  /** True when this entry is a non-game extra (soundtrack/artbook/…). */
  humbleIsExtra?: boolean;
  /** Playtime in minutes reported by the GOG gameplay endpoint
    *  `https://gameplay.gog.com/clients/<user_id>/playtime`. */
  gogPlaytime?: number;
  /** ── Rockstar Games Launcher integration fields ──────────────
    *  Mirrors the GOG/Steam/Epic shape so the Library filter
    *  sidebar can tag Rockstar-synced titles uniformly. Rockstar
    *  has no cloud library API, so these only appear for titles
    *  detected as installed via the Rockstar Games Launcher. */
  /** Rockstar `TitleId` (e.g. `"gta5"`, `"rdr2"`). Drives the
    *  `rockstar-<titleId>` game id and launcher launch/uninstall. */
  rockstarTitleId?: string;
  /** ── Ubisoft Connect (Uplay) integration fields ──────────────
   *  Mirrors the GOG/Steam/Epic/Rockstar shape so the Library filter
   *  sidebar can tag Ubisoft-synced titles uniformly. */
  /** Ubisoft `uplay_id` — drives the `uplay-<id>` game id and the
   *  `uplay://launch/<id>` launch protocol. */
  uplayGameId?: string;
  /** True when this entry was imported from Ubisoft Connect
   *  (drives `uplay://launch/<id>` behaviour). */
  uplayIsConnect?: boolean;
  /** Achievement completion data synced from Steam */
  steamAchievements?: SteamAchievement[];
  /** Steam Family Sharing owner info if shared by another family member */
  familySharedBy?: string;
  /**
   * Unix-millisecond timestamp of the most recent session exit for this
   * game. Stamped by the Rust `GameWatcher.finish_session` hook when a
   * game process terminates (whether launched through GameIndex or
   * detected passively). Drives the Library page's "Continue Playing"
   * rail — games with `lastPlayed` within the last 14 days surface in
   * that section. Persisted automatically by the existing `save_games`
   * round-trip; no separate write path needed.
   *
   * `undefined` until the first session ends (newly imported games
   * won't have a value until they're launched and closed).
   */
  lastPlayed?: number;
  /** Store source for metadata; drives the GamePage store selector */
  storeSource?: StoreSource;
  /** ── Emulation linkage ──────────────────────────────────────────
   *  When this game is a scanned ROM, `emulatorId` ties it back to the
   *  owning emulator instance and `romPath` is the absolute path to the
   *  ROM file handed to the emulator as a launch argument. Drives the
   *  sidebar console badge and cascade-delete on emulator removal. */
  emulatorId?: string;
  romPath?: string;
  /** ── ROM management fields (v7) ────────────────────────────────────
   *  Quick hash of the ROM file (duplicate detection), No-Intro
   *  region/language tags and multi-disc grouping parsed from the
   *  filename, archive flag, favorite flag, personal compatibility
   *  notes, and the per-ROM launch profile. */
  romHash?: string;
  romRegion?: string;
  romLanguage?: string;
  romGroup?: string;
  romDisc?: number;
  romArchived?: boolean;
  favorite?: boolean;
  /**
   * User-hidden library entry ("Hide Game" in the context menu). Hidden games
   * stay installed and reachable from search, the game page and the dedicated
   * Hidden view, but they are excluded from normal library grids, lists and
   * the sidebar.
   */
  hidden?: boolean;
  compatNotes?: string;
  romProfile?: RomProfile;
  /** Fetched metadata fields */
  description?: string;
  developer?: string;
  publisher?: string;
  releaseDate?: string;
  genres?: string[];
  bannerUrl?: string; // base64 data URL for hero/banner image (used at top of game page)
  logoUrl?: string; // base64 data URL for logo/title image
  /** Original public https URL the logo was downloaded from. Mirrors
   *  `coverSourceUrl` — kept so Discord Rich Presence can show the
   *  game's current logo (Discord fetches images server-side; the
   *  asset:// `logoUrl` can't be fetched). Cleared when the user
   *  replaces the logo with local/custom art. */
  logoSourceUrl?: string;
  metadataSource?: string; // e.g., "Steam", "IGDB"
  metadataUrl?: string; // source page URL
  rating?: number; // user rating (1-5 stars)
  reviewText?: string; // user review text
  storyline?: string;
  igdbRating?: number; // IGDB community rating (0-100)
  criticRating?: number; // IGDB critic rating (0-100)
  themes?: string[];
  gameModes?: string[];
  playerPerspectives?: string[];
  screenshots?: string[];
  videos?: string[];
  websites?: string[];
  timeToBeat?: TimeToBeat;
  similarGames?: SimilarGame[];
  releases?: ReleaseDateInfo[];
  igdbReviews?: IgdbReview[];
  alternativeNames?: string[];
  collection?: string;
  franchise?: string;
  gameCategory?: string;
  releaseStatus?: string;
  languageSupports?: LanguageSupportInfo[];
  /** IGDB collection ID for the first collection this game belongs to.
   *  Used by the GameRelationsCard on the Library page to fetch
   *  "other games in this collection" via the get_collection_games
   *  Tauri command. Mirrors GameMetadataResult.collectionId and the
   *  Rust GameMetadataResult.collection_id field. Populated by
   *  GameContext.enrichGameMetadata after an IGDB enrichment. */
  collectionId?: number;
  /** IGDB numeric game id (IGDB's internal `id` for the title). Mirrors
   *  GameMetadataResult.igdbId and the Rust GameMetadataResult.igdb_id
   *  field (JSON key `igdbId`). Populated by
   *  GameContext.enrichGameMetadata after an IGDB enrichment and copied
   *  by GameContext.addStoreGame. */
  igdbId?: number;
  /** speedrun.com game id (e.g. `o1y9j9v6`) for the game-detail Speedrun
   *  card. Set by the user's manual link to override automatic title/year
   *  matching; `null`/absent means "auto-match". Persisted via `extra_json`. */
  speedrunGameId?: string | null;
  /**
   * Virtual-reality flag. Persisted (games v14 `is_vr` column) and set
   * by metadata sync (Steam VR categories/tags, IGDB VR platforms, or a
   * standalone "VR" title token) or by the user's manual override.
   * `true` = VR, `false` = explicitly not VR, `undefined` = never
   * detected/decided — callers should fall back to `gameIsVr(game)`,
   * which also derives from `genres`/`name`.
   */
   isVr?: boolean;
  /**
   * Recompilation / decompilation port flag (e.g. a native recomp of a
   * console title). `true` = recompilation/decompilation port, `false` =
   * explicitly not, `undefined` = never decided — callers should fall
   * back to `gameIsRecomp(game)`, which treats an undecided flag as
   * "not a recomp".
   */
  recomp?: boolean;
  /** What the user paid for this game (user-entered, or prefilled from a
   *  price lookup). `undefined` = unknown — excluded from $/hour stats. */
  purchaseCost?: number;
  /** ISO currency code for `purchaseCost` (e.g. "USD"); UI defaults to USD. */
  purchaseCurrency?: string;
  launchArguments?: string;
  runAsAdmin?: boolean;
  /** When true, Steam games launch through Steam's own executable/action
   *  picker window instead of Steam's default launch action. */
  showSteamLaunchSelection?: boolean;
  /** Path to a script (bat/ps1/cmd/exe) executed synchronously before the game launches. */
  preLaunchScript?: string;
  /** Run the pre-launch script with UAC elevation (Windows). */
  preLaunchAdmin?: boolean;
  /** Path to a script (bat/ps1/cmd/exe) executed after the game process exits. */
  postExitScript?: string;
  /** Run the post-exit script with UAC elevation (Windows). */
  postExitAdmin?: boolean;
  /** Extra executables launched alongside the game (e.g. a server or overlay). */
  companionApps?: CompanionApp[];
  /** Alternate launch executables the user configured; offered through the
   *  hero play-button chevron, the context menu and the command palette.
   *  `path` always remains the default launch target. */
  extraExecutables?: GameExecutable[];
  /** Spawn `path` directly instead of handing a Steam title to the Steam
   *  client. Set when the user promotes a custom executable to the default
   *  target; Steam does not know how to start an alternate binary. */
  steamBypass?: boolean;
  playStatus?: PlayStatus;
  /** When true, the game is excluded from playtime tracking and passive process detection. */
  untracked?: boolean;
  /** Wine / Proton / Linux compatibility profile and overrides */
  compatibility?: CompatibilityProfile | null;
  /** When true and MO2 is detected, the game is launched through Mod Organizer 2. */
  mo2LaunchEnabled?: boolean;
  /** The selected MO2 profile name to launch with (e.g. "Custom Hardcore 0.1"). */
  mo2Profile?: string;
  /** The selected MO2 executable title or relative path (e.g. "Anomaly Launcher"). */
  mo2Executable?: string;
  /** The root directory path of the MO2 instance associated with this game. */
  mo2InstancePath?: string;
}

/** Remove repeated library records while preserving the first record for each stable id. */
export function dedupeGamesById(games: Game[]): Game[] {
  const seen = new Set<string>();
  return games.filter((game) => {
    if (seen.has(game.id)) return false;
    seen.add(game.id);
    return true;
  });
}

/** An additional executable launched alongside the main game. */
export interface CompanionApp {
  /** Full path to the executable. */
  path: string;
  /** Optional command-line arguments. */
  arguments?: string;
  /** Delay in milliseconds before this app is launched (timer). */
  delayMs: number;
  /** Run with UAC elevation (Windows). */
  runAsAdmin?: boolean;
}

/** An alternate executable the game can be launched with. */
export interface GameExecutable {
  /** Full path to the executable. */
  path: string;
  /** Optional display label shown in the launch picker (falls back to the file name). */
  label?: string;
  /** Optional command-line arguments overriding the game's launch arguments. */
  arguments?: string;
  /** Run with UAC elevation (Windows). */
  runAsAdmin?: boolean;
}

/** Per-game Wine / Proton / Linux compatibility profile overrides */
/** Read-only Online-Fix/FreeTP detection returned by `detect_online_fix`. */
export interface OnlineFixInfo {
  detected: boolean;
  appId: number | null;
  markers: string[];
  root: string | null;
}

export interface CompatibilityProfile {  /** Explicitly toggle compatibility layer on or off for this game */
  enabled?: boolean;
  /** Runner choice override: default (use global settings), proton, wine, or custom */
  runnerType?: "default" | "proton" | "wine" | "custom";
  /** Path to custom runner executable/script (when runnerType === "custom" or specific) */
  customRunnerPath?: string;
  /** Custom WINEPREFIX folder override */
  customWinePrefix?: string;
  /** Wine architecture override */
  arch?: "win64" | "win32";
  /** Override working directory */
  workingDir?: string;
  /** Launch a detected Online-Fix/FreeTP release with a Steam-aware Proton environment */
  onlineFix?: boolean;

  /** DXVK (DirectX 9/10/11 -> Vulkan) override (null = use global) */
  enableDxvk?: boolean | null;
  /** VKD3D-Proton (DirectX 12 -> Vulkan) override */
  enableVkd3d?: boolean | null;
  /** VKD3D descriptor-heap mode override (VKD3D_CONFIG=descriptor_heap / PROTON_VKD3D_HEAP) */
  enableVkd3dDescriptorHeap?: boolean | null;
  /** Esync (eventfd-based synchronization) override */
  enableEsync?: boolean | null;
  /** Fsync (futex-based synchronization) override */
  enableFsync?: boolean | null;
  /** NTsync / WineSync (fast kernel synchronization driver) override */
  enableNtsync?: boolean | null;
  /** DXVK-NVAPI / DLSS support override */
  enableDxvkNvapi?: boolean | null;
  /** DXVK Async (asynchronous shader compiling) override */
  enableDxvkAsync?: boolean | null;
  /** DXVK HUD options (e.g. "fps", "devinfo", "compiler") */
  dxvkHud?: string;

  /** Wineland (native Wayland driver without XWayland) override */
  enableWayland?: boolean | null;
  /** Pure 64-bit Wine new WoW64 architecture mode override */
  enableWow64?: boolean | null;
  /** Large Address Aware (4GB virtual address space for 32-bit apps) */
  enableLargeAddressAware?: boolean | null;
  /** Wine debug channels override (e.g. "-all", "warn+all") */
  wineDebug?: string | null;
  /** Audio driver override ("auto", "pulse", "pipewire", "alsa") */
  audioDriver?: string | null;
  /** Wine virtual desktop override */
  virtualDesktop?: boolean | null;
  /** Wine virtual desktop resolution (e.g. "1920x1080") */
  virtualDesktopRes?: string | null;

  /** MangoHud performance HUD overlay override */
  enableMangoHud?: boolean | null;
  /** Start MangoHud hidden by default (toggle with the hotkey) — only meaningful when MangoHud is enabled */
  mangohudHidden?: boolean | null;
  /** Route the launch through umu-launcher (Steam Runtime container) instead of invoking the runner directly */
  enableUmuLauncher?: boolean | null;
  /** Prefer Proton's SDL gamepad backend (PROTON_PREFER_SDL) to fix controller detection */
  enableControllerSupport?: boolean | null;
  /** Enable Easy Anti-Cheat / BattlEye runtime support (PROTON_EAC_RUNTIME / PROTON_BATTLEYE_RUNTIME) */
  enableAnticheatSupport?: boolean | null;
  /** GameMode (Feral GameMode CPU/GPU governor) override */
  enableGameMode?: boolean | null;
  /** Gamescope micro-compositor override */
  enableGamescope?: boolean | null;
  /** Gamescope mode ("fullscreen" | "borderless" | "windowed") */
  gamescopeMode?: "fullscreen" | "borderless" | "windowed" | null;
  /** Gamescope internal game render width */
  gamescopeGameWidth?: number | null;
  /** Gamescope internal game render height */
  gamescopeGameHeight?: number | null;
  /** Gamescope output window width */
  gamescopeWindowWidth?: number | null;
  /** Gamescope output window height */
  gamescopeWindowHeight?: number | null;
  /** Gamescope upscaler filter */
  gamescopeFilter?: "fsr" | "nis" | "linear" | "nearest" | "integer" | null;
  /** Gamescope FSR sharpness (0 to 20) */
  gamescopeFsrSharpness?: number | null;
  /** Gamescope frame rate limit */
  gamescopeFpsLimit?: number | null;
  /** Gamescope display refresh rate */
  gamescopeRefreshRate?: number | null;
  /** Gamescope adaptive sync (VRR) */
  gamescopeAdaptiveSync?: boolean | null;
  /** Gamescope HDR mode */
  gamescopeHdr?: boolean | null;
  /** Gamescope stretch to aspect ratio */
  gamescopeStretch?: boolean | null;
  /** Gamescope force windows fullscreen */
  gamescopeForceWindowsFullscreen?: boolean | null;
  /** Custom arguments for Gamescope (e.g. "-w 1920 -h 1080 -F fsr -f") */
  gamescopeArgs?: string;
  /** Prime render offload (discrete GPU on hybrid laptops) */
  primeRenderOffload?: boolean | null;
  /** Pin Vulkan to the GPU selected in Settings → Hardware (MESA_VK_DEVICE_SELECT) and force Wine Wayland */
  useSpecificGpu?: boolean | null;

  /** Custom environment variables (KEY -> VALUE) */
  environmentVariables?: Record<string, string>;
  /** Custom DLL overrides (e.g. "dinput8": "n,b") */
  dllOverrides?: Record<string, string>;
  /** Global environment variables excluded for this game */
  excludedGlobalEnv?: string[];
  /** Global DLL overrides excluded for this game */
  excludedGlobalDlls?: string[];
  /** Custom command wrapper prefix (e.g. "taskset -c 0-7") */
  preLaunchWrapper?: string;
}

export interface WineLogResult {
  gameId: string;
  logContent: string;
  exists: boolean;
  lastModified?: number;
  sizeBytes: number;
  logPath: string;
}

export interface TimeToBeat {
  /** Seconds spent rushing through the game (legacy IGDB "hastily" field). */
  hastily?: number;
  /** Main story, in seconds (HLTB `comp_main`). */
  normally?: number;
  /** Completionist, in seconds (HLTB `comp_100`). */
  completely?: number;
  /** Main + Extra, in seconds (HLTB `comp_plus`). */
  mainExtra?: number;
  /** All play styles, in seconds (HLTB `comp_all`). */
  allStyles?: number;
  /** Full HowLongToBeat stats powering the details modal. */
  hltb?: HltbStats;
}

/** One timing bucket on HowLongToBeat (average/median/fastest/slowest). */
export interface HltbTimeStat {
  average?: number;
  median?: number;
  /** Fastest submission (HLTB "low"). */
  low?: number;
  /** Slowest submission (HLTB "high"). */
  high?: number;
  /** Number of submitted times. */
  count?: number;
}

export interface HltbLevels {
  singlePlayer?: boolean;
  singlePlayerDifficulty?: boolean;
  coOp?: boolean;
  multiplayer?: boolean;
  combined?: boolean;
}

export interface HltbCommunity {
  completed?: number;
  playing?: number;
  backlog?: number;
  replays?: number;
  retired?: number;
  reviews?: number;
  reviewScore?: number;
  total?: number;
}

export interface HltbPlatformStat {
  platform: string;
  completed?: number;
  total?: number;
  mainStory?: number;
  mainExtra?: number;
  completionist?: number;
  allStyles?: number;
  low?: number;
  high?: number;
}

export interface HltbRelatedGame {
  gameId: number;
  gameName: string;
  gameType?: string;
  mainStory?: number;
  mainExtra?: number;
  completionist?: number;
  allStyles?: number;
  allStylesCount?: number;
  backlog?: number;
  reviewScore?: number;
}

export interface HltbReviewBucket {
  score: number;
  count: number;
}

/** Raw HowLongToBeat payload, mirrored from `src-tauri/src/hltb.rs`. */
export interface HltbStats {
  gameId: number;
  gameName: string;
  gameAlias?: string;
  gameType?: string;
  url?: string;
  imageUrl?: string;
  description?: string;
  developer?: string;
  publisher?: string;
  platforms?: string;
  genres?: string;
  steamAppId?: number;
  releaseWorld?: string;
  releaseNa?: string;
  releaseEu?: string;
  releaseJp?: string;
  ratingEsrb?: string;
  ratingPegi?: string;
  ratingCero?: string;
  mainStory?: HltbTimeStat;
  mainExtra?: HltbTimeStat;
  completionist?: HltbTimeStat;
  allStyles?: HltbTimeStat;
  speedrun?: HltbTimeStat;
  completionistSpeedrun?: HltbTimeStat;
  investedCo?: HltbTimeStat;
  investedMp?: HltbTimeStat;
  levels?: HltbLevels;
  community?: HltbCommunity;
  platformStats?: HltbPlatformStat[];
  related?: HltbRelatedGame[];
  reviewHistogram?: HltbReviewBucket[];
}

/**
 * Merge freshly fetched HowLongToBeat data into the stored value.
 * Incoming HLTB stats replace legacy IGDB / manual-only rows, but
 * never clobber an existing HLTB result (it may carry manual edits).
 */
export function mergeTimeToBeat(
  current?: TimeToBeat,
  incoming?: TimeToBeat | null
): TimeToBeat | undefined {
  if (!incoming) return current;
  if (!current) return incoming;
  if (!current.hltb) return incoming;
  return current;
}

/**
 * Metacritic score summary, mirrored from `src-tauri/src/game_scraper.rs`.
 * `metascore` is the critic score (0-100); `userScore` is the community
 * score (0-10). Both are `null` when Metacritic has no scores yet.
 */
export interface MetacriticScore {
  url: string;
  metascore?: number | null;
  metascoreSentiment?: string | null;
  criticReviewCount?: number | null;
  userScore?: number | null;
  userScoreSentiment?: string | null;
  userRatingCount?: number | null;
  positiveCount?: number | null;
  neutralCount?: number | null;
  negativeCount?: number | null;
  userPositiveCount?: number | null;
  userNeutralCount?: number | null;
  userNegativeCount?: number | null;
}

export interface SimilarGame {
  id: number;
  name: string;
  /**
   * Cover URL. Accepts `string | null` (IGDB's `coverUrl` on
   * `StoreGameSummary` is nullable) and `string | undefined`
   * (older library records may omit it). The GameRelationsCard
   * treats both equivalently via the `useProgressiveImage` hook.
   */
  coverUrl?: string | null;
}

export interface ReleaseDateInfo {
  platform: string;
  dateStr: string;
  region: string;
}

/** A single Steam reaction (👍 / ❤️ / 😂 / etc.) with its count.
 *  The integer `reactionType` is mapped to an emoji via the static
 *  `STEAM_REACTIONS` table in `ReviewsTab.tsx`. */
export interface SteamReaction {
  /** Steam's numeric reaction type (1-22). */
  reactionType: number;
  /** Number of users who reacted with this type. */
  count: number;
}

/** A review record sourced from Steam, IGDB, or external review sites.
 *  Every field is optional so the same shape works across all three
 *  sources and so older `games.json` payloads (where most fields are
 *  absent) deserialize cleanly. */
export interface IgdbReview {
  // ── Core content ─────────────────────────────────────────────
  title?: string;
  content?: string;
  rating?: number;
  username?: string;
  /** ISO 639-1 language code (e.g. "english", "french") from the review source.
   *  Populated by the Steam reviews API; undefined for IGDB-sourced reviews. */
  language?: string;
  /** Number of users who found this review helpful (Steam). */
  votesUp?: number;
  /** Number of users who found this review funny (Steam). */
  votesFunny?: number;
  /** Unix timestamp when this review was created (Steam). */
  timestampCreated?: number;
  /** Unix timestamp when this review was last updated (Steam). */
  timestampUpdated?: number;

  // ── Author context (Steam) ──────────────────────────────────
  /** Reviewer's SteamID64 — used to deep-link to the individual
   *  review on steamcommunity.com. */
  authorSteamId?: string;
  /** Reviewer's total playtime in minutes across all games (Steam). */
  authorPlaytimeForever?: number;
  /** Reviewer's playtime (minutes) in THIS game at the moment the
   *  review was written (Steam). */
  authorPlaytimeAtReview?: number;
  /** Reviewer's playtime (minutes) on Steam Deck for THIS game at
   *  the moment the review was written (Steam). */
  authorDeckPlaytimeAtReview?: number;

  // ── Reviewer badges (Steam) ──────────────────────────────────
  /** True when Steam marks the review as written primarily on a
   *  Steam Deck. Renders a "Steam Deck Played" pill. */
  primarilySteamDeck?: boolean;
  /** True when the reviewer received the game for free. Renders a
   *  "Received for Free" pill. */
  receivedForFree?: boolean;
  /** True when the review was written while the game was in Early
   *  Access. Renders an "Early Access" pill. */
  writtenDuringEarlyAccess?: boolean;
  /** True when the reviewer purchased the game directly on Steam.
   *  Renders a "Steam Purchase" pill. */
  steamPurchase?: boolean;

  // ── Engagement (Steam) ───────────────────────────────────────
  /** Number of comments on this review (Steam). When > 0 the
   *  frontend renders a "💬 N comments" link to the reviewer's
   *  Steam community profile. */
  commentCount?: number;
  /** Full reaction breakdown. Sorted by count descending by the
   *  frontend; only reactions with `count > 0` are returned. */
  reactions?: SteamReaction[];
  /** Steam's recommendation confidence percentage (0-100). */
  weightVoteUpPercentage?: number;

  // ── Reviewer hardware (Steam "computer configuration") ────────
  /** Normalized reviewer hardware, pre-parsed by the Rust backend
   *  from Steam's unstable `hardware` block. */
  hw?: SteamHardware;
}

/** Normalized reviewer hardware ("computer configuration"). Every field is
 *  optional — Steam's hardware block is sparse and varies across reviews. */
export interface SteamHardware {
  os?: string;
  cpuName?: string;
  gpuName?: string;
  /** System RAM in megabytes. */
  systemRamMb?: number;
  /** Video RAM in megabytes. */
  vramSizeMb?: number;
}

export interface ReviewFetchResult {
  reviews: IgdbReview[];
  /** "steam" | "igdb" | "none" */
  source: string;
  error?: string;
  /** Total number of reviews matching the query (Steam `total_matching`). */
  totalReviews?: number;
  /** Cursor for fetching the next page. null when no more pages. */
  cursor?: string | null;
  steamReviewScore?: number;
  steamReviewScoreDesc?: string;
  steamTotalPositive?: number;
  steamTotalNegative?: number;
}

export interface LanguageSupportInfo {
  language: string;
  supportType: string;
}

/** Steam achievement data synced from Steam. */
export interface SteamAchievement {
  apiname: string;
  name: string;
  description: string;
  achieved: boolean;
  unlocktime: number;
  icon?: string;
  icongray?: string;
}

// ─── Steam Reactions (reviewer-applied emoji reactions) ────────────────────

/** Steam's reaction emoji table. The `type` integer is the same
 *  value Steam returns in `reactions[].reactionType`; we map it to
 *  an emoji + label here so the renderer doesn't need to know
 *  the integer semantics. The label is used in tooltips and the
 *  "Show more" expanded view. */
/** Steam review reaction table (reaction awards). `label` is the award name,
 *  `description` the flavour text shown in tooltips, and `emoji` a fallback
 *  glyph used if the reaction image asset fails to load. The static images
 *  live in `public/reactions/{type}.png` (mirrored from Steam). */
export const STEAM_REACTIONS: Record<
  number,
  {
    label: string;
    description: string;
    labelKey: string;
    descriptionKey: string;
    emoji: string;
  }
> = {
  // label/description stay as the English fallback for plain-data
  // consumers (ReviewRow); labelKey/descriptionKey are resolved at
  // render time by translator-aware consumers via steamReactionText().
  1: { label: "Deep Thoughts", labelKey: "steamReaction.1.label", description: "Trained dolphins couldn't get to the bottom of this one.", descriptionKey: "steamReaction.1.description", emoji: "🤔" },
  2: { label: "Heartwarming", labelKey: "steamReaction.2.label", description: "Makes you want to go out and show a rainbow to a kitten.", descriptionKey: "steamReaction.2.description", emoji: "🌈" },
  3: { label: "Hilarious", labelKey: "steamReaction.3.label", description: "There's funny, and then there's this absolute gem.", descriptionKey: "steamReaction.3.description", emoji: "😂" },
  4: { label: "Hot Take", labelKey: "steamReaction.4.label", description: "You can't start a fire without a spark, and some gasoline.", descriptionKey: "steamReaction.4.description", emoji: "🔥" },
  5: { label: "Poetry", labelKey: "steamReaction.5.label", description: "Such elegant prose! A literary feast.", descriptionKey: "steamReaction.5.description", emoji: "📜" },
  6: { label: "Extra Helpful", labelKey: "steamReaction.6.label", description: "If this were any more helpful I wouldn't need a brain.", descriptionKey: "steamReaction.6.description", emoji: "🧠" },
  7: { label: "Gotta Have It", labelKey: "steamReaction.7.label", description: "Just hand it over, nice and easy.", descriptionKey: "steamReaction.7.description", emoji: "🤲" },
  8: { label: "Michelangelo", labelKey: "steamReaction.8.label", description: "It belongs in a museum (and my inventory).", descriptionKey: "steamReaction.8.description", emoji: "🎨" },
  9: { label: "Treasure", labelKey: "steamReaction.9.label", description: "We found it! We found the booty!", descriptionKey: "steamReaction.9.description", emoji: "💰" },
  10: { label: "Mind Blown", labelKey: "steamReaction.10.label", description: "Human brains aren't ready for this much awesomeness.", descriptionKey: "steamReaction.10.description", emoji: "🤯" },
  11: { label: "Golden Unicorn", labelKey: "steamReaction.11.label", description: "Shine on Golden Unicorn, shine on.", descriptionKey: "steamReaction.11.description", emoji: "🦄" },
  12: { label: "Mad Scientist", labelKey: "steamReaction.12.label", description: "It's Alive!", descriptionKey: "steamReaction.12.description", emoji: "🧪" },
  13: { label: "Clever", labelKey: "steamReaction.13.label", description: "Gold medal in mental gymnastics.", descriptionKey: "steamReaction.13.description", emoji: "🤸" },
  14: { label: "Warm Blanket", labelKey: "steamReaction.14.label", description: "Oh to be a cozy blob in a blanket.", descriptionKey: "steamReaction.14.description", emoji: "🛌" },
  15: { label: "Saucy", labelKey: "steamReaction.15.label", description: "Sometimes you just need to kick it up a notch.", descriptionKey: "steamReaction.15.description", emoji: "🌶️" },
  16: { label: "Slow Clap", labelKey: "steamReaction.16.label", description: "Every standing ovation starts with a single clap.", descriptionKey: "steamReaction.16.description", emoji: "👏" },
  17: { label: "Take My Points", labelKey: "steamReaction.17.label", description: "Shut up and take my Steam Points!", descriptionKey: "steamReaction.17.description", emoji: "🪙" },
  18: { label: "Wholesome", labelKey: "steamReaction.18.label", description: "Like laying in the grass on a warm sunny day.", descriptionKey: "steamReaction.18.description", emoji: "🌻" },
  19: { label: "Jester", labelKey: "steamReaction.19.label", description: "An important part of any royal court.", descriptionKey: "steamReaction.19.description", emoji: "🃏" },
  20: { label: "Fancy Pants", labelKey: "steamReaction.20.label", description: "Nothing says fancy like a well tailored pair of pants.", descriptionKey: "steamReaction.20.description", emoji: "👖" },
  21: { label: "Whoa", labelKey: "steamReaction.21.label", description: "There are no words.", descriptionKey: "steamReaction.21.description", emoji: "😮" },
  22: { label: "Super Star", labelKey: "steamReaction.22.label", description: "Leaping through the sky, like a tiger defying the laws of gravity.", descriptionKey: "steamReaction.22.description", emoji: "⭐" },
  23: { label: "Wild", labelKey: "steamReaction.23.label", description: "Can't tame this awesomeness.", descriptionKey: "steamReaction.23.description", emoji: "🐯" },
  24: { label: "Winner", labelKey: "steamReaction.24.label", description: "The absolute best! Or first. At least for now.", descriptionKey: "steamReaction.24.description", emoji: "🏆" },
  25: { label: "Beautiful", labelKey: "steamReaction.25.label", description: "Words cannot describe, so this award will have to do.", descriptionKey: "steamReaction.25.description", emoji: "💖" },
  26: { label: "Helpful", labelKey: "steamReaction.26.label", description: "You're a credit to the team.", descriptionKey: "steamReaction.26.description", emoji: "🙌" },
  27: { label: "Fire", labelKey: "steamReaction.27.label", description: "This isn't the first of great works of art, and probably won't be the last.", descriptionKey: "steamReaction.27.description", emoji: "🔥" },
  28: { label: "Funny", labelKey: "steamReaction.28.label", description: "ROFL. Or LOL at the very least.", descriptionKey: "steamReaction.28.description", emoji: "😆" },
  29: { label: "One Hundred", labelKey: "steamReaction.29.label", description: "Totally, absolutely, completely agree.", descriptionKey: "steamReaction.29.description", emoji: "💯" },
  30: { label: "Life Saver", labelKey: "steamReaction.30.label", description: "You've saved me from my tight spot.", descriptionKey: "steamReaction.30.description", emoji: "🛟" },
  31: { label: "Perfect", labelKey: "steamReaction.31.label", description: "Couldn't be more correct or on point.", descriptionKey: "steamReaction.31.description", emoji: "🎯" },
  32: { label: "Plus One", labelKey: "steamReaction.32.label", description: "I agree. I think everyone should know that I agree.", descriptionKey: "steamReaction.32.description", emoji: "➕" },
  33: { label: "Smart", labelKey: "steamReaction.33.label", description: "Ingenuity at its finest.", descriptionKey: "steamReaction.33.description", emoji: "🧠" },
  34: { label: "Pure Gold", labelKey: "steamReaction.34.label", description: "So valuable and shiny I want to put it in a box.", descriptionKey: "steamReaction.34.description", emoji: "🥇" },
  35: { label: "Wholesome", labelKey: "steamReaction.35.label", description: "So cozy, so warm.", descriptionKey: "steamReaction.35.description", emoji: "🤗" },
};

/** Path to the bundled static reaction image for a Steam reaction type.
 *  Returns null for unknown types (renderer falls back to the emoji).
 *  Relative on purpose: the packaged renderer loads from `file://`, where a
 *  leading slash would point at the drive root. Render it through
 *  `resolvePublicAssetUrl`. */
/** Resolve a reaction label/description through a translator, falling
 *  back to the English fields when a key resolves to itself. */
export function steamReactionText(
  reactionType: number,
  translate: (key: string) => string,
): { label: string; description: string; emoji: string } | null {
  const meta = STEAM_REACTIONS[reactionType];
  if (!meta) return null;
  const label = translate(meta.labelKey);
  const description = translate(meta.descriptionKey);
  return {
    label: label === meta.labelKey ? meta.label : label,
    description: description === meta.descriptionKey ? meta.description : description,
    emoji: meta.emoji,
  };
}

export function reactionImagePath(reactionType: number): string | null {
  return STEAM_REACTIONS[reactionType] ? `reactions/${reactionType}.png` : null;
}

/** Options controlling a Steam reviews query. Mirrors the params the
 *  backend forwards to Steam's `IUserReviewsService/GetAppReviews` endpoint. */
export interface ReviewQueryOptions {
  /** Display order → Steam `filter` enum (Helpful/Recent/Funny). */
  display: "summary" | "all" | "recent" | "funny";
  /** Recommendation → Steam `review_type`: "all"|"positive"|"negative". */
  reviewType: "all" | "positive" | "negative";
  /** Purchase source → Steam `purchase_type`: "all"|"steam"|"other". */
  purchaseType: "all" | "steam" | "other";
  language: string;
  playtimePreset: "none" | "over_1h" | "over_10h" | "custom";
  playtimeMinHours: number;
  playtimeMaxHours: number;
  playtimeDevice: "all" | "deck";
  useHelpfulSystem: boolean;
}

/** Steam language codes accepted by the appreviews `language=` param.
 *  Each entry is a tuple of (Steam code, display label, ISO country code
 *  for the inline-SVG `FlagIcon` — "globe" for the all-languages entry).
 *  The order matches Playnite's `SteamLanguage.cs` enum. */
export const STEAM_LANGUAGES: { code: string; label: string; flag: string }[] = [
  { code: "all",        label: "All languages",          flag: "globe" },
  { code: "english",    label: "English",                flag: "gb" },
  { code: "schinese",   label: "简体中文",              flag: "cn" },
  { code: "tchinese",   label: "繁體中文",              flag: "tw" },
  { code: "japanese",   label: "日本語",                flag: "jp" },
  { code: "koreana",    label: "한국어",                flag: "kr" },
  { code: "russian",    label: "Русский",              flag: "ru" },
  { code: "ukrainian",  label: "Українська",           flag: "ua" },
  { code: "german",     label: "Deutsch",                flag: "de" },
  { code: "french",     label: "Français",               flag: "fr" },
  { code: "italian",    label: "Italiano",               flag: "it" },
  { code: "spanish",    label: "Español (España)",       flag: "es" },
  { code: "latam",      label: "Español (Latinoamérica)", flag: "mx" },
  { code: "portuguese", label: "Português (Portugal)",   flag: "pt" },
  { code: "brazilian",  label: "Português (Brasil)",     flag: "br" },
  { code: "polish",     label: "Polski",                 flag: "pl" },
  { code: "czech",      label: "Čeština",                flag: "cz" },
  { code: "hungarian",  label: "Magyar",                 flag: "hu" },
  { code: "romanian",   label: "Română",                 flag: "ro" },
  { code: "bulgarian",  label: "Български",              flag: "bg" },
  { code: "greek",      label: "Ελληνικά",              flag: "gr" },
  { code: "turkish",    label: "Türkçe",                 flag: "tr" },
  { code: "thai",       label: "ไทย",                    flag: "th" },
  { code: "vietnamese", label: "Tiếng Việt",             flag: "vn" },
  { code: "indonesian", label: "Bahasa Indonesia",       flag: "id" },
  { code: "finnish",    label: "Suomi",                  flag: "fi" },
  { code: "swedish",    label: "Svenska",                flag: "se" },
  { code: "danish",     label: "Dansk",                  flag: "dk" },
  { code: "norwegian",  label: "Norsk",                  flag: "no" },
  { code: "dutch",      label: "Nederlands",             flag: "nl" },
];

// ─── Rich About Payload (Steam `about_the_game` + trailers) ────────────────────

/**
 * A single trailer / gameplay clip sourced from the Steam store's
 * `data.movies[]` array. The frontend AboutSection renders one
 * `<video>` tile per entry with `poster = thumbnail`. Webm is the
 * preferred `<source>` (smaller, better quality at the same bitrate)
 * with mp4 as the universal fallback for Safari / mobile / WebView
 * contexts.
 */
export interface MovieEntry {
  id: number;
  name?: string;
  /** Steam CDN JPG poster — set as `<video poster>`. */
  thumbnail?: string;
  /** Best-res webm URL (max -> 480p fallback chain). */
  webm?: string;
  /** Best-res mp4 URL (max -> 480p -> full fallback chain). */
  mp4?: string;
  /** Steam HLS master playlist (.m3u8, H.264). Present on newer trailers
   *  that drop the legacy webm/mp4 slots; played via hls.js. */
  hlsH264?: string;
  /** Steam's "main trailer" flag. Highlighted in the UI when true. */
  highlight: boolean;
}

/**
 * The combined "About" payload returned by `get_about_section`.
 * Sourced Steam-first (HTML body + trailers); falls back to IGDB
 * plain text when Steam is unavailable. `source === "none"` means
 * "no data" — the frontend should hide the section or fall back to
 * the legacy `game.description` field.
 */
export interface RichAboutPayload {
  /** `"steam" | "igdb" | "none"` */
  source: string;
  /** Deep-link to the source page (Steam store / IGDB game). */
  sourceUrl?: string;
  /** Human-readable source name ("Steam" / "IGDB"). */
  sourceName?: string;
  /**
   * Raw HTML body (Steam `about_the_game`). Rendered with
   * `dangerouslySetInnerHTML` after minimal client-side
   * sanitization; includes Steam CDN `<img>` tags as inline
   * images/GIFs.
   */
  aboutHtml?: string;
  /** Plain-text fallback (Steam `short_description` or IGDB summary). */
  aboutText?: string;
  /** Localized concise short description from Steam store page. */
  shortDescription?: string;
  /** Steam storefront release date string (e.g. "27 Feb, 2025" or "Coming Soon"). */
  releaseDate?: string;
  /** Steam trailers / gameplay videos. */
  movies: MovieEntry[];
  /** Unix-seconds timestamp of the last successful fetch. */
  fetchedAt: number;
}

/**
 * A language-keyed bundle of localized {@link RichAboutPayload}s,
 * returned by the `get_about_bundle` Tauri command. Keys are Steam
 * `l=` codes (e.g. "english", "schinese"). The frontend selects the
 * entry matching the active UI language, falling back to
 * `defaultLanguage`, then the first available entry.
 */
export interface AboutBundle {
  byLanguage: Record<string, RichAboutPayload>;
  /** Canonical default language code (always "english"). */
  defaultLanguage: string;
}

// ─── System Requirements (Steam `pc_requirements`) ────────────────────────────

/**
 * Structured system requirements, parsed from Steam's variable
 * HTML `pc_requirements.minimum` / `pc_requirements.recommended`
 * payload on the Rust side. Every field is optional because
 * Steam frequently omits one or more sections (Mac-only games
 * have no Windows spec, older indie titles skip VR Support,
 * etc.) — the frontend silently drops empty rows so the card
 * never has meaningless `—` entries.
 *
 * Field coverage mirrors the entire Steam taxonomy:
 *   - os                Windows / macOS / SteamOS + Linux
 *   - processor         CPU requirement
 *   - memory            RAM requirement
 *   - graphics          GPU requirement
 *   - directX           DirectX version
 *   - network           online play requirement
 *   - storage           disk footprint requirement
 *   - soundCard         sound card / audio requirement
 *   - vrSupport         VR headset + controller requirement
 *   - additionalNotes   free-form footnote ("Requires X controller",
 *                       "64-bit only", "SSD recommended", etc.)
 */
export interface RequirementsSpec {
  os?: string;
  processor?: string;
  memory?: string;
  graphics?: string;
  directX?: string;
  network?: string;
  storage?: string;
  soundCard?: string;
  vrSupport?: string;
  additionalNotes?: string;
}

/**
 * Combined system-requirements payload returned by the
 * `get_recommended_config` Tauri command. Source priority is
 * Steam-only (IGDB doesn't expose specs); `source === "none"`
 * means the game has no Steam appid and the section should hide
 * entirely.
 *
 * When `minimum` AND `recommended` are both `None` BUT
 * `minimumHtml` / `recommendedHtml` carry values, the parser
 * simply didn't recognise any labels in the raw HTML — the
 * frontend should fall back to rendering the raw HTML through
 * its existing sanitizer rather than dropping the section
 * silently.
 */
export interface PcRequirementsPayload {
  /** `"steam" | "none"` */
  source: string;
  /** Deep-link to the Steam app page (for the "View on Steam" footer). */
  sourceUrl?: string;
  /** Human-readable source name ("Steam"). */
  sourceName?: string;
  /** Parsed minimum spec (lower bar to launch the game). */
  minimum?: RequirementsSpec;
  /** Parsed recommended spec (bar for a smooth experience). */
  recommended?: RequirementsSpec;
  /**
   * Raw Steam `pc_requirements.minimum` HTML, preserved as a
   * last-resort fallback when the label parser missed any spec
   * (unrecognised label → freeform paragraph).
   */
  minimumHtml?: string;
  /** Raw Steam `pc_requirements.recommended` HTML fallback. */
  recommendedHtml?: string;
  /** Unix-seconds timestamp of the last successful fetch. */
  fetchedAt: number;
}

// ─── Steam Store Features Types (responsive_apppage_details_left) ───────────

export interface SteamFeatureItem {
  id?: number;
  name: string;
  iconUrl?: string;
  searchUrl?: string;
}

export interface SteamControllerSupport {
  fullSupport: boolean;
  partialSupport: boolean;
  gamepadPreferred: boolean;
  xbox: boolean;
  ps4: boolean;
  ps5: boolean;
}

export interface SteamNoticeItem {
  text: string;
  linkUrl?: string;
  linkText?: string;
  isAnticheat: boolean;
}

export interface SteamStoreFeaturesPayload {
  appId: number;
  features: SteamFeatureItem[];
  controllerSupport?: SteamControllerSupport;
  notices: SteamNoticeItem[];
  fetchedAt: number;
}

// ─── Achievements / Success Story Types ─────────────────────────────────────

/** A single achievement definition + user progress (from Steam API merge). */
export interface Achievement {
  apiName: string;
  displayName: string;
  description: string;
  /** Icon URL when unlocked. */
  icon: string;
  /** Icon URL when locked. */
  iconGray: string;
  achieved: boolean;
  /** Unix timestamp of unlock (0 if locked). */
  unlockTime: number;
  /** Global unlock percentage (0–100). */
  percent: number;
}

/** Per-game achievement data returned from the backend. */
export interface GameAchievementData {
  steamAppId: number;
  achievements: Achievement[];
  total: number;
  unlocked: number;
  locked: number;
  /** Timestamp (ms) when this data was last fetched. Set by the frontend. */
  lastSynced?: number;
  /** Active achievement source (defaults to "steam" for legacy data). */
  source?: AchievementSource;
  /** Provider-side game id for the source (e.g. a Steam appid). */
  providerId?: string;
}

/** Supported achievement providers. */
export type AchievementSource = "steam" | "retro" | "manual" | "gog" | "epic";

/** One `achievement_links` row: per-game source identity + manual unlock state. */
export interface AchievementLink {
  gameId: string;
  source: AchievementSource;
  providerId?: string | null;
  displayName?: string | null;
  sourceUrl?: string | null;
  /** apiName -> unix-seconds unlock time for manually-unlocked achievements. */
  manualUnlocks?: Record<string, number> | null;
  createdAt?: number;
  updatedAt?: number;
}

/** One row of the user's platform → RetroAchievements console mapping. */
export interface RetroConsoleMapEntry {
  platform: string;
  consoleId: number;
}

/** Fields accepted by `retro_save_settings` (all optional; `apiKey` is write-only). */
export interface RetroSettingsUpdate {
  username?: string;
  apiKey?: string;
  consoleMap?: RetroConsoleMapEntry[];
  enabled?: boolean;
}

/** RetroAchievements settings surface. Credentials are masked — the API key never leaves Rust. */
export interface RetroSettings {
  /** RA username; `null` when not configured (keychain-backed). */
  username?: string | null;
  /** Whether a non-empty API key is stored in the OS keychain. */
  hasApiKey: boolean;
  /** platform → RA console mapping. */
  consoleMap: RetroConsoleMapEntry[];
  /** Master toggle (kv_store-backed). */
  enabled: boolean;
}

/** A RetroAchievements console (`API_GetConsoleIDs` row). */
export interface RaConsole {
  id: number;
  name: string;
}

/** A search hit from a console's full RA game list. */
export interface RaSearchResult {
  id: number;
  title: string;
  numAchievements: number;
}

/** One Steam Store search candidate for manual linking. */
export interface SteamSearchResult {
  appid: number;
  name: string;
}

/** One manual unlock entry sent to `manual_save_unlocks`. */
export interface ManualUnlock {
  apiName: string;
  /** Unix timestamp (seconds) of the unlock. */
  unlockTime: number;
}

/** One game in a batch source sync (GOG / Epic).
 *
 *  `gameId` is GameIndex's own id — the achievements-cache key the
 *  frontend looks the result up by. It is NOT what the store APIs want:
 *  `storeId` carries the provider-side id (GOG numeric product id, Epic
 *  AppName) and `namespace` the Epic sandbox id, which skips the
 *  AppName → namespace lookup. */
export interface AchievementSyncTarget {
  gameId: string;
  storeId?: string | null;
  namespace?: string | null;
}

/** Per-game outcome of a batch source sync (GOG / Epic). */
export interface BatchSyncResult {
  gameId: string;
  data?: GameAchievementData | null;
  error?: string | null;
}

/** Whole-library achievements cache, keyed by game ID. */
export interface AchievementsCache {
  games: Record<string, GameAchievementData>;
}

/**
 * Compact per-game achievement summary computed by the backend. Replaces
 * the full `GameAchievementData` for every count-only UI surface so the
 * frontend never has to hold the whole cache in memory.
 */
export interface AchievementSummary {
  steamAppId: number;
  total: number;
  unlocked: number;
  lastSynced?: number;
  source: AchievementSource;
  providerId?: string;
  pointsEarned: number;
  pointsTotal: number;
  rarity: Record<AchievementRarity, number>;
  /** Newest unlock timestamp (seconds), 0 when none. */
  lastUnlockTime: number;
}

/** An unlocked achievement plus the game it belongs to. */
export interface AchievementUnlockRecord {
  gameId: string;
  achievement: Achievement;
}

/** One month of unlock activity. */
export interface AchievementMonthlyPoint {
  monthKey: string;
  count: number;
  points: number;
}

/** A game in the perfect / near-completion lists. */
export interface AchievementCompletionEntry {
  gameId: string;
  total: number;
  unlocked: number;
  percentage: number;
  lastUnlockTime: number;
}

/** Library-wide achievement aggregates computed in the backend. */
export interface AchievementLibraryStats {
  total: number;
  unlocked: number;
  overallPct: number;
  perfectGames: number;
  gamesWithData: number;
  avgCompletion: number;
  gamerscoreEarned: number;
  gamerscoreTotal: number;
  bySource: Record<AchievementSource, number>;
  rarityTotal: Record<AchievementRarity, number>;
  rarityUnlocked: Record<AchievementRarity, number>;
}

/**
 * Everything the frontend needs to render achievements without holding
 * the full per-game arrays. Built by `get_achievement_overview`.
 */
/** One year of unlock activity (all-time; feeds the Wrapped page). */
export interface AchievementYearlyPoint {
  year: number;
  count: number;
  points: number;
}

export interface AchievementOverview {
  summaries: Record<string, AchievementSummary>;
  stats: AchievementLibraryStats;
  monthly: AchievementMonthlyPoint[];
  /** All-time unlocks bucketed by local calendar year. */
  yearly: AchievementYearlyPoint[];
  recentUnlocks: AchievementUnlockRecord[];
  rarestUnlocks: AchievementUnlockRecord[];
  perfectGames: AchievementCompletionEntry[];
  nearCompletion: AchievementCompletionEntry[];
}

/** Achievement rarity tier thresholds (based on global unlock %). */
export type AchievementRarity = "common" | "uncommon" | "rare" | "ultra_rare";

/** Determine the rarity tier from a global unlock percentage. */
export function getAchievementRarity(percent: number): AchievementRarity {
  if (percent >= 50) return "common";
  if (percent >= 20) return "uncommon";
  if (percent >= 5) return "rare";
  return "ultra_rare";
}

/** Color codes for rarity tiers. Mapped to theme tokens so they adapt
 *  to light mode and alternate palettes; only neutral grays stay literal. */
export const RARITY_COLORS: Record<AchievementRarity, string> = {
  common: "var(--color-text-muted)",
  uncommon: "var(--color-success)",
  rare: "var(--color-info)",
  ultra_rare: "var(--color-warning)",
};

/** Supported store sources for metadata enrichment. */
export type StoreSource = "steam" | "igdb" | "launchbox" | "manual";


/** All valid store source values for runtime validation. */
export const STORE_SOURCES: readonly StoreSource[] = [
  "steam",
  "igdb",
  "launchbox",
  "manual",
] as const;

/**
 * Library source filter for distinguishing between different game
 * origins (Steam sync, local imports, GOG, etc.).
 */
export type LibrarySource = "all" | "steam" | "local" | "gog" | "epic" | "humble" | "rockstar" | "ubisoft" | "battlenet" | "ea" | "xbox" | "itch";

export type PlayStatus = "backlog" | "playing" | "completed" | "abandoned" | "on_hold";

/**
 * Per-status visual metadata. `labelKey` is an i18n key (resolved at the
 *  call site via `t(labelKey)`) so the same map drives any of the 6
 *  supported languages. `variant` and `color` stay engraved here because
 *  they are non-translatable UI primitives (badge tone + dot color).
 *  Every renderer used to read `PLAY_STATUS_DETAILS[s].label` directly,
 *  which silently locked the UI to English even after users switched
 *  their display language. Renaming to `labelKey` flips every consumer
 *  onto the translation pipeline in one TS-error-driven pass.
 */
export const PLAY_STATUS_DETAILS: Record<
  PlayStatus,
  {
    labelKey: string;
    variant: "default" | "success" | "warning" | "danger" | "info" | "accent";
    color: string;
  }
> = {
  backlog: { labelKey: "game.status.backlog", variant: "default", color: "var(--color-text-muted)" },
  playing: { labelKey: "game.status.playing", variant: "success", color: "var(--color-success)" },
  completed: { labelKey: "game.status.completed", variant: "info", color: "var(--color-info)" },
  on_hold: { labelKey: "game.status.onHold", variant: "warning", color: "var(--color-warning)" },
  abandoned: { labelKey: "game.status.abandoned", variant: "danger", color: "var(--color-danger)" },
};

/** Metadata returned from the backend scraper. */
export interface GameMetadataResult {
  title: string;
  description: string | null;
  developer: string | null;
  publisher: string | null;
  releaseDate: string | null;
  genres: string[];
  images: GameMetadataImages;
  sourceUrl: string;
  sourceName: string;
  storyline?: string;
  igdbRating?: number;
  criticRating?: number;
  themes?: string[];
  gameModes?: string[];
  playerPerspectives?: string[];
  screenshots?: string[];
  videos?: string[];
  websites?: string[];
  timeToBeat?: TimeToBeat;
  similarGames?: SimilarGame[];
  releases?: ReleaseDateInfo[];
  igdbReviews?: IgdbReview[];
  alternativeNames?: string[];
  collection?: string;
  /// IGDB collection ID for the first collection this game belongs
  /// to. Used by the Store GameDetail page's GameRelationsCard to
  /// fetch "Other in Collection" members via the dedicated
  /// `get_collection_games` Tauri command. Mirrors the Rust
  /// `GameMetadataResult.collection_id` field.
  collectionId?: number;
  /** IGDB numeric game id (IGDB's internal `id`). Mirrors the Rust
   *  `GameMetadataResult.igdb_id` field. Persisted by the backend on the
   *  game row so the title stays linked to its IGDB entry. */
  igdbId?: number;
  franchise?: string;
  gameCategory?: string;
  releaseStatus?: string;
  languageSupports?: LanguageSupportInfo[];
  /** VR flag detected by the backend source (Steam VR categories/tags,
   *  IGDB VR platforms, or a standalone "VR" title token). `undefined`
   *  when the source can't tell. */
  isVr?: boolean;
  /** Recompilation/decompilation port flag detected by the backend
   *  source. `undefined` when the source can't tell. */
  recomp?: boolean;
  /** Set when a persisted Steam appid pointed at a different game and was
   *  ignored. The caller clears `steamAppId`/`igdbId` before applying. */
  steamAppIdMismatch?: boolean;
}

/** Image URLs from a metadata source. */
export interface GameMetadataImages {
  icon: string | null;
  cover: string | null;
  hero: string | null;
  banner: string | null;
  logo: string | null;
}

/** One selectable map belonging to a provider entry. Mirrors the Rust
 *  `MapSourceMap` (camelCase JSON). */
export interface MapSourceMap {
  title: string;
  url: string;
}

/** A provider that hosts a map for the requested game. Returned by the
 *  `fetch_game_maps` Tauri command; an empty array means no provider has
 *  a map, so the Map tab stays hidden. */
export interface MapSourceResult {
  /** Stable provider id (`mapgenie`, `gamemaps`, `gamemappers`, `wand`, `gamemapscom`). */
  id: string;
  /** Display label ("MapGenie", "GameMaps", …). */
  label: string;
  /** The game title as that provider names it. */
  title: string;
  /** Preferred map URL (the first map). */
  url: string;
  maps: MapSourceMap[];
}

/** A single categorized image from the LaunchBox Games Database. */
export interface LaunchBoxImageResult {
  category: string;
  region: string | null;
  resolution: string;
  url: string;
}

// ─── Steam Game Stats (popover payload) ────────────────────────────────────

/**
 * Per-game metadata returned by Steam's `appdetails` endpoint. Used
 * by the click-to-expand player-count popover alongside the review
 * breakdown. All fields are optional except `name` so the renderer
 * can degrade gracefully when Steam returns a partial record.
 */
export interface SteamGameDetails {
  /** Display name from the Steam store (e.g. "Counter-Strike 2"). */
  name: string;
  /** First-listed developer. Multi-developer games keep the lead dev. */
  developer: string | null;
  /** First-listed publisher. */
  publisher: string | null;
  /** Pre-formatted release date string from Steam (e.g. "Mar 21, 2024").
   *  Already locale-formatted on the Rust side. */
  releaseDate: string | null;
  /** Steam's `is_free` flag. When true, `priceCents` is `null`. */
  isFree: boolean;
  /** Price in minor units (cents) after any current discount. `null`
   *  when the game is free-to-play or no price is published. */
  priceCents: number | null;
  /** ISO 4217 currency code from the price overview (e.g. "USD"). */
  currency: string | null;
  /** Genre descriptions as Steam surfaces them (e.g. ["Action", "FPS"]). */
  genres: string[];
}

/**
 * Aggregate review breakdown for a Steam app, sourced from
 * `IUserReviewsService/GetAppReviews` (`num_per_page: 1`). We ask for a
 * single review so the response stays small regardless of how many reviews
 * the title has accumulated; only `query_summary` is used.
 */
export interface SteamGameReviews {
  /** Cumulative count of positive reviews over the lifetime of the title. */
  totalPositive: number;
  /** Cumulative count of negative reviews. */
  totalNegative: number;
  /** Sum of `totalPositive + totalNegative`. */
  totalReviews: number;
  /** Steam's 1-9 review score bucket (1 = "Overwhelmingly Negative",
   *  9 = "Overwhelmingly Positive"). `null` when Steam hasn't bucketed
   *  this title yet (very few reviews). */
  score: number | null;
  /** Human-readable bucket label (e.g. "Very Positive", "Mixed"). */
  scoreDesc: string | null;
}

/**
 * Combined payload from `get_steam_game_stats`, consumed by the Game
 * page's stat cards. Each section is returned independently so a partial
 * failure on `appdetails` doesn't blank the review score.
 *
 * Note: the current concurrent-player count is intentionally absent.
 * `<PlayerCountBadge>` and the player-count modal share one frontend
 * store, so re-fetching it here would burn a Steam call and risk the two
 * surfaces disagreeing.
 */
export interface SteamGameStats {
  appId: number;
  details: SteamGameDetails | null;
  reviews: SteamGameReviews | null;
  /** Per-section error string, present only on failure. Renderers
   *  should show "—" (or a friendly fallback) for the failed field
   *  rather than blanking the whole card. */
  detailsError: string | null;
  reviewsError: string | null;
}

// ─── Steam Player History (hover popover line chart) ──────────────────────────

/**
 * One sample in the long-range concurrent-player history returned by
 * `get_steam_player_history` (sourced from the free steamcharts.com CCU
 * feed — the same data SteamDB's charts display). Already downsampled by
 * the backend to ≤180 points, so it plots directly.
 */
export interface SteamPlayerHistoryPoint {
  /** Unix-millisecond timestamp of the sample. */
  timestamp: number;
  /** Concurrent players at sample time. */
  count: number;
}

/**
 * Long-range concurrent-player history for a single Steam appid, returned
 * by `get_steam_player_history`. The `points` series is oldest-first and
 * pre-downsampled; the aggregates let the popover render a summary strip
 * (Current / Peak / Avg) without re-iterating the array.
 */
export interface SteamPlayerHistory {
  appId: number;
  /** Downsampled time-series, oldest first. */
  points: SteamPlayerHistoryPoint[];
  /** Most recent reading in the (filtered) series. */
  current: number;
  /** Peak across the requested range. */
  peakInRange: number;
  /** Unix-ms timestamp of the in-range peak. `null` when unavailable. */
  peakInRangeAt: number | null;
  /** Peak across the entire steamcharts history (all-time). */
  peakAllTime: number;
  /** Unix-ms timestamp of the all-time peak. `null` when unavailable. */
  peakAllTimeAt: number | null;
  /** Arithmetic mean across the requested range. */
  averageInRange: number;
  /** Mean across the equally long window before the range. `null` for
   *  all-time views or when the feed does not reach back that far. */
  previousAverageInRange: number | null;
  /** Number of points in the returned (downsampled) series. */
  sampleCount: number;
  /** True when `points` was downsampled from a denser series. */
  downsampled: boolean;
}

// ─── Community stats (non-Steam audience signals) ─────────────────────────────

/**
 * Live Twitch viewership for a game's Twitch category, returned by
 * `get_twitch_viewers`.
 *
 * This is an **attention proxy**, not a player count: people watching a
 * stream are not necessarily playing, and players who do not watch Twitch
 * are invisible. The UI must therefore always label it "Twitch viewers" and
 * never merge it into a "players" figure.
 */
export interface TwitchViewerCount {
  /** Twitch category id, or `null` when no category could be resolved. */
  gameId: string | null;
  /** Twitch category display name, when resolved. */
  gameName: string | null;
  /** Sum of `viewer_count` across the sampled live streams. */
  viewers: number;
  /** Number of live streams that were summed. */
  streams: number;
  /**
   * `false` when the stream list was capped before the last page, which
   * makes `viewers` a lower bound rather than the full category total.
   */
  exact: boolean;
  /** Unix-ms timestamp of the fetch. */
  asOf: number;
  /** Twitch directory deep link for the category. */
  directoryUrl: string;
}

/** Confidence band MMO Stats publishes with each daily estimate. */
export type MmoEstimateConfidence = "LOW" | "MEDIUM" | "HIGH";

/**
 * MMO Stats daily-player estimate, returned by `get_mmo_estimate`.
 *
 * MMO Stats models **people who play on a typical day** — not concurrent
 * players — and publishes a roughly 50% interval around the central value.
 * `null` from the command means the site abstains ("No reliable estimate")
 * or the title has no MMO Stats page; the UI must render nothing rather
 * than a zero.
 */
export interface MmoPlayerEstimate {
  /** MMO Stats page slug, e.g. `world-of-warcraft`. */
  slug: string;
  /** Day the estimate describes (`YYYY-MM-DD`). */
  asOf: string;
  /** Central daily-player estimate. */
  players: number;
  /** Low end of the published interval, when present. */
  low: number | null;
  /** High end of the published interval, when present. */
  high: number | null;
  /** Published confidence band, when present. */
  confidence: MmoEstimateConfidence | null;
  /** `true` when the row is older than the 7-day freshness window. */
  stale: boolean;
  /** MMO Stats game page the figure came from. */
  sourceUrl: string;
}

// ─── View Density ──────────────────────────────────────────────────────────────

/**
 * User-selectable card layout density in the Store page. Synced to
 * localStorage and applied to every `StoreGameCard` instance.
 *
 *   - compact   : cover-only, minimal footprint
 *   - cozy      : default; cover + small body with genres/platforms
 *   - cinematic : larger cards with body overlaid on the cover
 *   - list      : horizontal row with small image preview + text
 */
export type ViewDensity = "compact" | "cozy" | "cinematic" | "list";

/** Densities the Library page offers (no cinematic tier). */
export type LibraryDensity = "cozy" | "compact" | "list";

export const LIBRARY_DENSITIES: readonly LibraryDensity[] = ["cozy", "compact", "list"];


/** localStorage key for the user's chosen density. */
export const VIEW_DENSITY_STORAGE_KEY = "gamelib_store_density_v1";

/** Default density when nothing is stored (or stored value is invalid). */
export const DEFAULT_DENSITY: ViewDensity = "cozy";

/** All valid density values, for runtime validation in the hook. */
export const VIEW_DENSITIES: readonly ViewDensity[] = [
  "compact",
  "cozy",
  "cinematic",
  "list",
] as const;

// ─── Size Unit ──────────────────────────────────────────────────────────────

/**
 * User-selectable display unit for disk sizes on the Storage tab.
 *
 *   - `gb`  : decimal SI gigabytes (1 GB = 1,000,000,000 bytes).
 *             Matches how Steam, the Windows Explorer Properties
 *             dialog, and most modern OSes report folder size. The
 *             locked default for backward compat.
 *   - `gib` : binary gibibytes  (1 GiB = 1,073,741,824 bytes).
 *             Matches how `df -h` and Task Manager (Windows 10+) report
 *             sizes and is more accurate when summing raw byte counts.
 *
 * The label in the rendered string is uppercase (`"GB"` / `"GIB"`),
 * matching the spec convention. The choice is persisted to localStorage
 * and respected by every `formatSize()` call site across the app.
 */
export type SizeUnit = "gb" | "gib";

/** localStorage key for the user's chosen size unit. */
export const SIZE_UNIT_STORAGE_KEY = "gamelib_size_unit_v1";

/** localStorage key for persisted library filter state (status, source, sort, etc.). */
export const LIBRARY_FILTERS_STORAGE_KEY = "gamelib_library_filters_v1";

/** Default unit when nothing is stored (or stored value is invalid). */
export const DEFAULT_SIZE_UNIT: SizeUnit = "gb";

/** All valid size unit values, for runtime validation in the hook. */
export const SIZE_UNITS: readonly SizeUnit[] = ["gb", "gib"] as const;

/**
 * Speed unit setting:
 * - `bytes`  : Decimal bytes/s (B/s, KB/s, MB/s, GB/s — in French: o/s, ko/s, Mo/s, Go/s). Divisor: 1,000.
 * - `binary` : Binary bytes/s (B/s, KiB/s, MiB/s, GiB/s — in French: o/s, Kio/s, Mio/s, Gio/s). Divisor: 1,024.
 * - `bits`   : Network bits/s (bit/s, kbit/s, Mbit/s, Gbit/s / Mbps). Multiplier: 8, Divisor: 1,000.
 */
export type SpeedUnit = "bytes" | "binary" | "bits";

/** localStorage key for the user's chosen speed unit. */
export const SPEED_UNIT_STORAGE_KEY = "gamelib_speed_unit_v1";

/** Default speed unit when nothing is stored (or stored value is invalid). */
export const DEFAULT_SPEED_UNIT: SpeedUnit = "bytes";

/** All valid speed unit values, for runtime validation in the hook. */
export const SPEED_UNITS: readonly SpeedUnit[] = ["bytes", "binary", "bits"] as const;

// ─── Wishlist ──────────────────────────────────────────────────────────────────

/**
 * A persisted wishlist entry. We store the entire `StoreGameSummary`
 * payload alongside `addedAt` so the wishlist rail renders instantly on
 * next launch without re-querying IGDB.
 */
export interface WishlistEntry extends StoreGameSummary {
  /** Unix timestamp (ms) when the game was added to the wishlist. */
  addedAt: number;
  /** Free-text note the user can attach to a wishlisted game
   *  (e.g. "buy during winter sale", "play after beating X").
   *  Optional and absent for entries added before notes existed. */
  note?: string;
}

/** Shape of `<app_data>/wishlist_cache.json` on disk. */
export interface WishlistCache {
  /** Keyed by IGDB slug for O(1) membership checks. */
  entries: Record<string, WishlistEntry>;
}

// ─── Store Browsing Types ────────────────────────────────────────────────────

/** Category tabs in the Store page.
 *  `coming_soon` lists games releasing in the next ~6 months
 *  (sorted by hype); `new_releases` lists games released in the
 *  last ~30 days. Both are wired in `fetch_store_games` (Rust). */
export type StoreCategory =
  | "trending"
  | "popular"
  | "top"
  | "coming_soon"
  | "new_releases"
  | "all";

/** Lightweight game summary returned from IGDB for store browsing.
 *  Mirrors the Rust StoreGameSummary struct — field names match the
 *  camelCase serialization from the backend. */
export interface StoreGameSummary {
  id: number;
  name: string;
  slug: string;
  summary: string | null;
  rating: number | null;
  aggregatedRating: number | null;
  coverUrl: string | null;
  logoUrl: string | null;
  genres: string[];
  platforms: string[];
  firstReleaseDate: string | null;
  totalRatingCount: number;
  hypes: number;
  /** IGDB follower count. Deprecated upstream and now always zero for fresh
   *  data; kept optional for older cached records. "Most Followed" is ranked
   *  by IGDB PopScore's "Want to Play" primitive on the backend. */
  follows?: number;
  /** External URLs for the title (Steam store page, Epic, official site,
   *  etc.). Populated from IGDB's `websites.url` field so the Store Hero
   *  (and any other card rendering a Steam concurrent-player badge)
   *  can extract the Steam appid without an extra round-trip. */
  websites?: string[];
  /** Optional expanded search-index fields — populated when IGDB provides them
   *  (gracefully undefined for older cached records). Used by
   *  localSearchGames to broaden recall beyond name/genres/platforms/summary. */
  themes?: string[];
  gameModes?: string[];
  alternativeNames?: string[];
  collection?: string | null;
  franchise?: string | null;
  tags?: string[];
}

/** Cache entry wrapper with a fetchedAt timestamp for TTL checks. */
export interface StoreCacheEntry<T> {
  data: T;
  fetchedAt: number;
}

/** Full store cache structure persisted to disk. */
export interface StoreCache {
  /** Cache format version; a mismatch discards all cached pages. */
  version?: number;
  categories: Record<string, StoreCacheEntry<StoreGameSummary[]>>;
  detailCache: Record<string, StoreCacheEntry<GameMetadataResult>>;
}

/** 6-hour cache TTL in milliseconds. */
export const STORE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Bump when the catalogue semantics change (filters, sorting, IGDB mapping):
 * older cached pages are discarded instead of being shown until their TTL.
 */
export const STORE_CACHE_VERSION = 4;

/** TTL for in-memory search results (10 min). Avoids repeat IGDB for same query. */
export const STORE_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

/** Unified debounce for Store search (grid + suggestions share this window). */
export const STORE_SEARCH_DEBOUNCE_MS = 280;

/** URL query-param key for Store search. */
export const STORE_SEARCH_QUERY_PARAM = "q";

/** Max suggestions in the Store autocomplete dropdown. */
export const STORE_SEARCH_SUGGESTION_LIMIT = 8;

/** Number of store games per page (infinite scroll batch size). */
export const STORE_PAGE_SIZE = 20;

// ─── Store Sort ──────────────────────────────────────────────────────────────

/**
 * User-selectable sort order for store browsing. Maps to an IGDB `sort`
 * clause in `fetch_store_games` (Rust), except the three real-time signals
 * (popularity/trending/follows), which IGDB's PopScore primitives rank.
 */
export type StoreSort =
  | "popularity"
  | "rating"
  | "trending"
  | "follows"
  | "release_new"
  | "release_old"
  | "name"
  | "name_desc";

/** Ordered list of sort options for rendering the dropdown. */
export const STORE_SORTS: readonly StoreSort[] = [
  "popularity",
  "rating",
  "trending",
  "follows",
  "release_new",
  "release_old",
  "name",
  "name_desc",
] as const;

/** localStorage key for the set of untracked game IDs (excluded from playtime & process watching). */
export const LS_UNTRACKED_GAMES = "gamelib.untracked_games";

// ─── Store: Recently Viewed / Hidden / Presets (localStorage) ────────────────

/** localStorage key for the last-N store games the user opened. */
export const STORE_RECENTLY_VIEWED_KEY = "gamelib_store_recently_viewed_v1";

/** Max number of recently-viewed store games retained. */
export const STORE_RECENTLY_VIEWED_MAX = 12;

/** localStorage key for the user's recent search queries. */
export const STORE_RECENT_SEARCHES_KEY = "gamelib_store_recent_searches_v1";

/** Max number of recent search queries retained. */
export const STORE_RECENT_SEARCHES_MAX = 8;

/** Curated popular searches shown alongside recent searches in the empty state. */
export const STORE_POPULAR_SEARCHES: readonly string[] = [
  "Elden Ring",
  "Baldur's Gate 3",
  "Cyberpunk 2077",
  "Hades",
  "Stardew Valley",
  "Hollow Knight",
];

/** localStorage key for the set of "not interested" (hidden) game slugs. */
export const STORE_HIDDEN_KEY = "gamelib_store_hidden_v1";

/**
 * localStorage key for the persisted download-source filter selection
 * (`{ sourceIds: string[], matchMode: "all" | "any" }`).
 */
export const STORE_SOURCE_FILTER_KEY = "gamelib_store_source_filter_v1";

/**
 * localStorage key for the persisted plugin-availability filter selection
 * (`{ pluginIds: string[], matchMode: "all" | "any" }`).
 */
export const STORE_PLUGIN_FILTER_KEY = "gamelib_store_plugin_filter_v1";

// ─── Store: Price (CheapShark) ───────────────────────────────────────────────

/** Resolved current price for a game (mirrors the Rust `GamePrice`). */
export interface GamePrice {
  title: string;
  salePrice: number | null;
  normalPrice: number | null;
  discountPercent: number;
  isOnSale: boolean;
  dealUrl: string | null;
  storeId: string | null;
}

// ─── ProtonDB Compatibility ─────────────────────────────────────────────────

/** ProtonDB community-reported Linux / Steam Deck compatibility summary.
 *  Fetched on-demand from the public endpoint
 *  `https://www.protondb.com/api/v1/reports/summaries/{appid}.json`.
 *  The endpoint returns a 404 (no JSON) when a game has zero reports, so
 *  `found` is used to distinguish "no reports yet" from a fetch error. */
export interface ProtonDBStatus {
  /** Whether a summary was found (the endpoint returns 404 with no body
   *  when a game has no reports at all). */
  found: boolean;
  /** Official rating tier. One of: "platinum" | "gold" | "silver" |
   *  "bronze" | "borked" | "pending". "pending" means confidence is too
   *  low for a verdict. */
  tier: ProtonDBTier;
  /** Tier estimate used while `tier` is "pending". */
  provisionalTier?: ProtonDBTier;
  /** Highest tier anyone reported (optimistic). */
  bestReportedTier?: ProtonDBTier;
  /** Recent reports' tier — differs from `tier` when the game is
   *  regressing or improving. */
  trendingTier?: ProtonDBTier;
  /** Confidence in the tier verdict. */
  confidence?: "inadequate" | "low" | "moderate" | "high" | "strong";
  /** Compatibility score in the range 0..1. */
  score?: number;
  /** Total number of community reports. */
  total?: number;
}

export type ProtonDBTier =
  | "pending"
  | "borked"
  | "bronze"
  | "silver"
  | "gold"
  | "platinum";

// ─── CrackWatch Status ──────────────────────────────────────────────────────

/** CrackWatch status scraped from gamestatus.info.
 *
 *  An `isCracked` boolean plus the supporting detail fields. `null`
 *  detail fields mean "unknown" — the card simply omits that row.
 *  Fetched on-demand via the `fetch_crackwatch_status` Tauri command,
 *  which returns `null` when the title couldn't be resolved. */
export interface CrackWatchStatus {
  /** Whether the game has been cracked. Drives the CRACKED/UNCRACKED badge. */
  isCracked: boolean;
  /** Crack date (e.g. "2026-07-09") or null when uncracked / unknown. */
  crackDate: string | null;
  /** Scene group / bypass method (e.g. "RUNE", "EMPRESS") or null. */
  crackGroup: string | null;
  /** DRM protection (e.g. "Denuvo", "Steam") or null. */
  protection: string | null;
}

/** Extract a human-readable game name from an executable file path. */
export function gameNameFromPath(filePath: string): string {
  const fileName = filePath.split(/[\\/]/).pop();
  return (fileName ? stripExecutableExtension(fileName) : "") || "Unknown Game";
}

/** Extract a Steam app id from a `steam://run/12345` path. Returns `null` if
 *  no id can be parsed or the path doesn't look like a Steam protocol URI.
 *  We require an explicit `steam://` prefix to avoid false positives from
 *  local paths like `C:\…\app\12345\game.exe`. */
export function extractSteamAppId(path: string): number | null {
  if (!path) return null;
  const m = path.match(STEAM_URI);
  if (m && m[1]) {
    const id = parseInt(m[1], 10);
    return Number.isFinite(id) ? id : null;
  }
  return null;
}

/** Pull a Steam app id out of an IGDB `websites` URL list. IGDB stores
 *  all external URLs (store pages, wikis, official sites) there; we
 *  scan for the canonical Steam store-page host. This is how manually
 *  added games (local exe / batch) get a Steam identity after IGDB
 *  enrichment — the WebLinks tab already relied on the same trick. */
export function extractSteamAppIdFromWebsites(
  websites: string[] | undefined | null
): number | null {
  if (!websites) return null;
  for (const url of websites) {
    const m = url.match(STEAM_STORE_APP);
    if (m && m[1]) {
      const id = parseInt(m[1], 10);
      if (Number.isFinite(id)) return id;
    }
  }
  return null;
}

/** Resolve the Steam app id for a Game, preferring the explicit
 *  `game.steamAppId` field over parsing the (often-empty) `path`,
 *  then falling back to the IGDB `websites` Steam store URL.
 *  Returns `null` when no source yields a valid id.
 *
 *  This is the canonical "give me the Steam app id" helper — the
 *  ReviewsTab previously called `extractSteamAppId(game.path)`, which
 *  only worked for Steam games launched via the `steam://run/<id>`
 *  protocol and silently returned null for every other case (Steam
 *  games with a local exe path, EGS/GOG games with a Steam listing
 *  we matched via IGDB, manually added exe/batch games, etc.).
 *  Preferring `game.steamAppId` + the websites fallback makes
 *  reviews + deep links work for the entire library. */
export function resolveSteamAppId(game: Game): number | null {
  if (typeof game.steamAppId === "number" && Number.isFinite(game.steamAppId)) {
    return game.steamAppId;
  }
  const fromId = STEAM_GAME_ID.exec(game.id?.trim?.() ?? "");
  if (fromId) {
    const id = Number.parseInt(fromId[1], 10);
    if (Number.isFinite(id) && id > 0) return id;
  }
  const fromPath = extractSteamAppId(game.path);
  if (fromPath != null) return fromPath;
  return extractSteamAppIdFromWebsites(game.websites);
}

/** Parse a play-time string like "142h" or "3h 15m" into total minutes. */
export function parsePlayTime(playTime: string): number {
  let minutes = 0;
  const h = playTime.match(PLAY_TIME_HOURS);
  const m = playTime.match(PLAY_TIME_MINUTES);
  if (h) minutes += parseInt(h[1], 10) * 60;
  if (m) minutes += parseInt(m[1], 10);
  return minutes;
}

/** Format total minutes into a display string (e.g., "2h 30m" or "45m"). */
export function formatPlayTime(totalMinutes: number): string {
  if (!totalMinutes || totalMinutes <= 0 || isNaN(totalMinutes)) return "0h";
  const rounded = Math.round(totalMinutes);
  if (rounded <= 0) return "0h";
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

/**
 * Render a store-reported playtime (total minutes) for overwriting a game's
 * imported playtime during a sync. Returns `null` when the store has no
 * playtime to report, so callers leave the existing value untouched instead
 * of wiping it with `0h`.
 */
export function formatSyncedPlayTime(
  totalMinutes: number | null | undefined
): string | null {
  if (totalMinutes == null || totalMinutes <= 0) return null;
  return formatPlayTime(totalMinutes);
}

/** Add session seconds to a play-time string and return the updated string. */
export function addSessionTime(playTime: string, elapsedSeconds: number): string {
  const currentMinutes = parsePlayTime(playTime);
  const sessionMinutes = Math.round(elapsedSeconds / 60);
  return formatPlayTime(currentMinutes + sessionMinutes);
}

/** Minimum playtime (hours, fractional) before $/hour is considered
 *  meaningful. Below this the number is dominated by tiny-session noise
 *  (a 10-minute lunch session makes any price look absurd), so callers
 *  should show the game as "not enough data" instead. */
export const COST_PER_HOUR_MIN_HOURS = 0.5;

/** Effective $/hour for one game, or `null` when it has no usable data:
 *  no cost set, cost invalid/non-finite, or under the minimum-playtime
 *  threshold. Cost 0 is legal (free / gifted games — returns 0, not null). */
export function costPerHour(game: Pick<Game, "purchaseCost" | "purchaseCurrency" | "playTime"> | undefined): number | null {
  if (!game || typeof game.purchaseCost !== "number" || !isFinite(game.purchaseCost) || game.purchaseCost < 0) return null;
  const hours = parsePlayTime(game.playTime) / 60;
  if (hours < COST_PER_HOUR_MIN_HOURS) return null;
  return game.purchaseCost / hours;
}

/** Where a game's effective cost came from. `stored` = the user's saved
 *  purchase cost (DB); `price` = the current store price the app already
 *  fetched for its price badges (CheapShark, USD), reused as a fallback
 *  so the $/hour tracker works before anything is typed in. */
export type PurchaseCostSource = "stored" | "price";

export interface ResolvedPurchaseCost {
  cost: number;
  currency: string;
  source: PurchaseCostSource;
}

/** Pick the cost the $/hour feature should use for a game: a saved
 *  purchase cost always wins; otherwise the already-known store price
 *  (USD) is reused. Returns `null` when neither is available. */
export function resolvePurchaseCost(
  game: Pick<Game, "purchaseCost" | "purchaseCurrency"> | undefined,
  knownPrice?: number | null
): ResolvedPurchaseCost | null {
  const stored = game?.purchaseCost;
  if (typeof stored === "number" && isFinite(stored) && stored >= 0) {
    return {
      cost: stored,
      currency: (game?.purchaseCurrency || "USD").toUpperCase(),
      source: "stored",
    };
  }
  if (typeof knownPrice === "number" && isFinite(knownPrice) && knownPrice >= 0) {
    return { cost: knownPrice, currency: "USD", source: "price" };
  }
  return null;
}

/** Format a cost with a currency code the way the tracker shows it
 *  (`59.99 USD`), falling back to `USD` when the game has no currency
 *  recorded yet (pre-v16 rows). Always two decimals: cost values live in
 *  cents, and rounding away cents would lie about what the user paid. */
export function formatCost(cost: number, currency?: string): string {
  const code = (currency || "USD").toUpperCase();
  return `${cost.toFixed(2)} ${code}`;
}

/** Lifetime value-for-money aggregates across the priced library.
 *  Currencies are never mixed — each currency is reported separately
 *  ( CheapShark prefill is USD, but manual entries can be anything), and
 *  the returned stanzas are ordered by total spent descending so the UI
 *  can show the dominant one first. `games` with no cost are skipped;
 *  `null` when no priced game qualifies. */
export interface CurrencyValueStats {
  currency: string;
  /** Games with a cost set in this currency. */
  priced: number;
  /** Sum of their purchase costs. */
  spent: number;
  /** Sum of their playtime minutes. */
  minutes: number;
  /** Weighted average cost per hour (spent over total hours). */
  avgPerHour: number;
}

export interface LibraryValueStats {
  byCurrency: CurrencyValueStats[];
  /** Highest cost-per-hour priced game (worst value) and lowest */
  bestValue: { game: Game; perHour: number } | null;
  worstValue: { game: Game; perHour: number } | null;
}

export function libraryValueStats(games: Game[]): LibraryValueStats | null {
  // Group by currency
  const groups = new Map<string, CurrencyValueStats>();
  for (const game of games) {
    if (typeof game.purchaseCost !== "number" || !isFinite(game.purchaseCost) || game.purchaseCost < 0) continue;
    const currency = (game.purchaseCurrency || "USD").toUpperCase();
    let group = groups.get(currency);
    if (!group) {
      group = { currency, priced: 0, spent: 0, minutes: 0, avgPerHour: 0 };
      groups.set(currency, group);
    }
    group.priced += 1;
    group.spent += game.purchaseCost;
    group.minutes += parsePlayTime(game.playTime);
  }
  const byCurrency = [...groups.values()].sort((a, b) => b.spent - a.spent);
  for (const group of byCurrency) {
    group.avgPerHour = group.minutes > 0 ? group.spent / (group.minutes / 60) : 0;
  }

  // Best/worst value (independent of currency for ranking)
  let bestValue: { game: Game; perHour: number } | null = null;
  let worstValue: { game: Game; perHour: number } | null = null;
  for (const game of games) {
    const perHour = costPerHour(game);
    if (perHour == null) continue;
    if (!bestValue || perHour < bestValue.perHour) bestValue = { game, perHour };
    if (!worstValue || perHour > worstValue.perHour) worstValue = { game, perHour };
  }
  if (byCurrency.length === 0) return null;
  return { byCurrency, bestValue, worstValue };
}

// ─── Value for money: per-game verdict, benchmark & projection ──────────────

/** Cost-per-hour buckets for the value verdict, keyed by the currency they
 *  are quoted in. Only currencies whose price level is close enough to USD
 *  are listed: the app does no FX conversion, so calling 15000 JPY/hour
 *  "poor value" would be nonsense. A currency missing from this table simply
 *  gets no verdict. */
export const VALUE_RATE_THRESHOLDS: Record<string, { great: number; fair: number }> = {
  USD: { great: 2, fair: 5 },
  EUR: { great: 2, fair: 5 },
  GBP: { great: 2, fair: 5 },
};

export type ValueVerdict = "great" | "fair" | "poor";

/** Bucket a $/hour rate into a verdict, or `null` when the rate is missing or
 *  the currency has no defined buckets. A free game (rate 0) is `great`. */
export function valueVerdict(
  perHour: number | null | undefined,
  currency?: string
): ValueVerdict | null {
  if (perHour == null || !isFinite(perHour) || perHour < 0) return null;
  const thresholds = VALUE_RATE_THRESHOLDS[(currency || "USD").toUpperCase()];
  if (!thresholds) return null;
  if (perHour <= thresholds.great) return "great";
  if (perHour <= thresholds.fair) return "fair";
  return "poor";
}

/** The rate a game is chasing in the "hours to reach" line. One currency
 *  unit per hour is the classic "worth it" bar and reads well in every
 *  supported language. */
export const VALUE_TARGET_RATE = 1;

export interface ValueBenchmark {
  currency: string;
  /** Priced games in the same currency with a usable rate (this one included). */
  count: number;
  medianPerHour: number;
  /** Share of those games this one beats (higher rate = worse value), 0..1.
   *  `null` with fewer than 3 peers — a percentile over two games is noise. */
  betterThan: number | null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

type ValueInputs = Pick<Game, "purchaseCost" | "purchaseCurrency" | "playTime">;

/** Position a game's rate inside the user's own priced library, currency by
 *  currency. Returns `null` when the game has no usable rate. */
export function valueBenchmark(
  games: ValueInputs[],
  game: ValueInputs | undefined
): ValueBenchmark | null {
  const perHour = costPerHour(game);
  if (perHour == null) return null;
  const currency = (game?.purchaseCurrency || "USD").toUpperCase();
  const rates: number[] = [];
  for (const entry of games) {
    if ((entry.purchaseCurrency || "USD").toUpperCase() !== currency) continue;
    const rate = costPerHour(entry);
    if (rate != null) rates.push(rate);
  }
  if (rates.length === 0) return null;
  const worse = rates.filter((rate) => rate > perHour).length;
  return {
    currency,
    count: rates.length,
    medianPerHour: median(rates),
    betterThan: rates.length >= 3 ? worse / rates.length : null,
  };
}

/** Hours still to play before `cost` amortises down to `targetPerHour`.
 *  Returns 0 once the target is already met, `null` for invalid input. */
export function hoursToReachRate(
  cost: number,
  playTime: string | undefined,
  targetPerHour: number
): number | null {
  if (!isFinite(cost) || cost < 0) return null;
  if (!isFinite(targetPerHour) || targetPerHour <= 0) return null;
  const spentHours = parsePlayTime(playTime || "0h") / 60;
  return Math.max(0, cost / targetPerHour - spentHours);
}

export interface ValueProjection {
  /** Hours on the clock when the projection lands (story or 100% run). */
  hours: number;
  /** Cost per hour at that point. */
  perHour: number;
  /** Which milestone produced it. */
  milestone: "story" | "complete";
}

/** What the rate becomes if the user finishes the game. Returns `null` when
 *  there is no time-to-beat data or the playtime already passed both
 *  milestones (the current rate is then the final one). */
export function valueProjection(
  cost: number,
  playTime: string | undefined,
  timeToBeat?: { normally?: number; hastily?: number; completely?: number } | null
): ValueProjection | null {
  if (!isFinite(cost) || cost < 0 || !timeToBeat) return null;
  const playedHours = parsePlayTime(playTime || "0h") / 60;
  const storyHours = (timeToBeat.normally || timeToBeat.hastily || 0) / 3600;
  const completeHours = (timeToBeat.completely || 0) / 3600;
  if (storyHours > 0 && playedHours < storyHours) {
    return { hours: storyHours, perHour: cost / storyHours, milestone: "story" };
  }
  if (completeHours > 0 && playedHours < completeHours) {
    return { hours: completeHours, perHour: cost / completeHours, milestone: "complete" };
  }
  return null;
}

export interface ValueHistoryPoint {
  /** First day of the month, ISO (`2026-03-01`). */
  month: string;
  /** Cumulative hours played at that point. */
  hours: number;
  /** Cost per hour at that point. */
  rate: number;
}

/** Cumulative cost-per-hour at each of the last `months` month ends, so the
 *  card can draw the rate falling as playtime accumulates. Months with no
 *  recorded play are skipped (the curve only moves when hours do). */
export function valueHistory(
  cost: number,
  sessions: Pick<GameSession, "date" | "durationMin">[],
  months = 12,
  now: number = Date.now()
): ValueHistoryPoint[] {
  if (!isFinite(cost) || cost < 0 || months <= 0) return [];
  const nowDate = new Date(now);
  const firstMonth = new Date(nowDate.getFullYear(), nowDate.getMonth() - (months - 1), 1);
  const baselineMinutes = sessions.reduce((sum, session) => {
    const time = Date.parse(session.date);
    return Number.isFinite(time) && time < firstMonth.getTime()
      ? sum + Math.max(0, session.durationMin)
      : sum;
  }, 0);

  const points: ValueHistoryPoint[] = [];
  let cumulative = baselineMinutes;
  for (let i = 0; i < months; i += 1) {
    const start = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + i, 1);
    const end = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + i + 1, 1);
    const monthMinutes = sessions.reduce((sum, session) => {
      const time = Date.parse(session.date);
      return Number.isFinite(time) && time >= start.getTime() && time < end.getTime()
        ? sum + Math.max(0, session.durationMin)
        : sum;
    }, 0);
    cumulative += monthMinutes;
    if (cumulative < COST_PER_HOUR_MIN_HOURS * 60) continue;
    const hours = cumulative / 60;
    points.push({ month: start.toISOString(), hours, rate: cost / hours });
  }
  return points;
}

/**
 * Format a size in bytes as a human-readable string with 1 decimal.
 *
 * Display policy: 1-decimal, unit-suffixed. The unit defaults to `gb`
 * (decimal SI — 1 GB = 1,000,000,000 bytes) for backward compat with
 * every existing call site; pass `"gib"` to render binary gibibytes
 * (1 GiB = 1,073,741,824 bytes) when the user toggles the size-unit
 * setting in Settings. The label is always uppercase to match the
 * spec convention.
 *
 * `bytes <= 0` (or undefined / null) renders as `0.0 <UNIT>` so callers
 * don't have to special-case empty rows.
 */
export function formatSize(
  bytes: number | undefined | null,
  unit: SizeUnit = DEFAULT_SIZE_UNIT,
  lang?: string
): string {
  const effectiveLang = lang || getActiveLocale();
  const isGib = unit === "gib";
  let label = isGib ? "GiB" : "GB";
  if (effectiveLang === "fr") {
    label = isGib ? "Gio" : "Go";
  } else if (effectiveLang === "ru") {
    label = isGib ? "ГиБ" : "ГБ";
  }
  if (bytes == null || bytes <= 0) return `0.0 ${label}`;
  const divisor = isGib ? 1_073_741_824 : 1_000_000_000;
  return `${(bytes / divisor).toFixed(1)} ${label}`;
}

// ─── Activity & Performance Types ──────────────────────────────────────────────

/** A single gaming session record. */
export interface GameSession {
  id: string;
  gameId: string;
  gameName: string;
  date: string;       // ISO date string
  durationMin: number; // minutes played
  metrics?: SessionMetrics;
}

/** A single real telemetry sample captured during a session. */
export interface PerfSample {
  /** Seconds since the session (metrics collection) started. */
  t: number;
  cpu: number;        // %
  gpu: number;        // %
  ram: number;        // %
  cpuTemp: number;    // °C
  gpuTemp: number;    // °C
  /** Instantaneous FPS when a real source reported it, else null. */
  fps?: number | null;
}

/** Hardware metrics captured during a session. */
export interface SessionMetrics {
  avgFps: number;
  avgCpuUsage: number;     // %
  avgGpuUsage: number;     // %
  avgRamUsage: number;     // %
  avgCpuTemp: number;      // °C
  avgGpuTemp: number;      // °C
  minFps: number;
  maxFps: number;
  resolution: string;      // e.g. "1920x1080"
  /** Real per-sample telemetry. Present for sessions recorded after the
   *  per-sample capture was added; absent (or empty) for older sessions,
   *  in which case the charts fall back to synthetic curves. */
  samples?: PerfSample[];
}

/**
 * Sanity ceiling for any FPS field read from localStorage.
 *
 * Older builds of the RTSS reader validated `avg_fps <= 500` but NOT
 * `max_fps`, so a single uninitialised shared-memory entry could land
 * `maxFps ≈ u32::MAX ≈ 4.3×10⁹` in the persisted session. Once there, every
 * reduce / aggregation consumer (ActivityPage table, GameActivity FPS chart,
 * Splashscreen "Last Played", etc.) renders u32::MAX, and the chart Y-axis
 * auto-spacing lays out at 858993459 / 1717986918 / 2576980777 / 3435973836 /
 * 4294967262 — the 0x33 / 0x66 / 0x99 / 0xCC / 0xFF banding.
 *
 * Note the FE cap (1000) deliberately sits above the Rust per-sample cap
 * (500): the Rust bound is on an *instantaneous* RTSS/MAHM reading
 * (anything past a single sample's rate is the wrong field), whereas this
 * cap is on an *aggregate* session field that legitimately contains
 * momentary spikes higher than any single sample's instantaneous rate.
 * Harmoning the two caps back into one would re-break the chart.
 */
export const SANE_MAX_FPS = 1000;

/**
 * Sanitize a `SessionMetrics` payload read from localStorage so historical
 * FPS-poisoned data doesn't drive downstream UI into the u32::MAX bands.
 *
 * Rules:
 *  1. Each FPS field (avg / min / max) is clamped to `[0, SANE_MAX_FPS]`.
 *     Out-of-range / non-finite values are dropped to 0 (treated as
 *     "this reading is untrustworthy").
 *  2. If avg is sane but min/max are 0 or missing, leave them 0 — the UI
 *     renders "—" for the range. We no longer synthesise a min/max from avg,
 *     matching the backend's no-fabrication FPS policy.
 *  3. Restore the ordering invariant `min ≤ avg ≤ max` for real (non-zero)
 *     min/max pairs that survived the clamp in an inverted order, so
 *     downstream chart generators don't hit their degenerate n > l path.
 *  4. Each run logs a single `console.warn` summarising which fields had
 *     to be repaired, so a real RTSS / MAHM misread isn't silently lost.
 */
// Per-signature dedupe so a 200-session history doesn't spam the
// console with identical warnings. Cleared on reload — if the bug
// recurs after a restart the user sees the warning again.
const warnedSignatures = new Set<string>();

export function sanitizeSessionMetrics(m: SessionMetrics): SessionMetrics {
  const fix = (v: number | null | undefined): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) return 0;
    if (v < 0) return 0;
    if (v > SANE_MAX_FPS) return 0; // poisoned sentinel
    return Math.round(v);
  };

  const originalAvg = m.avgFps;
  const originalMin = m.minFps;
  const originalMax = m.maxFps;

  let avg = fix(originalAvg);
  let min = fix(originalMin);
  let max = fix(originalMax);

  // Restore min ≤ avg ≤ max only for real (non-zero) min/max pairs that
  // survived the clamp in an inverted order (e.g. a legitimate session whose
  // persisted min > max due to enum drift). A session that never recorded a
  // real min/max keeps 0 → the range UI renders "—" rather than a fabricated
  // 0.8×/1.3× spread.
  const lo = Math.min(min, avg, max);
  const hi = Math.max(min, avg, max);
  if (avg > 0 && min > 0 && max > 0 && (min !== lo || max !== hi)) {
    min = lo;
    max = hi;
    avg = Math.min(Math.max(avg, min), max);
  }

  // Single-line observability for poisoned fields vs genuine zeros, so an
  // RTSS / MAHM regression can be diagnosed from the console rather than
  // appearing as a silent "no FPS recorded" empty chart. Deduped per
  // signature so a 200-session history doesn't emit 200 identical warns.
  const poisoned: string[] = [];
  if (typeof originalAvg === "number" && Number.isFinite(originalAvg) && originalAvg > SANE_MAX_FPS) poisoned.push("avg");
  if (typeof originalMin === "number" && Number.isFinite(originalMin) && originalMin > SANE_MAX_FPS) poisoned.push("min");
  if (typeof originalMax === "number" && Number.isFinite(originalMax) && originalMax > SANE_MAX_FPS) poisoned.push("max");
  if (poisoned.length > 0) {
    const sig = poisoned.join(",");
    if (!warnedSignatures.has(sig)) {
      warnedSignatures.add(sig);
      // eslint-disable-next-line no-console
      console.warn(`[sanitizeSessionMetrics] dropped poisoned FPS field(s) [${sig}] from session(s); zeroed min/max (sane cap ${SANE_MAX_FPS}). Once-per-signature dedupe; further occurrences are silent.`);
    }
  }
  // Preserve real per-sample telemetry (clamping any poisoned FPS). Legacy
  // sessions without samples simply carry `undefined` through.
  const samples = m.samples?.map((s) => ({
    ...s,
    fps:
      s.fps != null && Number.isFinite(s.fps) && s.fps >= 0 && s.fps <= SANE_MAX_FPS
        ? s.fps
        : null,
  }));

  return { ...m, avgFps: avg, minFps: min, maxFps: max, samples };
}

/** GPU info returned from the system. */
export interface GpuInfo {
  id: string;
  name: string;
  vendor: string;
  vramMb: number;
  /** PCI vendor:device identifier on Linux (e.g. "10de:2c05") — used by MESA_VK_DEVICE_SELECT. */
  pciId?: string | null;
  /** PCI slot on Linux (e.g. "0000:01:00.0") — unique even for identical GPUs. */
  pciSlot?: string | null;
  /** Vulkan deviceUUID (32 hex chars, no dashes) — DXVK_FILTER_DEVICE_UUID. */
  vulkanUuid?: string | null;
  /** Position in the Vulkan device enumeration — vkdevicechooser layer. */
  vulkanIndex?: number | null;
  /** RandR offload provider name (e.g. "NVIDIA-G0") — PRIME render offload. */
  nvidiaProvider?: string | null;
}

/** Build per-session metric series for trend charts. Each data point comes from
 * a single real recorded session (oldest → newest), so the line connects actual
 * measurements, not synthetic interpolations. */
export function buildSessionMetricsSeries(sessions: GameSession[]): {
  fps: number[];
  gpu: number[];
  cpu: number[];
  ram: number[];
  gpuTemp: number[];
  cpuTemp: number[];
  labels: string[];
} {
  const withMetrics = sessions
    .filter((s) => s.metrics !== undefined)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  const fmt = new Intl.DateTimeFormat(getActiveLocale(), { month: "short", day: "numeric" });

  return {
    fps: withMetrics.map((s) => s.metrics!.avgFps),
    gpu: withMetrics.map((s) => s.metrics!.avgGpuUsage),
    cpu: withMetrics.map((s) => s.metrics!.avgCpuUsage),
    ram: withMetrics.map((s) => s.metrics!.avgRamUsage),
    gpuTemp: withMetrics.map((s) => s.metrics!.avgGpuTemp),
    cpuTemp: withMetrics.map((s) => s.metrics!.avgCpuTemp),
    labels: withMetrics.map((s) => fmt.format(new Date(s.date))),
  };
}

/** Aggregated activity stats over a time period. */
export interface ActivityStats {
  totalSessions: number;
  totalPlayTimeMin: number;
  avgSessionMin: number;
  mostPlayedGame: string;
  mostPlayedGameTimeMin: number;
  dailyAvg: number[];       // 7 values for last 7 days (minutes)
  dailyLabels: string[];    // 7 labels ("Mon", "Tue", etc.)
  weeklyAvg: number[];      // 4-5 values for last weeks
  weeklyLabels: string[];
  genreBreakdown: { genre: string; minutes: number }[];
  platformBreakdown: { platform: string; minutes: number }[];
  /** Top played games ranked by total playtime (descending). */
  topGames: {
    gameId: string;
    gameName: string;
    minutes: number;
    sessions: number;
  }[];
  /** Longest single session in minutes. */
  longestSessionMin: number;
  avgFpsAll: number;
  avgGpuAll: number;
  avgCpuAll: number;
}

// ─── Game Relations (relations card on GamePage + StoreGameDetail) ──────────

/**
 * A single entry in the Game Relations card. Extends `SimilarGame` with
 * optional navigation hints so the same shape works for both library
 * games (navigate to /library/{id}) and store games (navigate to
 * /store/{slug}). The `id` field is always required because it's
 * the deduplication key across groups; everything else is optional.
 */
export interface RelatedGame extends SimilarGame {
  /** IGDB slug for store navigation. Populated for store-mode entries. */
  slug?: string;
  /** Local library game id. Populated for in-library entries. */
  libraryGameId?: string;
  /**
   * True when this related game is already in the user's local library.
   * The card renders a subtle "In library" pill on these entries so the
   * user doesn't open a game they already own.
   */
  inLibrary?: boolean;
}

/**
 * The kind of relationship a `RelatedGame` entry has to the "current"
 * game. Each variant maps to a distinct group section in the
 * GameRelationsCard, ordered in a fixed visual hierarchy (see
 * `RELATION_GROUP_ORDER`).
 *
 * - `same_series`      : same IGDB collection (e.g. "Mass Effect")
 * - `same_franchise`   : same IGDB franchise
 * - `same_developer`   : same developer string in the local library
 * - `same_publisher`   : same publisher string in the local library
 * - `shared_genres`    : ≥2 overlapping genre tags (heuristic)
 * - `in_your_library`  : store-page cross-ref; the store game is in
 *                        the user's local library under a matching name
 * - `other_in_collection` : store-page; other games in the same IGDB
 *                        collection, fetched via `get_collection_games`
 * - `similar`          : IGDB's `similar_games` field
 */
export type RelationType =
  | "same_series"
  | "same_franchise"
  | "same_developer"
  | "same_publisher"
  | "shared_genres"
  | "in_your_library"
  | "other_in_collection"
  | "similar";

/**
 * Fixed visual order for relation groups. Library-mode groups come
 * first (the local-library focus is the primary use case, mirroring
 * Playnite's GameRelations), then store-mode groups (which only
 * appear on the Store game detail page).
 */
export const RELATION_GROUP_ORDER: readonly RelationType[] = [
  "same_series",
  "same_franchise",
  "same_developer",
  "same_publisher",
  "shared_genres",
  "in_your_library",
  "other_in_collection",
  "similar",
];

/**
 * One rendered group inside the GameRelationsCard. The card maps
 * `type` → title → icon and renders the entries as a horizontal
 * row of covers. Groups are computed in a single `useMemo` so the
 * library scan runs at most once per game-change.
 */
export interface RelationGroup {
  /** The relation type — drives title, icon, and order. */
  type: RelationType;
  /** Display title (e.g. "More from this series"). */
  title: string;
  /** Optional sub-label (e.g. "Mass Effect" for the series group). */
  subtitle?: string;
  /** The games in this group, ordered by the per-group sort rule. */
  games: RelatedGame[];
}

/** One external IGDB-related game returned by `get_game_relations`. */
export interface RelatedGameEntry {
  id: number;
  name: string;
  coverUrl?: string | null;
  releaseYear?: number | null;
  rating?: number | null;
}

/** A named IGDB group (franchise or collection) with its member games. */
export interface RelationGameGroup {
  id: number;
  name: string;
  games: RelatedGameEntry[];
}

/** The external relation graph for one seed game, returned by
 *  `get_game_relations`. */
export interface GameRelationsResult {
  franchiseGroups: RelationGameGroup[];
  collectionGroups: RelationGameGroup[];
  similarGames: RelatedGameEntry[];
  developerGames: RelatedGameEntry[];
  publisherGames: RelatedGameEntry[];
}


