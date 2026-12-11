import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Bell, CheckCheck, Copy, Eraser, ExternalLink, List, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatDateTime } from "../../utils/localeFormat";
import { playTabSound } from "../../utils/soundEffects";
import {
  areaLabel,
  notificationCopyText,
  notificationFacts,
  notificationTimeline,
  toneLabel,
} from "../../utils/entryDetail";
import {
  clearNotificationHistory,
  clearNotifications,
  markAllRead,
  removeNotification,
  useNotifications,
  useUnreadNotificationCount,
  type AppNotification,
} from "../../state/notificationStore";
import {
  EntryLedgerModal,
  type EntryLedgerAction,
  type EntryLedgerEntry,
} from "./EntryLedgerModal";

const EMPTY_LEDGER_ENTRIES: EntryLedgerEntry[] = [];

/**
 * Bell + dropdown for the persistent notification log.
 *
 * Mounted next to the search trigger. The panel is a plain absolutely
 * positioned dropdown inside the top nav (same pattern as the compact "More"
 * menu) so it needs no portal positioning. Opening marks the log read; Escape
 * closes it and returns focus to the bell, while an outside click closes
 * without stealing focus from whatever the user clicked.
 *
 * The header's global "Details" button opens the ledger dialog, where every
 * entry is listed with its facts, repeat timeline and per-entry actions.
 */
export default function NotificationCenter() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const copyToClipboard = useCopyToClipboard();
  const navigate = useNavigate();
  const notifications = useNotifications();
  const unreadCount = useUnreadNotificationCount();
  const [open, setOpen] = useState(false);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // The ledger is portaled outside the panel; its clicks are not "outside".
  const ledgerOpenRef = useRef(false);
  ledgerOpenRef.current = ledgerOpen;

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    setLedgerOpen(false);
    buttonRef.current?.focus();
  }, []);

  const toggle = () => {
    if (!open) {
      // Seeing the list is what clears the badge; the entries themselves stay.
      markAllRead();
      playTabSound();
    } else {
      setLedgerOpen(false);
    }
    setOpen((current) => !current);
  };

  useEffect(() => {
    if (!open) return;

    // Move focus into the panel so Tab/Escape behave predictably from the
    // first key press.
    panelRef.current?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (ledgerOpenRef.current) return;
      // The ledger backdrop closes the ledger on mousedown itself, which
      // flips the ref before this listener runs — its clicks still are not
      // "outside" clicks for the panel.
      if ((event.target as Element | null)?.closest?.(".ui-drawer")) return;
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

  // One list for the whole log: the ledger owns copy/jump/dismiss actions, so
  // the dropdown rows stay single-purpose and readable. Built only while the
  // ledger is open: this centre re-renders on every store update, and mapping
  // every entry (facts, timeline, action icons) for a closed dialog is waste.
  const ledgerEntries: EntryLedgerEntry[] = useMemo(() => {
    if (!ledgerOpen) return EMPTY_LEDGER_ENTRIES;
    return notifications.map((notification) => {
    const link = notification.link;
    const actions: EntryLedgerAction[] = [
      {
        key: "copy",
        label: t("entryDetail.copy"),
        icon: <Copy size={12} aria-hidden="true" />,
        onClick: () => {
          void copyToClipboard(notificationCopyText(notification, t, language));
        },
      },
    ];

    if (link) {
      actions.push({
        key: "open",
        label: link.label,
        icon: <ExternalLink size={12} aria-hidden="true" />,
        onClick: () => {
          setLedgerOpen(false);
          navigate(link.to);
        },
      });
    }

    actions.push(
      {
        key: "clear-history",
        label: t("entryDetail.clearHistory"),
        icon: <Eraser size={12} aria-hidden="true" />,
        onClick: () => {
          clearNotificationHistory(notification.id);
          showToast(t("entryDetail.historyCleared"), "success");
        },
        disabled: (notification.events?.length ?? 0) === 0,
      },
      {
        key: "dismiss",
        label: t("entryDetail.dismiss"),
        icon: <Trash2 size={12} aria-hidden="true" />,
        variant: "danger",
        onClick: () => removeNotification(notification.id),
      },
    );

    return {
      id: String(notification.id),
      eyebrow: areaLabel(notification.area, t),
      title: notification.message,
      description: notification.detail,
      tone: notification.tone,
      toneLabel: toneLabel(notification.tone, t),
      facts: notificationFacts(notification, t, language),
      timeline: notificationTimeline(notification, t),
      actions,
    };
    });
  }, [ledgerOpen, notifications, t, language, copyToClipboard, navigate, showToast]);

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
            <div className="notifications-panel__header-actions">
              <button
                type="button"
                className="notifications-panel__clear"
                onClick={() => setLedgerOpen(true)}
                disabled={notifications.length === 0}
              >
                <List size={13} aria-hidden="true" />
                {t("entryDetail.details")}
              </button>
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

      <EntryLedgerModal
        open={ledgerOpen}
        onClose={() => setLedgerOpen(false)}
        title={t("entryDetail.notificationTitle")}
        entries={ledgerEntries}
        emptyLabel={t("notifications.empty")}
      />
    </div>
  );
}

function NotificationRowBase({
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

const NotificationRow = memo(NotificationRowBase);
