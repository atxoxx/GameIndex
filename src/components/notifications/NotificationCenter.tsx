import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { formatDateTime } from "../../utils/localeFormat";
import { playTabSound } from "../../utils/soundEffects";
import {
  clearNotifications,
  markAllRead,
  useNotifications,
  useUnreadNotificationCount,
  type AppNotification,
} from "../../state/notificationStore";

/**
 * Bell + dropdown for the persistent notification log.
 *
 * Mounted next to the search trigger. The panel is a plain absolutely
 * positioned dropdown inside the top nav (same pattern as the compact "More"
 * menu) so it needs no portal positioning. Opening marks the log read; Escape
 * closes it and returns focus to the bell, while an outside click closes
 * without stealing focus from whatever the user clicked.
 */
export default function NotificationCenter() {
  const { t, language } = useLanguage();
  const notifications = useNotifications();
  const unreadCount = useUnreadNotificationCount();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  const toggle = () => {
    if (!open) {
      // Seeing the list is what clears the badge; the entries themselves stay.
      markAllRead();
      playTabSound();
    }
    setOpen((current) => !current);
  };

  useEffect(() => {
    if (!open) return;

    // Move focus into the panel so Tab/Escape behave predictably from the
    // first key press.
    panelRef.current?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeAndRestoreFocus();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;

      const focusable = panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey) {
        if (document.activeElement === first || document.activeElement === panel) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closeAndRestoreFocus]);

  const ariaLabel =
    unreadCount > 0
      ? t("notifications.unread", { count: unreadCount })
      : t("notifications.open");

  return (
    <div
      ref={containerRef}
      className={`topnav-notifications${open ? " is-open" : ""}`}
    >
      <button
        ref={buttonRef}
        type="button"
        className="topnav-btn topnav-notifications__trigger"
        onClick={toggle}
        aria-label={ariaLabel}
        title={t("notifications.open")}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
      >
        <Bell aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="topnav-notifications__badge" aria-hidden="true">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          className="notifications-panel"
          role="dialog"
          aria-label={t("notifications.title")}
          tabIndex={-1}
        >
          <div className="notifications-panel__header">
            <h2 className="notifications-panel__title">{t("notifications.title")}</h2>
            <button
              type="button"
              className="notifications-panel__clear"
              onClick={clearNotifications}
              disabled={notifications.length === 0}
            >
              <CheckCheck size={13} aria-hidden="true" />
              {t("notifications.clear")}
            </button>
          </div>

          {notifications.length === 0 ? (
            <p className="notifications-panel__empty">{t("notifications.empty")}</p>
          ) : (
            <ul className="notifications-panel__list">
              {notifications.map((notification) => (
                <NotificationRow
                  key={notification.id}
                  notification={notification}
                  locale={language}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function NotificationRow({
  notification,
  locale,
}: {
  notification: AppNotification;
  locale: string;
}) {
  const time = formatDateTime(notification.at, locale);
  return (
    <li className="notifications-panel__item" data-tone={notification.tone}>
      <span className="notifications-panel__tone" aria-hidden="true" />
      <div className="notifications-panel__body">
        <p className="notifications-panel__message">{notification.message}</p>
        <time
          className="notifications-panel__time"
          dateTime={new Date(notification.at).toISOString()}
        >
          {time}
        </time>
      </div>
    </li>
  );
}
