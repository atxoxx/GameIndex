// One owner for the three first-party store hooks.
//
// Settings used to call `useSteamIntegration` / `useEpicIntegration` /
// `useGogIntegration` directly, so their state (and any scheduler built on top)
// only lived as long as the Settings page. The provider keeps them mounted for
// the whole session: the background interval and the launch auto-sync have a
// stable home, and the per-store sync summaries survive navigation because the
// hooks never unmount.
//
// It intentionally renders children only — the three hooks are headless.
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";

import { useSettings } from "../../context/SettingsContext";
import { useGames } from "../../context/GameContext";
import { useEpicIntegration } from "../../pages/settings/useEpicIntegration";
import { useGogIntegration } from "../../pages/settings/useGogIntegration";
import { useSteamIntegration } from "../../pages/settings/useSteamIntegration";

export interface StoreSyncContextValue {
  steam: ReturnType<typeof useSteamIntegration>;
  epic: ReturnType<typeof useEpicIntegration>;
  gog: ReturnType<typeof useGogIntegration>;
}

const StoreSyncContext = createContext<StoreSyncContextValue | null>(null);

/**
 * Mounts the three store integrations once and runs the settings-driven
 * scheduler. Must sit inside Game/Achievement/Toast/Language/Settings
 * providers (see AppProviders).
 */
export function StoreSyncProvider({ children }: { children: ReactNode }) {
  const steam = useSteamIntegration();
  const epic = useEpicIntegration();
  const gog = useGogIntegration();
  const { syncIntervalMinutes } = useSettings();
  const { gamesHydrated } = useGames();

  // Latest hook snapshot for the scheduler effects. A timer installed on the
  // first render would otherwise close over the mount-time (unauthenticated)
  // values forever.
  const latest = useRef<StoreSyncContextValue>({ steam, epic, gog });
  latest.current = { steam, epic, gog };

  const launchSyncHandled = useRef(false);
  const intervalPassRunning = useRef(false);
  const hydratedRef = useRef(gamesHydrated);
  hydratedRef.current = gamesHydrated;

  // "Auto sync on launch": run once, only after the keychain probe resolved
  // and found a session. Wait for the library to hydrate too: a sync before
  // that would compare against an empty `games` list and fail to patch the
  // playtime/install state of entries that are about to load.
  useEffect(() => {
    if (launchSyncHandled.current) return;
    if (!steam.steamAuthReady || !steam.steamAuth.isAuthenticated) return;
    if (!gamesHydrated) return;
    launchSyncHandled.current = true;

    const current = latest.current.steam;
    if (!current.steamSettings.autoSyncOnLaunch) return;
    if (current.isSyncing) return;
    void current.handleSyncNow();
  }, [steam.steamAuthReady, steam.steamAuth.isAuthenticated, gamesHydrated]);

  // Background interval from Settings → Data sync. One pass walks
  // Steam → Epic → GOG sequentially, so two stores never fetch at once; the
  // ref guard stops a slow pass from overlapping the next tick, and the
  // per-store checks skip stores that are disconnected, logging in, or
  // already syncing manually. Passes are silent: a background refresh must not
  // toast on every tick (the persisted banner still records the outcome).
  useEffect(() => {
    if (syncIntervalMinutes <= 0) return;

    let stopped = false;

    const runPass = async () => {
      if (stopped || intervalPassRunning.current) return;
      if (!hydratedRef.current) return;
      intervalPassRunning.current = true;
      try {
        const steamNow = latest.current.steam;
        if (
          !stopped &&
          steamNow.steamAuth.isAuthenticated &&
          !steamNow.isSteamLoggingIn &&
          !steamNow.isSyncing
        ) {
          await steamNow.handleSyncNow(undefined, { silent: true });
        }

        const epicNow = latest.current.epic;
        if (
          !stopped &&
          epicNow.epicAuth.isAuthenticated &&
          !epicNow.isEpicLoggingIn &&
          !epicNow.isEpicSyncing
        ) {
          await epicNow.handleEpicSync({ silent: true });
        }

        const gogNow = latest.current.gog;
        if (
          !stopped &&
          gogNow.gogAuth.isAuthenticated &&
          !gogNow.isGogLoggingIn &&
          !gogNow.isGogSyncing
        ) {
          await gogNow.handleGogSync({ silent: true });
        }
      } finally {
        intervalPassRunning.current = false;
      }
    };

    const timer = window.setInterval(
      () => void runPass(),
      syncIntervalMinutes * 60_000,
    );
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [syncIntervalMinutes]);

  return (
    <StoreSyncContext.Provider value={{ steam, epic, gog }}>
      {children}
    </StoreSyncContext.Provider>
  );
}

/** The three store integrations, shared by Settings and the setup wizard. */
export function useStoreSync(): StoreSyncContextValue {
  const value = useContext(StoreSyncContext);
  if (!value) {
    throw new Error("useStoreSync must be used within StoreSyncProvider");
  }
  return value;
}
