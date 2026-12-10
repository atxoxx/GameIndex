import { useMemo } from "react";
import { Bell, Download, Trophy, X } from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import { Badge, Card } from "../../ui";
import { useOverlayNotifications } from "../overlayNotifications";
import type { OverlayWidgetProps } from "./types";

function formatTimestamp(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp) || timestamp <= 0) return "";
  try {
    return new Date(timestamp).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

/** Notification feed for the expanded overlay panel. Items are marked read only on click (or via Mark all read); each row can be dismissed individually. */
export default function NotificationsWidget({ bare = false }: OverlayWidgetProps) {
  const hook = useOverlayNotifications() as ReturnType<typeof useOverlayNotifications> & {
    markSeen?: (id: string) => void;
    dismissNotification?: (id: string) => void;
  };
  const { items, unread, markAllSeen, markSeen, dismissNotification } = hook;
  const { t } = useLanguage();

  const unreadIds = useMemo(
    () => new Set((unread ?? []).map((item) => item.id)),
    [unread],
  );

  const markAllButton = unread.length > 0 ? (
    <button
      type="button"
      className="overlay-notifications__mark"
      onClick={markAllSeen}
    >
      {t("overlay.notifications.markAllRead")}
    </button>
  ) : null;

  return (
    <Card variant="glass" className="overlay-widget">
      {!bare ? (
        <div className="overlay-widget__head">
          <span className="overlay-widget__icon" aria-hidden>
            <Bell />
          </span>
          <h3 className="overlay-widget__title">
            {t("overlay.widget.notifications")}
          </h3>
          {unread.length > 0 && (
            <Badge variant="warning">{unread.length}</Badge>
          )}
          {markAllButton}
        </div>
      ) : (
        unread.length > 0 && (
          <div className="overlay-notifications__toolbar">
            <span className="overlay-notifications__count">
              {t("overlay.notifications.unread", { count: unread.length })}
            </span>
            {markAllButton}
          </div>
        )
      )}

      {items.length === 0 ? (
        <p className="overlay-widget__empty">{t("overlay.notifications.empty")}</p>
      ) : (
        <ul className="overlay-list">
          {items.map((item) => {
            const isUnread = unreadIds.has(item.id);
            const stamp = formatTimestamp(item.timestamp);
            const metaParts = [item.gameName, stamp].filter(Boolean);
            return (
              <li
                key={item.id}
                className={`overlay-list__row overlay-notifications__row${
                  isUnread ? " overlay-list__row--unread" : ""
                }`}
              >
                <span className="overlay-list__icon" aria-hidden>
                  {item.kind === "achievement" ? <Trophy /> : <Download />}
                </span>
                <button
                  type="button"
                  className="overlay-notifications__main"
                  onClick={() => markSeen?.(item.id)}
                  aria-label={item.name}
                  title={item.name}
                >
                  <span className="overlay-list__name">
                    {item.kind === "achievement"
                      ? t("overlay.notifications.unlocked", { name: item.name })
                      : t("overlay.notifications.downloadDone", { name: item.name })}
                  </span>
                  {metaParts.length > 0 && (
                    <span className="overlay-notifications__meta">
                      {metaParts.join(" · ")}
                    </span>
                  )}
                </button>
                {isUnread && (
                  <span
                    className="overlay-notifications__dot"
                    aria-label={t("overlay.notifications.new")}
                  />
                )}
                <button
                  type="button"
                  className="overlay-notifications__dismiss"
                  onClick={() => dismissNotification?.(item.id)}
                  aria-label="Dismiss notification"
                  title="Dismiss"
                  data-testid={`overlay-notification-dismiss-${item.id}`}
                >
                  <X size={12} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
