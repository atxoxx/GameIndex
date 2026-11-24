// Big Screen preferences provider — layout preset + nav visibility.
//
// One provider sits above both shells (desktop and Big Screen) so the
// System hub, the Guide's quick settings and desktop Settings can read
// and change the TV layout. Writes go through `prefs.ts` (SQLite kv,
// mirrored to localStorage) and the resolved preset is mirrored onto
// <html> as `data-bs-preset` so portaled overlays inherit the same
// geometry tokens as the shell.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import {
  DEFAULT_PREFS,
  loadPrefs,
  readCachedPrefs,
  sanitizePrefs,
  savePrefs,
  type BigScreenPrefs,
} from "../bigscreen/prefs";
import {
  coercePreset,
  getPreset,
  isNavVisibility,
  type BigScreenPresetId,
  type NavVisibility,
} from "../bigscreen/presets";
import { afterShellRevealed } from "../utils/reveal";
import { useBigScreen } from "./BigScreenContext";

export interface BigScreenPrefsContextValue {
  prefs: BigScreenPrefs;
  /** False until the durable copy has been read (first paint uses the mirror). */
  ready: boolean;
  setPreset: (preset: BigScreenPresetId) => void;
  setNavVisibility: (visibility: NavVisibility) => void;
  /** Restore the shipped defaults (used by the quick-settings reset). */
  resetPrefs: () => void;
}

const BigScreenPrefsContext = createPersistentContext<BigScreenPrefsContextValue | null>(
  "__gamelib_bigscreen_prefs_context__",
  null,
);
const BigScreenPrefsActivationContext = createContext<(() => void) | null>(null);

export function BigScreenPrefsProvider({ children }: { children: ReactNode }) {
  const { isBigScreen } = useBigScreen();
  const [prefs, setPrefs] = useState<BigScreenPrefs>(
    () => readCachedPrefs() ?? { ...DEFAULT_PREFS },
  );
  const [ready, setReady] = useState(false);
  const alive = useRef(true);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const mutationVersionRef = useRef(0);
  const hydrationStartedRef = useRef(false);
  const cancelRevealRef = useRef<(() => void) | null>(null);

  const activate = useCallback(() => {
    if (hydrationStartedRef.current) return;
    hydrationStartedRef.current = true;
    cancelRevealRef.current?.();
    cancelRevealRef.current = null;
    const version = mutationVersionRef.current;

    void loadPrefs()
      .then((loaded) => {
        if (!alive.current) return;
        if (mutationVersionRef.current !== version) {
          // loadPrefs may have mirrored its stale result. Restore the latest
          // local choice without replacing the visible provider state.
          void savePrefs(prefsRef.current);
          return;
        }
        prefsRef.current = loaded;
        setPrefs(loaded);
      })
      .catch(() => {
        // `loadPrefs` normally falls back internally. Keep the provider
        // usable even if a future implementation rejects before that.
      })
      .finally(() => {
        if (alive.current) setReady(true);
      });
  }, []);

  useEffect(() => {
    alive.current = true;
    // Big Screen is visible at boot when restored from preferences, and any
    // preference consumer can demand the durable copy immediately. Desktop
    // shells without a consumer retain the reveal/idle boundary.
    if (isBigScreen) activate();
    else if (!hydrationStartedRef.current) {
      cancelRevealRef.current = afterShellRevealed(activate);
    }
    return () => {
      alive.current = false;
      cancelRevealRef.current?.();
      cancelRevealRef.current = null;
    };
  }, [activate, isBigScreen]);

  // Mirror onto <html> before paint so the synchronous cached preset drives
  // the first frame rather than flashing the shipped default.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-bs-preset", prefs.preset);
    root.setAttribute("data-bs-nav", prefs.navVisibility);
    return () => {
      root.removeAttribute("data-bs-preset");
      root.removeAttribute("data-bs-nav");
    };
  }, [prefs.preset, prefs.navVisibility]);

  const commit = useCallback((next: BigScreenPrefs) => {
    const clean = sanitizePrefs(next);
    mutationVersionRef.current += 1;
    prefsRef.current = clean;
    setPrefs(clean);
    void savePrefs(clean);
  }, []);

  const setPreset = useCallback(
    (preset: BigScreenPresetId) => {
      const next = coercePreset(preset);
      const current = prefsRef.current;
      commit({
        preset: next,
        // Switching layout adopts the new preset's intent unless the
        // user has explicitly overridden nav visibility. We can't tell
        // the two apart, so keep the current visibility when the user
        // has already changed it away from the old preset default.
        navVisibility:
          current.navVisibility === getPreset(current.preset).navVisibility
            ? getPreset(next).navVisibility
            : current.navVisibility,
      });
    },
    [commit],
  );

  const setNavVisibility = useCallback((visibility: NavVisibility) => {
    if (!isNavVisibility(visibility)) return;
    commit({ ...prefsRef.current, navVisibility: visibility });
  }, [commit]);

  const resetPrefs = useCallback(() => commit(DEFAULT_PREFS), [commit]);

  const value = useMemo<BigScreenPrefsContextValue>(
    () => ({ prefs, ready, setPreset, setNavVisibility, resetPrefs }),
    [prefs, ready, setPreset, setNavVisibility, resetPrefs],
  );

  return (
    <BigScreenPrefsContext.Provider value={value}>
      <BigScreenPrefsActivationContext.Provider value={activate}>
        {children}
      </BigScreenPrefsActivationContext.Provider>
    </BigScreenPrefsContext.Provider>
  );
}

function useRequiredBigScreenPrefs(): BigScreenPrefsContextValue {
  const ctx = useContext(BigScreenPrefsContext);
  if (!ctx) {
    throw new Error(
      "useBigScreenPrefs must be used inside <BigScreenPrefsProvider>",
    );
  }
  return ctx;
}

/**
 * Cache-only snapshot for boot-owned consumers. Reads the synchronous mirror
 * (and later provider updates) without demanding durable hydration.
 */
export function useBigScreenPrefsSnapshot(): BigScreenPrefsContextValue {
  return useRequiredBigScreenPrefs();
}

export function useBigScreenPrefs(): BigScreenPrefsContextValue {
  const ctx = useRequiredBigScreenPrefs();
  const activate = useContext(BigScreenPrefsActivationContext);
  useEffect(() => {
    activate?.();
  }, [activate]);
  return ctx;
}

/** Resolved preset traits for the active layout. */
export function useActivePreset() {
  const { prefs } = useBigScreenPrefs();
  return getPreset(prefs.preset);
}
