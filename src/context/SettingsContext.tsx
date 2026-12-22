// SettingsContext — single source of truth for every new
// user-configurable setting introduced in this drop. Consolidates both
// the Rust-backed launcher settings (close-to-tray, minimize-on-launch,
// disable UAC, OS auto-launch) and the localStorage-backed knobs
// (landing page, accent color, per-vendor sync intervals, Steam
// auto-detect, achievement privacy, Discord rich presence, player-
// count history retention cap, source domain blocklist) so the
// SettingsPage can read from a single hook and every consumer agrees
// on the value.
//
// Architecture: this is intentionally a "client-side" context. The
// localStorage values are mirrored to React state so renders stay
// fast (no async reads in render paths) and the writes update both
// the React state and the storage layer in the same tick so the two
// never disagree. The Rust-backed values are fetched once on mount
// and refreshed after every setter call; shared state with the
// backend is durable because the Rust commands persist each toggle
// to the kv_store on update (see lib.rs::set_*_enabled).
//
// The defaults match the design's "opt-in" stance: every new toggle
// is OFF by default so the upgrade is silent for existing users.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { applyAccentFamily } from "../utils/color";
import { clampDeadzone } from "../hooks/gamepad/gamepadUtils";
import { updateSoundConfig } from "../utils/soundEffects";
import { afterShellRevealed } from "../utils/reveal";
import { MINIMIZE_ON_LAUNCH_KEY, SPLASH_ENABLED_KEY } from "./SplashContext";
import {
  DETAIL_TABS,
  DETAIL_TOP_BAR,
  HERO_ELEMENTS,
  interfacePageDef,
  normalizeDetailTabOrder,
  normalizeDetailTabOrderMap,
  normalizeDetailTopBarOrder,
  normalizeDetailTopBarOrderMap,
  normalizeDetailTopBarVisibilityMap,
  normalizeHeroElementOrder,
  normalizeHeroElementOrderMap,
  normalizeHeroElementVisibilityMap,
  normalizePageItemOrder,
  normalizePageItemOrderMap,
  normalizePageItemVisibilityMap,
  normalizeSidebarSectionVisibility,
  resolveDetailTabOrder,
  resolveDetailTopBarOrder,
  resolveDetailTopBarHidden,
  resolveHeroElementOrder,
  resolveHeroElementHidden,
  type DetailTabKey,
  type DetailTabOrderMap,
  type DetailTabScope,
  type DetailTopBarKey,
  type DetailTopBarOrderMap,
  type DetailTopBarScope,
  type DetailTopBarVisibilityMap,
  type HeroElementKey,
  type HeroElementOrderMap,
  type HeroElementVisibilityMap,
  type HeroScope,
  type InterfacePageKey,
  type PageItemOrderMap,
  type PageItemVisibilityMap,
  type PageWidgetKey,
  type SidebarSectionKey,
  type SidebarSectionVisibility,
} from "./interfaceLayout";
import {
  normalizeHeroGridLayout,
  normalizeHeroGridLayoutMap,
  type HeroGridLayout,
  type HeroGridLayoutMap,
} from "./heroGrid";

// ── LocalStorage keys (one per localStorage-backed setting) ─────────────────
//
// Append-only — never rename a key here without a migration. A
// existing user upgrading from an older build will simply see the
// default for the renamed setting, which is the safer failure mode
// (we never want to silently revert a user's intent).

const LS_LANDING_PAGE = "gamelib.landing_page";
const LS_ACCENT_COLOR = "gamelib.accent_color";
const LS_AUTO_GAME_ACCENT = "gamelib.auto_game_accent";
const LS_UI_SOUND_ENABLED = "gamelib.ui_sound_enabled";
const LS_UI_SOUND_VOLUME = "gamelib.ui_sound_volume";
const LS_SYNC_INTERVAL = "gamelib.sync_interval_minutes";
const LS_STEAM_AUTO_DETECT = "gamelib.steam_auto_detect_enabled";
const LS_ACHIEVEMENT_PRIVACY = "gamelib.hide_achievement_progress";
const LS_DISCORD_PRESENCE = "gamelib.discord_rich_presence_enabled";
// Per-option Discord Rich Presence toggles (Settings → Discord tab).
// Exported so the presence emitters (useSessions, which lives above this
// provider in the tree) can read the persisted choice without the hook.
export const LS_DISCORD_SHOW_ART = "gamelib.discord_show_art";
export const LS_DISCORD_SHOW_PLAYTIME = "gamelib.discord_show_playtime";
export const LS_DISCORD_SHOW_WEBSITE_BUTTON = "gamelib.discord_show_website_button";
export const LS_DISCORD_SHOW_BROWSING = "gamelib.discord_show_browsing";
export const LS_DISCORD_SHOW_STORE_BUTTON = "gamelib.discord_show_store_button";
export const LS_DISCORD_SHOW_DOWNLOADS = "gamelib.discord_show_downloads";
export const LS_DISCORD_STATUS_DISPLAY = "gamelib.discord_status_display";
export const LS_DISCORD_SHOW_ACHIEVEMENTS = "gamelib.discord_show_achievements";
export const LS_DISCORD_SHOW_EXTRA_DETAILS = "gamelib.discord_show_extra_details";
const LS_HISTORY_CAP_DAYS = "gamelib.player_count_history_cap_days";
const LS_BLOCKED_DOMAINS = "gamelib.blocked_source_domains";
// WebLinks / News preview content filter (cosmetic ad hiding + cookie
// consent dismissal). Defaults ON; only an explicit "false" disables it.
const LS_WEBVIEW_CONTENT_FILTER = "gamelib.webview_content_filter";

// Friends (Settings → Privacy → Friends)
const LS_FRIENDS_NOTIFICATIONS = "gamelib.friends.notifications_enabled";
const LS_DM_READ_RECEIPTS = "gamelib.friends.read_receipts_enabled";

// Hardware monitoring (Settings → Hardware tab)
const LS_HW_MONITORING = "gamelib.hardware_monitoring_enabled";
const LS_METRIC_CAPTURE = "gamelib.metric_capture";
const LS_SAMPLING_SEC = "gamelib.metrics_sampling_interval_sec";
const LS_TEMP_UNIT = "gamelib.temp_unit";

// Big Screen controller (gamepad stick deadzones; null = auto-calibrate)
const LS_GAMEPAD_LEFT_DEADZONE = "gamelib.gamepad_left_deadzone";
const LS_GAMEPAD_RIGHT_DEADZONE = "gamelib.gamepad_right_deadzone";

// Interface & Navigation (Settings → Appearance)
const LS_COMMAND_PALETTE_MODE = "gamelib.command_palette_mode";
const LS_CP_DEFAULT_SCOPE = "gamelib.cp_default_scope";
const LS_CP_PREVIEW_DEFAULT = "gamelib.cp_preview_default";
const LS_CP_STORE_SEARCH = "gamelib.cp_store_search";
const LS_CP_REMEMBER_LAST = "gamelib.cp_remember_last";
const LS_CP_ENTER_OPENS = "gamelib.cp_enter_opens";
const LS_NAVBAR_MODE = "gamelib.navbar_mode";
const LS_UI_DENSITY_MODE = "gamelib.ui_density_mode";
const LS_UI_SCALE = "gamelib.ui_scale";
// Set on the very first launch so brand-new users can be defaulted into
// the approachable out-of-the-box state (Simple UI mode, only the
// Store / Library / Community navbar tabs, UI sounds off), while anyone
// who has ever run the app keeps whatever they last chose.
// Append-only, like every other key.
const LS_FIRST_LAUNCH = "gamelib.first_launch";
const LS_REDUCE_MOTION = "gamelib.reduce_motion";
const LS_ANIMATED_MEDIA = "gamelib.animated_media_enabled";
const LS_SHOW_CARD_BADGES = "gamelib.show_card_badges";
const LS_SHOW_GAME_ART_BACKDROP = "gamelib.show_game_art_backdrop";
const LS_SHOW_NAVBAR_NOW_PLAYING = "gamelib.show_navbar_now_playing";
const LS_SHOW_HERO_TILT = "gamelib.show_hero_tilt";
const LS_SHOW_HERO_BACKDROP_CONTROLS = "gamelib.show_hero_backdrop_controls";
const LS_SHOW_HERO_INTERACTIVE_CONTROLS = "gamelib.show_hero_interactive_controls";
// Game & Store detail-page section visibility (Settings → Appearance).
const LS_DETAIL_SECTIONS_VISIBLE = "gamelib.detail_sections_visible";
// Per-item UI visibility (Settings → Interface tab). Same overrides-object
// pattern as detail sections: only OFF entries are persisted.
const LS_INTERFACE_VISIBILITY = "gamelib.interface_visibility";
// Handheld / Steam Deck performance mode (Settings → Interface → Handheld).
// Read by the Big Screen shell, which mirrors it to `data-bigscreen-perf`.
const LS_HANDHELD_PERF = "gamelib.handheld_perf";
// Top navbar tab order (Settings → Interface → Navbar Tabs). Persisted as
// the full array of InterfaceItemKey values so the user's arrangement is
// explicit; normalization on read drops unknown/duplicate keys and
// appends newly added tabs so an upgrade never leaves one unrendered.
const LS_NAVBAR_TAB_ORDER = "gamelib.navbar_tab_order";
// Order of the top-right header buttons (Layout Studio → Global).
const LS_NAVBAR_BUTTON_ORDER = "gamelib.navbar_button_order";
// Which side the app sidebar docks to (Layout Studio → Global).
const LS_SIDEBAR_POSITION = "gamelib.sidebar_position";
// Sidebar top-level element visibility (Layout Studio → Global).
const LS_SIDEBAR_SECTIONS_VISIBLE = "gamelib.sidebar_sections_visible";
// Per-page widget visibility and order (Layout Studio → page tabs).
const LS_PAGE_ITEM_VISIBILITY = "gamelib.page_item_visibility";
const LS_PAGE_ITEM_ORDER = "gamelib.page_item_order";
// Detail-page tab order + hero element order/visibility (Settings → Interface).
const LS_DETAIL_TAB_ORDER = "gamelib.detail_tab_order";
const LS_HERO_ELEMENT_ORDER = "gamelib.hero_element_order";
const LS_HERO_ELEMENT_VISIBILITY = "gamelib.hero_element_visibility";
// Detail-page top-bar order + OFF-only visibility (Settings → Interface).
const LS_DETAIL_TOP_BAR_ORDER = "gamelib.detail_top_bar_order";
const LS_DETAIL_TOP_BAR_VISIBILITY = "gamelib.detail_top_bar_visibility";
// Optional hero grid layout per scope (Layout Studio → hero grid). Absent =>
// the hero keeps rendering its flex/`order` layout.
const LS_HERO_GRID_LAYOUT = "gamelib.hero_grid_layout";
// Linux & Steam Deck support level (Settings → General)
const LS_LINUX_SUPPORT_LEVEL = "gamelib.linux_support_level";

// ── Public shape ─────────────────────────────────────────────────────────────

export type HostPlatform = "windows" | "linux" | "macos" | "unknown";
export type LinuxSupportLevel = "disabled" | "deck_verified" | "full";

export type LandingPage =
  | "home"
  | "library"
  | "store"
  | "wishlist"
  | "deals"
  | "activity"
  | "news"
  | "emulators"
  | "ports"
  | "mods"
  | "achievements"
  | "downloads"
  | "storage"
  | "saves"
  | "community"
  | "friends";

export type SyncIntervalMinutes = 0 | 15 | 30 | 60 | 360 | 720 | 1440;

/** Connection state of the Discord presence thread, tracked from
 *  `discord-presence-status` events so Settings can show "Discord is
 *  not running" when the desktop app is closed. */
export type DiscordStatus = "idle" | "connected" | "notRunning";

/** Which activity line Discord shows under the user's name in the member
 *  list: the app name, the `state` line, or the `details` line. */
export type DiscordStatusDisplay = "name" | "state" | "details";

/** Which individual telemetry streams to record during a session. */
export interface MetricCapture {
  fps: boolean;
  cpu: boolean;
  gpu: boolean;
  ram: boolean;
  cpuTemp: boolean;
  gpuTemp: boolean;
}

/** Temperature display unit for every hardware readout in the UI. */
export type TempUnit = "c" | "f";

export type SidebarPosition = "left" | "right";
export type CommandPaletteMode = "simple" | "full";
export type NavbarMode = "compact" | "full";
export type UiDensityMode = "simple" | "complete";
export type UiScale = "auto" | "85" | "100" | "110" | "125" | "150" | "175" | "200";


/** Individual detail-page sections that can be hidden via settings.
 *  Mirrors the sections rendered on the game detail and store pages.
 *  Each key is persisted independently in localStorage. */
export type DetailSectionKey =
  | "systemRequirements"
  | "gameRelations"
  | "timeToBeat"
  | "speedrun"
  | "protonDb"
  | "releases"
  | "reviews"
  | "activity"
  | "notes"
  | "achievements"
  | "mods"
  | "saves"
  | "weblinks"
  | "pcgamingwiki"
  | "news"
  | "steamFeatures"
  | "dlc"
  | "map"
  | "gallery";

export type DetailSectionVisibility = Record<DetailSectionKey, boolean>;

/** Individual UI elements that can be shown/hidden from the Interface
 *  settings tab. Keys are camelCase; the HTML attribute applied to
 *  `<html>` is the kebab-case form (`data-ui-hide-<key>`).
 *  - nav*: top navbar tabs
 *  - btn*: top-right cluster buttons
 *  - badge*: card badges & overlays
 *  - widget*: per-page widgets (KPI cards, filters, sub-tabs, hero, dashboards)
 *  All default to ON; Simple UI mode hides everything at once and these
 *  toggles only refine visibility in Complete mode. */
export type InterfaceItemKey =
  // Top navbar tabs
  | "navHome"
  | "navStore"
  | "navLibrary"
  | "navWishlist"
  | "navDeals"
  | "navNews"
  | "navEmulators"
  | "navPorts"
  | "navMods"
  | "navActivity"
  | "navAchievements"
  | "navStorage"
  | "navDownloads"
  | "navSaves"
  | "navCommunity"
  | "navFriends"
  // Right-cluster navbar buttons
  | "btnDownloads"
  | "btnSettings"
  | "btnDocs"
  | "btnBigScreen"
  // Card badges & overlays
  | "badgePlatform"
  | "badgePlaytime"
  | "badgeInstall"
  | "badgeRating"
  | "badgeCrackwatch"
  | "badgeCompare"
  // Page widgets
  | "widgetKpis"
  | "widgetFilters"
  | "widgetSubtabs"
  | "widgetHero"
  | "widgetDashboard";

export type InterfaceVisibility = Record<InterfaceItemKey, boolean>;

/** All interface items default to visible so existing users see no change,
 *  except navDownloads which defaults to off (btnDownloads provides the default access). */
export const DEFAULT_INTERFACE_VISIBILITY: InterfaceVisibility = {
  navHome: true,
  navStore: true,
  navLibrary: true,
  navWishlist: true,
  navDeals: true,
  navNews: true,
  navEmulators: true,
  navPorts: true,
  navMods: true,
  navActivity: true,
  navAchievements: true,
  navStorage: true,
  navDownloads: false,
  navSaves: true,
  navCommunity: true,
  navFriends: true,
  btnDownloads: true,
  btnSettings: true,
  btnDocs: true,
  btnBigScreen: true,
  badgePlatform: true,
  badgePlaytime: true,
  badgeInstall: true,
  badgeRating: true,
  badgeCrackwatch: true,
  badgeCompare: true,
  widgetKpis: true,
  widgetFilters: true,
  widgetSubtabs: true,
  widgetHero: true,
  widgetDashboard: true,
};

/** Map an InterfaceItemKey to its `data-ui-hide-*` attribute name. */
export function interfaceAttrKey(key: InterfaceItemKey): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

/** Canonical default order of the top navbar tabs — mirrors the flat tab
 *  list in TopNav so "Reset order" restores the shipped arrangement.
 *  Activity sits sixth so the default Compact navbar pins it exactly like
 *  the pre-reorder builds did; the tabs after it match the old "More"
 *  dropdown order. */
export const DEFAULT_NAVBAR_TAB_ORDER: InterfaceItemKey[] = [
  "navHome",
  "navStore",
  "navLibrary",
  "navWishlist",
  "navDeals",
  "navActivity",
  "navNews",
  "navEmulators",
  "navPorts",
  "navMods",
  "navAchievements",
  "navStorage",
  "navSaves",
  "navDownloads",
  "navCommunity",
  "navFriends",
];

/** Canonical default order of the top-right header buttons — mirrors the
 *  shipped markup in TopNav so "Reset" restores it exactly. */
export const DEFAULT_NAVBAR_BUTTON_ORDER: InterfaceItemKey[] = [
  "btnDownloads",
  "btnSettings",
  "btnDocs",
  "btnBigScreen",
];

/** Normalize a persisted key order: drop unknown and duplicate keys, then
 *  append every known key that is missing so elements added in later
 *  releases still show up at the end of the user's arrangement. */
function normalizeKeyOrder(
  raw: unknown,
  defaults: InterfaceItemKey[],
): InterfaceItemKey[] {
  const known = new Set<string>(defaults);
  const seen = new Set<string>();
  const ordered: InterfaceItemKey[] = [];
  if (Array.isArray(raw)) {
    for (const value of raw) {
      if (typeof value !== "string" || !known.has(value) || seen.has(value)) {
        continue;
      }
      seen.add(value);
      ordered.push(value as InterfaceItemKey);
    }
  }
  for (const key of defaults) {
    if (!seen.has(key)) ordered.push(key);
  }
  return ordered;
}

/** Normalize a persisted navbar order: drop unknown and duplicate keys,
 *  then append every known tab that is missing so tabs added in later
 *  releases still show up at the end of the user's arrangement. */
export function normalizeNavbarTabOrder(raw: unknown): InterfaceItemKey[] {
  let normalized = normalizeKeyOrder(raw, DEFAULT_NAVBAR_TAB_ORDER);
  const stored = Array.isArray(raw) ? raw : null;
  // Orders saved before `navSaves` existed get it appended at the tail by
  // `normalizeKeyOrder`. Slot it where the shipped default places it (right
  // after Storage) so existing installs see it "between Storage and
  // Community" too - but only when the stored order never named it, so an
  // explicit user placement is always preserved.
  if (stored && !stored.includes("navSaves")) {
    const without: InterfaceItemKey[] = normalized.filter((key) => key !== "navSaves");
    const anchor = without.indexOf("navStorage");
    if (anchor >= 0) without.splice(anchor + 1, 0, "navSaves");
    else without.push("navSaves");
    normalized = without;
  }
  // Ports ships between Emulators and Mods; existing orders never named it, so
  // normalizeKeyOrder would otherwise put the new tab at the very end.
  if (stored && !stored.includes("navPorts")) {
    const without: InterfaceItemKey[] = normalized.filter((key) => key !== "navPorts");
    const anchor = without.indexOf("navEmulators");
    if (anchor >= 0) without.splice(anchor + 1, 0, "navPorts");
    else without.push("navPorts");
    normalized = without;
  }
  return normalized;
}

/** Same normalization for the header button cluster. */
export function normalizeNavbarButtonOrder(raw: unknown): InterfaceItemKey[] {
  return normalizeKeyOrder(raw, DEFAULT_NAVBAR_BUTTON_ORDER);
}

export interface SettingsContextValue {
  // ── Launcher (Rust-backed) ───────────────────────────────────────
  closeToTray: boolean;
  setCloseToTray: (next: boolean) => Promise<void>;
  minimizeOnLaunch: boolean;
  setMinimizeOnLaunch: (next: boolean) => Promise<void>;
  restoreOnExit: boolean;
  setRestoreOnExit: (next: boolean) => Promise<void>;
  disableElevationPrompts: boolean;
  setDisableElevationPrompts: (next: boolean) => Promise<void>;
  autoStartEnabled: boolean;
  setAutoStartEnabled: (next: boolean) => Promise<void>;

  // ── LocalStorage-backed ─────────────────────────────────────────
  landingPage: LandingPage;
  setLandingPage: (next: LandingPage) => void;
  accentColor: string | null;
  setAccentColor: (next: string | null) => void;
  autoGameAccent: boolean;
  setAutoGameAccent: (next: boolean) => void;
  uiSoundEnabled: boolean;
  setUiSoundEnabled: (next: boolean) => void;
  uiSoundVolume: number;
  setUiSoundVolume: (next: number) => void;
  syncIntervalMinutes: SyncIntervalMinutes;
  setSyncIntervalMinutes: (next: SyncIntervalMinutes) => void;
  steamAutoDetect: boolean;
  setSteamAutoDetect: (next: boolean) => void;
  hideAchievementProgress: boolean;
  setHideAchievementProgress: (next: boolean) => void;
  discordRichPresence: boolean;
  setDiscordRichPresence: (next: boolean) => void;
  discordStatus: DiscordStatus;
  /** Whether the game cover art (large image) is shown while playing. */
  discordShowArt: boolean;
  setDiscordShowArt: (next: boolean) => void;
  /** Whether total playtime + the live session timer are shown while playing. */
  discordShowPlaytime: boolean;
  setDiscordShowPlaytime: (next: boolean) => void;
  /** Whether the "View Website" presence button is attached while playing. */
  discordShowWebsiteButton: boolean;
  setDiscordShowWebsiteButton: (next: boolean) => void;
  /** Whether the "browsing" activity (which page you're on) is broadcast. */
  discordShowBrowsing: boolean;
  setDiscordShowBrowsing: (next: boolean) => void;
  /** Whether a secondary "store" button is attached while playing. */
  discordShowStoreButton: boolean;
  setDiscordShowStoreButton: (next: boolean) => void;
  /** Whether active downloads are broadcast while no game is running. */
  discordShowDownloads: boolean;
  setDiscordShowDownloads: (next: boolean) => void;
  /** Which line Discord shows in the member list (app name / state / details). */
  discordStatusDisplay: DiscordStatusDisplay;
  setDiscordStatusDisplay: (next: DiscordStatusDisplay) => void;
  /** Whether achievement progress + unlock flashes appear while playing. */
  discordShowAchievements: boolean;
  setDiscordShowAchievements: (next: boolean) => void;
  /** Whether developer/version details and clickable art are included. */
  discordShowExtraDetails: boolean;
  setDiscordShowExtraDetails: (next: boolean) => void;
  historyCapDays: 1 | 7 | 30;
  setHistoryCapDays: (next: 1 | 7 | 30) => void;
  blockedSourceDomains: string[];
  setBlockedSourceDomains: (next: string[]) => void;
  /** Cosmetic ad/cookie-banner filter for the WebLinks and News preview
   *  webviews. On by default; takes effect on the next preview webview. */
  webviewContentFilter: boolean;
  setWebviewContentFilter: (next: boolean) => void;

  // ── Friends (Settings → Privacy → Friends) ─────────────────────
  friendsNotifications: boolean;
  setFriendsNotifications: (next: boolean) => void;
  dmReadReceipts: boolean;
  setDmReadReceipts: (next: boolean) => void;

  // ── Hardware monitoring (Settings → Hardware tab) ───────────────
  hardwareMonitoringEnabled: boolean;
  setHardwareMonitoringEnabled: (next: boolean) => void;
  metricCapture: MetricCapture;
  setMetricCapture: (next: MetricCapture) => void;
  samplingIntervalSec: number;
  setSamplingIntervalSec: (next: number) => void;
  tempUnit: TempUnit;
  setTempUnit: (next: TempUnit) => void;

  // ── Big Screen controller ───────────────────────────────────
  gamepadLeftDeadzone: number | null;
  setGamepadLeftDeadzone: (next: number | null) => void;
  gamepadRightDeadzone: number | null;
  setGamepadRightDeadzone: (next: number | null) => void;

  // ── Interface & Navigation (Settings → Appearance) ──────────────
  commandPaletteMode: CommandPaletteMode;
  setCommandPaletteMode: (next: CommandPaletteMode) => void;
  cpDefaultScope: string;
  setCpDefaultScope: (next: string) => void;
  cpPreviewDefault: boolean;
  setCpPreviewDefault: (next: boolean) => void;
  cpStoreSearchEnabled: boolean;
  setCpStoreSearchEnabled: (next: boolean) => void;
  cpRememberLast: boolean;
  setCpRememberLast: (next: boolean) => void;
  cpEnterOpensPage: boolean;
  setCpEnterOpensPage: (next: boolean) => void;
  navbarMode: NavbarMode;
  setNavbarMode: (next: NavbarMode) => void;
  uiDensityMode: UiDensityMode;
  setUiDensityMode: (next: UiDensityMode) => void;
  isSimpleUi: boolean;
  uiScale: UiScale;
  setUiScale: (next: UiScale) => void;
  reduceMotion: boolean;
  setReduceMotion: (next: boolean) => void;
  /** Whether animated media (animated WebP/APNG covers, animated hero
   *  art and trailer autoplay) is allowed to play. Independent from
   *  `reduceMotion`, which governs UI transitions. */
  animatedMediaEnabled: boolean;
  setAnimatedMediaEnabled: (next: boolean) => void;
  showCardBadges: boolean;
  setShowCardBadges: (next: boolean) => void;
  showGameArtBackdrop: boolean;
  setShowGameArtBackdrop: (next: boolean) => void;
  showNavbarNowPlaying: boolean;
  setShowNavbarNowPlaying: (next: boolean) => void;
  showHeroTilt: boolean;
  setShowHeroTilt: (next: boolean) => void;
  showHeroBackdropControls: boolean;
  setShowHeroBackdropControls: (next: boolean) => void;
  showHeroInteractiveControls: boolean;
  setShowHeroInteractiveControls: (next: boolean) => void;
  /** Reduce visual effects on handheld hardware. The Big Screen shell applies
   *  the `data-bigscreen-perf="low"` attribute when this and handheld mode are
   *  both on. Defaults to ON. */
  handheldPerformanceEnabled: boolean;
  setHandheldPerformanceEnabled: (next: boolean) => void;
  /** Which side the app sidebar docks to (Layout Studio → Global). */
  sidebarPosition: SidebarPosition;
  setSidebarPosition: (next: SidebarPosition) => void;

  // The Layout Studio maps and orders (detail sections, interface
  // navbar/sidebar/page/tab/hero order maps) lives in
  // `LayoutSettingsContextValue` — see `useLayoutSettings` below. It is a
  // separate context so drag-and-drop bursts don't sweep the whole tree.

  // ── Splash screens (Settings → Appearance) ──────────────────────
  /** Show the standalone launch splash while a game starts. Mirrors the
   *  `gamelib-show-splash` key read by `isSplashEnabled()` at launch. */
  launchSplashEnabled: boolean;
  setLaunchSplashEnabled: (next: boolean) => void;
  /** Show the native boot splash window while the app starts. Rust-backed
   *  (kv_store) because the boot path consumes it before the frontend. */
  startupSplashEnabled: boolean;
  setStartupSplashEnabled: (next: boolean) => void;

  // ── Linux & Steam Deck Support ──────────────────────────────────
  hostPlatform: HostPlatform;
  isLinuxHost: boolean;
  isWindowsHost: boolean;
  linuxSupportLevel: LinuxSupportLevel;
  setLinuxSupportLevel: (next: LinuxSupportLevel) => void;
  showDeckVerified: boolean;
  showFullLinuxUi: boolean;

  // True until the very first Rust-side fetch has resolved. Mirrors
  // SettingsPage's existing `steamAuthReady` gating pattern so a
  // remount doesn't show form-state with hydrated values before the
  // backend confirms them.
  ready: boolean;
}

// Narrow feature surface for game cards. A `React.memo` card re-renders on
// any `SettingsContext` change, so cards subscribe to just the handful of
// values they actually render. The provider memoises this shape on those
// primitives, so an unrelated settings write no longer touches every card.
export interface CardDisplaySettings {
  showCardBadges: boolean;
  isSimpleUi: boolean;
  badgePlatform: boolean;
  badgeInstall: boolean;
  badgePlaytime: boolean;
  badgeRating: boolean;
  badgeCrackwatch: boolean;
  badgeCompare: boolean;
}

const DEFAULT_CARD_DISPLAY_SETTINGS: CardDisplaySettings = {
  showCardBadges: true,
  isSimpleUi: false,
  badgePlatform: true,
  badgeInstall: true,
  badgePlaytime: true,
  badgeRating: true,
  badgeCrackwatch: true,
  badgeCompare: true,
};

/** Media/webview preferences consumed by cards, heroes and preview panes. */
export interface MediaViewSettings {
  animatedMediaEnabled: boolean;
  setAnimatedMediaEnabled: (next: boolean) => void;
  webviewContentFilter: boolean;
  setWebviewContentFilter: (next: boolean) => void;
}

const DEFAULT_MEDIA_VIEW_SETTINGS: MediaViewSettings = {
  animatedMediaEnabled: true,
  setAnimatedMediaEnabled: () => {},
  webviewContentFilter: true,
  setWebviewContentFilter: () => {},
};

/** Discord Rich Presence options, split from the wide settings object. */
export type DiscordPresenceSettings = Pick<
  SettingsContextValue,
  | "discordRichPresence"
  | "discordShowBrowsing"
  | "discordShowDownloads"
  | "discordShowArt"
  | "discordShowPlaytime"
  | "discordShowWebsiteButton"
  | "discordShowStoreButton"
  | "discordShowAchievements"
  | "discordShowExtraDetails"
  | "discordStatusDisplay"
>;

const DEFAULT_DISCORD_PRESENCE_SETTINGS: DiscordPresenceSettings = {
  discordRichPresence: false,
  discordShowBrowsing: true,
  discordShowDownloads: true,
  discordShowArt: true,
  discordShowPlaytime: true,
  discordShowWebsiteButton: true,
  discordShowStoreButton: true,
  discordShowAchievements: true,
  discordShowExtraDetails: true,
  discordStatusDisplay: "details",
};

export interface NavbarSettings {
  navbarMode: NavbarMode;
  showNavbarNowPlaying: boolean;
}

const DEFAULT_NAVBAR_SETTINGS: NavbarSettings = {
  navbarMode: "compact",
  showNavbarNowPlaying: true,
};

// Persist the React context instance across Vite HMR module re-evaluations so
// lazy-loaded page chunks never lose their Provider instance.
const globalSettingsObj = globalThis as unknown as {
  __gamelib_settings_context__?: React.Context<SettingsContextValue | null>;
  __gamelib_card_display_settings_context__?: React.Context<CardDisplaySettings>;
  __gamelib_media_view_settings_context__?: React.Context<MediaViewSettings>;
  __gamelib_discord_presence_settings_context__?: React.Context<DiscordPresenceSettings>;
  __gamelib_navbar_settings_context__?: React.Context<NavbarSettings>;
  __gamelib_layout_settings_context__?: React.Context<LayoutSettingsContextValue | null>;
};
export const SettingsContext =
  globalSettingsObj.__gamelib_settings_context__ ??
  (globalSettingsObj.__gamelib_settings_context__ = createContext<SettingsContextValue | null>(null));

const CardDisplaySettingsContext =
  globalSettingsObj.__gamelib_card_display_settings_context__ ??
  (globalSettingsObj.__gamelib_card_display_settings_context__ =
    createContext<CardDisplaySettings>(DEFAULT_CARD_DISPLAY_SETTINGS));

const MediaViewSettingsContext =
  globalSettingsObj.__gamelib_media_view_settings_context__ ??
  (globalSettingsObj.__gamelib_media_view_settings_context__ =
    createContext<MediaViewSettings>(DEFAULT_MEDIA_VIEW_SETTINGS));

const DiscordPresenceSettingsContext =
  globalSettingsObj.__gamelib_discord_presence_settings_context__ ??
  (globalSettingsObj.__gamelib_discord_presence_settings_context__ =
    createContext<DiscordPresenceSettings>(DEFAULT_DISCORD_PRESENCE_SETTINGS));

const NavbarSettingsContext =
  globalSettingsObj.__gamelib_navbar_settings_context__ ??
  (globalSettingsObj.__gamelib_navbar_settings_context__ =
    createContext<NavbarSettings>(DEFAULT_NAVBAR_SETTINGS));

// Layout Studio surface, split from `SettingsContextValue`. Its maps and
// orders change in bursts while drag-and-drop is active, which would
// otherwise sweep every subscribed component in the app. Providers expose
// it through a dedicated context so a card, tab or widget only re-renders
// when the layout state it consumes actually changes.
export interface LayoutSettingsContextValue {
  detailSectionVisible: DetailSectionVisibility;
  setDetailSectionVisible: (key: DetailSectionKey, visible: boolean) => void;
  interfaceVisibility: InterfaceVisibility;
  setInterfaceVisibility: (key: InterfaceItemKey, visible: boolean) => void;
  navbarTabOrder: InterfaceItemKey[];
  setNavbarTabOrder: (next: InterfaceItemKey[]) => void;
  navbarButtonOrder: InterfaceItemKey[];
  setNavbarButtonOrder: (next: InterfaceItemKey[]) => void;
  sidebarSectionVisible: SidebarSectionVisibility;
  setSidebarSectionVisible: (key: SidebarSectionKey, visible: boolean) => void;
  pageItemVisible: PageItemVisibilityMap;
  setPageItemVisible: (
    page: InterfacePageKey,
    widget: PageWidgetKey,
    visible: boolean,
  ) => void;
  pageItemOrder: PageItemOrderMap;
  setPageItemOrder: (page: InterfacePageKey, next: PageWidgetKey[]) => void;
  detailTabOrder: DetailTabOrderMap;
  setDetailTabOrder: (scope: DetailTabScope, next: DetailTabKey[]) => void;
  heroElementOrder: HeroElementOrderMap;
  setHeroElementOrder: (scope: HeroScope, next: HeroElementKey[]) => void;
  heroElementVisibility: HeroElementVisibilityMap;
  setHeroElementVisible: (
    scope: HeroScope,
    key: HeroElementKey,
    visible: boolean,
  ) => void;
  heroGridLayout: HeroGridLayoutMap;
  setHeroGridLayout: (scope: HeroScope, next: HeroGridLayout) => void;
  resetHeroGridLayout: (scope: HeroScope) => void;
  detailTopBarOrder: DetailTopBarOrderMap;
  setDetailTopBarOrder: (scope: DetailTopBarScope, next: DetailTopBarKey[]) => void;
  detailTopBarVisibility: DetailTopBarVisibilityMap;
  setDetailTopBarVisible: (
    scope: DetailTopBarScope,
    key: DetailTopBarKey,
    visible: boolean,
  ) => void;
}

const LayoutSettingsContext =
  globalSettingsObj.__gamelib_layout_settings_context__ ??
  (globalSettingsObj.__gamelib_layout_settings_context__ = createContext<LayoutSettingsContextValue | null>(null));

// ── localStorage helpers (try/catch around every read/write because
// private-browsing modes and some sandboxed contexts throw) ────────────────
function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}
function lsGetJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
function lsSetJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

/** Parse a persisted deadzone value; `null`/empty/invalid → auto (null). */
function parseDeadzoneSetting(raw: string | null): number | null {
  if (raw === null || raw === "") return null;
  const value = parseFloat(raw);
  return Number.isFinite(value) ? clampDeadzone(value) : null;
}

/** First-launch navbar overrides: only Store, Library and Community are
 *  shown; every other tab starts hidden. Persisted as OFF entries only
 *  (same overrides-object pattern as the Interface settings tab), so
 *  returning installs — which never write this blob — keep all tabs. */
const FIRST_LAUNCH_INTERFACE_OVERRIDES: Partial<InterfaceVisibility> = {
  navHome: false,
  navWishlist: false,
  navDeals: false,
  navNews: false,
  navEmulators: false,
  navPorts: false,
  navMods: false,
  navActivity: false,
  navAchievements: false,
  navStorage: false,
  navFriends: false,
};

/**
 * One-time first-launch bootstrap. Writes the out-of-the-box defaults
 * explicitly so every consumer — including StrictMode remounts, which
 * re-run state initializers — reads the same values: Simple UI mode,
 * only Store / Library / Community navbar tabs, and UI sounds OFF.
 * Returning installs already have `gamelib.first_launch` set, so this
 * is a no-op for them and they keep whatever they last chose.
 */
function bootstrapFirstLaunchDefaults(): void {
  if (lsGet(LS_FIRST_LAUNCH) !== null) return;
  lsSet(LS_FIRST_LAUNCH, "1");
  lsSet(LS_UI_DENSITY_MODE, "simple");
  lsSet(LS_UI_SOUND_ENABLED, "false");
  lsSetJSON(LS_INTERFACE_VISIBILITY, FIRST_LAUNCH_INTERFACE_OVERRIDES);
}
bootstrapFirstLaunchDefaults();

/** Default state: every detail-page section starts visible so existing
 *  users see nothing change. Individual sections can be switched off. */
const DEFAULT_DETAIL_SECTION_VISIBILITY: DetailSectionVisibility = {
  systemRequirements: true,
  gameRelations: true,
  timeToBeat: true,
  speedrun: true,
  protonDb: true,
  releases: true,
  reviews: true,
  activity: true,
  notes: true,
  achievements: true,
  mods: true,
  saves: true,
  weblinks: true,
  pcgamingwiki: true,
  news: true,
  steamFeatures: true,
  dlc: true,
  map: true,
  gallery: true,
};

/** Detect initial platform from user agent before Tauri bridge resolves. */
function detectInitialPlatform(): HostPlatform {
  if (typeof navigator === "undefined") return "windows";
  const ua = (navigator.userAgent || "").toLowerCase();
  const plat = (navigator.platform || "").toLowerCase();
  if (plat.includes("win") || ua.includes("windows")) return "windows";
  if (plat.includes("linux") || ua.includes("linux")) return "linux";
  if (plat.includes("mac") || ua.includes("macintosh") || ua.includes("macos")) return "macos";
  return "windows";
}

// ── Provider ────────────────────────────────────────────────────────────────

export function SettingsProvider({ children }: { children: ReactNode }) {
  // Host platform & Linux support level ─────────────────────────────────────
  const [hostPlatform, setHostPlatform] = useState<HostPlatform>(() => {
    // Set before first paint so platform-scoped CSS (e.g. the Linux
    // backdrop-filter fallbacks) applies from the very first frame.
    const p = detectInitialPlatform();
    if (typeof document !== "undefined") {
      document.documentElement.dataset.platform = p;
    }
    return p;
  });

  useEffect(() => {
    let cancelled = false;
    invoke<string>("get_platform")
      .then((p) => {
        if (!cancelled && (p === "windows" || p === "linux" || p === "macos" || p === "unknown")) {
          setHostPlatform(p as HostPlatform);
          document.documentElement.dataset.platform = p;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const isLinuxHost = hostPlatform === "linux";
  const isWindowsHost = hostPlatform === "windows";

  const [linuxSupportLevel, setLinuxSupportLevelState] = useState<LinuxSupportLevel>(() => {
    const stored = lsGet(LS_LINUX_SUPPORT_LEVEL);
    if (stored === "disabled" || stored === "deck_verified" || stored === "full") {
      return stored;
    }
    return detectInitialPlatform() === "linux" ? "full" : "disabled";
  });

  const setLinuxSupportLevel = useCallback((next: LinuxSupportLevel) => {
    setLinuxSupportLevelState(next);
    lsSet(LS_LINUX_SUPPORT_LEVEL, next);
  }, []);

  const showDeckVerified = isLinuxHost || linuxSupportLevel === "deck_verified" || linuxSupportLevel === "full";
  const showFullLinuxUi = isLinuxHost || linuxSupportLevel === "full";

  // Rust-backed state ──────────────────────────────────────────────────────
  const [closeToTray, setCloseToTrayState] = useState(false);
  const [minimizeOnLaunch, setMinimizeOnLaunchState] = useState(false);
  const [restoreOnExit, setRestoreOnExitState] = useState(false);
  const [disableElevationPrompts, setDisableElevationPromptsState] =
    useState(false);
  const [startupSplashEnabled, setStartupSplashEnabledState] = useState(true);
  const [autoStartEnabled, setAutoStartEnabledState] = useState(false);
  const [ready, setReady] = useState(false);

  // Hydrate the backend-backed toggles. Runs on mount and again whenever
  // the backend broadcasts a settings change (see the `settings:changed`
  // listener below), so a secondary window always re-pulls the persisted truth
  // instead of trusting its possibly-stale copy. Failures keep the
  // localStorage-side defaults so the Settings UI still renders (e.g.
  // `npm run dev` in a plain browser with no Tauri bridge).
  const hydrateBackendSettings = useCallback(async () => {
    try {
      const s = await invoke<{
        closeToTrayEnabled: boolean;
        minimizeOnLaunchEnabled: boolean;
        restoreOnExitEnabled: boolean;
        disableElevationPrompts: boolean;
        startupSplashEnabled: boolean;
      }>("get_launcher_settings");
      setCloseToTrayState(s.closeToTrayEnabled);
      setMinimizeOnLaunchState(s.minimizeOnLaunchEnabled);
      try {
        // Mirror the backend value so the launch path can choose the
        // inline splash without an IPC round-trip on the click.
        localStorage.setItem(
          MINIMIZE_ON_LAUNCH_KEY,
          String(s.minimizeOnLaunchEnabled),
        );
      } catch {
        /* ignore */
      }
      setRestoreOnExitState(s.restoreOnExitEnabled);
      setDisableElevationPromptsState(s.disableElevationPrompts);
      setStartupSplashEnabledState(s.startupSplashEnabled);
    } catch {
      /* backend unavailable — defaults stay in effect */
    }
    try {
      const isEnabled = await invoke<boolean>("is_autostart_enabled");
      setAutoStartEnabledState(isEnabled);
    } catch {
      /* same fallback rationale */
    }
    setReady(true);
  }, []);

  useEffect(() => {
    void hydrateBackendSettings();
  }, [hydrateBackendSettings]);

  // Backend settings changes are broadcast as "settings:changed" with a
  // {keys} payload. Re-pull the backend-backed toggles so secondary
  // windows track writes made in the main window. A payload-less event
  // also re-pulls: the hydration is two cheap reads and the alternative
  // is a silently stale toggle.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<unknown>("settings:changed", () => {
      if (disposed) return;
      void hydrateBackendSettings();
    })
      .then((fn) => {
        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => {
        /* no Tauri runtime */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [hydrateBackendSettings]);

  // Setters: dual-write to React state (sync) + Rust kv (async). The
  // optimistic React write keeps the Settings UI responsive; if the
  // Rust call fails we surface it via toast (the page does this)
  // and the next reload picks up the persisted truth again. Argument
  // names MUST match the Rust `#[tauri::command]` parameter names
  // (Tauri 2 sends them through serde camelCase by default).
  const setCloseToTray = useCallback(async (next: boolean) => {
    setCloseToTrayState(next);
    try {
      await invoke("set_close_to_tray_enabled", { enabled: next });
    } catch (err) {
      console.warn("[SettingsContext] set_close_to_tray_enabled failed:", err);
    }
  }, []);

  const setMinimizeOnLaunch = useCallback(async (next: boolean) => {
    setMinimizeOnLaunchState(next);
    try {
      localStorage.setItem(MINIMIZE_ON_LAUNCH_KEY, String(next));
    } catch {
      /* ignore */
    }
    try {
      await invoke("set_minimize_on_launch_enabled", { enabled: next });
    } catch (err) {
      console.warn(
        "[SettingsContext] set_minimize_on_launch_enabled failed:",
        err,
      );
    }
  }, []);

  const setRestoreOnExit = useCallback(async (next: boolean) => {
    setRestoreOnExitState(next);
    try {
      await invoke("set_restore_on_exit_enabled", { enabled: next });
    } catch (err) {
      console.warn(
        "[SettingsContext] set_restore_on_exit_enabled failed:",
        err,
      );
    }
  }, []);

  const setDisableElevationPrompts = useCallback(async (next: boolean) => {
    setDisableElevationPromptsState(next);
    try {
      await invoke("set_disable_elevation_prompts", { enabled: next });
    } catch (err) {
      console.warn(
        "[SettingsContext] set_disable_elevation_prompts failed:",
        err,
      );
    }
  }, []);

  const setStartupSplashEnabled = useCallback(async (next: boolean) => {
    setStartupSplashEnabledState(next);
    try {
      await invoke("set_startup_splash_enabled", { enabled: next });
    } catch (err) {
      console.warn("[SettingsContext] set_startup_splash_enabled failed:", err);
    }
  }, []);

  const setAutoStartEnabled = useCallback(async (next: boolean) => {
    setAutoStartEnabledState(next);
    try {
      await invoke("set_autostart_enabled", { enabled: next });
    } catch (err) {
      console.warn("[SettingsContext] set_autostart_enabled failed:", err);
      // Roll back the optimistic flip so the toggle reflects the OS
      // state the backend actually persisted (or failed to). The page
      // surfaces the error via toast; without this revert the checkbox
      // would stay flipped until the next app restart.
      setAutoStartEnabledState(!next);
      throw err;
    }
  }, []);

  // LocalStorage-backed state ──────────────────────────────────────────────
  const [landingPage, setLandingPageState] = useState<LandingPage>(() => {
    const raw = lsGet(LS_LANDING_PAGE);
    if (
      raw === "home" ||
      raw === "library" ||
      raw === "store" ||
      raw === "wishlist" ||
      raw === "deals" ||
      raw === "activity" ||
      raw === "news" ||
      raw === "emulators" ||
      raw === "ports" ||
      raw === "mods" ||
      raw === "achievements" ||
      raw === "downloads" ||
      raw === "storage" ||
      raw === "saves" ||
      raw === "community" ||
      raw === "friends"
    ) {
      return raw;
    }
    // First-ever launch (no stored preference): land on the Library
    // tab — the primary surface. The legacy "home" page renders
    // nothing while the library is empty, so it can't be the default.
    return "library";
  });

  const setLandingPage = useCallback((next: LandingPage) => {
    setLandingPageState(next);
    lsSet(LS_LANDING_PAGE, next);
  }, []);

  const [accentColor, setAccentColorState] = useState<string | null>(() =>
    lsGet(LS_ACCENT_COLOR),
  );
  const accentColorRef = useRef(accentColor);
  accentColorRef.current = accentColor;
  const accentMirrorCancelRef = useRef<(() => void) | null>(null);
  const accentMirrorUserChangeRef = useRef(false);

  const setAccentColor = useCallback((next: string | null) => {
    accentMirrorUserChangeRef.current = true;
    setAccentColorState(next);
    if (next === null) {
      try {
        localStorage.removeItem(LS_ACCENT_COLOR);
      } catch {
        /* ignore */
      }
    } else {
      lsSet(LS_ACCENT_COLOR, next);
    }
    // Apply the full accent family to :root so every theme re-tints
    // itself with the override (base, harmonized partner, contrast
    // text, hover/active/glow/soft/border states, brand gradient +
    // mesh all derive from the single injected color). Inline styles
    // on <html> win over the theme stylesheets — `null` removes the
    // whole family and reverts to the per-theme defaults.
    if (typeof document !== "undefined") {
      applyAccentFamily(document.documentElement, next);
    }
  }, []);

  // Hydrate the accent family on first mount so a saved override
  // applies before the first paint of the Settings page or any route.
  useEffect(() => {
    if (typeof document !== "undefined") {
      applyAccentFamily(document.documentElement, accentColor);
    }
  }, [accentColor]);

  // Mirror the accent override to the backend kv store
  // (get_accent_color / set_accent_color) so the native splash
  // window can apply it on next launch.
  //
  // Only the initial mirror waits for reveal (its consumer is the next
  // launch). User changes cancel any pending initial write and land
  // immediately, so quitting right after picking an accent cannot lose it.
  useEffect(() => {
    const cancel = afterShellRevealed(() => {
      accentMirrorCancelRef.current = null;
      invoke("set_accent_color", { accent: accentColorRef.current ?? "" }).catch(() => {
        /* non-fatal */
      });
    }, 2500);
    accentMirrorCancelRef.current = cancel;
    return () => {
      cancel();
      if (accentMirrorCancelRef.current === cancel) {
        accentMirrorCancelRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!accentMirrorUserChangeRef.current) return;
    accentMirrorUserChangeRef.current = false;
    accentMirrorCancelRef.current?.();
    accentMirrorCancelRef.current = null;
    invoke("set_accent_color", { accent: accentColor ?? "" }).catch(() => {
      /* non-fatal */
    });
  }, [accentColor]);

  const [autoGameAccent, setAutoGameAccentState] = useState<boolean>(() =>
    lsGet(LS_AUTO_GAME_ACCENT) === "true",
  );
  const setAutoGameAccent = useCallback((next: boolean) => {
    setAutoGameAccentState(next);
    lsSet(LS_AUTO_GAME_ACCENT, String(next));
  }, []);

  // Handheld performance mode. ON by default: the compact shell targets a
  // battery-powered 7-inch screen, where blur and long animations cost more
  // than they add. Only an explicit "false" disables it.
  const [handheldPerformanceEnabled, setHandheldPerformanceEnabledState] =
    useState<boolean>(() => lsGet(LS_HANDHELD_PERF) !== "false");
  const setHandheldPerformanceEnabled = useCallback((next: boolean) => {
    setHandheldPerformanceEnabledState(next);
    lsSet(LS_HANDHELD_PERF, String(next));
  }, []);

  const [uiSoundEnabled, setUiSoundEnabledState] = useState<boolean>(() => {
    const stored = lsGet(LS_UI_SOUND_ENABLED);
    if (stored !== null) return stored === "true";
    // Nothing persisted: brand-new installs are bootstrapped to OFF;
    // returning installs (first-launch flag already set) keep the
    // legacy ON default so the upgrade is silent for them.
    return lsGet(LS_FIRST_LAUNCH) !== null;
  });
  const [uiSoundVolume, setUiSoundVolumeState] = useState<number>(() => {
    const raw = Number(lsGet(LS_UI_SOUND_VOLUME) ?? "25");
    return Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 25;
  });

  // Latest sound settings behind refs: the setters below used to key on
  // each other's state, so dragging the volume slider minted a new
  // `setUiSoundVolume`/`setUiSoundEnabled` identity per tick. Reading the
  // refs keeps both callbacks permanently stable while the synchronous
  // `updateSoundConfig` call still sees the current pair.
  const uiSoundEnabledRef = useRef(uiSoundEnabled);
  uiSoundEnabledRef.current = uiSoundEnabled;
  const uiSoundVolumeRef = useRef(uiSoundVolume);
  uiSoundVolumeRef.current = uiSoundVolume;

  const setUiSoundEnabled = useCallback((next: boolean) => {
    // Sync the cross-ref now, not at the next render: a second setter (or a
    // sound played right after this one) in the same tick must see the pair
    // this call just installed, not the pre-commit values.
    uiSoundEnabledRef.current = next;
    setUiSoundEnabledState(next);
    lsSet(LS_UI_SOUND_ENABLED, String(next));
    updateSoundConfig(next, uiSoundVolumeRef.current);
  }, []);

  const setUiSoundVolume = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(next)));
    uiSoundVolumeRef.current = clamped;
    setUiSoundVolumeState(clamped);
    lsSet(LS_UI_SOUND_VOLUME, String(clamped));
    updateSoundConfig(uiSoundEnabledRef.current, clamped);
  }, []);

  useEffect(() => {
    updateSoundConfig(uiSoundEnabled, uiSoundVolume);
  }, [uiSoundEnabled, uiSoundVolume]);

  const [syncIntervalMinutes, setSyncIntervalState] =
    useState<SyncIntervalMinutes>(() => {
      const raw = parseInt(lsGet(LS_SYNC_INTERVAL) ?? "0", 10);
      if (raw === 15 || raw === 30 || raw === 60 || raw === 360) return raw;
      if (raw === 720) return 720;
      if (raw === 1440) return 1440;
      return 0;
    });
  const setSyncIntervalMinutes = useCallback((next: SyncIntervalMinutes) => {
    setSyncIntervalState(next);
    lsSet(LS_SYNC_INTERVAL, String(next));
  }, []);

  // Install detection used to run unconditionally, so an absent key means
  // "on"; only an explicit "false" turns the watcher handler off.
  const [steamAutoDetect, setSteamAutoDetectState] = useState<boolean>(() =>
    lsGet(LS_STEAM_AUTO_DETECT) !== "false",
  );
  const setSteamAutoDetect = useCallback((next: boolean) => {
    setSteamAutoDetectState(next);
    lsSet(LS_STEAM_AUTO_DETECT, String(next));
  }, []);

  const [hideAchievementProgress, setHideAchievementProgressState] =
    useState<boolean>(() => lsGet(LS_ACHIEVEMENT_PRIVACY) === "true");
  const setHideAchievementProgress = useCallback((next: boolean) => {
    setHideAchievementProgressState(next);
    lsSet(LS_ACHIEVEMENT_PRIVACY, String(next));
  }, []);

  const [discordRichPresence, setDiscordRichPresenceState] = useState<boolean>(
    () => lsGet(LS_DISCORD_PRESENCE) === "true",
  );
  const [discordStatus, setDiscordStatus] = useState<DiscordStatus>("idle");
  const setDiscordRichPresence = useCallback(async (next: boolean) => {
    setDiscordRichPresenceState(next);
    if (!next) setDiscordStatus("idle");
    lsSet(LS_DISCORD_PRESENCE, String(next));
    try {
      await invoke("set_discord_presence_enabled", { enabled: next });
    } catch (err) {
      console.warn("[SettingsContext] set_discord_presence_enabled failed:", err);
    }
  }, []);

  // Per-option visibility toggles. All default to ON so existing users
  // upgrading see exactly the presence they had before; each can be
  // switched off for privacy. Read synchronously at emit time by the
  // presence emitters (useSessions reads the exported LS keys directly
  // because it lives above this provider in the tree).
  const [discordShowArt, setDiscordShowArtState] = useState<boolean>(
    () => lsGet(LS_DISCORD_SHOW_ART) !== "false",
  );
  const setDiscordShowArt = useCallback((next: boolean) => {
    setDiscordShowArtState(next);
    lsSet(LS_DISCORD_SHOW_ART, String(next));
  }, []);

  const [discordShowPlaytime, setDiscordShowPlaytimeState] = useState<boolean>(
    () => lsGet(LS_DISCORD_SHOW_PLAYTIME) !== "false",
  );
  const setDiscordShowPlaytime = useCallback((next: boolean) => {
    setDiscordShowPlaytimeState(next);
    lsSet(LS_DISCORD_SHOW_PLAYTIME, String(next));
  }, []);

  const [discordShowWebsiteButton, setDiscordShowWebsiteButtonState] =
    useState<boolean>(() => lsGet(LS_DISCORD_SHOW_WEBSITE_BUTTON) !== "false");
  const setDiscordShowWebsiteButton = useCallback((next: boolean) => {
    setDiscordShowWebsiteButtonState(next);
    lsSet(LS_DISCORD_SHOW_WEBSITE_BUTTON, String(next));
  }, []);

  const [discordShowBrowsing, setDiscordShowBrowsingState] = useState<boolean>(
    () => lsGet(LS_DISCORD_SHOW_BROWSING) !== "false",
  );
  const setDiscordShowBrowsing = useCallback((next: boolean) => {
    setDiscordShowBrowsingState(next);
    lsSet(LS_DISCORD_SHOW_BROWSING, String(next));
  }, []);

  const [discordShowStoreButton, setDiscordShowStoreButtonState] =
    useState<boolean>(() => lsGet(LS_DISCORD_SHOW_STORE_BUTTON) !== "false");
  const setDiscordShowStoreButton = useCallback((next: boolean) => {
    setDiscordShowStoreButtonState(next);
    lsSet(LS_DISCORD_SHOW_STORE_BUTTON, String(next));
  }, []);

  const [discordShowDownloads, setDiscordShowDownloadsState] = useState<boolean>(
    () => lsGet(LS_DISCORD_SHOW_DOWNLOADS) !== "false",
  );
  const setDiscordShowDownloads = useCallback((next: boolean) => {
    setDiscordShowDownloadsState(next);
    lsSet(LS_DISCORD_SHOW_DOWNLOADS, String(next));
  }, []);

  const [discordStatusDisplay, setDiscordStatusDisplayState] =
    useState<DiscordStatusDisplay>(() => {
      const raw = lsGet(LS_DISCORD_STATUS_DISPLAY);
      return raw === "name" || raw === "state" || raw === "details" ? raw : "details";
    });
  const setDiscordStatusDisplay = useCallback((next: DiscordStatusDisplay) => {
    setDiscordStatusDisplayState(next);
    lsSet(LS_DISCORD_STATUS_DISPLAY, next);
  }, []);

  const [discordShowAchievements, setDiscordShowAchievementsState] = useState<boolean>(
    () => lsGet(LS_DISCORD_SHOW_ACHIEVEMENTS) !== "false",
  );
  const setDiscordShowAchievements = useCallback((next: boolean) => {
    setDiscordShowAchievementsState(next);
    lsSet(LS_DISCORD_SHOW_ACHIEVEMENTS, String(next));
  }, []);

  const [discordShowExtraDetails, setDiscordShowExtraDetailsState] = useState<boolean>(
    () => lsGet(LS_DISCORD_SHOW_EXTRA_DETAILS) !== "false",
  );
  const setDiscordShowExtraDetails = useCallback((next: boolean) => {
    setDiscordShowExtraDetailsState(next);
    lsSet(LS_DISCORD_SHOW_EXTRA_DETAILS, String(next));
  }, []);

  // Apply the persisted Discord Rich Presence choice after the shell is
  // revealed so the backend connection thread does not compete with the boot
  // library read. Presence only describes what the user is doing once the
  // shell is up; user-triggered toggles still write immediately.
  useEffect(() => {
    return afterShellRevealed(() => {
      invoke("set_discord_presence_enabled", {
        enabled: lsGet(LS_DISCORD_PRESENCE) === "true",
      }).catch((err) =>
        console.warn("[SettingsContext] discord presence init failed:", err),
      );
    }, 2500);
  }, []);

  // Track the presence thread's connection state (emitted as
  // `discord-presence-status` with { connected }) so Settings can show
  // "Discord is not running" when the desktop app is closed.
  useEffect(() => {
    let disposed = false;
    const unlisten = listen<{ connected: boolean }>("discord-presence-status", (e) => {
      if (!disposed) setDiscordStatus(e.payload.connected ? "connected" : "notRunning");
    });
    return () => {
      disposed = true;
      void unlisten.then((fn) => fn());
    };
  }, []);

  const [historyCapDays, setHistoryCapDaysState] = useState<1 | 7 | 30>(() => {
    const raw = parseInt(lsGet(LS_HISTORY_CAP_DAYS) ?? "1", 10);
    if (raw === 7) return 7;
    if (raw === 30) return 30;
    return 1;
  });
  const setHistoryCapDays = useCallback((next: 1 | 7 | 30) => {
    setHistoryCapDaysState(next);
    lsSet(LS_HISTORY_CAP_DAYS, String(next));
  }, []);

  const [friendsNotifications, setFriendsNotificationsState] = useState<boolean>(
    () => lsGet(LS_FRIENDS_NOTIFICATIONS) === "true",
  );
  const setFriendsNotifications = useCallback((next: boolean) => {
    setFriendsNotificationsState(next);
    lsSet(LS_FRIENDS_NOTIFICATIONS, String(next));
  }, []);

  const [dmReadReceipts, setDmReadReceiptsState] = useState<boolean>(() =>
    lsGet(LS_DM_READ_RECEIPTS) === "true",
  );
  const setDmReadReceipts = useCallback((next: boolean) => {
    setDmReadReceiptsState(next);
    lsSet(LS_DM_READ_RECEIPTS, String(next));
  }, []);

  const [blockedSourceDomains, setBlockedSourceDomainsState] = useState<
    string[]
  >(() => lsGetJSON<string[]>(LS_BLOCKED_DOMAINS, []));
  const setBlockedSourceDomains = useCallback((next: string[]) => {
    // Normalize: lowercase, trim, dedupe, drop empty. The user types
    // whatever they want (with caps, trailing whitespace) and we
    // store the cleaned version so the matcher is reproducible.
    const cleaned = Array.from(
      new Set(
        next
          .map((d) => d.trim().toLowerCase())
          .filter((d) => d.length > 0),
      ),
    );
    // Re-saving the same cleaned list keeps the previous array identity:
    // a fresh-but-equal array would churn the settings value (and every
    // consumer's memo) for a no-op edit. The persisted write is unchanged.
    setBlockedSourceDomainsState((prev) =>
      prev.length === cleaned.length && prev.every((d, i) => d === cleaned[i])
        ? prev
        : cleaned,
    );
    lsSetJSON(LS_BLOCKED_DOMAINS, cleaned);
  }, []);

  const [webviewContentFilter, setWebviewContentFilterState] = useState<boolean>(
    () => lsGet(LS_WEBVIEW_CONTENT_FILTER) !== "false",
  );
  const setWebviewContentFilter = useCallback((next: boolean) => {
    setWebviewContentFilterState(next);
    lsSet(LS_WEBVIEW_CONTENT_FILTER, String(next));
  }, []);

  // ── Hardware monitoring ────────────────────────────────────────────────
  const [hardwareMonitoringEnabled, setHardwareMonitoringEnabledState] =
    useState<boolean>(() => lsGet(LS_HW_MONITORING) !== "false");
  const setHardwareMonitoringEnabled = useCallback((next: boolean) => {
    setHardwareMonitoringEnabledState(next);
    lsSet(LS_HW_MONITORING, String(next));
  }, []);

  const [metricCapture, setMetricCaptureState] = useState<MetricCapture>(
    () =>
      lsGetJSON<MetricCapture>(LS_METRIC_CAPTURE, {
        fps: true,
        cpu: true,
        gpu: true,
        ram: true,
        cpuTemp: true,
        gpuTemp: true,
      }),
  );
  const setMetricCapture = useCallback((next: MetricCapture) => {
    setMetricCaptureState(next);
    lsSetJSON(LS_METRIC_CAPTURE, next);
  }, []);

  const [samplingIntervalSec, setSamplingIntervalSecState] = useState<number>(
    () => {
      const raw = parseFloat(lsGet(LS_SAMPLING_SEC) ?? "10");
      return Number.isFinite(raw) && raw >= 0.25 ? raw : 10;
    },
  );
  const setSamplingIntervalSec = useCallback((next: number) => {
    const clamped = Number.isFinite(next)
      ? Math.min(60, Math.max(0.25, Math.round(next * 4) / 4))
      : 10;
    setSamplingIntervalSecState(clamped);
    lsSet(LS_SAMPLING_SEC, String(clamped));
  }, []);

  const [tempUnit, setTempUnitState] = useState<TempUnit>(() =>
    lsGet(LS_TEMP_UNIT) === "f" ? "f" : "c",
  );
  const setTempUnit = useCallback((next: TempUnit) => {
    setTempUnitState(next);
    lsSet(LS_TEMP_UNIT, next);
  }, []);

  // ── Big Screen controller ───────────────────────────────────────────────
  // `null` = auto-calibrate on connect; a number is a manual override.
  const [gamepadLeftDeadzone, setGamepadLeftDeadzoneState] = useState<
    number | null
  >(() => parseDeadzoneSetting(lsGet(LS_GAMEPAD_LEFT_DEADZONE)));
  const setGamepadLeftDeadzone = useCallback((next: number | null) => {
    setGamepadLeftDeadzoneState(next);
    if (next === null) {
      try {
        localStorage.removeItem(LS_GAMEPAD_LEFT_DEADZONE);
      } catch {
        /* ignore */
      }
    } else {
      lsSet(LS_GAMEPAD_LEFT_DEADZONE, String(next));
    }
  }, []);

  const [gamepadRightDeadzone, setGamepadRightDeadzoneState] = useState<
    number | null
  >(() => parseDeadzoneSetting(lsGet(LS_GAMEPAD_RIGHT_DEADZONE)));
  const setGamepadRightDeadzone = useCallback((next: number | null) => {
    setGamepadRightDeadzoneState(next);
    if (next === null) {
      try {
        localStorage.removeItem(LS_GAMEPAD_RIGHT_DEADZONE);
      } catch {
        /* ignore */
      }
    } else {
      lsSet(LS_GAMEPAD_RIGHT_DEADZONE, String(next));
    }
  }, []);

  // Interface & Navigation state ──────────────────────────────────────────
  const [commandPaletteMode, setCommandPaletteModeState] =
    useState<CommandPaletteMode>(() =>
      lsGet(LS_COMMAND_PALETTE_MODE) === "simple" ? "simple" : "full",
    );
  const setCommandPaletteMode = useCallback((next: CommandPaletteMode) => {
    setCommandPaletteModeState(next);
    lsSet(LS_COMMAND_PALETTE_MODE, next);
  }, []);

  const [cpDefaultScope, setCpDefaultScopeState] = useState<string>(() =>
    lsGet(LS_CP_DEFAULT_SCOPE) ?? "all",
  );
  const setCpDefaultScope = useCallback((next: string) => {
    setCpDefaultScopeState(next);
    lsSet(LS_CP_DEFAULT_SCOPE, next);
  }, []);

  const [cpPreviewDefault, setCpPreviewDefaultState] = useState<boolean>(() =>
    lsGet(LS_CP_PREVIEW_DEFAULT) !== "false",
  );
  const setCpPreviewDefault = useCallback((next: boolean) => {
    setCpPreviewDefaultState(next);
    lsSet(LS_CP_PREVIEW_DEFAULT, String(next));
  }, []);

  const [cpStoreSearchEnabled, setCpStoreSearchEnabledState] =
    useState<boolean>(() => lsGet(LS_CP_STORE_SEARCH) !== "false");
  const setCpStoreSearchEnabled = useCallback((next: boolean) => {
    setCpStoreSearchEnabledState(next);
    lsSet(LS_CP_STORE_SEARCH, String(next));
  }, []);

  const [cpRememberLast, setCpRememberLastState] = useState<boolean>(() =>
    lsGet(LS_CP_REMEMBER_LAST) === "true",
  );
  const setCpRememberLast = useCallback((next: boolean) => {
    setCpRememberLastState(next);
    lsSet(LS_CP_REMEMBER_LAST, String(next));
  }, []);

  const [cpEnterOpensPage, setCpEnterOpensPageState] = useState<boolean>(() =>
    lsGet(LS_CP_ENTER_OPENS) === "true",
  );
  const setCpEnterOpensPage = useCallback((next: boolean) => {
    setCpEnterOpensPageState(next);
    lsSet(LS_CP_ENTER_OPENS, String(next));
  }, []);

  // Compact is the default: the full 12-tab bar is crowded and the
  // secondary pages stay one click away inside the "More" dropdown.
  const [navbarMode, setNavbarModeState] = useState<NavbarMode>(() =>
    lsGet(LS_NAVBAR_MODE) === "full" ? "full" : "compact",
  );
  const setNavbarMode = useCallback((next: NavbarMode) => {
    setNavbarModeState(next);
    lsSet(LS_NAVBAR_MODE, next);
  }, []);

  const [uiDensityMode, setUiDensityModeState] = useState<UiDensityMode>(() => {
    const stored = lsGet(LS_UI_DENSITY_MODE);
    if (stored === "simple" || stored === "complete") return stored;
    // No explicit choice persisted. The first-launch bootstrap writes
    // "simple"; returning installs that never touched the setting keep
    // Complete.
    return "complete";
  });
  const setUiDensityMode = useCallback((next: UiDensityMode) => {
    setUiDensityModeState(next);
    lsSet(LS_UI_DENSITY_MODE, next);
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-ui-mode", next);
    }
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-ui-mode", uiDensityMode);
    }
  }, [uiDensityMode]);

  const isSimpleUi = uiDensityMode === "simple";

  const [uiScale, setUiScaleState] = useState<UiScale>(() => {
    const stored = lsGet(LS_UI_SCALE);
    if (stored === "auto" || stored === "85" || stored === "100" || stored === "110" || stored === "125" || stored === "150" || stored === "175" || stored === "200") {
      return stored;
    }
    return "auto";
  });
  const setUiScale = useCallback((next: UiScale) => {
    setUiScaleState(next);
    lsSet(LS_UI_SCALE, next);
    if (typeof document !== "undefined") {
      if (next === "auto" || next === "100") {
        document.documentElement.removeAttribute("data-ui-scale");
      } else {
        document.documentElement.setAttribute("data-ui-scale", next);
      }
    }
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      if (uiScale === "auto" || uiScale === "100") {
        document.documentElement.removeAttribute("data-ui-scale");
      } else {
        document.documentElement.setAttribute("data-ui-scale", uiScale);
      }
    }
  }, [uiScale]);

  const [reduceMotion, setReduceMotionState] = useState<boolean>(
    () => lsGet(LS_REDUCE_MOTION) === "true",
  );
  const setReduceMotion = useCallback((next: boolean) => {
    setReduceMotionState(next);
    lsSet(LS_REDUCE_MOTION, String(next));
    if (typeof document !== "undefined") {
      if (next) {
        document.documentElement.setAttribute("data-reduce-motion", "true");
      } else {
        document.documentElement.removeAttribute("data-reduce-motion");
      }
    }
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      if (reduceMotion) {
        document.documentElement.setAttribute("data-reduce-motion", "true");
      } else {
        document.documentElement.removeAttribute("data-reduce-motion");
      }
    }
  }, [reduceMotion]);

  // Animated media master switch (Settings → Appearance → Motion). ON by
  // default so existing users keep animated covers, animated hero art and
  // trailer autoplay; switching it off makes consumers resolve static art
  // and stops autoplaying video (see useGameCardArt / useGameBackdropArt
  // and the hero trailer components).
  const [animatedMediaEnabled, setAnimatedMediaEnabledState] = useState<boolean>(
    () => lsGet(LS_ANIMATED_MEDIA) !== "false",
  );
  const setAnimatedMediaEnabled = useCallback((next: boolean) => {
    setAnimatedMediaEnabledState(next);
    lsSet(LS_ANIMATED_MEDIA, String(next));
  }, []);

  const [showCardBadges, setShowCardBadgesState] = useState<boolean>(
    () => lsGet(LS_SHOW_CARD_BADGES) !== "false",
  );
  const setShowCardBadges = useCallback((next: boolean) => {
    setShowCardBadgesState(next);
    lsSet(LS_SHOW_CARD_BADGES, String(next));
  }, []);

  const [showGameArtBackdrop, setShowGameArtBackdropState] = useState<boolean>(
    () => lsGet(LS_SHOW_GAME_ART_BACKDROP) !== "false",
  );
  const setShowGameArtBackdrop = useCallback((next: boolean) => {
    setShowGameArtBackdropState(next);
    lsSet(LS_SHOW_GAME_ART_BACKDROP, String(next));
  }, []);

  const [showNavbarNowPlaying, setShowNavbarNowPlayingState] = useState<boolean>(
    () => lsGet(LS_SHOW_NAVBAR_NOW_PLAYING) !== "false",
  );
  const setShowNavbarNowPlaying = useCallback((next: boolean) => {
    setShowNavbarNowPlayingState(next);
    lsSet(LS_SHOW_NAVBAR_NOW_PLAYING, String(next));
  }, []);

  const [showHeroTilt, setShowHeroTiltState] = useState<boolean>(
    () => lsGet(LS_SHOW_HERO_TILT) !== "false",
  );
  const setShowHeroTilt = useCallback((next: boolean) => {
    setShowHeroTiltState(next);
    lsSet(LS_SHOW_HERO_TILT, String(next));
  }, []);

  const [showHeroBackdropControls, setShowHeroBackdropControlsState] = useState<boolean>(
    () => lsGet(LS_SHOW_HERO_BACKDROP_CONTROLS) !== "false",
  );
  const setShowHeroBackdropControls = useCallback((next: boolean) => {
    setShowHeroBackdropControlsState(next);
    lsSet(LS_SHOW_HERO_BACKDROP_CONTROLS, String(next));
  }, []);

  const [showHeroInteractiveControls, setShowHeroInteractiveControlsState] = useState<boolean>(
    () => lsGet(LS_SHOW_HERO_INTERACTIVE_CONTROLS) !== "false",
  );
  const setShowHeroInteractiveControls = useCallback((next: boolean) => {
    setShowHeroInteractiveControlsState(next);
    lsSet(LS_SHOW_HERO_INTERACTIVE_CONTROLS, String(next));
  }, []);

  // Launch splash visibility. Deliberately the same localStorage key the
  // launch path reads directly (SplashContext.isSplashEnabled): GameProvider
  // sits above SettingsProvider, so useLaunch can't consume this hook.
  const [launchSplashEnabled, setLaunchSplashEnabledState] = useState<boolean>(
    () => lsGet(SPLASH_ENABLED_KEY) !== "false",
  );
  const setLaunchSplashEnabled = useCallback((next: boolean) => {
    setLaunchSplashEnabledState(next);
    lsSet(SPLASH_ENABLED_KEY, String(next));
  }, []);

  // Detail-page section visibility. Loaded once from localStorage as an
  // overrides object; keys not present fall back to ON (visible) so
  // existing users see everything exactly as before. Writing only the
  // OFF entries keeps the stored blob small and the default explicit.
  const [detailSectionVisible, setDetailSectionVisibleState] =
    useState<DetailSectionVisibility>(() => {
      const stored = lsGetJSON<Partial<Record<DetailSectionKey, boolean>>>(
        LS_DETAIL_SECTIONS_VISIBLE,
        {},
      );
      return {
        ...DEFAULT_DETAIL_SECTION_VISIBILITY,
        ...stored,
      };
    });
  const setDetailSectionVisible = useCallback(
    (key: DetailSectionKey, visible: boolean) => {
      setDetailSectionVisibleState((prev) => {
        if (prev[key] === visible) return prev;
        const next = { ...prev, [key]: visible };
        const overrides: Partial<Record<DetailSectionKey, boolean>> = {};
        for (const k of Object.keys(next) as DetailSectionKey[]) {
          if (next[k] === false) overrides[k] = false;
        }
        lsSetJSON(LS_DETAIL_SECTIONS_VISIBLE, overrides);
        return next;
      });
    },
    [],
  );

  // Per-item UI visibility (Settings → Interface). Same overrides-object
  // pattern as detail sections: defaults all ON, only OFF entries are
  // persisted, and each OFF entry is mirrored to a `data-ui-hide-<key>`
  // attribute on <html> so the CSS rules in theme.css do the hiding.
  const [interfaceVisibility, setInterfaceVisibilityState] =
    useState<InterfaceVisibility>(() => {
      const stored = lsGetJSON<Partial<InterfaceVisibility>>(
        LS_INTERFACE_VISIBILITY,
        {},
      );
      return {
        ...DEFAULT_INTERFACE_VISIBILITY,
        ...stored,
      };
    });
  const setInterfaceVisibility = useCallback(
    (key: InterfaceItemKey, visible: boolean) => {
      setInterfaceVisibilityState((prev) => {
        if (prev[key] === visible) return prev;
        const next = { ...prev, [key]: visible };
        const overrides: Partial<InterfaceVisibility> = {};
        for (const k of Object.keys(next) as InterfaceItemKey[]) {
          if (next[k] === false) overrides[k] = false;
        }
        lsSetJSON(LS_INTERFACE_VISIBILITY, overrides);
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    for (const key of Object.keys(interfaceVisibility) as InterfaceItemKey[]) {
      const attr = `data-ui-hide-${interfaceAttrKey(key)}`;
      if (interfaceVisibility[key] === false) {
        document.documentElement.setAttribute(attr, "true");
      } else {
        document.documentElement.removeAttribute(attr);
      }
    }
  }, [interfaceVisibility]);

  // Navbar tab order (Settings → Interface → Navbar Tabs). Normalized on
  // read and on every write so TopNav can always consume a complete,
  // duplicate-free list.
  const [navbarTabOrder, setNavbarTabOrderState] = useState<InterfaceItemKey[]>(
    () => normalizeNavbarTabOrder(lsGetJSON<unknown>(LS_NAVBAR_TAB_ORDER, null)),
  );
  const setNavbarTabOrder = useCallback((next: InterfaceItemKey[]) => {
    const normalized = normalizeNavbarTabOrder(next);
    setNavbarTabOrderState(normalized);
    lsSetJSON(LS_NAVBAR_TAB_ORDER, normalized);
  }, []);

  // Header button order (Layout Studio → Global). Same normalization as the
  // tab order so TopNav always consumes a complete, duplicate-free list.
  const [navbarButtonOrder, setNavbarButtonOrderState] = useState<
    InterfaceItemKey[]
  >(() => normalizeNavbarButtonOrder(lsGetJSON<unknown>(LS_NAVBAR_BUTTON_ORDER, null)));
  const setNavbarButtonOrder = useCallback((next: InterfaceItemKey[]) => {
    const normalized = normalizeNavbarButtonOrder(next);
    setNavbarButtonOrderState(normalized);
    lsSetJSON(LS_NAVBAR_BUTTON_ORDER, normalized);
  }, []);

  // Sidebar docking side (Layout Studio → Global). Mirrored to a
  // `data-sidebar-position` attribute on <html> so layout.css can flip the
  // app grid and sidebar.css can move the divider to the inner edge.
  const [sidebarPosition, setSidebarPositionState] = useState<SidebarPosition>(() => {
    const stored = lsGet(LS_SIDEBAR_POSITION) === "right" ? "right" : "left";
    // Set before first paint so the app grid never flashes the wrong dock.
    if (typeof document !== "undefined") {
      document.documentElement.dataset.sidebarPosition = stored;
    }
    return stored;
  });
  const setSidebarPosition = useCallback((next: SidebarPosition) => {
    setSidebarPositionState(next);
    lsSet(LS_SIDEBAR_POSITION, next);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.sidebarPosition = sidebarPosition;
  }, [sidebarPosition]);

  // Sidebar section visibility (Layout Studio → Global). Same OFF-entries-only
  // overrides pattern as the other maps so an upgrade adds new sections ON.
  const [sidebarSectionVisible, setSidebarSectionVisibleState] =
    useState<SidebarSectionVisibility>(() =>
      normalizeSidebarSectionVisibility(
        lsGetJSON<unknown>(LS_SIDEBAR_SECTIONS_VISIBLE, null),
      ),
    );
  const setSidebarSectionVisible = useCallback(
    (key: SidebarSectionKey, visible: boolean) => {
      setSidebarSectionVisibleState((prev) => {
        if (prev[key] === visible) return prev;
        const next = { ...prev, [key]: visible };
        const overrides: Partial<Record<SidebarSectionKey, boolean>> = {};
        for (const section of Object.keys(next) as SidebarSectionKey[]) {
          if (next[section] === false) overrides[section] = false;
        }
        lsSetJSON(LS_SIDEBAR_SECTIONS_VISIBLE, overrides);
        return next;
      });
    },
    [],
  );

  // Per-page widget visibility + order (Layout Studio → page tabs). The
  // runtime bridge (PageLayoutBridge) mirrors the *active* page's entries to
  // `data-ui-page-hide` / `--ui-ord-*` so theme.css only needs one rule per
  // widget category instead of one per page × widget.
  const [pageItemVisible, setPageItemVisibleState] =
    useState<PageItemVisibilityMap>(() =>
      normalizePageItemVisibilityMap(lsGetJSON<unknown>(LS_PAGE_ITEM_VISIBILITY, null)),
    );
  const setPageItemVisible = useCallback(
    (page: InterfacePageKey, widget: PageWidgetKey, visible: boolean) => {
      setPageItemVisibleState((prev) => {
        const pageEntry = { ...(prev[page] ?? {}) };
        if (visible) delete pageEntry[widget];
        else pageEntry[widget] = false;
        const next = { ...prev };
        if (Object.keys(pageEntry).length === 0) delete next[page];
        else next[page] = pageEntry;
        lsSetJSON(
          LS_PAGE_ITEM_VISIBILITY,
          normalizePageItemVisibilityMap(next),
        );
        return next;
      });
    },
    [],
  );

  const [pageItemOrder, setPageItemOrderState] = useState<PageItemOrderMap>(() =>
    normalizePageItemOrderMap(lsGetJSON<unknown>(LS_PAGE_ITEM_ORDER, null)),
  );
  const setPageItemOrder = useCallback(
    (page: InterfacePageKey, next: PageWidgetKey[]) => {
      const normalized = normalizePageItemOrder(page, next);
      setPageItemOrderState((prev) => {
        const merged = { ...prev, [page]: normalized };
        lsSetJSON(LS_PAGE_ITEM_ORDER, merged);
        return merged;
      });
    },
    [],
  );

  // Detail-page tab order (Settings → Interface). Normalized on read and on
  // every write so the detail pages always consume a complete, duplicate-free
  // list; visibility reuses `detailSectionVisible` above (no separate map).
  const [detailTabOrder, setDetailTabOrderState] = useState<DetailTabOrderMap>(
    () => normalizeDetailTabOrderMap(lsGetJSON<unknown>(LS_DETAIL_TAB_ORDER, null)),
  );
  const setDetailTabOrder = useCallback(
    (scope: DetailTabScope, next: DetailTabKey[]) => {
      const normalized = normalizeDetailTabOrder(scope, next);
      setDetailTabOrderState((prev) => {
        const merged = { ...prev, [scope]: normalized };
        lsSetJSON(LS_DETAIL_TAB_ORDER, merged);
        return merged;
      });
    },
    [],
  );

  // Hero element order (Settings → Interface). The element set is shared by
  // both scopes; persistence is per-scope so game and store can differ.
  const [heroElementOrder, setHeroElementOrderState] = useState<HeroElementOrderMap>(
    () => normalizeHeroElementOrderMap(lsGetJSON<unknown>(LS_HERO_ELEMENT_ORDER, null)),
  );
  const setHeroElementOrder = useCallback(
    (scope: HeroScope, next: HeroElementKey[]) => {
      const normalized = normalizeHeroElementOrder(scope, next);
      setHeroElementOrderState((prev) => {
        const merged = { ...prev, [scope]: normalized };
        lsSetJSON(LS_HERO_ELEMENT_ORDER, merged);
        return merged;
      });
    },
    [],
  );

  // Hero element visibility (Settings → Interface). Same OFF-entries-only
  // overrides pattern as the sidebar/page maps so an upgrade adds new
  // elements visible.
  const [heroElementVisibility, setHeroElementVisibilityState] =
    useState<HeroElementVisibilityMap>(() =>
      normalizeHeroElementVisibilityMap(
        lsGetJSON<unknown>(LS_HERO_ELEMENT_VISIBILITY, null),
      ),
    );
  const setHeroElementVisible = useCallback(
    (scope: HeroScope, key: HeroElementKey, visible: boolean) => {
      setHeroElementVisibilityState((prev) => {
        const scopeEntry = { ...(prev[scope] ?? {}) };
        if (visible) delete scopeEntry[key];
        else scopeEntry[key] = false;
        const next = { ...prev };
        if (Object.keys(scopeEntry).length === 0) delete next[scope];
        else next[scope] = scopeEntry;
        lsSetJSON(
          LS_HERO_ELEMENT_VISIBILITY,
          normalizeHeroElementVisibilityMap(next),
        );
        return next;
      });
    },
    [],
  );

  // Hero grid layout (Layout Studio → hero grid). Entirely optional: when no
  // scope is persisted the hero keeps its flex/`order` layout, so existing
  // users are unaffected until they author a grid.
  const [heroGridLayout, setHeroGridLayoutState] = useState<HeroGridLayoutMap>(
    () => normalizeHeroGridLayoutMap(lsGetJSON<unknown>(LS_HERO_GRID_LAYOUT, null)),
  );
  const setHeroGridLayout = useCallback(
    (scope: HeroScope, next: HeroGridLayout) => {
      const normalized = normalizeHeroGridLayout(scope, next);
      setHeroGridLayoutState((prev) => {
        const merged = { ...prev, [scope]: normalized };
        lsSetJSON(LS_HERO_GRID_LAYOUT, merged);
        return merged;
      });
    },
    [],
  );
  const resetHeroGridLayout = useCallback((scope: HeroScope) => {
    setHeroGridLayoutState((prev) => {
      const next = { ...prev };
      delete next[scope];
      lsSetJSON(LS_HERO_GRID_LAYOUT, next);
      return next;
    });
  }, []);

  // Detail-page top-bar order (Settings → Interface). Same append-only
  // normalization as the hero element lane: unknown keys and duplicates are
  // dropped and any newly shipped buttons are appended so nothing goes
  // unrendered on upgrade.
  const [detailTopBarOrder, setDetailTopBarOrderState] = useState<DetailTopBarOrderMap>(
    () => normalizeDetailTopBarOrderMap(lsGetJSON<unknown>(LS_DETAIL_TOP_BAR_ORDER, null)),
  );
  const setDetailTopBarOrder = useCallback(
    (scope: DetailTopBarScope, next: DetailTopBarKey[]) => {
      const normalized = normalizeDetailTopBarOrder(scope, next);
      setDetailTopBarOrderState((prev) => {
        const merged = { ...prev, [scope]: normalized };
        lsSetJSON(LS_DETAIL_TOP_BAR_ORDER, merged);
        return merged;
      });
    },
    [],
  );

  // Detail-page top-bar visibility (Settings → Interface). OFF-only overrides,
  // exactly like heroElementVisibility: a visible item deletes the override so
  // new buttons default to shown.
  const [detailTopBarVisibility, setDetailTopBarVisibilityState] =
    useState<DetailTopBarVisibilityMap>(() =>
      normalizeDetailTopBarVisibilityMap(
        lsGetJSON<unknown>(LS_DETAIL_TOP_BAR_VISIBILITY, null),
      ),
    );
  const setDetailTopBarVisible = useCallback(
    (scope: DetailTopBarScope, key: DetailTopBarKey, visible: boolean) => {
      setDetailTopBarVisibilityState((prev) => {
        const scopeEntry = { ...(prev[scope] ?? {}) };
        if (visible) delete scopeEntry[key];
        else scopeEntry[key] = false;
        const next = { ...prev };
        if (Object.keys(scopeEntry).length === 0) delete next[scope];
        else next[scope] = scopeEntry;
        lsSetJSON(
          LS_DETAIL_TOP_BAR_VISIBILITY,
          normalizeDetailTopBarVisibilityMap(next),
        );
        return next;
      });
    },
    [],
  );

  // Cross-window sync: every localStorage-backed key above also listens
  // for `storage` events so a change made in the main window repaints
  // already-open secondary windows (overlay/detail) without a restart.
  // Each key re-runs the same parse its initializer used and writes the
  // raw state setter only — side effects (sound config, `data-*`
  // attributes, accent mirroring) already hang off effects keyed on that
  // state, so they replay exactly once. The accent key keeps its special
  // handling because it must re-tint :root and re-arm the backend mirror.
  useEffect(() => {
    const parseJSON = (raw: string | null): unknown => {
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };
    const onStorage = (event: StorageEvent) => {
      const key = event.key;
      const value = event.newValue;
      if (!key) return;
      switch (key) {
        case LS_ACCENT_COLOR:
          accentMirrorUserChangeRef.current = true;
          setAccentColorState(value);
          if (typeof document !== "undefined") {
            applyAccentFamily(document.documentElement, value);
          }
          break;
        case LS_AUTO_GAME_ACCENT:
          setAutoGameAccentState(value === "true");
          break;
        case LS_HANDHELD_PERF:
          setHandheldPerformanceEnabledState(value !== "false");
          break;
        case LS_LANDING_PAGE:
          if (
            value === "home" || value === "library" || value === "store" ||
            value === "wishlist" || value === "deals" || value === "activity" ||
            value === "news" || value === "emulators" || value === "ports" ||
            value === "mods" || value === "achievements" ||
            value === "downloads" || value === "storage" ||
            value === "saves" || value === "community" || value === "friends"
          ) {
            setLandingPageState(value);
          }
          break;
        case LS_UI_SOUND_ENABLED:
          setUiSoundEnabledState(value === "true");
          break;
        case LS_UI_SOUND_VOLUME: {
          const raw = Number(value ?? "25");
          setUiSoundVolumeState(
            Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 25,
          );
          break;
        }
        case LS_SYNC_INTERVAL: {
          const raw = parseInt(value ?? "0", 10);
          setSyncIntervalState(
            raw === 15 || raw === 30 || raw === 60 || raw === 360 ||
              raw === 720 || raw === 1440
              ? raw
              : 0,
          );
          break;
        }
        case LS_STEAM_AUTO_DETECT:
          setSteamAutoDetectState(value !== "false");
          break;
        case LS_ACHIEVEMENT_PRIVACY:
          setHideAchievementProgressState(value === "true");
          break;
        case LS_DISCORD_PRESENCE:
          setDiscordRichPresenceState(value === "true");
          if (value !== "true") setDiscordStatus("idle");
          break;
        case LS_DISCORD_SHOW_ART:
          setDiscordShowArtState(value !== "false");
          break;
        case LS_DISCORD_SHOW_PLAYTIME:
          setDiscordShowPlaytimeState(value !== "false");
          break;
        case LS_DISCORD_SHOW_WEBSITE_BUTTON:
          setDiscordShowWebsiteButtonState(value !== "false");
          break;
        case LS_DISCORD_SHOW_BROWSING:
          setDiscordShowBrowsingState(value !== "false");
          break;
        case LS_DISCORD_SHOW_STORE_BUTTON:
          setDiscordShowStoreButtonState(value !== "false");
          break;
        case LS_DISCORD_SHOW_DOWNLOADS:
          setDiscordShowDownloadsState(value !== "false");
          break;
        case LS_DISCORD_SHOW_ACHIEVEMENTS:
          setDiscordShowAchievementsState(value !== "false");
          break;
        case LS_DISCORD_SHOW_EXTRA_DETAILS:
          setDiscordShowExtraDetailsState(value !== "false");
          break;
        case LS_DISCORD_STATUS_DISPLAY:
          setDiscordStatusDisplayState(
            value === "name" || value === "state" || value === "details"
              ? value
              : "details",
          );
          break;
        case LS_HISTORY_CAP_DAYS: {
          const raw = parseInt(value ?? "1", 10);
          setHistoryCapDaysState(raw === 7 || raw === 30 ? raw : 1);
          break;
        }
        case LS_FRIENDS_NOTIFICATIONS:
          setFriendsNotificationsState(value === "true");
          break;
        case LS_DM_READ_RECEIPTS:
          setDmReadReceiptsState(value === "true");
          break;
        case LS_BLOCKED_DOMAINS: {
          const parsed = parseJSON(value);
          setBlockedSourceDomainsState(
            Array.isArray(parsed) ? (parsed as string[]) : [],
          );
          break;
        }
        case LS_WEBVIEW_CONTENT_FILTER:
          setWebviewContentFilterState(value !== "false");
          break;
        case LS_HW_MONITORING:
          setHardwareMonitoringEnabledState(value !== "false");
          break;
        case LS_METRIC_CAPTURE: {
          const parsed = parseJSON(value) as Partial<MetricCapture> | null;
          setMetricCaptureState({
            fps: true,
            cpu: true,
            gpu: true,
            ram: true,
            cpuTemp: true,
            gpuTemp: true,
            ...(parsed ?? {}),
          });
          break;
        }
        case LS_SAMPLING_SEC: {
          const raw = parseFloat(value ?? "10");
          setSamplingIntervalSecState(
            Number.isFinite(raw) && raw >= 0.25 ? raw : 10,
          );
          break;
        }
        case LS_TEMP_UNIT:
          setTempUnitState(value === "f" ? "f" : "c");
          break;
        case LS_GAMEPAD_LEFT_DEADZONE:
          setGamepadLeftDeadzoneState(parseDeadzoneSetting(value));
          break;
        case LS_GAMEPAD_RIGHT_DEADZONE:
          setGamepadRightDeadzoneState(parseDeadzoneSetting(value));
          break;
        case LS_COMMAND_PALETTE_MODE:
          setCommandPaletteModeState(value === "simple" ? "simple" : "full");
          break;
        case LS_CP_DEFAULT_SCOPE:
          setCpDefaultScopeState(value ?? "all");
          break;
        case LS_CP_PREVIEW_DEFAULT:
          setCpPreviewDefaultState(value !== "false");
          break;
        case LS_CP_STORE_SEARCH:
          setCpStoreSearchEnabledState(value !== "false");
          break;
        case LS_CP_REMEMBER_LAST:
          setCpRememberLastState(value === "true");
          break;
        case LS_CP_ENTER_OPENS:
          setCpEnterOpensPageState(value === "true");
          break;
        case LS_NAVBAR_MODE:
          setNavbarModeState(value === "full" ? "full" : "compact");
          break;
        case LS_UI_DENSITY_MODE:
          if (value === "simple" || value === "complete") {
            setUiDensityModeState(value);
          }
          break;
        case LS_UI_SCALE:
          if (
            value === "auto" || value === "85" || value === "100" ||
            value === "110" || value === "125" || value === "150" ||
            value === "175" || value === "200"
          ) {
            setUiScaleState(value);
          }
          break;
        case LS_REDUCE_MOTION:
          setReduceMotionState(value === "true");
          break;
        case LS_ANIMATED_MEDIA:
          setAnimatedMediaEnabledState(value !== "false");
          break;
        case LS_SHOW_CARD_BADGES:
          setShowCardBadgesState(value !== "false");
          break;
        case LS_SHOW_GAME_ART_BACKDROP:
          setShowGameArtBackdropState(value !== "false");
          break;
        case LS_SHOW_NAVBAR_NOW_PLAYING:
          setShowNavbarNowPlayingState(value !== "false");
          break;
        case LS_SHOW_HERO_TILT:
          setShowHeroTiltState(value !== "false");
          break;
        case LS_SHOW_HERO_BACKDROP_CONTROLS:
          setShowHeroBackdropControlsState(value !== "false");
          break;
        case LS_SHOW_HERO_INTERACTIVE_CONTROLS:
          setShowHeroInteractiveControlsState(value !== "false");
          break;
        case SPLASH_ENABLED_KEY:
          setLaunchSplashEnabledState(value !== "false");
          break;
        case LS_LINUX_SUPPORT_LEVEL:
          if (
            value === "disabled" || value === "deck_verified" || value === "full"
          ) {
            setLinuxSupportLevelState(value);
          }
          break;
        case LS_SIDEBAR_POSITION:
          setSidebarPositionState(value === "right" ? "right" : "left");
          break;
        case LS_DETAIL_SECTIONS_VISIBLE: {
          const parsed = parseJSON(value) as Partial<
            Record<DetailSectionKey, boolean>
          > | null;
          setDetailSectionVisibleState({
            ...DEFAULT_DETAIL_SECTION_VISIBILITY,
            ...(parsed ?? {}),
          });
          break;
        }
        case LS_INTERFACE_VISIBILITY: {
          const parsed = parseJSON(value) as Partial<InterfaceVisibility> | null;
          setInterfaceVisibilityState({
            ...DEFAULT_INTERFACE_VISIBILITY,
            ...(parsed ?? {}),
          });
          break;
        }
        case LS_NAVBAR_TAB_ORDER:
          setNavbarTabOrderState(normalizeNavbarTabOrder(parseJSON(value)));
          break;
        case LS_NAVBAR_BUTTON_ORDER:
          setNavbarButtonOrderState(normalizeNavbarButtonOrder(parseJSON(value)));
          break;
        case LS_SIDEBAR_SECTIONS_VISIBLE:
          setSidebarSectionVisibleState(
            normalizeSidebarSectionVisibility(parseJSON(value)),
          );
          break;
        case LS_PAGE_ITEM_VISIBILITY:
          setPageItemVisibleState(
            normalizePageItemVisibilityMap(parseJSON(value)),
          );
          break;
        case LS_PAGE_ITEM_ORDER:
          setPageItemOrderState(normalizePageItemOrderMap(parseJSON(value)));
          break;
        case LS_DETAIL_TAB_ORDER:
          setDetailTabOrderState(normalizeDetailTabOrderMap(parseJSON(value)));
          break;
        case LS_HERO_ELEMENT_ORDER:
          setHeroElementOrderState(normalizeHeroElementOrderMap(parseJSON(value)));
          break;
        case LS_HERO_ELEMENT_VISIBILITY:
          setHeroElementVisibilityState(
            normalizeHeroElementVisibilityMap(parseJSON(value)),
          );
          break;
        case LS_HERO_GRID_LAYOUT:
          setHeroGridLayoutState(normalizeHeroGridLayoutMap(parseJSON(value)));
          break;
        case LS_DETAIL_TOP_BAR_ORDER:
          setDetailTopBarOrderState(normalizeDetailTopBarOrderMap(parseJSON(value)));
          break;
        case LS_DETAIL_TOP_BAR_VISIBILITY:
          setDetailTopBarVisibilityState(
            normalizeDetailTopBarVisibilityMap(parseJSON(value)),
          );
          break;
        default:
          break;
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const value = useMemo<SettingsContextValue>(
    () => ({
      closeToTray,
      setCloseToTray,
      minimizeOnLaunch,
      setMinimizeOnLaunch,
      restoreOnExit,
      setRestoreOnExit,
      disableElevationPrompts,
      setDisableElevationPrompts,
      autoStartEnabled,
      setAutoStartEnabled,
      landingPage,
      setLandingPage,
      accentColor,
      setAccentColor,
      autoGameAccent,
      setAutoGameAccent,
      uiSoundEnabled,
      setUiSoundEnabled,
      uiSoundVolume,
      setUiSoundVolume,
      syncIntervalMinutes,
      setSyncIntervalMinutes,
      steamAutoDetect,
      setSteamAutoDetect,
      hideAchievementProgress,
      setHideAchievementProgress,
      discordRichPresence,
      setDiscordRichPresence,
      discordStatus,
      discordShowArt,
      setDiscordShowArt,
      discordShowPlaytime,
      setDiscordShowPlaytime,
      discordShowWebsiteButton,
      setDiscordShowWebsiteButton,
      discordShowBrowsing,
      setDiscordShowBrowsing,
      discordShowStoreButton,
      setDiscordShowStoreButton,
      discordShowDownloads,
      setDiscordShowDownloads,
      discordStatusDisplay,
      setDiscordStatusDisplay,
      discordShowAchievements,
      setDiscordShowAchievements,
      discordShowExtraDetails,
      setDiscordShowExtraDetails,
      historyCapDays,
      setHistoryCapDays,
      blockedSourceDomains,
      setBlockedSourceDomains,
      webviewContentFilter,
      setWebviewContentFilter,
      friendsNotifications,
      setFriendsNotifications,
      dmReadReceipts,
      setDmReadReceipts,
      hardwareMonitoringEnabled,
      setHardwareMonitoringEnabled,
      metricCapture,
      setMetricCapture,
      samplingIntervalSec,
      setSamplingIntervalSec,
      tempUnit,
      setTempUnit,
      gamepadLeftDeadzone,
      setGamepadLeftDeadzone,
      gamepadRightDeadzone,
      setGamepadRightDeadzone,
      commandPaletteMode,
      setCommandPaletteMode,
      cpDefaultScope,
      setCpDefaultScope,
      cpPreviewDefault,
      setCpPreviewDefault,
      cpStoreSearchEnabled,
      setCpStoreSearchEnabled,
      cpRememberLast,
      setCpRememberLast,
      cpEnterOpensPage,
      setCpEnterOpensPage,
      navbarMode,
      setNavbarMode,
      uiDensityMode,
      setUiDensityMode,
      isSimpleUi,
      uiScale,
      setUiScale,
      reduceMotion,
      setReduceMotion,
      animatedMediaEnabled,
      setAnimatedMediaEnabled,
      showCardBadges,
      setShowCardBadges,
      showGameArtBackdrop,
      setShowGameArtBackdrop,
      showNavbarNowPlaying,
      setShowNavbarNowPlaying,
      showHeroTilt,
      setShowHeroTilt,
      showHeroBackdropControls,
      setShowHeroBackdropControls,
      showHeroInteractiveControls,
      setShowHeroInteractiveControls,
      handheldPerformanceEnabled,
      setHandheldPerformanceEnabled,
      sidebarPosition,
      setSidebarPosition,
      launchSplashEnabled,
      setLaunchSplashEnabled,
      startupSplashEnabled,
      setStartupSplashEnabled,
      hostPlatform,
      isLinuxHost,
      isWindowsHost,
      linuxSupportLevel,
      setLinuxSupportLevel,
      showDeckVerified,
      showFullLinuxUi,
      ready,
    }),
    [
      closeToTray,
      setCloseToTray,
      minimizeOnLaunch,
      setMinimizeOnLaunch,
      restoreOnExit,
      setRestoreOnExit,
      disableElevationPrompts,
      setDisableElevationPrompts,
      autoStartEnabled,
      setAutoStartEnabled,
      landingPage,
      setLandingPage,
      accentColor,
      setAccentColor,
      autoGameAccent,
      setAutoGameAccent,
      uiSoundEnabled,
      setUiSoundEnabled,
      uiSoundVolume,
      setUiSoundVolume,
      syncIntervalMinutes,
      setSyncIntervalMinutes,
      steamAutoDetect,
      setSteamAutoDetect,
      hideAchievementProgress,
      setHideAchievementProgress,
      discordRichPresence,
      setDiscordRichPresence,
      discordStatus,
      discordShowArt,
      setDiscordShowArt,
      discordShowPlaytime,
      setDiscordShowPlaytime,
      discordShowWebsiteButton,
      setDiscordShowWebsiteButton,
      discordShowBrowsing,
      setDiscordShowBrowsing,
      discordShowStoreButton,
      setDiscordShowStoreButton,
      discordShowDownloads,
      setDiscordShowDownloads,
      discordStatusDisplay,
      setDiscordStatusDisplay,
      discordShowAchievements,
      setDiscordShowAchievements,
      discordShowExtraDetails,
      setDiscordShowExtraDetails,
      historyCapDays,
      setHistoryCapDays,
      blockedSourceDomains,
      setBlockedSourceDomains,
      webviewContentFilter,
      setWebviewContentFilter,
      friendsNotifications,
      setFriendsNotifications,
      dmReadReceipts,
      setDmReadReceipts,
      hardwareMonitoringEnabled,
      setHardwareMonitoringEnabled,
      metricCapture,
      setMetricCapture,
      samplingIntervalSec,
      setSamplingIntervalSec,
      tempUnit,
      setTempUnit,
      gamepadLeftDeadzone,
      setGamepadLeftDeadzone,
      gamepadRightDeadzone,
      setGamepadRightDeadzone,
      commandPaletteMode,
      setCommandPaletteMode,
      cpDefaultScope,
      setCpDefaultScope,
      cpPreviewDefault,
      setCpPreviewDefault,
      cpStoreSearchEnabled,
      setCpStoreSearchEnabled,
      cpRememberLast,
      setCpRememberLast,
      cpEnterOpensPage,
      setCpEnterOpensPage,
      navbarMode,
      setNavbarMode,
      uiDensityMode,
      setUiDensityMode,
      isSimpleUi,
      uiScale,
      setUiScale,
      reduceMotion,
      setReduceMotion,
      animatedMediaEnabled,
      setAnimatedMediaEnabled,
      showCardBadges,
      setShowCardBadges,
      showGameArtBackdrop,
      setShowGameArtBackdrop,
      showNavbarNowPlaying,
      setShowNavbarNowPlaying,
      showHeroTilt,
      setShowHeroTilt,
      showHeroBackdropControls,
      setShowHeroBackdropControls,
      showHeroInteractiveControls,
      setShowHeroInteractiveControls,
      handheldPerformanceEnabled,
      setHandheldPerformanceEnabled,
      sidebarPosition,
      setSidebarPosition,
      launchSplashEnabled,
      setLaunchSplashEnabled,
      startupSplashEnabled,
      setStartupSplashEnabled,
      hostPlatform,
      isLinuxHost,
      isWindowsHost,
      linuxSupportLevel,
      setLinuxSupportLevel,
      showDeckVerified,
      showFullLinuxUi,
      ready,
    ],
  );

  const layoutValue = useMemo<LayoutSettingsContextValue>(
    () => ({
      detailSectionVisible,
      setDetailSectionVisible,
      interfaceVisibility,
      setInterfaceVisibility,
      navbarTabOrder,
      setNavbarTabOrder,
      navbarButtonOrder,
      setNavbarButtonOrder,
      sidebarSectionVisible,
      setSidebarSectionVisible,
      pageItemVisible,
      setPageItemVisible,
      pageItemOrder,
      setPageItemOrder,
      detailTabOrder,
      setDetailTabOrder,
      heroElementOrder,
      setHeroElementOrder,
      heroElementVisibility,
      setHeroElementVisible,
      heroGridLayout,
      setHeroGridLayout,
      resetHeroGridLayout,
      detailTopBarOrder,
      setDetailTopBarOrder,
      detailTopBarVisibility,
      setDetailTopBarVisible,
    }),
    [
      detailSectionVisible,
      setDetailSectionVisible,
      interfaceVisibility,
      setInterfaceVisibility,
      navbarTabOrder,
      setNavbarTabOrder,
      navbarButtonOrder,
      setNavbarButtonOrder,
      sidebarSectionVisible,
      setSidebarSectionVisible,
      pageItemVisible,
      setPageItemVisible,
      pageItemOrder,
      setPageItemOrder,
      detailTabOrder,
      setDetailTabOrder,
      heroElementOrder,
      setHeroElementOrder,
      heroElementVisibility,
      setHeroElementVisible,
      heroGridLayout,
      setHeroGridLayout,
      resetHeroGridLayout,
      detailTopBarOrder,
      setDetailTopBarOrder,
      detailTopBarVisibility,
      setDetailTopBarVisible,
    ],
  );

  const cardDisplaySettings = useMemo<CardDisplaySettings>(
    () => ({
      showCardBadges,
      isSimpleUi,
      badgePlatform: interfaceVisibility.badgePlatform,
      badgeInstall: interfaceVisibility.badgeInstall,
      badgePlaytime: interfaceVisibility.badgePlaytime,
      badgeRating: interfaceVisibility.badgeRating,
      badgeCrackwatch: interfaceVisibility.badgeCrackwatch,
      badgeCompare: interfaceVisibility.badgeCompare,
    }),
    [
      showCardBadges,
      isSimpleUi,
      interfaceVisibility.badgePlatform,
      interfaceVisibility.badgeInstall,
      interfaceVisibility.badgePlaytime,
      interfaceVisibility.badgeRating,
      interfaceVisibility.badgeCrackwatch,
      interfaceVisibility.badgeCompare,
    ],
  );

  const mediaViewSettings = useMemo<MediaViewSettings>(
    () => ({
      animatedMediaEnabled,
      setAnimatedMediaEnabled,
      webviewContentFilter,
      setWebviewContentFilter,
    }),
    [animatedMediaEnabled, setAnimatedMediaEnabled, webviewContentFilter, setWebviewContentFilter],
  );

  const discordPresenceSettings = useMemo<DiscordPresenceSettings>(
    () => ({
      discordRichPresence,
      discordShowBrowsing,
      discordShowDownloads,
      discordShowArt,
      discordShowPlaytime,
      discordShowWebsiteButton,
      discordShowStoreButton,
      discordShowAchievements,
      discordShowExtraDetails,
      discordStatusDisplay,
    }),
    [
      discordRichPresence,
      discordShowBrowsing,
      discordShowDownloads,
      discordShowArt,
      discordShowPlaytime,
      discordShowWebsiteButton,
      discordShowStoreButton,
      discordShowAchievements,
      discordShowExtraDetails,
      discordStatusDisplay,
    ],
  );

  const navbarSettings = useMemo<NavbarSettings>(
    () => ({ navbarMode, showNavbarNowPlaying }),
    [navbarMode, showNavbarNowPlaying],
  );

  return (
    <SettingsContext.Provider value={value}>
      <NavbarSettingsContext.Provider value={navbarSettings}>
        <CardDisplaySettingsContext.Provider value={cardDisplaySettings}>
          <MediaViewSettingsContext.Provider value={mediaViewSettings}>
            <DiscordPresenceSettingsContext.Provider value={discordPresenceSettings}>
              <LayoutSettingsContext.Provider value={layoutValue}>
                {children}
              </LayoutSettingsContext.Provider>
            </DiscordPresenceSettingsContext.Provider>
          </MediaViewSettingsContext.Provider>
        </CardDisplaySettingsContext.Provider>
      </NavbarSettingsContext.Provider>
    </SettingsContext.Provider>
  );
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error("useSettings must be used within a SettingsProvider");
  }
  return ctx;
}

/** Narrow shell settings for TopNav; unrelated settings changes do not render it. */
export function useNavbarSettings(): NavbarSettings {
  return useContext(NavbarSettingsContext);
}

/**
 * Layout Studio state (detail sections, interface visibility, navbar/
 * sidebar/page/tab/hero order maps). Sits under `SettingsProvider` in the
 * same component; consumers subscribe to only this slice so drag-and-drop
 * bursts don't re-render unrelated settings consumers.
 */
export function useLayoutSettings(): LayoutSettingsContextValue {
  const ctx = useContext(LayoutSettingsContext);
  if (!ctx) {
    throw new Error("useLayoutSettings must be used within a SettingsProvider");
  }
  return ctx;
}

/**
 * Narrow settings selector for game cards. Defaults to the shipped
 * card-visible state when no provider is mounted (isolated tests, static
 * renders) so a card never crashes outside the app shell.
 */
export function useCardDisplaySettings(): CardDisplaySettings {
  return useContext(CardDisplaySettingsContext);
}

/** Narrow media/webview surface; defaults remain enabled without a provider. */
export function useMediaViewSettings(): MediaViewSettings {
  return useContext(MediaViewSettingsContext);
}

/**
 * Whether animated media (animated WebP/APNG covers, animated hero art
 * and trailer autoplay) is enabled. Null-safe: outside a
 * SettingsProvider (isolated tests, static renders) animated media is
 * allowed, matching the shipped default.
 */
export function useAnimatedMediaEnabled(): boolean {
  return useMediaViewSettings().animatedMediaEnabled;
}

/**
 * Narrow Discord presence options. Defaults match the shipped choices outside
 * a SettingsProvider so presence builders remain deterministic in tests.
 */
export function useDiscordSettings(): DiscordPresenceSettings {
  return useContext(DiscordPresenceSettingsContext);
}

/**
 * Whether the preview webviews should run the cosmetic ad/cookie-banner
 * filter. Null-safe: outside a SettingsProvider (isolated tests, static
 * renders) the filter is considered enabled, matching the shipped default.
 */
export function useWebviewContentFilterEnabled(): boolean {
  return useMediaViewSettings().webviewContentFilter;
}

// ── Visibility helpers (Settings → Interface / Layout Studio) ───────────────
//
// The Layout Studio toggles used to be pure CSS (`display: none`), which still
// mounted every hidden component: its effects, subscriptions and data fetches
// kept running for something the user could not see. These helpers let a
// consumer *not render* a hidden element instead, so it costs nothing.
//
// All of them are null-safe: outside a SettingsProvider (isolated component
// tests, static renders) an element defaults to visible.

/** Generic page-widget categories that are also gated by a global Interface
 *  toggle (`widgetHero`, `widgetKpis`, …) in addition to the per-page map. */
const GENERIC_WIDGET_INTERFACE_KEY: Partial<Record<PageWidgetKey, InterfaceItemKey>> = {
  hero: "widgetHero",
  kpis: "widgetKpis",
  filters: "widgetFilters",
  subtabs: "widgetSubtabs",
  dashboard: "widgetDashboard",
};

/** Whether a page widget should be mounted at all. Combines the per-page
 *  Layout Studio map with the global generic toggle for the shared categories
 *  (`hero`, `kpis`, `filters`, `subtabs`, `dashboard`). */
export function useWidgetVisible(
  page: InterfacePageKey,
  widget: PageWidgetKey,
): boolean {
  const ctx = useContext(LayoutSettingsContext);
  if (!ctx) return true;
  const globalKey = GENERIC_WIDGET_INTERFACE_KEY[widget];
  if (globalKey && ctx.interfaceVisibility[globalKey] === false) return false;
  return ctx.pageItemVisible[page]?.[widget] !== false;
}

/**
 * Visibility + ordering accessors for every widget on a page, read once for the
 * whole page. The detail pages group their side rail into sections, so they
 * need to know which widgets survive AND where each one sits in the stored
 * order before they can decide a group's position and whether it has content.
 * Calling `useWidgetVisible` per item inside a loop would break the rules of
 * hooks, hence this accessor pair.
 */
export function usePageWidgetLayout(page: InterfacePageKey): {
  isVisible: (widget: PageWidgetKey) => boolean;
  orderOf: (widget: PageWidgetKey) => number;
} {
  const ctx = useContext(LayoutSettingsContext);
  // Keyed on the three layout slices this accessor actually reads (not the
  // whole layout value), so unrelated layout edits keep the returned
  // accessor object — and its closures — referentially stable.
  const interfaceVisibility = ctx?.interfaceVisibility;
  const pageItemVisible = ctx?.pageItemVisible;
  const pageItemOrder = ctx?.pageItemOrder;
  return useMemo<{
    isVisible: (widget: PageWidgetKey) => boolean;
    orderOf: (widget: PageWidgetKey) => number;
  }>(() => {
    const shipped = interfacePageDef(page)?.items ?? [];
    return {
      isVisible: (widget: PageWidgetKey) => {
        if (!interfaceVisibility || !pageItemVisible) return true;
        const globalKey = GENERIC_WIDGET_INTERFACE_KEY[widget];
        if (globalKey && interfaceVisibility[globalKey] === false) return false;
        return pageItemVisible[page]?.[widget] !== false;
      },
      orderOf: (widget: PageWidgetKey) => {
        const stored = pageItemOrder?.[page]?.indexOf(widget) ?? -1;
        if (stored >= 0) return stored;
        const fallback = shipped.indexOf(widget);
        return fallback >= 0 ? fallback : Number.MAX_SAFE_INTEGER;
      },
    };
  }, [interfaceVisibility, pageItemVisible, pageItemOrder, page]);
}

/** Position of a widget within the page's stored order, or `undefined` when it
 *  should keep its shipped position. Defaults to `undefined` outside a
 *  SettingsProvider (isolated tests, static renders). */
export function usePageWidgetOrder(
  page: InterfacePageKey,
  widget: PageWidgetKey,
): number | undefined {
  const ctx = useContext(LayoutSettingsContext);
  if (!ctx) return undefined;
  const order = ctx.pageItemOrder[page];
  if (!order) return undefined;
  const i = order.indexOf(widget);
  return i === -1 ? undefined : i;
}

/** Whether a sidebar top-level section should be mounted. */
export function useSidebarSectionVisible(key: SidebarSectionKey): boolean {
  const ctx = useContext(LayoutSettingsContext);
  if (!ctx) return true;
  return ctx.sidebarSectionVisible[key] !== false;
}

/** Effective detail-page tab order for a scope. Defaults to the shipped order
 *  outside a SettingsProvider (isolated tests, static renders). */
export function useDetailTabOrder(scope: DetailTabScope): DetailTabKey[] {
  const ctx = useContext(LayoutSettingsContext);
  if (!ctx) return DETAIL_TABS[scope];
  return resolveDetailTabOrder(ctx.detailTabOrder, scope);
}

/** Effective hero element order + OFF-only hidden entries for a scope.
 *  Defaults to the shipped order and nothing hidden outside a provider. */
export function useHeroElementLayout(scope: HeroScope): {
  order: HeroElementKey[];
  hidden: Partial<Record<HeroElementKey, boolean>>;
} {
  const ctx = useContext(LayoutSettingsContext);
  const heroElementOrder = ctx?.heroElementOrder;
  const heroElementVisibility = ctx?.heroElementVisibility;
  // Memoized on the two slices read here: besides the wrapper object, the
  // `hidden` fallback (`{}` from the resolver) used to be a fresh object on
  // every render for scopes with no overrides.
  return useMemo<{
    order: HeroElementKey[];
    hidden: Partial<Record<HeroElementKey, boolean>>;
  }>(() => {
    if (!heroElementOrder || !heroElementVisibility) {
      return { order: HERO_ELEMENTS, hidden: {} };
    }
    return {
      order: resolveHeroElementOrder(heroElementOrder, scope),
      hidden: resolveHeroElementHidden(heroElementVisibility, scope),
    };
  }, [heroElementOrder, heroElementVisibility, scope]);
}

/** Effective detail-page top-bar order + OFF-only hidden entries for a scope.
 *  Defaults to the shipped order and nothing hidden outside a provider. */
export function useDetailTopBarLayout(scope: DetailTopBarScope): {
  order: DetailTopBarKey[];
  hidden: Partial<Record<DetailTopBarKey, boolean>>;
} {
  const ctx = useContext(LayoutSettingsContext);
  const detailTopBarOrder = ctx?.detailTopBarOrder;
  const detailTopBarVisibility = ctx?.detailTopBarVisibility;
  return useMemo<{
    order: DetailTopBarKey[];
    hidden: Partial<Record<DetailTopBarKey, boolean>>;
  }>(() => {
    if (!detailTopBarOrder || !detailTopBarVisibility) {
      return { order: DETAIL_TOP_BAR[scope], hidden: {} };
    }
    return {
      order: resolveDetailTopBarOrder(detailTopBarOrder, scope),
      hidden: resolveDetailTopBarHidden(detailTopBarVisibility, scope),
    };
  }, [detailTopBarOrder, detailTopBarVisibility, scope]);
}
