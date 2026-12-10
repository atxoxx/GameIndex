import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAchievements } from "../../context/AchievementContext";
import { useDownloads } from "../../context/DownloadContext";
import type { AchievementUnlockRecord } from "../../types/game";
import type { TorrentDownload } from "../../types/download";
import { useOptionalGames } from "../../context/GameContext";

/** A notification-worthy event surfaced from an existing store. */
export interface OverlayNotification {
  id: string;
  kind: "achievement" | "download";
  name: string;
  /** Game the item belongs to, when resolvable. */
  gameName?: string;
  gameId?: string;
  /** Unix milliseconds; 0 when the source has no usable timestamp. */
  timestamp: number;
}

/** The last moment the user looked at the notification feed. */
const STORAGE_KEY = "gamelib.overlay.notifications.lastSeen.v1";
const READ_IDS_KEY = "gamelib.overlay.notifications.readIds.v1";
const DISMISSED_IDS_KEY = "gamelib.overlay.notifications.dismissedIds.v1";
const MAX_ITEMS = 12;

function readStoredIds(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

function writeStoredIds(key: string, ids: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids].slice(-200)));
  } catch {
    /* ignore */
  }
}

const readIds = readStoredIds(READ_IDS_KEY);
const dismissedIds = readStoredIds(DISMISSED_IDS_KEY);

function notifyNotificationListeners(): void {
  for (const listener of listeners) listener();
}

/** Mark a single notification read (item click). */
export function markNotificationSeen(id: string): void {
  if (!id || readIds.has(id)) return;
  readIds.add(id);
  writeStoredIds(READ_IDS_KEY, readIds);
  notifyNotificationListeners();
}

/** Dismiss one notification permanently (per-item ×). */
export function dismissNotification(id: string): void {
  if (!id || dismissedIds.has(id)) return;
  dismissedIds.add(id);
  writeStoredIds(DISMISSED_IDS_KEY, dismissedIds);
  notifyNotificationListeners();
}

export function isNotificationDismissed(id: string): boolean {
  return dismissedIds.has(id);
}

function readLastSeen(): number {
  const now = Date.now();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const stored = raw ? Number(raw) : Number.NaN;
    if (Number.isFinite(stored) && stored > 0) return stored;
    // First run: remember "now" so a library full of old unlocks does not
    // open the HUD with a permanent badge. New events after this count.
    localStorage.setItem(STORAGE_KEY, String(now));
  } catch {
    /* private mode / no storage */
  }
  return now;
}

let lastSeen = readLastSeen();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return `${lastSeen}:${readIds.size}:${dismissedIds.size}`;
}

/** Advance the read marker. Never moves backwards. */
export function markNotificationsSeen(at: number = Date.now()) {
  if (!Number.isFinite(at) || at <= lastSeen) return;
  lastSeen = at;
  try {
    localStorage.setItem(STORAGE_KEY, String(at));
  } catch {
    /* ignore */
  }
  for (const listener of listeners) listener();
}

/** Test hook: forget the persisted marker. */
export function resetNotificationsSeenForTest() {
  lastSeen = 0;
  readIds.clear();
  dismissedIds.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(READ_IDS_KEY);
    localStorage.removeItem(DISMISSED_IDS_KEY);
  } catch {
    /* ignore */
  }
  for (const listener of listeners) listener();
}

/** Build the bounded, newest-first feed from the two live stores. */
export function buildOverlayNotifications(
  recentUnlocks: AchievementUnlockRecord[],
  completedDownloads: TorrentDownload[],
  gameNameById?: Readonly<Record<string, string>>,
): OverlayNotification[] {
  const items: OverlayNotification[] = [];

  for (const record of recentUnlocks) {
    const seconds = record.achievement.unlockTime;
    items.push({
      id: `achievement:${record.gameId}:${record.achievement.apiName}`,
      kind: "achievement",
      name: record.achievement.displayName,
      gameId: record.gameId,
      gameName: gameNameById?.[record.gameId] ?? gameNameById?.[String(record.gameId)],
      timestamp: seconds > 0 ? seconds * 1000 : 0,
    });
  }

  for (const download of completedDownloads) {
    const seconds = download.completedAt ?? download.addedAt ?? 0;
    const gid = download.gameId ?? undefined;
    items.push({
      id: `download:${download.id}`,
      kind: "download",
      name: download.name,
      gameId: gid ?? undefined,
      gameName: gid ? gameNameById?.[gid] ?? gameNameById?.[String(gid)] : undefined,
      timestamp: seconds > 0 ? seconds * 1000 : 0,
    });
  }

  return items
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_ITEMS);
}

/** Feed entries newer than the read marker and not individually read. */
export function unreadOverlayNotifications(
  items: OverlayNotification[],
  readAt: number,
  individuallyReadIds?: ReadonlySet<string>,
): OverlayNotification[] {
  return items.filter(
    (item) =>
      item.timestamp > 0 &&
      item.timestamp > readAt &&
      !(individuallyReadIds?.has(item.id) ?? false),
  );
}

/**
 * Live notification feed shared by the ticker badge, the rail badge and the
 * Notifications widget. The read marker lives in localStorage so opening the
 * feed in one overlay session clears the badge for the next one too.
 */
export function useOverlayNotifications() {
  const { recentUnlocks } = useAchievements();
  const { completedDownloads } = useDownloads();
  const gamesCtx = useOptionalGames();
  // Snapshot string is only the re-render trigger; the sets themselves are
  // module state read below.
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const readAt = lastSeen;

  const items = useMemo(() => {
    const byId: Record<string, string> = {};
    for (const game of gamesCtx?.games ?? []) {
      byId[game.id] = game.name;
      byId[String(game.id)] = game.name;
    }
    return buildOverlayNotifications(recentUnlocks, completedDownloads, byId).filter(
      (item) => !dismissedIds.has(item.id),
    );
  }, [recentUnlocks, completedDownloads, gamesCtx?.games]);
  const unread = useMemo(
    () => unreadOverlayNotifications(items, readAt, readIds),
    // readIds/dismissedIds mutate module-side; the snapshot subscription above
    // re-renders, and items identity changes when dismissed filtering changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, readAt, dismissedIds.size, readIds.size],
  );

  const markSeen = useCallback((id: string) => markNotificationSeen(id), []);
  const dismiss = useCallback((id: string) => dismissNotification(id), []);

  const markAllSeen = useCallback(() => {
    const newest = items.reduce(
      (latest, item) => Math.max(latest, item.timestamp),
      0,
    );
    // Advance the read marker without ever moving it backwards, so a stale
    // closure or a future-dated item can never leave the badge stuck on a
    // non-zero count (and we never re-count items that were already read).
    const at = Math.max(Date.now(), newest);
    const next = Number.isFinite(at) && at > 0 ? Math.max(lastSeen, at) : Math.max(lastSeen, Date.now());
    lastSeen = next;
    try {
      localStorage.setItem(STORAGE_KEY, String(lastSeen));
    } catch {
      /* ignore */
    }
    for (const listener of listeners) listener();
  }, [items]);

  return { items, unread, unreadCount: unread.length, markAllSeen, markSeen, dismissNotification: dismiss };
}
