import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

import { DEFAULT_SETTINGS, type CompatibilitySettings } from "./types";

/**
 * A single in-memory store for the global compatibility settings.
 *
 * Both the Compatibility tab and the Hardware tab edit this object. Keeping it
 * here (instead of each component holding its own `useState` copy) means a
 * change made in one tab is immediately visible in the other, and no component
 * has to rewrite the whole settings object just to flip one boolean.
 */
let currentSettings: CompatibilitySettings = DEFAULT_SETTINGS;
const listeners = new Set<() => void>();
let loadPromise: Promise<void> | null = null;

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): CompatibilitySettings {
  return currentSettings;
}

function ensureLoaded(): Promise<void> {
  if (loadPromise) return loadPromise;
  loadPromise = invoke<CompatibilitySettings>("get_compatibility_settings")
    .then((stored) => {
      currentSettings = { ...DEFAULT_SETTINGS, ...stored };
      emit();
    })
    .catch((e) => {
      console.error("Failed to fetch compatibility settings", e);
    });
  return loadPromise;
}

export type CompatibilitySettingsUpdater = (
  prev: CompatibilitySettings,
) => CompatibilitySettings;

export interface UseCompatibilitySettingsResult {
  settings: CompatibilitySettings;
  updateSettings: (updater: CompatibilitySettingsUpdater) => void;
  /** Replace the whole settings object (used after a settings file import). */
  replaceSettings: (next: CompatibilitySettings) => void;
}

/**
 * Subscribe to the global compatibility settings and get a stable updater.
 *
 * `onSaveError` is optional and is invoked when persisting a change fails; it
 * is read from a ref so callers may pass an inline translation-aware callback
 * without changing the identity of `updateSettings`.
 */
export function useCompatibilitySettings(
  onSaveError?: (error: unknown) => void,
): UseCompatibilitySettingsResult {
  const onSaveErrorRef = useRef(onSaveError);
  onSaveErrorRef.current = onSaveError;

  const settings = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    void ensureLoaded();
  }, []);

  const updateSettings = useCallback((updater: CompatibilitySettingsUpdater) => {
    const next = updater(currentSettings);
    currentSettings = next;
    emit();
    queueMicrotask(() => {
      invoke("set_compatibility_settings", { settings: next }).catch((err) => {
        if (onSaveErrorRef.current) onSaveErrorRef.current(err);
        else console.error("Failed to save compatibility settings", err);
      });
    });
  }, []);

  const replaceSettings = useCallback((next: CompatibilitySettings) => {
    currentSettings = next;
    emit();
  }, []);

  return { settings, updateSettings, replaceSettings };
}
