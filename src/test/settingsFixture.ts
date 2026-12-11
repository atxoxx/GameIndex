// Shared SettingsContext test fixture.
//
// `createTestSettings(overrides)` returns a complete SettingsContextValue
// with factory defaults that mirror the real provider's defaults (see
// SettingsContext.tsx), so tests stop hand-rolling partial mocks that
// drift whenever a field is added (uiScale/isSimpleUi/etc. were missing
// from several). Spread-friendly: pass only the fields a test cares about.
//
// Usage in a vi.mock factory (factories are hoisted, so import lazily):
//   vi.mock("../context/SettingsContext", async () => {
//     const { createTestSettings } = await import("../test/settingsFixture");
//     return { useSettings: () => createTestSettings({ hostPlatform: "windows" }) };
//   });

import type { SettingsContextValue } from "../context/SettingsContext";

const noop = () => {};
const noopAsync = async () => {};

export function createTestSettings(
  overrides: Partial<SettingsContextValue> = {},
): SettingsContextValue {
  return {
    // Launcher (Rust-backed)
    closeToTray: false,
    setCloseToTray: noopAsync,
    minimizeOnLaunch: false,
    setMinimizeOnLaunch: noopAsync,
    restoreOnExit: false,
    setRestoreOnExit: noopAsync,
    disableElevationPrompts: false,
    setDisableElevationPrompts: noopAsync,
    autoStartEnabled: false,
    setAutoStartEnabled: noopAsync,

    // LocalStorage-backed
    landingPage: "home",
    setLandingPage: noop,
    accentColor: null,
    setAccentColor: noop,
    autoGameAccent: false,
    setAutoGameAccent: noop,
    uiSoundEnabled: false,
    setUiSoundEnabled: noop,
    uiSoundVolume: 0.5,
    setUiSoundVolume: noop,
    syncIntervalMinutes: 0,
    setSyncIntervalMinutes: noop,
    steamAutoDetect: true,
    setSteamAutoDetect: noop,
    hideAchievementProgress: false,
    setHideAchievementProgress: noop,
    discordRichPresence: false,
    setDiscordRichPresence: noop,
    discordStatus: "idle",
    discordShowArt: true,
    setDiscordShowArt: noop,
    discordShowPlaytime: true,
    setDiscordShowPlaytime: noop,
    discordShowWebsiteButton: true,
    setDiscordShowWebsiteButton: noop,
    discordShowBrowsing: true,
    setDiscordShowBrowsing: noop,
    discordShowStoreButton: true,
    setDiscordShowStoreButton: noop,
    discordShowDownloads: true,
    setDiscordShowDownloads: noop,
    discordStatusDisplay: "details",
    setDiscordStatusDisplay: noop,
    discordShowAchievements: true,
    setDiscordShowAchievements: noop,
    discordShowExtraDetails: true,
    setDiscordShowExtraDetails: noop,
    historyCapDays: 30,
    setHistoryCapDays: noop,
    blockedSourceDomains: [],
    setBlockedSourceDomains: noop,
    webviewContentFilter: true,
    setWebviewContentFilter: noop,

    // Friends
    friendsNotifications: false,
    setFriendsNotifications: noop,
    dmReadReceipts: false,
    setDmReadReceipts: noop,

    // Hardware monitoring
    hardwareMonitoringEnabled: false,
    setHardwareMonitoringEnabled: noop,
    metricCapture: { fps: true, cpu: true, gpu: true, ram: true, cpuTemp: true, gpuTemp: true },
    setMetricCapture: noop,
    samplingIntervalSec: 10,
    setSamplingIntervalSec: noop,
    tempUnit: "c",
    setTempUnit: noop,

    // Big Screen controller
    gamepadLeftDeadzone: null,
    setGamepadLeftDeadzone: noop,
    gamepadRightDeadzone: null,
    setGamepadRightDeadzone: noop,

    // Interface & Navigation
    commandPaletteMode: "full",
    setCommandPaletteMode: noop,
    cpDefaultScope: "all",
    setCpDefaultScope: noop,
    cpPreviewDefault: true,
    setCpPreviewDefault: noop,
    cpStoreSearchEnabled: true,
    setCpStoreSearchEnabled: noop,
    cpRememberLast: false,
    setCpRememberLast: noop,
    cpEnterOpensPage: false,
    setCpEnterOpensPage: noop,
    navbarMode: "compact",
    setNavbarMode: noop,
    uiDensityMode: "complete",
    setUiDensityMode: noop,
    isSimpleUi: false,
    uiScale: "auto",
    setUiScale: noop,
    reduceMotion: false,
    setReduceMotion: noop,
    animatedMediaEnabled: true,
    setAnimatedMediaEnabled: noop,
    showCardBadges: true,
    setShowCardBadges: noop,
    showGameArtBackdrop: true,
    setShowGameArtBackdrop: noop,
    showNavbarNowPlaying: true,
    setShowNavbarNowPlaying: noop,
    showHeroTilt: true,
    setShowHeroTilt: noop,
    showHeroBackdropControls: true,
    setShowHeroBackdropControls: noop,
    showHeroInteractiveControls: true,
    setShowHeroInteractiveControls: noop,
    handheldPerformanceEnabled: true,
    setHandheldPerformanceEnabled: noop,
    sidebarPosition: "left",
    setSidebarPosition: noop,

    // Splash screens
    launchSplashEnabled: true,
    setLaunchSplashEnabled: noop,
    startupSplashEnabled: true,
    setStartupSplashEnabled: noop,

    // Linux & Steam Deck
    hostPlatform: "unknown",
    isLinuxHost: false,
    isWindowsHost: false,
    linuxSupportLevel: "disabled",
    setLinuxSupportLevel: noop,
    showDeckVerified: false,
    showFullLinuxUi: false,

    ready: true,

    ...overrides,
  };
}
