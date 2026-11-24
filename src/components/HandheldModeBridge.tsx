// Handheld mode bridge — applies the handheld shell to the document, asks the
// main process what hardware this is, and keeps the Big Screen layout in sync.
//
// Rendered once in the app shell, above the route tree. The layout attribute
// drives the compact handheld CSS in `index.css`; the shell switch is guarded
// by sessionStorage so exiting Big Screen on a Deck (to reach the desktop UI)
// isn't undone by the next render.
//
// Preset switching is a remember-and-restore pair: turning handheld mode on
// saves the active layout in `gamelib.handheld.prevPreset` and selects the
// `handheld` layout; turning it off restores that layout only when the user
// has not chosen a different one in the meantime. The bridge wraps
// `BigScreenPrefsProvider` in `App.tsx`, so writes go through the provider's
// persist + cross-window path instead of touching SQLite directly.

import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useBigScreen } from "../context/BigScreenContext";
import { useBigScreenPrefsSnapshot } from "../context/BigScreenPrefsContext";
import { setHandheldDetected, useHandheldMode } from "../hooks/useHandheldMode";
import { isPresetId, type BigScreenPresetId } from "../bigscreen/presets";

const AUTO_ENTERED_KEY = "gamelib.handheld.autoEntered";

/** Last layout that was active before handheld mode took over. */
export const PREV_PRESET_KEY = "gamelib.handheld.prevPreset";

/**
 * One-time flag: a fresh install on a handheld must adopt the Handheld
 * layout without a mode transition, while later boots must never rewrite
 * a layout the user chose.
 */
export const INITIALISED_KEY = "gamelib.handheld.initialised";

function readInitialised(): boolean {
  try {
    return localStorage.getItem(INITIALISED_KEY) === "1";
  } catch {
    return false;
  }
}

function markInitialised(): void {
  try {
    localStorage.setItem(INITIALISED_KEY, "1");
  } catch {
    // Storage blocked: adoption still happens this run; the flag is
    // best-effort and only prevents re-adoption on later boots.
  }
}

interface HandheldHostInfo {
  isHandheld?: boolean;
}

function readPrevPreset(): BigScreenPresetId | null {
  try {
    const raw = localStorage.getItem(PREV_PRESET_KEY);
    return isPresetId(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writePrevPreset(preset: BigScreenPresetId): void {
  try {
    localStorage.setItem(PREV_PRESET_KEY, preset);
  } catch {
    // Storage blocked: the layout switch still works for this session.
  }
}

function clearPrevPreset(): void {
  try {
    localStorage.removeItem(PREV_PRESET_KEY);
  } catch {
    // Ignore: a stale key is ignored on the next restore anyway.
  }
}

export default function HandheldModeBridge() {
  const { enabled, detected } = useHandheldMode();
  const { isBigScreen, setBigScreen } = useBigScreen();
  const { prefs, ready, setPreset } = useBigScreenPrefsSnapshot();

  // Ask the main process once. On SteamOS and known Windows handhelds this
  // replaces the (often generic) Chromium user agent with the DMI/model
  // answer. Failures are routine in browser dev and in tests without a
  // bridge, so they simply keep the user-agent fallback.
  useEffect(() => {
    let cancelled = false;
    invoke<HandheldHostInfo | null>("get_handheld_info")
      .then((info) => {
        if (cancelled) return;
        if (info && typeof info.isHandheld === "boolean") {
          setHandheldDetected(info.isHandheld);
        }
      })
      .catch(() => {
        /* No bridge (browser dev) — the UA remains the only signal. */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-handheld", enabled);
    document.documentElement.setAttribute(
      "data-handheld-mode",
      enabled ? "on" : "off",
    );
  }, [enabled]);

  // Wait for the durable preset before deciding what "previous" means: the
  // provider paints the synchronous mirror first and replaces it after the
  // deferred durable read, so switching early could save the wrong layout.
  const previousEnabled = useRef<boolean | null>(null);
  useEffect(() => {
    if (!ready) return;

    // Fresh install on a handheld: adopt the Handheld layout once, even
    // though there was no off -> on transition this run. `initialised`
    // makes sure a later boot never rewrites the user's layout.
    if (!readInitialised()) {
      markInitialised();
      previousEnabled.current = enabled;
      if (enabled && prefs.preset !== "handheld") {
        writePrevPreset(prefs.preset);
        setPreset("handheld");
      }
      return;
    }

    const was = previousEnabled.current;
    previousEnabled.current = enabled;

    // First observation adopts the current state; booting with handheld mode
    // already on must not rewrite a layout the user already had.
    if (was === null || was === enabled) return;

    if (!was && enabled) {
      if (prefs.preset !== "handheld") {
        writePrevPreset(prefs.preset);
        setPreset("handheld");
      }
      return;
    }

    // enabled -> disabled. Restore only if the active layout is still the one
    // we selected; a manual pick made while handheld was on wins.
    const saved = readPrevPreset();
    clearPrevPreset();
    if (saved && prefs.preset === "handheld") setPreset(saved);
  }, [enabled, ready, prefs.preset, setPreset]);

  useEffect(() => {
    if (!enabled || isBigScreen) return;
    let alreadyEntered = false;
    try {
      alreadyEntered = sessionStorage.getItem(AUTO_ENTERED_KEY) === "1";
    } catch {
      // Storage blocked — fall through and enter once per render session.
    }
    if (alreadyEntered) return;
    try {
      sessionStorage.setItem(AUTO_ENTERED_KEY, "1");
    } catch {
      // Ignore: entering the shell is more important than the guard.
    }
    setBigScreen(true);
    // Detection is stable for the process lifetime; only a mode flip
    // needs to re-evaluate. `detected` is listed to satisfy exhaustive deps.
  }, [enabled, detected, isBigScreen, setBigScreen]);

  return null;
}
