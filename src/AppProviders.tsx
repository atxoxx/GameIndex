import { lazy, Suspense, type ReactNode } from "react";
import { HashRouter } from "react-router-dom";

import { ThemeProvider } from "./context/ThemeContext";
import { LanguageProvider, useLanguage } from "./context/LanguageContext";
import { ToastProvider } from "./context/ToastContext";
import { UpdateProvider, useUpdate } from "./context/UpdateContext";
import { SplashProvider, useSplash } from "./context/SplashContext";
import { GameProvider } from "./context/GameContext";
import { ActivityProvider } from "./context/ActivityContext";
import { AchievementProvider } from "./context/AchievementContext";
import { DensityProvider } from "./context/DensityContext";
import { LibraryFilterProvider } from "./context/LibraryFilterContext";
import { ShelfProvider } from "./context/ShelfContext";
import { WishlistProvider } from "./context/WishlistContext";
import { NewsProvider } from "./context/NewsContext";
import { SourceProvider } from "./context/SourceContext";
import { DownloadProvider } from "./context/DownloadContext";
import { SavesProvider } from "./context/SavesContext";
import { SettingsProvider } from "./context/SettingsContext";
import { SessionNotesProvider } from "./context/SessionNotesContext";
import { BigScreenProvider } from "./context/BigScreenContext";
import { BigScreenPrefsProvider } from "./context/BigScreenPrefsContext";
import { PresenceProvider } from "./context/PresenceContext";
import { SetupWizardProvider, useSetupWizard } from "./context/SetupWizardContext";
import { ServiceHealthProvider } from "./context/ServiceHealthContext";
import { FriendsSyncProvider } from "./sync/friends/FriendsSyncProvider";
import FriendsActivityNotifier from "./sync/friends/FriendsActivityNotifier";
import { StoreSyncProvider } from "./sync/stores/StoreSyncContext";

import WindowReveal from "./components/WindowReveal";
import LaunchSplashBridge from "./components/LaunchSplashBridge";
import BandwidthRecorder from "./components/downloads/BandwidthRecorder";
import { ThemeAccentSync } from "./components/ThemeAccentSync";
import { UpdateNotification } from "./components/ui/UpdateNotification";
import GamePopoutBridge from "./components/GamePopoutBridge";
import AppNavigationBridge from "./components/AppNavigationBridge";
import { useDiscordPresence } from "./hooks/useDiscordPresence";
import { useTrayNavigation } from "./hooks/useTrayNavigation";
import { useTrayStrings } from "./hooks/useTrayStrings";

// First-run-only and update-only surfaces. Lazy so the setup wizard's
// onboarding steps stay out of the boot bundle; each is mounted only while
// its trigger makes it visible.
const SetupWizard = lazy(() => import("./components/setup/SetupWizard"));
const UpdateModal = lazy(() =>
  import("./components/ui/UpdateModal").then((m) => ({ default: m.UpdateModal })),
);
const Splashscreen = lazy(() => import("./components/Splashscreen"));

/**
 * The complete provider tree used to live as one hand-written pyramid in
 * App.tsx. It is split into four composable layers below, each of which just
 * renders `children` at the point where the app shell is mounted. The
 * concatenation in `AppProviders` is byte-for-byte the old ordering:
 *
 *   HashRouter
 *     CoreUiProviders          Theme → Language → Toast → Update → Splash
 *                              → Game
 *     LibraryProviders         Activity → Achievement → FriendsSync
 *                              → Density → LibraryFilter → Shelf → Wishlist
 *                              → News → Source → Download
 *     FeatureDataProviders     Saves → Settings → StoreSync → SessionNotes
 *                              → BigScreen → BigScreenPrefs → Presence
 *     ShellProviders           SetupWizard → ServiceHealth
 *
 * Ordering constraints, kept explicit here so nobody "flattens" them again:
 *  - Theme is outermost because Toast/Language/ThemeAccentSync read it.
 *  - Language sits above Toast (toast close-button labels are translated).
 *  - Splash wraps Game: GameProvider reads `useSplash()` when launching.
 *  - FriendsSync MUST be inside GameProvider (it reads the library for the
 *    shared per-game stats block) and AchievementProvider (completion
 *    percentages and achievement counts). WindowReveal only needs the library
 *    and stays directly under GameProvider.
 *  - StoreSync owns the Steam/Epic/GOG hooks and their background scheduler, so
 *    it needs Settings (interval), Game/Achievement, Toast and Language above
 *    it, and sits above SessionNotes only so its lifetime is the whole shell.
 *  - The three batched lookups (CrackWatch / Price / SteamGridDB) used to sit
 *    between SessionNotes and BigScreen. They are module-level stores now, so
 *    there is deliberately no Provider for them in this layer.
 *  - Presence must be above the ShellBridges layer: the bridges publish the
 *    page activity hint that PresenceContext owns.
 *  - ServiceHealth sits inside the ShellProviders layer with no dependencies
 *    of its own; it probes connectivity/IPC and the shell banner consumes it.
 *  - SetupWizard is the innermost provider; the shell, bridges and modals are
 *    its children in exactly the order below.
 */

/** Outermost UI chrome + the library state every other layer depends on. */
export function CoreUiProviders({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <LanguageProvider>
        <ToastProvider>
          <UpdateProvider>
            <SplashProvider>
              <GameProvider>
                {/* Reveals the hidden main window once the library hydrated. */}
                <WindowReveal />
                {children}
              </GameProvider>
              {/* Splash-only bridges are siblings of GameProvider, as in the
                  original App.tsx tree — they must not re-render with library
                  state or mount a second consumer of it. */}
              <InlineSplashFallback />
              <LaunchSplashBridge />
            </SplashProvider>
          </UpdateProvider>
        </ToastProvider>
      </LanguageProvider>
    </ThemeProvider>
  );
}

/** Library-facing state shared by the sidebar, pages and cards. */
export function LibraryProviders({ children }: { children: ReactNode }) {
  return (
    <ActivityProvider>
      <AchievementProvider>
        {/* Inside Game + Achievement so a snapshot carries real library and
            completion stats instead of zeroed stubs. */}
        <FriendsSyncProvider>
          <DensityProvider>
            <LibraryFilterProvider>
              <ShelfProvider>
                <WishlistProvider>
                  <NewsProvider>
                    <SourceProvider>
                      <DownloadProvider>
                        <BandwidthRecorder />
                        {children}
                      </DownloadProvider>
                    </SourceProvider>
                  </NewsProvider>
                </WishlistProvider>
              </ShelfProvider>
            </LibraryFilterProvider>
          </DensityProvider>
        </FriendsSyncProvider>
      </AchievementProvider>
    </ActivityProvider>
  );
}

/** Feature data that is not part of the library itself. */
export function FeatureDataProviders({ children }: { children: ReactNode }) {
  return (
    <SavesProvider>
      <SettingsProvider>
        <FriendsActivityNotifier />
        <StoreSyncProvider>
          <SessionNotesProvider>
            {/* CrackWatch / Price / SteamGridDB are module-level stores now. */}
            <BigScreenProvider>
              <BigScreenPrefsProvider>
                <PresenceProvider>{children}</PresenceProvider>
              </BigScreenPrefsProvider>
            </BigScreenProvider>
          </SessionNotesProvider>
        </StoreSyncProvider>
      </SettingsProvider>
    </SavesProvider>
  );
}

/**
 * Zero-JSX side-effect components (Discord Rich Presence, tray navigation and
 * tray strings) used to run inline in the app shell. Every one subscribes to
 * high-frequency contexts (downloads, games, achievements), so keeping them
 * out of the shell means a progress tick re-renders only these leaves.
 */
function ShellBridges() {
  useDiscordPresence();
  useTrayNavigation();
  useTrayStrings();
  return (
    <>
      <GamePopoutBridge />
      <AppNavigationBridge />
    </>
  );
}

/** Outermost shell wrapper: owns setup state before any consumer reads it. */
export function ShellProviders({ children }: { children: ReactNode }) {
  return (
    <SetupWizardProvider>
      <ShellProvidersInner>{children}</ShellProvidersInner>
    </SetupWizardProvider>
  );
}

/** Inner shell consumer: safe to read SetupWizardContext. */
function ShellProvidersInner({ children }: { children: ReactNode }) {
  const { isOpen: setupOpen } = useSetupWizard();
  const { showModal, status } = useUpdate();
  const updateVisible =
    showModal && status !== "idle" && status !== "up-to-date";

  return (
    <ServiceHealthProvider>
      <ThemeAccentSync />
      <ShellBridges />
      {children}
      {setupOpen && (
        <Suspense fallback={<ModalLoadingFallback />}>
          <SetupWizard />
        </Suspense>
      )}
      {updateVisible && (
        <Suspense fallback={<ModalLoadingFallback />}>
          <UpdateModal />
        </Suspense>
      )}
      <UpdateNotification />
    </ServiceHealthProvider>
  );
}

/** Non-visual status while a modal chunk is fetched; avoids a blank Suspense fallback. */
function ModalLoadingFallback() {
  const { t } = useLanguage();
  return <span role="status" aria-live="polite" aria-label={t("common.loading")} />;
}

/** One wrapper for the whole app. `children` is the shell itself. */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <HashRouter>
      <CoreUiProviders>
        <LibraryProviders>
          <FeatureDataProviders>
            <ShellProviders>{children}</ShellProviders>
          </FeatureDataProviders>
        </LibraryProviders>
      </CoreUiProviders>
    </HashRouter>
  );
}

/**
 * Inline launch splash. This is the default: the card renders inside the
 * already-hydrated main window so a Play click paints feedback immediately and
 * no second renderer has to boot while the game starts. The standalone
 * always-on-top window is only used when minimize-on-launch will hide this
 * window (see `SplashContext.open`).
 */
function InlineSplashFallback() {
  const { inline } = useSplash();
  return inline ? (
    <Suspense fallback={null}>
      <Splashscreen variant="inline" />
    </Suspense>
  ) : null;
}
