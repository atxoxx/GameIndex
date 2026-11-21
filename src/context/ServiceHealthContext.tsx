import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { getVersion } from "@tauri-apps/api/app";
import {
  createPersistentContext,
  useRequiredContext,
} from "./createPersistentContext";

/**
 * App-level service health.
 *
 * Two independent signals decide whether the shell warns the user:
 *  - `online` mirrors `navigator.onLine` (OS/network connectivity).
 *  - `backend` is the result of a cheap IPC probe (`__app_version`, reached
 *    through `getVersion()`), i.e. whether the local background service
 *    answers at all.
 *
 * Probes are deliberately cheap but not free: every 30s, on window focus and
 * when connectivity returns, skipped while the window is hidden. A probe gets
 * 8s before it counts as a failure, so a hung service is reported rather than
 * the banner silently never appearing. Local-only pages stay fully usable —
 * the banner never blocks rendering and is absent until a check actually
 * fails.
 */

export type BackendHealth = "ok" | "checking" | "down";

export interface ServiceHealthState {
  online: boolean;
  backend: BackendHealth;
  /** Completion time of the last probe (success or failure). */
  lastCheckedAt?: number;
}

export type ServiceHealthAction =
  | { type: "connectivity"; online: boolean }
  /** A user-initiated retry: show the checking state in the banner. */
  | { type: "check-started" }
  | { type: "check-succeeded"; at: number }
  | { type: "check-failed"; at: number };

export const SERVICE_HEALTH_PROBE_INTERVAL_MS = 30_000;
export const SERVICE_HEALTH_PROBE_TIMEOUT_MS = 8_000;

export function initialServiceHealthState(
  online: boolean = typeof navigator === "undefined" ? true : navigator.onLine,
): ServiceHealthState {
  return { online, backend: "checking" };
}

/**
 * Pure state machine. Scheduled re-checks stay silent (the provider only
 * dispatches `check-started` for an explicit retry) so a healthy app does not
 * flash the banner every 30 seconds.
 */
export function serviceHealthReducer(
  state: ServiceHealthState,
  action: ServiceHealthAction,
): ServiceHealthState {
  switch (action.type) {
    case "connectivity":
      return state.online === action.online ? state : { ...state, online: action.online };
    case "check-started":
      return state.backend === "checking" ? state : { ...state, backend: "checking" };
    case "check-succeeded":
      return { ...state, backend: "ok", lastCheckedAt: action.at };
    case "check-failed":
      return { ...state, backend: "down", lastCheckedAt: action.at };
    default:
      return state;
  }
}

/**
 * The banner exists only for a real problem. `checking` is visible only when a
 * previous check already completed (a retry after failure, or the offline
 * banner's retry); the initial probe stays invisible even before it answers.
 */
export function shouldShowHealthBanner(state: ServiceHealthState): boolean {
  if (!state.online) return true;
  if (state.backend === "down") return true;
  return state.backend === "checking" && state.lastCheckedAt !== undefined;
}

/**
 * Resolve/reject with `probe`, but never wait longer than `timeoutMs`. The
 * timer is always cleared so a late answer cannot keep the process awake or
 * report a second result.
 */
export function probeWithTimeout(
  probe: () => Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("service probe timed out"));
    }, timeoutMs);

    Promise.resolve()
      .then(probe)
      .then(
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        },
      );
  });
}

interface ServiceHealthValue extends ServiceHealthState {
  /** Probe immediately and show the checking state while it runs. */
  checkNow: () => Promise<void>;
}

const ServiceHealthContext = createPersistentContext<ServiceHealthValue | null>(
  "__gamelib_service_health_context__",
  null,
);

export function ServiceHealthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(
    serviceHealthReducer,
    undefined,
    () => initialServiceHealthState(),
  );
  // One probe at a time: focus + interval + retry can otherwise overlap and
  // deliver out-of-order results.
  const inFlight = useRef(false);

  const runProbe = useCallback(async (announce: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (announce) dispatch({ type: "check-started" });
    try {
      await probeWithTimeout(getVersion, SERVICE_HEALTH_PROBE_TIMEOUT_MS);
      dispatch({ type: "check-succeeded", at: Date.now() });
    } catch {
      dispatch({ type: "check-failed", at: Date.now() });
    } finally {
      inFlight.current = false;
    }
  }, []);

  const checkNow = useCallback(() => runProbe(true), [runProbe]);

  useEffect(() => {
    const probeIfVisible = () => {
      // A hidden window's webview is suspended; probing it would report a
      // false failure and waste a cycle on every background tick.
      if (document.hidden) return;
      void runProbe(false);
    };

    const handleOnline = () => {
      dispatch({ type: "connectivity", online: true });
      probeIfVisible();
    };
    const handleOffline = () => {
      dispatch({ type: "connectivity", online: false });
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", probeIfVisible);
    document.addEventListener("visibilitychange", probeIfVisible);

    // The main window is created hidden in Electron, so the mount probe may
    // legitimately be skipped; focus/visibility then performs the first check.
    probeIfVisible();
    const timer = window.setInterval(
      probeIfVisible,
      SERVICE_HEALTH_PROBE_INTERVAL_MS,
    );

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("focus", probeIfVisible);
      document.removeEventListener("visibilitychange", probeIfVisible);
    };
  }, [runProbe]);

  const value = useMemo<ServiceHealthValue>(
    () => ({ ...state, checkNow }),
    [state, checkNow],
  );

  return (
    <ServiceHealthContext.Provider value={value}>
      {children}
    </ServiceHealthContext.Provider>
  );
}

export function useServiceHealth(): ServiceHealthValue {
  return useRequiredContext(ServiceHealthContext, "useServiceHealth");
}
