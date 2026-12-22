import { useSyncExternalStore } from "react";

/**
 * Notification preferences (Settings → Notifications).
 *
 * Persisted in localStorage with a versioned, sanitising reader so a corrupt
 * or hand-edited payload can never leave the UI without a working default.
 * Shared through `useSyncExternalStore` — no Provider required — so both the
 * settings UI and the background notification bridges read the same snapshot.
 */

export type NotificationArea =
  | "general"
  | "store-sync"
  | "friends"
  | "downloads"
  | "imports"
  | "metadata"
  | "backup"
  | "updates"
  | "watchdog"
  | "plugins"
  | "emulators"
  | "capture"
  | "activity";

export type NotificationChannel = "bell" | "desktop" | "sound";

export interface NotificationChannelPrefs {
  /** Keep an entry in the in-app notification log (the bell). */
  bell: boolean;
  /** Send a native desktop notification while the app is in the background. */
  desktop: boolean;
  /** Play the notification chime. */
  sound: boolean;
}

export type RetentionDays = 7 | 30 | 90 | 0;

export interface QuietHoursPrefs {
  enabled: boolean;
  /** Local time `HH:MM` (24-hour). */
  start: string;
  /** Local time `HH:MM` (24-hour). May be earlier than `start` to cross midnight. */
  end: string;
}

export interface NotificationPreferences {
  /** Master desktop-notification switch (per-area desktop toggles still apply). */
  desktopEnabled: boolean;
  /** Reflect unread notifications in the OS badge / taskbar overlay / tray tooltip. */
  unreadBadge: boolean;
  /** Drop unpinned notification log entries older than this (0 = keep forever). */
  retentionDays: RetentionDays;
  /** One "While you were away" summary at startup when there is news. */
  dailyDigest: boolean;
  quietHours: QuietHoursPrefs;
  suppressWhileGameRunning: boolean;
  suppressWhileFullscreen: boolean;
  areas: Record<NotificationArea, NotificationChannelPrefs>;
}

export const NOTIFICATION_PREFERENCES_STORAGE_KEY = "gamelib.notificationPreferences.v1";
const STORAGE_VERSION = 1;

export const NOTIFICATION_AREAS: readonly NotificationArea[] = [
  "general",
  "store-sync",
  "friends",
  "downloads",
  "imports",
  "metadata",
  "backup",
  "updates",
  "watchdog",
  "plugins",
  "emulators",
  "capture",
  "activity",
];

export const RETENTION_DAY_OPTIONS: readonly RetentionDays[] = [7, 30, 90, 0];

/** Sensible defaults: everything chimes + logs; background/insight areas are quieter. */
const DEFAULT_AREA_CHANNELS: Record<NotificationArea, NotificationChannelPrefs> = {
  general: { bell: true, desktop: true, sound: true },
  "store-sync": { bell: true, desktop: true, sound: true },
  friends: { bell: true, desktop: true, sound: true },
  downloads: { bell: true, desktop: true, sound: true },
  imports: { bell: true, desktop: true, sound: true },
  metadata: { bell: true, desktop: true, sound: false },
  backup: { bell: true, desktop: true, sound: true },
  updates: { bell: true, desktop: true, sound: true },
  watchdog: { bell: true, desktop: true, sound: true },
  plugins: { bell: true, desktop: true, sound: false },
  emulators: { bell: true, desktop: true, sound: false },
  // Capture already confirms in the HUD; Activity insights stay in-app by default.
  capture: { bell: true, desktop: false, sound: false },
  activity: { bell: true, desktop: false, sound: false },
};

function createDefaultPreferences(): NotificationPreferences {
  const areas = {} as Record<NotificationArea, NotificationChannelPrefs>;
  for (const area of NOTIFICATION_AREAS) {
    areas[area] = { ...DEFAULT_AREA_CHANNELS[area] };
  }
  return {
    desktopEnabled: true,
    unreadBadge: true,
    retentionDays: 30,
    dailyDigest: true,
    quietHours: { enabled: false, start: "22:00", end: "07:00" },
    suppressWhileGameRunning: true,
    suppressWhileFullscreen: true,
    areas,
  };
}

const AREA_SET = new Set<string>(NOTIFICATION_AREAS);
const RETENTION_SET = new Set<number>(RETENTION_DAY_OPTIONS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Accept only real local `HH:MM` times; keep the default otherwise. */
function sanitizeTime(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(trimmed)) return fallback;
  return trimmed;
}

function sanitizeChannels(
  value: unknown,
  fallback: NotificationChannelPrefs,
): NotificationChannelPrefs {
  if (!isRecord(value)) return { ...fallback };
  return {
    bell: boolOr(value.bell, fallback.bell),
    desktop: boolOr(value.desktop, fallback.desktop),
    sound: boolOr(value.sound, fallback.sound),
  };
}

/** Coerce any stored/unknown payload into a complete, valid preferences object. */
export function sanitizeNotificationPreferences(value: unknown): NotificationPreferences {
  const defaults = createDefaultPreferences();
  if (!isRecord(value) || value.version !== STORAGE_VERSION) return defaults;

  const retention =
    typeof value.retentionDays === "number" &&
    RETENTION_SET.has(Math.floor(value.retentionDays))
      ? (Math.floor(value.retentionDays) as RetentionDays)
      : defaults.retentionDays;

  const rawQuiet = isRecord(value.quietHours) ? value.quietHours : {};
  const quietHours: QuietHoursPrefs = {
    enabled: boolOr(rawQuiet.enabled, defaults.quietHours.enabled),
    start: sanitizeTime(rawQuiet.start, defaults.quietHours.start),
    end: sanitizeTime(rawQuiet.end, defaults.quietHours.end),
  };

  const rawAreas = isRecord(value.areas) ? value.areas : {};
  const areas = {} as Record<NotificationArea, NotificationChannelPrefs>;
  for (const area of NOTIFICATION_AREAS) {
    areas[area] = sanitizeChannels(rawAreas[area], defaults.areas[area]);
  }

  return {
    desktopEnabled: boolOr(value.desktopEnabled, defaults.desktopEnabled),
    unreadBadge: boolOr(value.unreadBadge, defaults.unreadBadge),
    retentionDays: retention,
    dailyDigest: boolOr(value.dailyDigest, defaults.dailyDigest),
    quietHours,
    suppressWhileGameRunning: boolOr(
      value.suppressWhileGameRunning,
      defaults.suppressWhileGameRunning,
    ),
    suppressWhileFullscreen: boolOr(
      value.suppressWhileFullscreen,
      defaults.suppressWhileFullscreen,
    ),
    areas,
  };
}

/** Map any string tag (including legacy/unknown ones) to a known area. */
export function normalizeNotificationArea(value: unknown): NotificationArea {
  if (typeof value === "string" && AREA_SET.has(value)) {
    return value as NotificationArea;
  }
  return "general";
}

function hydrate(): NotificationPreferences {
  try {
    if (typeof localStorage === "undefined") return createDefaultPreferences();
    const raw = localStorage.getItem(NOTIFICATION_PREFERENCES_STORAGE_KEY);
    if (!raw) return createDefaultPreferences();
    return sanitizeNotificationPreferences(JSON.parse(raw) as unknown);
  } catch {
    return createDefaultPreferences();
  }
}

function serializePreferences(value: NotificationPreferences): string {
  return JSON.stringify({ version: STORAGE_VERSION, ...value });
}

let preferences: NotificationPreferences = hydrate();
/** Canonical payload of `preferences`, reused to detect no-op commits. */
let serializedPreferences = serializePreferences(preferences);
const listeners = new Set<() => void>();

function persist(serialized: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(NOTIFICATION_PREFERENCES_STORAGE_KEY, serialized);
  } catch {
    /* storage unavailable — in-memory preferences still apply this session */
  }
}

function emitChange(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): NotificationPreferences {
  return preferences;
}

/** Current preferences (non-hook callers / bridges). */
export function getNotificationPreferences(): NotificationPreferences {
  return preferences;
}

/** Reactive preferences; re-renders only when something actually changed. */
export function useNotificationPreferences(): NotificationPreferences {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function commit(next: NotificationPreferences): void {
  const serialized = serializePreferences(next);
  if (serialized === serializedPreferences) return;
  preferences = next;
  serializedPreferences = serialized;
  persist(serialized);
  emitChange();
}

/** Apply a partial patch (quietHours merges its own fields). */
export function setNotificationPreferences(
  patch: Partial<Omit<NotificationPreferences, "areas" | "quietHours">> & {
    quietHours?: Partial<QuietHoursPrefs>;
  },
): void {
  const next = sanitizeNotificationPreferences({
    version: STORAGE_VERSION,
    ...preferences,
    ...patch,
    quietHours: { ...preferences.quietHours, ...(patch.quietHours ?? {}) },
  });
  commit(next);
}

export function setAreaNotificationChannel(
  area: NotificationArea,
  channel: NotificationChannel,
  enabled: boolean,
): void {
  const current = preferences.areas[area];
  if (!current || current[channel] === enabled) return;
  const next: NotificationPreferences = {
    ...preferences,
    areas: {
      ...preferences.areas,
      [area]: { ...current, [channel]: enabled },
    },
  };
  commit(next);
}

export function resetNotificationPreferences(): void {
  commit(createDefaultPreferences());
}

/* ---- Runtime state (not persisted) ---- */

interface RuntimeNotificationState {
  /** True while at least one game session is running in GameIndex. */
  gameRunning: boolean;
  /** True while the app window (or a web view) is fullscreen. */
  fullscreen: boolean;
}

let runtimeState: RuntimeNotificationState = {
  gameRunning: false,
  fullscreen: false,
};

/** Bridges update this from `useRunningIds` / the window fullscreen state. */
export function setRuntimeNotificationState(
  patch: Partial<RuntimeNotificationState>,
): void {
  const next = { ...runtimeState, ...patch };
  if (
    next.gameRunning === runtimeState.gameRunning &&
    next.fullscreen === runtimeState.fullscreen
  ) {
    return;
  }
  runtimeState = next;
}

export function getRuntimeNotificationState(): RuntimeNotificationState {
  return runtimeState;
}

/** Human-readable area label fallback (UI translates via `settings.notifications.area.*`). */
export function notificationAreaLabelKey(area: NotificationArea): string {
  return `settings.notifications.area.${area}`;
}
