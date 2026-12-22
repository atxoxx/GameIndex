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
import { loadStoreSyncStatus } from "./syncStatus";
import { notify } from "../../state/notify";
import { startTask, type TaskHandle } from "../../state/taskStore";
import { readJson, writeJson } from "../../utils/persistedJson";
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

/** Local-launcher stores whose syncs stay manual for now: their hooks
 *  (`useHumbleIntegration`, `useRockstarIntegration`,
 *  `useUplayIntegration`, beta stores) are mounted by the Settings page,
 *  not by this provider, and `GameContext` exposes no reload-the-library
 *  action a bare backend DTO could be applied through from here. The
 *  include/backoff keys below are store-generic, so these stores can be
 *  scheduled the moment their hooks move into this provider. */
export const LOCAL_AUTOSYNC_STORES = [
  "humble",
  "rockstar",
  "uplay",
  "battlenet",
  "ea",
  "xbox",
  "itch",
] as const;

interface AutosyncBackoff {
  failures: number;
  nextAt: number;
}

function readAutosyncBackoff(store: string): AutosyncBackoff {
  const raw = readJson<Partial<AutosyncBackoff>>(
    `gamelib-autosync-backoff-${store}`,
    {},
  );
  return {
    failures:
      typeof raw.failures === "number" && Number.isFinite(raw.failures) && raw.failures > 0
        ? Math.floor(raw.failures)
        : 0,
    nextAt:
      typeof raw.nextAt === "number" && Number.isFinite(raw.nextAt) && raw.nextAt > 0
        ? raw.nextAt
        : 0,
  };
}

/** Whether `store` is included in auto-sync passes
 *  (`gamelib-autosync-include-<store> === "false"` opts out). */
export function autosyncIncluded(store: string): boolean {
  try {
    return localStorage.getItem(`gamelib-autosync-include-${store}`) !== "false";
  } catch {
    return true;
  }
}

function autosyncInBackoff(store: string): boolean {
  return readAutosyncBackoff(store).nextAt > Date.now();
}

/** Persist one auto-sync outcome: the status key the Settings page reads
 *  (`gamelib-autosync-status-<store>`) plus the backoff window — success
 *  resets it, failure backs off by `interval * min(2^failures, 8)`. */
function recordAutosyncOutcome(store: string, ok: boolean, intervalMs: number): void {
  try {
    writeJson(`gamelib-autosync-status-${store}`, { at: Date.now(), ok });
  } catch { /* status keys are advisory */ }
  if (ok) {
    writeJson(`gamelib-autosync-backoff-${store}`, { failures: 0, nextAt: 0 });
    return;
  }
  const failures = readAutosyncBackoff(store).failures + 1;
  const delay = Math.max(0, intervalMs) * Math.min(2 ** failures, 8);
  writeJson(`gamelib-autosync-backoff-${store}`, {
    failures,
    nextAt: Date.now() + delay,
  });
}

function launchToggleOn(key: string): boolean {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

interface AutosyncRunDeps {
  statusBefore: StoredStoreSyncStatus | null;
  statusNow: () => StoredStoreSyncStatus | null;
  intervalMs: number;
}

type CloudAutosyncStore = "steam" | "epic" | "gog";

/**
 * Run one store's auto-sync (launch or interval) behind the include and
 * backoff gates, then record the outcome. The hooks swallow backend
 * failures into their persisted sync status instead of throwing, so the
 * outcome is read back from that fresh status (falling back to the
 * hook's in-memory status, then to "resolved = ok").
 */
async function runAutosyncStore(
  store: CloudAutosyncStore,
  run: () => Promise<void>,
  deps: AutosyncRunDeps,
): Promise<void> {
  if (!autosyncIncluded(store)) return;
  if (autosyncInBackoff(store)) return;
  const startedAt = Date.now();
  let threw = false;
  try {
    await run();
  } catch {
    threw = true;
  }
  const persisted = loadStoreSyncStatus(store);
  const freshPersisted =
    persisted && persisted.lastSync * 1000 >= startedAt - 5_000 ? persisted : null;
  const after = deps.statusNow();
  const candidate =
    freshPersisted ?? (after && after !== deps.statusBefore ? after : null);
  const ok =
    !threw &&
    (candidate ? candidate.success === true && !candidate.cancelled : true);
  recordAutosyncOutcome(store, ok, deps.intervalMs);
}

interface StoreSyncTaskOptions {
  /** Stable store key used by the failure notification's retry action. */
  storeId: CloudAutosyncStore;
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
  storeId,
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

  // Quick-action dispatch for the persistent failure notification's Retry
  // button (`event` action → CustomEvent on window).
  useEffect(() => {
    const onAction = (event: Event) => {
      const detail = (event as CustomEvent<{ target?: unknown }>).detail;
      if (detail && detail.target === `store-sync:retry:${storeId}`) {
        void syncNowRef.current();
      }
    };
    window.addEventListener("gameindex:notification-action", onAction);
    return () =>
      window.removeEventListener("gameindex:notification-action", onAction);
  }, [storeId]);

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
        notify({
          message: `${storeTitle()}: ${error}`,
          tone: "error",
          area: "store-sync",
          detail: error,
          link: integrationsLink(),
          actions: [
            {
              id: `retry-${storeId}`,
              label: tRef.current("entryDetail.retry"),
              kind: "event",
              target: `store-sync:retry:${storeId}`,
            },
          ],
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
    storeId: "steam",
    label: "Steam",
    isSyncing: steam.isSyncing,
    progress: steam.syncProgress,
    lastStatus: steam.lastStatus,
    cancel: steam.cancelSync,
    syncNow: () => void steam.handleSyncNow(),
  });
  useStoreSyncTask({
    storeId: "epic",
    label: "Epic",
    isSyncing: epic.isEpicSyncing,
    progress: epic.syncProgress,
    lastStatus: epic.lastStatus,
    cancel: epic.cancelSync,
    syncNow: () => void epic.handleEpicSync(),
  });
  useStoreSyncTask({
    storeId: "gog",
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
  const epicLaunchSyncHandled = useRef(false);
  const gogLaunchSyncHandled = useRef(false);
  const intervalMsRef = useRef(0);
  intervalMsRef.current = syncIntervalMinutes * 60_000;
  const intervalPassRunning = useRef(false);
  const hydratedRef = useRef(gamesHydrated);
  hydratedRef.current = gamesHydrated;

  // "Auto sync on launch": run once per store, only after the keychain
  // probe resolved and found a session. Wait for the library to hydrate
  // too: a sync before that would compare against an empty `games` list
  // and fail to patch the playtime/install state of entries that are
  // about to load. Steam keeps its own `autoSyncOnLaunch` setting; Epic
  // and GOG launch syncs are opt-in via `gamelib-epic-autosync-launch` /
  // `gamelib-gog-autosync-launch` (default off). Each store has its own
  // handled flag so a slow probe for one never eats another's pass.
  useEffect(() => {
    if (!active || !gamesHydrated) return;

    const steamNow = latest.current.steam;
    if (
      !launchSyncHandled.current &&
      steamNow.steamAuthReady &&
      steamNow.steamAuth.isAuthenticated
    ) {
      launchSyncHandled.current = true;
      if (steamNow.steamSettings.autoSyncOnLaunch && !steamNow.isSyncing) {
        void runAutosyncStore("steam", () => steamNow.handleSyncNow(), {
          statusBefore: steamNow.lastStatus,
          statusNow: () => latest.current.steam.lastStatus,
          intervalMs: intervalMsRef.current,
        });
      }
    }

    const epicNow = latest.current.epic;
    if (!epicLaunchSyncHandled.current && epicNow.epicAuth.isAuthenticated) {
      epicLaunchSyncHandled.current = true;
      if (
        launchToggleOn("gamelib-epic-autosync-launch") &&
        !epicNow.isEpicSyncing
      ) {
        void runAutosyncStore("epic", () => epicNow.handleEpicSync(), {
          statusBefore: epicNow.lastStatus,
          statusNow: () => latest.current.epic.lastStatus,
          intervalMs: intervalMsRef.current,
        });
      }
    }

    const gogNow = latest.current.gog;
    if (!gogLaunchSyncHandled.current && gogNow.gogAuth.isAuthenticated) {
      gogLaunchSyncHandled.current = true;
      if (
        launchToggleOn("gamelib-gog-autosync-launch") &&
        !gogNow.isGogSyncing
      ) {
        void runAutosyncStore("gog", () => gogNow.handleGogSync(), {
          statusBefore: gogNow.lastStatus,
          statusNow: () => latest.current.gog.lastStatus,
          intervalMs: intervalMsRef.current,
        });
      }
    }
  }, [
    active,
    gamesHydrated,
    steam.steamAuthReady,
    steam.steamAuth.isAuthenticated,
    epic.epicAuth.isAuthenticated,
    gog.gogAuth.isAuthenticated,
  ]);

  // Background interval from Settings → Data sync. One pass walks
  // Steam → Epic → GOG sequentially, so two stores never fetch at once; the
  // ref guard stops a slow pass from overlapping the next tick, and the
  // per-store checks skip stores that are disconnected, logging in,
  // already syncing manually, opted out via
  // `gamelib-autosync-include-<store>`, or inside their backoff window
  // (see `runAutosyncStore`). Local-launcher stores stay manual — their
  // hooks live in Settings, not this provider (see
  // `LOCAL_AUTOSYNC_STORES`). Passes are silent: a background refresh must
  // not toast on every tick (the persisted banner still records it).
  useEffect(() => {
    if (!active || syncIntervalMinutes <= 0) return;

    let stopped = false;
    const intervalMs = syncIntervalMinutes * 60_000;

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
          await runAutosyncStore(
            "steam",
            () => steamNow.handleSyncNow(undefined, { silent: true }),
            {
              statusBefore: steamNow.lastStatus,
              statusNow: () => latest.current.steam.lastStatus,
              intervalMs,
            },
          );
        }

        const epicNow = latest.current.epic;
        if (
          !stopped &&
          epicNow.epicAuth.isAuthenticated &&
          !epicNow.isEpicLoggingIn &&
          !epicNow.isEpicSyncing
        ) {
          await runAutosyncStore(
            "epic",
            () => epicNow.handleEpicSync({ silent: true }),
            {
              statusBefore: epicNow.lastStatus,
              statusNow: () => latest.current.epic.lastStatus,
              intervalMs,
            },
          );
        }

        const gogNow = latest.current.gog;
        if (
          !stopped &&
          gogNow.gogAuth.isAuthenticated &&
          !gogNow.isGogLoggingIn &&
          !gogNow.isGogSyncing
        ) {
          await runAutosyncStore(
            "gog",
            () => gogNow.handleGogSync({ silent: true }),
            {
              statusBefore: gogNow.lastStatus,
              statusNow: () => latest.current.gog.lastStatus,
              intervalMs,
            },
          );
        }
      } finally {
        intervalPassRunning.current = false;
      }
    };

    const timer = window.setInterval(
      () => void runPass(),
      intervalMs,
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
