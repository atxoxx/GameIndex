import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { useLanguage } from "../../context/LanguageContext";
import { useRunningIds } from "../../context/GameContext";
import {
  getNotificationsSnapshot,
  pruneNotifications,
  useNotifications,
  useUnreadNotificationCount,
  type AppNotification,
} from "../../state/notificationStore";
import {
  getNotificationPreferences,
  normalizeNotificationArea,
  notificationAreaLabelKey,
  setRuntimeNotificationState,
  useNotificationPreferences,
  type NotificationArea,
} from "../../state/notificationPreferences";
import { notify, shouldShowDesktop } from "../../state/notify";
import { afterShellRevealed } from "../../utils/reveal";

const DIGEST_STORAGE_KEY = "gamelib.notifications.digest.v1";
const MAX_DESKTOP_PER_BATCH = 4;

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function isSafeAppRoute(route: unknown): route is string {
  if (
    typeof route !== "string" ||
    route.length === 0 ||
    route.length > 512 ||
    !route.startsWith("/") ||
    route.startsWith("//")
  ) {
    return false;
  }
  for (let index = 0; index < route.length; index += 1) {
    if (route.charCodeAt(index) < 0x20) return false;
  }
  return !/[\s#\\]/.test(route);
}

/**
 * Desktop notifications already fire from the legacy Downloads preference
 * (`gamelib-download-notify-os`); skip the duplicate native alert for completed
 * downloads while that toggle is on.
 */
function legacyDownloadOsNotifyEnabled(): boolean {
  try {
    return localStorage.getItem("gamelib-download-notify-os") === "true";
  } catch {
    return false;
  }
}

function maybeShowDailyDigest(
  t: (key: string, vars?: Record<string, unknown>) => string,
): number | null {
  const prefs = getNotificationPreferences();
  if (!prefs.dailyDigest) return null;
  const today = localDayKey(new Date());
  let state: { day?: unknown; since?: unknown } = {};
  try {
    const raw = localStorage.getItem(DIGEST_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        state = parsed as { day?: unknown; since?: unknown };
      }
    }
  } catch {
    state = {};
  }
  if (state.day === today) return null;

  const storeState = () => {
    try {
      localStorage.setItem(
        DIGEST_STORAGE_KEY,
        JSON.stringify({ day: today, since: Date.now() }),
      );
    } catch {
      /* best-effort */
    }
  };

  const since =
    typeof state.since === "number" && Number.isFinite(state.since) && state.since > 0
      ? state.since
      : null;
  // First run: seed the watermark instead of replaying the existing log.
  if (since === null) {
    storeState();
    return null;
  }

  const items = getNotificationsSnapshot().filter((item) => item.at > since);
  let pushedId: number | null = null;
  if (items.length > 0) {
    const attention = items.filter(
      (item) => item.tone === "error" || item.tone === "warning",
    ).length;
    const pushed = notify(
      {
        message: t("notifications.producer.digest", { count: items.length }),
        tone: attention > 0 ? "warning" : "info",
        area: "general",
        detail:
          attention > 0
            ? t("notifications.producer.digestDetail", { count: attention })
            : undefined,
      },
      { sound: false },
    );
    if (pushed) {
      pushedId = getNotificationsSnapshot()[0]?.id ?? null;
    }
  }
  storeState();
  return pushedId;
}

function desktopTitleFor(
  item: AppNotification,
  area: NotificationArea,
  t: (key: string, vars?: Record<string, unknown>) => string,
): string {
  const areaLabel = t(notificationAreaLabelKey(area));
  if (item.tone === "warning" || item.tone === "error") {
    return `${areaLabel} · ${t(`entryDetail.tone.${item.tone}`)}`;
  }
  return areaLabel;
}

/**
 * Mounted once inside the provider tree (Router + Game + Language).
 *
 * - Reflects unread notifications into the OS badge / tray tooltip.
 * - Mirrors *new* bell entries to native desktop notifications according to
 *   the user's area + master + quiet-hours/game/fullscreen preferences.
 * - Applies the notification retention window and the once-a-day digest.
 * - Routes native notification clicks from the main process.
 */
export default function NotificationBridge() {
  const navigate = useNavigate();
  const { t } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;

  const notifications = useNotifications();
  const unreadCount = useUnreadNotificationCount();
  const prefs = useNotificationPreferences();
  const runningIds = useRunningIds();
  const running = runningIds.length > 0;

  // Keep the synchronous preference helpers (notify / shouldShowDesktop) in
  // sync with the running-game flag.
  useEffect(() => {
    setRuntimeNotificationState({ gameRunning: running });
  }, [running]);

  // Track the main window's fullscreen state on resize / focus instead of
  // polling, so suppression kicks in without an interval.
  useEffect(() => {
    let disposed = false;
    const sync = () => {
      if (disposed) return;
      const apply = (fullscreen: boolean) => {
        if (!disposed) {
          setRuntimeNotificationState({
            fullscreen: fullscreen || Boolean(document.fullscreenElement),
          });
        }
      };
      try {
        void getCurrentWindow()
          .isFullscreen()
          .then(apply)
          .catch(() => apply(Boolean(document.fullscreenElement)));
      } catch {
        apply(Boolean(document.fullscreenElement));
      }
    };
    sync();

    let unlistenResize: (() => void) | null = null;
    let disposedListener = false;
    try {
      void getCurrentWindow()
        .onResized(sync)
        .then((un) => {
          if (disposedListener) un();
          else unlistenResize = un;
        })
        .catch(() => {});
    } catch {
      /* window bridge unavailable outside Electron */
    }
    document.addEventListener("fullscreenchange", sync);
    window.addEventListener("focus", sync);
    return () => {
      disposed = true;
      disposedListener = true;
      unlistenResize?.();
      document.removeEventListener("fullscreenchange", sync);
      window.removeEventListener("focus", sync);
    };
  }, []);

  // Unread badge: OS badge + Windows overlay + tray tooltip suffix.
  const badgeCount = prefs.unreadBadge ? unreadCount : 0;
  useEffect(() => {
    invoke("set_notification_badge", { count: badgeCount }).catch(() => {
      /* native badge unavailable outside Electron */
    });
  }, [badgeCount]);

  // Native desktop notifications for entries added after mount. Entries that
  // were already in the persisted log at mount are history, not new events.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const maxSeenIdRef = useRef<number | null>(null);
  const skipDesktopIdsRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    let maxId = 0;
    for (const item of notifications) {
      if (item.id > maxId) maxId = item.id;
    }
    if (maxSeenIdRef.current === null) {
      maxSeenIdRef.current = maxId;
      return;
    }
    const threshold = maxSeenIdRef.current;
    if (maxId <= threshold) return;
    maxSeenIdRef.current = maxId;
    const fresh = notifications
      .filter((item) => item.id > threshold)
      .sort((a, b) => a.id - b.id)
      .slice(-MAX_DESKTOP_PER_BATCH);
    if (fresh.length === 0) return;

    const skipDesktopIds = skipDesktopIdsRef.current;
    const showBatch = async () => {
      let fullscreen = Boolean(document.fullscreenElement);
      try {
        fullscreen = (await getCurrentWindow().isFullscreen()) || fullscreen;
      } catch {
        /* keep document fullscreen state */
      }
      if (!mountedRef.current) return;
      setRuntimeNotificationState({ fullscreen });

      try {
        for (const item of fresh) {
          if (!mountedRef.current) break;
          if (skipDesktopIds.has(item.id)) continue;
          const area = normalizeNotificationArea(item.area);
          if (!shouldShowDesktop(area)) continue;
          if (
            area === "downloads" &&
            item.tone === "success" &&
            legacyDownloadOsNotifyEnabled()
          ) {
            continue;
          }
          try {
            await invoke("show_desktop_notification", {
              title: desktopTitleFor(item, area, tRef.current),
              body: item.message,
              silent: true,
              route: item.link?.to,
            });
          } catch {
            /* desktop notifications unavailable */
          }
        }
      } finally {
        // `maxSeenIdRef` has advanced past every fresh entry, so their ids
        // can never be revisited — drop the skip markers to bound the set.
        for (const id of skipDesktopIds) {
          if (id <= maxId) skipDesktopIds.delete(id);
        }
      }
    };
    void showBatch();
  }, [notifications]);

  // Native notification click → in-app route. `notification:navigate` is sent
  // by the main process only on an explicit click; also accept the optional
  // window event for renderer-side dispatch.
  useEffect(() => {
    let disposed = false;
    const navigateSafe = (raw: unknown) => {
      const route =
        typeof raw === "string"
          ? raw
          : raw && typeof raw === "object" && typeof (raw as { route?: unknown }).route === "string"
            ? (raw as { route: string }).route
            : "";
      if (isSafeAppRoute(route)) navigate(route);
    };
    const subscription = listen<string | { route?: string }>(
      "notification:navigate",
      (event) => {
        if (!disposed) navigateSafe(event.payload);
      },
    );
    void subscription.catch(() => null);

    const onWindowEvent = (event: Event) => {
      navigateSafe((event as CustomEvent<unknown>).detail);
    };
    window.addEventListener("gameindex:notification-navigate", onWindowEvent);

    return () => {
      disposed = true;
      window.removeEventListener("gameindex:notification-navigate", onWindowEvent);
      void subscription
        .then((unlisten) => {
          try {
            unlisten?.();
          } catch {
            /* already unlistened */
          }
        })
        .catch(() => {});
    };
  }, [navigate]);

  // Daily digest + retention run lazily once the shell is visible, both at
  // startup and whenever the retention window changes.
  useEffect(() => {
    const cancel = afterShellRevealed(() => {
      const digestId = maybeShowDailyDigest(tRef.current);
      if (digestId !== null) skipDesktopIdsRef.current.add(digestId);
      try {
        pruneNotifications(prefs.retentionDays > 0 ? prefs.retentionDays : null);
      } catch {
        /* retention is best-effort */
      }
    });
    return cancel;
  }, [prefs.retentionDays]);

  return null;
}
