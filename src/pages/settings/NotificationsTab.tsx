import { useCallback, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { Button } from "../../components/ui";
import {
  clearNotifications,
  clearNotificationsByArea,
  exportNotifications,
  useNotifications,
  useUnreadNotificationCount,
} from "../../state/notificationStore";
import {
  NOTIFICATION_AREAS,
  RETENTION_DAY_OPTIONS,
  normalizeNotificationArea,
  notificationAreaLabelKey,
  resetNotificationPreferences,
  setAreaNotificationChannel,
  setNotificationPreferences,
  useNotificationPreferences,
  type NotificationArea,
  type NotificationChannel,
  type RetentionDays,
} from "../../state/notificationPreferences";
import { copyTextToClipboard } from "../../utils/clipboard";
import { formatDateTime } from "../../utils/localeFormat";
import {
  BellIcon,
  ListIcon,
  ShieldIcon,
} from "./settingsIcons";
import SettingsRow from "./SettingsRow";
import SettingsSection from "./SettingsSection";
import SettingsSwitch from "./SettingsSwitch";
import "../../styles/settings-notifications.css";

const CHANNELS: readonly NotificationChannel[] = ["bell", "desktop", "sound"];
const RECENT_LOG_LIMIT = 12;

function parseRetention(value: string): RetentionDays {
  const numeric = Number(value);
  switch (numeric) {
    case 7:
      return 7;
    case 90:
      return 90;
    case 0:
      return 0;
    default:
      return 30;
  }
}

/**
 * NotificationsTab — preferences for the notification log, native desktop
 * alerts, sounds, quiet hours, retention and the log itself.
 */
export default function NotificationsTab() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const prefs = useNotificationPreferences();
  const notifications = useNotifications();
  const unreadCount = useUnreadNotificationCount();
  const [testing, setTesting] = useState(false);

  const countsByArea = useMemo(() => {
    const counts = {} as Record<NotificationArea, number>;
    for (const area of NOTIFICATION_AREAS) counts[area] = 0;
    for (const item of notifications) {
      const area = normalizeNotificationArea(item.area);
      counts[area] += 1;
    }
    return counts;
  }, [notifications]);

  const recent = useMemo(
    () => notifications.slice(0, RECENT_LOG_LIMIT),
    [notifications],
  );

  const sendTestNotification = useCallback(async () => {
    setTesting(true);
    try {
      const shown = await invoke<boolean>("show_desktop_notification", {
        title: t("notifications.title"),
        body: t("settings.notifications.testBody"),
        silent: false,
      });
      if (shown) {
        showToast(t("settings.notifications.testSent"), "success");
      } else {
        showToast(t("settings.notifications.testUnsupported"), "warning");
      }
    } catch (error) {
      showToast(
        t("settings.notifications.testFailed", { error: String(error) }),
        "error",
      );
    } finally {
      setTesting(false);
    }
  }, [showToast, t]);

  const handleExportDownload = useCallback(() => {
    try {
      const json = exportNotifications();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "gameindex-notifications.json";
      anchor.click();
      URL.revokeObjectURL(url);
      showToast(t("settings.notifications.exported"), "success");
    } catch (error) {
      showToast(
        t("settings.notifications.exportFailed", { error: String(error) }),
        "error",
      );
    }
  }, [showToast, t]);

  const handleCopyLog = useCallback(async () => {
    const copied = await copyTextToClipboard(exportNotifications());
    if (copied) {
      showToast(t("settings.notifications.copied"), "success");
    } else {
      showToast(t("settings.notifications.copyFailed"), "error");
    }
  }, [showToast, t]);

  const clearArea = useCallback(
    (area: NotificationArea) => {
      if (area === "general") {
        // Legacy entries from before areas existed have no tag; show them
        // under General and clear them alongside the tagged ones.
        clearNotificationsByArea("general");
        clearNotificationsByArea(undefined);
      } else {
        clearNotificationsByArea(area);
      }
      showToast(
        t("settings.notifications.clearedArea", {
          area: t(notificationAreaLabelKey(area)),
        }),
        "success",
      );
    },
    [showToast, t],
  );

  const clearAll = useCallback(() => {
    clearNotifications();
    showToast(t("settings.notifications.clearedAll"), "success");
  }, [showToast, t]);

  const quiet = prefs.quietHours;
  const quietDisabledHint = quiet.enabled
    ? undefined
    : t("settings.notifications.quietHoursOffHint");

  return (
    <>
      <SettingsSection
        id="notifications-general"
        icon={<BellIcon />}
        title={t("settings.notifications.section.general")}
        desc={t("settings.notifications.section.generalDesc")}
      >
        <SettingsRow
          id="setting-notifications-desktop"
          title={t("settings.notifications.desktopTitle")}
          desc={t("settings.notifications.desktopDesc")}
          control={
            <SettingsSwitch
              label={t("settings.notifications.desktopTitle")}
              checked={prefs.desktopEnabled}
              onChange={(on) =>
                setNotificationPreferences({ desktopEnabled: on })
              }
            />
          }
        />

        <SettingsRow
          id="setting-notifications-badge"
          title={t("settings.notifications.badgeTitle")}
          desc={t("settings.notifications.badgeDesc")}
          control={
            <SettingsSwitch
              label={t("settings.notifications.badgeTitle")}
              checked={prefs.unreadBadge}
              onChange={(on) =>
                setNotificationPreferences({ unreadBadge: on })
              }
            />
          }
        />

        <SettingsRow
          id="setting-notifications-test"
          title={t("settings.notifications.testTitle")}
          desc={t("settings.notifications.testDesc")}
          control={
            <Button
              variant="secondary"
              size="sm"
              isLoading={testing}
              onClick={() => void sendTestNotification()}
            >
              {t("settings.notifications.testButton")}
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="notifications-areas"
        icon={<ListIcon />}
        title={t("settings.notifications.section.areas")}
        desc={t("settings.notifications.section.areasDesc")}
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              resetNotificationPreferences();
              showToast(t("settings.notifications.resetDone"), "success");
            }}
          >
            {t("settings.notifications.resetDefaults")}
          </Button>
        }
      >
        <p className="notif-matrix-hint">
          {t("settings.notifications.matrixHint")}
        </p>
        <div className="notif-matrix-wrap">
          <table className="notif-matrix">
            <caption className="sr-only">
              {t("settings.notifications.matrixCaption")}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t("settings.notifications.areaColumn")}</th>
                {CHANNELS.map((channel) => (
                  <th key={channel} scope="col">
                    {t(`settings.notifications.channel.${channel}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {NOTIFICATION_AREAS.map((area) => {
                const areaLabel = t(notificationAreaLabelKey(area));
                return (
                  <tr key={area}>
                    <th scope="row">
                      <span className="notif-matrix-area">
                        {areaLabel}
                      </span>
                    </th>
                    {CHANNELS.map((channel) => {
                      const disabled =
                        channel === "desktop" && !prefs.desktopEnabled;
                      const channelLabel = t(
                        `settings.notifications.channel.${channel}`,
                      );
                      return (
                        <td key={channel}>
                          <input
                            type="checkbox"
                            className="notif-matrix-check"
                            checked={prefs.areas[area][channel]}
                            disabled={disabled}
                            aria-label={t(
                              "settings.notifications.cellLabel",
                              { area: areaLabel, channel: channelLabel },
                            )}
                            onChange={(event) =>
                              setAreaNotificationChannel(
                                area,
                                channel,
                                event.target.checked,
                              )
                            }
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!prefs.desktopEnabled && (
          <p className="notif-matrix-note" role="status">
            {t("settings.notifications.desktopMasterOffHint")}
          </p>
        )}
      </SettingsSection>

      <SettingsSection
        id="notifications-quiet"
        icon={<ShieldIcon />}
        title={t("settings.notifications.section.quiet")}
        desc={t("settings.notifications.section.quietDesc")}
      >
        <SettingsRow
          id="setting-notifications-quiet-hours"
          title={t("settings.notifications.quietHoursTitle")}
          desc={t("settings.notifications.quietHoursDesc")}
          control={
            <SettingsSwitch
              label={t("settings.notifications.quietHoursTitle")}
              checked={quiet.enabled}
              onChange={(on) =>
                setNotificationPreferences({
                  quietHours: { ...quiet, enabled: on },
                })
              }
            />
          }
        />

        <SettingsRow
          id="setting-notifications-quiet-start"
          title={t("settings.notifications.quietStart")}
          control={
            <input
              type="time"
              className="settings-input notif-time-input"
              aria-label={t("settings.notifications.quietStart")}
              value={quiet.start}
              disabled={!quiet.enabled}
              onChange={(event) =>
                setNotificationPreferences({
                  quietHours: { ...quiet, start: event.target.value },
                })
              }
            />
          }
          disabledHint={quietDisabledHint}
        />

        <SettingsRow
          id="setting-notifications-quiet-end"
          title={t("settings.notifications.quietEnd")}
          desc={t("settings.notifications.quietOvernightHint")}
          control={
            <input
              type="time"
              className="settings-input notif-time-input"
              aria-label={t("settings.notifications.quietEnd")}
              value={quiet.end}
              disabled={!quiet.enabled}
              onChange={(event) =>
                setNotificationPreferences({
                  quietHours: { ...quiet, end: event.target.value },
                })
              }
            />
          }
        />

        <SettingsRow
          id="setting-notifications-suppress-game"
          title={t("settings.notifications.suppressGameTitle")}
          desc={t("settings.notifications.suppressGameDesc")}
          control={
            <SettingsSwitch
              label={t("settings.notifications.suppressGameTitle")}
              checked={prefs.suppressWhileGameRunning}
              onChange={(on) =>
                setNotificationPreferences({
                  suppressWhileGameRunning: on,
                })
              }
            />
          }
        />

        <SettingsRow
          id="setting-notifications-suppress-fullscreen"
          title={t("settings.notifications.suppressFullscreenTitle")}
          desc={t("settings.notifications.suppressFullscreenDesc")}
          control={
            <SettingsSwitch
              label={t("settings.notifications.suppressFullscreenTitle")}
              checked={prefs.suppressWhileFullscreen}
              onChange={(on) =>
                setNotificationPreferences({
                  suppressWhileFullscreen: on,
                })
              }
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        id="notifications-history"
        icon={<ListIcon />}
        title={t("settings.notifications.section.history")}
        desc={t("settings.notifications.section.historyDesc")}
      >
        <SettingsRow
          id="setting-notifications-retention"
          title={t("settings.notifications.retentionTitle")}
          desc={t("settings.notifications.retentionDesc")}
          control={
            <select
              className="settings-select"
              aria-label={t("settings.notifications.retentionTitle")}
              value={String(prefs.retentionDays)}
              onChange={(event) =>
                setNotificationPreferences({
                  retentionDays: parseRetention(event.target.value),
                })
              }
            >
              {RETENTION_DAY_OPTIONS.map((days) => (
                <option key={days} value={String(days)}>
                  {days === 0
                    ? t("settings.notifications.retentionForever")
                    : t("settings.notifications.retentionDays", { days })}
                </option>
              ))}
            </select>
          }
        />

        <SettingsRow
          id="setting-notifications-digest"
          title={t("settings.notifications.digestTitle")}
          desc={t("settings.notifications.digestDesc")}
          control={
            <SettingsSwitch
              label={t("settings.notifications.digestTitle")}
              checked={prefs.dailyDigest}
              onChange={(on) =>
                setNotificationPreferences({ dailyDigest: on })
              }
            />
          }
        />

        <SettingsRow
          id="setting-notifications-export"
          title={t("settings.notifications.exportTitle")}
          desc={t("settings.notifications.exportDesc")}
          control={
            <div className="notif-actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleExportDownload}
                disabled={notifications.length === 0}
              >
                {t("settings.notifications.exportButton")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleCopyLog()}
                disabled={notifications.length === 0}
              >
                {t("settings.notifications.copyButton")}
              </Button>
            </div>
          }
        />

        <SettingsRow
          id="setting-notifications-clear"
          title={t("settings.notifications.clearByAreaTitle")}
          desc={t("settings.notifications.clearByAreaDesc", {
            total: notifications.length,
            unread: unreadCount,
          })}
          layout="stacked"
        >
          <div className="notif-log-toolbar">
            <span className="notif-log-summary">
              {t("settings.notifications.logSummary", {
                total: notifications.length,
                unread: unreadCount,
              })}
            </span>
            <Button
              variant="danger"
              size="sm"
              disabled={notifications.length === 0}
              onClick={clearAll}
            >
              {t("notifications.clear")}
            </Button>
          </div>

          {notifications.length === 0 ? (
            <p className="notif-log-empty">{t("notifications.empty")}</p>
          ) : (
            <>
              <ul className="notif-area-list" aria-label={t("settings.notifications.clearByAreaTitle")}>
                {NOTIFICATION_AREAS.filter(
                  (area) => countsByArea[area] > 0,
                ).map((area) => {
                  const areaLabel = t(notificationAreaLabelKey(area));
                  return (
                    <li key={area} className="notif-area-chip">
                      <span className="notif-area-chip-label">
                        {areaLabel}
                        <span className="notif-area-chip-count">
                          {countsByArea[area]}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="notif-area-chip-clear"
                        onClick={() => clearArea(area)}
                        aria-label={t("settings.notifications.clearAreaLabel", {
                          area: areaLabel,
                        })}
                      >
                        {t("settings.notifications.clearArea")}
                      </button>
                    </li>
                  );
                })}
              </ul>

              <ul className="notif-log-list" aria-label={t("notifications.title")}>
                {recent.map((item) => {
                  const area = normalizeNotificationArea(item.area);
                  return (
                    <li
                      key={item.id}
                      className={`notif-log-row notif-log-row--${item.tone}`}
                    >
                      <span
                        className="notif-log-tone"
                        aria-hidden
                      />
                      <span className="notif-log-message">{item.message}</span>
                      <span className="notif-log-meta">
                        {t(notificationAreaLabelKey(area))}
                        <span className="notif-log-dot" aria-hidden>
                          ·
                        </span>
                        {formatDateTime(item.at, language)}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {notifications.length > recent.length && (
                <p className="notif-log-more">
                  {t("settings.notifications.moreEntries", {
                    count: notifications.length - recent.length,
                  })}
                </p>
              )}
            </>
          )}
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
