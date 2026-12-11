import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * App-wide speedrun.com username.
 *
 * The value is a single localStorage key shared by the Speedrun card and its
 * details modal, so setting it in one surface updates every mounted surface in
 * the same window and in any other app window (via the `storage` event).
 * A module-level subscriber set keeps `useSyncExternalStore` cheap: the card
 * and the modal read the same snapshot and re-render only when it changes.
 */
export const SPEEDRUN_USERNAME_KEY = "gamelib.speedrun.username";

const listeners = new Set<() => void>();

function readStoredUsername(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(SPEEDRUN_USERNAME_KEY)?.trim() ?? "";
  } catch {
    // Private mode / blocked storage: the in-memory snapshot still works.
    return memoryUsername;
  }
}

let memoryUsername = "";

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): string {
  return readStoredUsername();
}

/** Persist a username app-wide. An empty value clears the stored name. */
export function setSpeedrunUsername(value: string): void {
  const next = value.trim();
  memoryUsername = next;
  if (typeof window !== "undefined") {
    try {
      if (next) window.localStorage.setItem(SPEEDRUN_USERNAME_KEY, next);
      else window.localStorage.removeItem(SPEEDRUN_USERNAME_KEY);
    } catch {
      // Keep the in-memory value when storage is unavailable.
    }
  }
  emit();
}

// Another window writing the same key must reach this window's subscribers.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== SPEEDRUN_USERNAME_KEY) return;
    memoryUsername = event.newValue?.trim() ?? "";
    emit();
  });
}

interface SpeedrunUsernameState {
  username: string;
  setUsername: (value: string) => void;
  clearUsername: () => void;
}

export function useSpeedrunUsername(): SpeedrunUsernameState {
  const username = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setUsername = useCallback((value: string) => {
    setSpeedrunUsername(value);
  }, []);
  const clearUsername = useCallback(() => {
    setSpeedrunUsername("");
  }, []);
  return useMemo(
    () => ({ username, setUsername, clearUsername }),
    [username, setUsername, clearUsername]
  );
}
