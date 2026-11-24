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
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useSettings } from "../../context/SettingsContext";
import { useGamesHydrated } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { useEpicIntegration } from "../../pages/settings/useEpicIntegration";
import { useGogIntegration } from "../../pages/settings/useGogIntegration";
import { useSteamIntegration } from "../../pages/settings/useSteamIntegration";
import { pushNotification } from "../../state/notificationStore";
import { startTask, type TaskHandle } from "../../state/taskStore";
import { afterShellRevealed } from "../../utils/reveal";
import type {
  StoreSyncProgress,
  StoredStoreSyncStatus,
} from "../../types/storeSync";

export interface StoreSyncContextValue {
  steam: ReturnType<typeof useSteamIntegration>;
  epic: ReturnType<typeof useEpicIntegration>;
  gog: ReturnType<typeof useGogIntegration>;
}

const StoreSyncContext = createContext<StoreSyncContextValue | null>(null);
// Kept separate so first demand can activate the integrations without adding
// an implementation detail to the public useStoreSync() value.
const StoreSyncActivationContext = createContext<(() => void) | null>(null);

interface StoreSyncTaskOptions {
  /** Human store name, interpolated into `tasks.storeSync`. */
  label: string;
  isSyncing: boolean;
  progress: StoreSyncProgress | null;
  lastStatus: StoredStoreSyncStatus | null;
  cancel: () => void;
  /** Starts a fresh run; powers the activity dialog's Retry. */
  syncNow: () => void;
}

/**
 * Mirror one store's sync onto the activity centre.
 *
 * A task is created on the false→true edge of the store's `isSyncing` flag and
 * settled on the true→false edge from `lastStatus`. The handles live in a ref
 * so a re-render can never open a second row, and the status captured at the
 * start distinguishes "this run wrote a new outcome" from a stale summary
 * hydrated from localStorage.
 */
function useStoreSyncTask({
  label,
  isSyncing,
  progress,
  lastStatus,
  cancel,
  syncNow,
}: StoreSyncTaskOptions): void {
  const { t } = useLanguage();
  const handleRef = useRef<TaskHandle | null>(null);
  const wasSyncing = useRef(false);
  const statusBeforeRun = useRef<StoredStoreSyncStatus | null>(null);
  // Fingerprint of the last progress applied to the task row. The progress
  // stream can repeat a phase/percentage (and the hook re-renders for a new
  // payload object), so skip the task-store write when nothing the row shows
  // changed — each write notifies every activity-centre subscriber.
  const lastProgressKeyRef = useRef<string | null>(null);

  // Callbacks read the latest language/cancel function without making the
  // start/finish effect depend on them.
  const tRef = useRef(t);
  tRef.current = t;
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  const syncNowRef = useRef(syncNow);
  syncNowRef.current = syncNow;

  const storeTitle = () => tRef.current("tasks.storeSync", { store: label });
  const integrationsLink = () => ({
    to: "/settings/integrations",
    label: tRef.current("entryDetail.openIntegrations"),
  });

  useEffect(() => {
    if (isSyncing) {
      if (wasSyncing.current) return;
      wasSyncing.current = true;
      statusBeforeRun.current = lastStatus;
      lastProgressKeyRef.current = null;
      if (handleRef.current) return;
      handleRef.current = startTask({
        area: "store-sync",
        title: storeTitle(),
        cancellable: true,
        link: integrationsLink(),
        onCancel: () => {
          // The producer owns teardown: request the backend stop here, then
          // settle the row once `isSyncing` drops.
          void cancelRef.current();
        },
        onRetry: () => {
          // A fresh run reports itself through the same false→true edge, so
          // the old failed row stays as history and a new one appears.
          void syncNowRef.current();
        },
      });
      return;
    }

    if (!wasSyncing.current) return;
    wasSyncing.current = false;

    const handle = handleRef.current;
    handleRef.current = null;
    if (!handle) return;

    const status = lastStatus;
    if (status && status !== statusBeforeRun.current) {
      if (status.cancelled) {
        handle.cancel();
        return;
      }
      if (status.success === false) {
        const error = status.error ?? tRef.current("settings.sync.failed");
        handle.fail(error);
        // Errors should survive the panel closing; ordinary successful
        // interval passes stay silent.
        pushNotification({
          message: `${storeTitle()}: ${error}`,
          tone: "error",
          area: "store-sync",
          detail: error,
          link: integrationsLink(),
        });
        return;
      }
    }
    handle.complete();
  }, [isSyncing, lastStatus, label]);

  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || !progress) return;
    const key = `${progress.phase}\u0000${progress.completed}\u0000${progress.total}\u0000${progress.current ?? ""}`;
    if (key === lastProgressKeyRef.current) return;
    lastProgressKeyRef.current = key;
    handle.update({
      completed: progress.completed,
      total: progress.total,
      detail: progress.current,
    });
  }, [progress]);
}

/**
 * Mounts the three store integrations once and runs the settings-driven
 * scheduler. Must sit inside Game/Achievement/Toast/Language/Settings
 * providers (see AppProviders).
 */
export function StoreSyncProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(false);
  const activate = useCallback(() => setActive(true), []);

  // Providers stay mounted in their existing position, but keychain probes,
  // status hydration and launch/interval syncs remain inert until the shell is
  // revealed. A consumer (Settings/setup) can activate them sooner.
  useEffect(() => afterShellRevealed(activate), [activate]);

  const steam = useSteamIntegration(active);
  const epic = useEpicIntegration(active);
  const gog = useGogIntegration(active);
  const { syncIntervalMinutes } = useSettings();
  // Narrow flag instead of the whole library: `useGames()` re-renders this
  // provider on every enrichment patch / size probe, which rebuilt the shared
  // `useStoreSync()` value (and re-rendered the Settings panels) for a boolean
  // that only flips once per session.
  const gamesHydrated = useGamesHydrated();

  // Background work surface: every store sync appears in the activity centre
  // with live progress and a working cancel button.
  useStoreSyncTask({
    label: "Steam",
    isSyncing: steam.isSyncing,
    progress: steam.syncProgress,
    lastStatus: steam.lastStatus,
    cancel: steam.cancelSync,
    syncNow: () => void steam.handleSyncNow(),
  });
  useStoreSyncTask({
    label: "Epic",
    isSyncing: epic.isEpicSyncing,
    progress: epic.syncProgress,
    lastStatus: epic.lastStatus,
    cancel: epic.cancelSync,
    syncNow: () => void epic.handleEpicSync(),
  });
  useStoreSyncTask({
    label: "GOG",
    isSyncing: gog.isGogSyncing,
    progress: gog.syncProgress,
    lastStatus: gog.lastStatus,
    cancel: gog.cancelSync,
    syncNow: () => void gog.handleGogSync(),
  });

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
    if (!active) return;
    if (launchSyncHandled.current) return;
    if (!steam.steamAuthReady || !steam.steamAuth.isAuthenticated) return;
    if (!gamesHydrated) return;
    launchSyncHandled.current = true;

    const current = latest.current.steam;
    if (!current.steamSettings.autoSyncOnLaunch) return;
    if (current.isSyncing) return;
    void current.handleSyncNow();
  }, [active, steam.steamAuthReady, steam.steamAuth.isAuthenticated, gamesHydrated]);

  // Background interval from Settings → Data sync. One pass walks
  // Steam → Epic → GOG sequentially, so two stores never fetch at once; the
  // ref guard stops a slow pass from overlapping the next tick, and the
  // per-store checks skip stores that are disconnected, logging in, or
  // already syncing manually. Passes are silent: a background refresh must not
  // toast on every tick (the persisted banner still records the outcome).
  useEffect(() => {
    if (!active || syncIntervalMinutes <= 0) return;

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
  }, [active, syncIntervalMinutes]);

  const value = useMemo<StoreSyncContextValue>(
    () => ({ steam, epic, gog }),
    [steam, epic, gog],
  );

  return (
    <StoreSyncContext.Provider value={value}>
      <StoreSyncActivationContext.Provider value={activate}>
        {children}
      </StoreSyncActivationContext.Provider>
    </StoreSyncContext.Provider>
  );
}

/** The three store integrations, shared by Settings and the setup wizard. */
export function useStoreSync(): StoreSyncContextValue {
  const value = useContext(StoreSyncContext);
  if (!value) {
    throw new Error("useStoreSync must be used within StoreSyncProvider");
  }
  const activate = useContext(StoreSyncActivationContext);
  useEffect(() => {
    activate?.();
  }, [activate]);
  return value;
}
