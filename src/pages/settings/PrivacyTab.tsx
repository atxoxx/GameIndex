import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, ConfirmModal } from "../../components/ui";
import {
  WEB_GAME_SOURCES,
  type WebGamePlayerPrefs,
  type WebGameSource,
} from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useSettings } from "../../context/SettingsContext";
import SettingsRow from "./SettingsRow";
import SettingsSection from "./SettingsSection";
import SettingsSwitch from "./SettingsSwitch";
import { BellIcon, GlobeIcon, ShieldIcon, TrashIcon } from "./settingsIcons";

/** Local defaults used until (or unless) the backend prefs load. */
const WEBGAME_PREF_DEFAULTS: Required<WebGamePlayerPrefs> = {
  defaultVolume: 1,
  fullscreenOnOpen: false,
  pauseWhenMinimised: true,
  blockTrackers: true,
};

function formatStorageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(1)} ${units[i]}`;
}

/**
 * PrivacyTab — friends privacy, in-app browsing protection and the local
 * storage browser. Everything GameIndex remembers about preferences lives
 * in localStorage, so this is where you review it and wipe individual keys
 * or everything at once. Confirmation goes through the shared ConfirmModal,
 * matching the rest of the app.
 */
export default function PrivacyTab() {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { friendsNotifications, setFriendsNotifications, dmReadReceipts, setDmReadReceipts, webviewContentFilter, setWebviewContentFilter } = useSettings();
  const [items, setItems] = useState<{ key: string; value: string; size: number }[]>([]);
  const [searchFilter, setSearchFilter] = useState("");
  const [wipeAllOpen, setWipeAllOpen] = useState(false);
  const [wipeKeyOpen, setWipeKeyOpen] = useState<string | null>(null);
  const [wgVolume, setWgVolume] = useState(
    Math.round(WEBGAME_PREF_DEFAULTS.defaultVolume * 100),
  );
  const [wgFullscreen, setWgFullscreen] = useState(
    WEBGAME_PREF_DEFAULTS.fullscreenOnOpen,
  );
  const [wgPause, setWgPause] = useState(WEBGAME_PREF_DEFAULTS.pauseWhenMinimised);
  const [wgBlockTrackers, setWgBlockTrackers] = useState(
    WEBGAME_PREF_DEFAULTS.blockTrackers,
  );
  const [wgClearSource, setWgClearSource] = useState<WebGameSource>("gx");
  const [wgClearOpen, setWgClearOpen] = useState(false);
  const [wgClearing, setWgClearing] = useState(false);

  const refresh = useCallback(() => {
    const next: { key: string; value: string; size: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      const value = localStorage.getItem(key) ?? "";
      const size = new Blob([value]).size;
      next.push({ key, value, size });
    }
    next.sort((a, b) => a.key.localeCompare(b.key));
    setItems(next);
  }, []);

  useEffect(() => {
    refresh();
    return () => {
      setWipeAllOpen(false);
      setWipeKeyOpen(null);
      setWgClearOpen(false);
    };
  }, [refresh]);

  const totalSize = items.reduce((acc, curr) => acc + curr.size, 0);

  const filteredItems = items.filter(
    (item) =>
      item.key.toLowerCase().includes(searchFilter.toLowerCase()) ||
      item.value.toLowerCase().includes(searchFilter.toLowerCase()),
  );

  const wipeKey = (key: string) => {
    localStorage.removeItem(key);
    refresh();
    showToast(t("settings.wipe.removed", { key }), "success");
    setWipeKeyOpen(null);
  };

  useEffect(() => {
    let cancelled = false;
    invoke<WebGamePlayerPrefs>("get_webgame_player_prefs")
      .then((prefs) => {
        if (cancelled || !prefs) return;
        if (typeof prefs.defaultVolume === "number") {
          const clamped = Math.min(1, Math.max(0, prefs.defaultVolume));
          setWgVolume(Math.round(clamped * 100));
        }
        if (typeof prefs.fullscreenOnOpen === "boolean") {
          setWgFullscreen(prefs.fullscreenOnOpen);
        }
        if (typeof prefs.pauseWhenMinimised === "boolean") {
          setWgPause(prefs.pauseWhenMinimised);
        }
        if (typeof prefs.blockTrackers === "boolean") {
          setWgBlockTrackers(prefs.blockTrackers);
        }
      })
      .catch(() => {
        /* Backend unavailable: the local defaults above stay in effect. */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveWebGamePrefs = useCallback(
    (patch: WebGamePlayerPrefs) => {
      invoke("set_webgame_player_prefs", { prefs: patch }).catch((err: unknown) => {
        showToast(
          err instanceof Error ? err.message : "Could not save Web Games settings.",
          "error",
        );
      });
    },
    [showToast],
  );

  const clearWebGameStorage = useCallback(async () => {
    setWgClearing(true);
    try {
      await invoke("clear_webgame_storage", { source: wgClearSource });
      showToast(
        `Saved data cleared for ${t(`webgames.source.${wgClearSource}`)}.`,
        "success",
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Could not clear saved data.",
        "error",
      );
    } finally {
      setWgClearing(false);
      setWgClearOpen(false);
    }
  }, [showToast, t, wgClearSource]);

  const wipeAll = () => {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keys.push(k);
    }
    keys.forEach((k) => localStorage.removeItem(k));
    refresh();
    showToast(t("settings.wipe.allRemoved"), "success");
    setWipeAllOpen(false);
  };

  return (
    <>
      <SettingsSection
        id="privacy-friends"
        icon={<BellIcon />}
        title={t("settings.section.friends")}
        desc={t("settings.friends.desc")}
      >
        <SettingsRow
          title={t("settings.friends.notifications")}
          desc={t("settings.friends.notifications.desc")}
          control={
            <SettingsSwitch
              label={t("settings.friends.notifications")}
              checked={friendsNotifications}
              onChange={(on) => {
                setFriendsNotifications(on);
                if (on && typeof Notification !== "undefined" && Notification.permission === "default") {
                  void Notification.requestPermission();
                }
              }}
            />
          }
        />

        <SettingsRow
          title={t("settings.friends.readReceipts")}
          desc={t("settings.friends.readReceipts.desc")}
          control={
            <SettingsSwitch
              label={t("settings.friends.readReceipts")}
              checked={dmReadReceipts}
              onChange={setDmReadReceipts}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        id="privacy-browsing"
        icon={<ShieldIcon />}
        title={t("settings.section.browsing")}
        desc={t("settings.webviewFilter.desc")}
        advanced
      >
        <SettingsRow
          title={t("settings.webviewFilter.title")}
          desc={t("settings.webviewFilter.toggleDesc")}
          control={
            <SettingsSwitch
              label={t("settings.webviewFilter.title")}
              checked={webviewContentFilter}
              onChange={setWebviewContentFilter}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        id="privacy-webgames"
        icon={<GlobeIcon />}
        title="Web Games"
        desc="Defaults for games played in the built-in web-game player, and a way to wipe a portal's saved data."
      >
        <SettingsRow
          id="setting-webgame-volume"
          layout="stacked"
          title="Default volume"
          badge={`${wgVolume}%`}
          desc="Starting volume when a web game opens."
        >
          <input
            type="range"
            className="hw-range"
            min={0}
            max={100}
            step={1}
            value={wgVolume}
            aria-label="Default volume"
            onChange={(e) => setWgVolume(Number(e.target.value))}
            onPointerUp={() =>
              saveWebGamePrefs({ defaultVolume: wgVolume / 100 })
            }
            onBlur={() => saveWebGamePrefs({ defaultVolume: wgVolume / 100 })}
          />
        </SettingsRow>

        <SettingsRow
          title="Fullscreen on open"
          desc="Open the player in fullscreen when a game starts."
          control={
            <SettingsSwitch
              label="Fullscreen on open"
              checked={wgFullscreen}
              onChange={(on) => {
                setWgFullscreen(on);
                saveWebGamePrefs({ fullscreenOnOpen: on });
              }}
            />
          }
        />

        <SettingsRow
          title="Pause when minimised"
          desc="Pause the game when the player window is minimised or hidden."
          control={
            <SettingsSwitch
              label="Pause when minimised"
              checked={wgPause}
              onChange={(on) => {
                setWgPause(on);
                saveWebGamePrefs({ pauseWhenMinimised: on });
              }}
            />
          }
        />

        <SettingsRow
          title="Block trackers and ads"
          desc="Block tracker and ad requests inside web games where the portal allows it."
          control={
            <SettingsSwitch
              label="Block trackers and ads"
              checked={wgBlockTrackers}
              onChange={(on) => {
                setWgBlockTrackers(on);
                saveWebGamePrefs({ blockTrackers: on });
              }}
            />
          }
        />

        <SettingsRow
          title="Clear saved data"
          desc="Remove cookies, local storage and site data saved by one portal's games. This does not delete favourites or history in GameIndex."
          layout="stacked"
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-xs)",
              flexWrap: "wrap",
            }}
          >
            <select
              className="settings-input"
              aria-label="Web game portal"
              value={wgClearSource}
              onChange={(e) =>
                setWgClearSource(e.target.value as WebGameSource)
              }
            >
              {WEB_GAME_SOURCES.map((source) => (
                <option key={source} value={source}>
                  {t(`webgames.source.${source}`)}
                </option>
              ))}
            </select>
            <Button
              variant="danger"
              size="sm"
              isLoading={wgClearing}
              onClick={() => setWgClearOpen(true)}
            >
              Clear saved data
            </Button>
          </div>
        </SettingsRow>

        <ConfirmModal
          open={wgClearOpen}
          title="Clear saved data"
          message={`Remove all saved data for ${t(`webgames.source.${wgClearSource}`)}? Games from this portal will start with a clean browser profile.`}
          confirmLabel="Clear saved data"
          confirmVariant="danger"
          onConfirm={() => void clearWebGameStorage()}
          onCancel={() => setWgClearOpen(false)}
        />
      </SettingsSection>

      <SettingsSection
        id="privacy-storage"
        icon={<TrashIcon />}
        title={t("settings.section.wipeData")}
        desc={t("settings.wipe.desc")}
      >
        <div className="settings-wipe-toolbar">
          <span className="settings-wipe-count">
            {t("settings.wipe.itemCount", { count: items.length })} ({formatStorageBytes(totalSize)})
          </span>
          {items.length > 0 && (
            <input
              type="text"
              className="settings-input"
              placeholder={t("common.search")}
              aria-label={t("common.search")}
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
            />
          )}
          <div className="settings-wipe-actions">
            <Button variant="ghost" size="sm" onClick={refresh}>
              {t("settings.wipe.refresh")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setWipeAllOpen(true)}
              disabled={items.length === 0}
            >
              {t("settings.wipe.wipeAll")}
            </Button>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="settings-wipe-empty">
            <span className="settings-wipe-empty-icon">
              <TrashIcon />
            </span>
            <p>{t("settings.wipe.empty")}</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="settings-wipe-empty">
            <p>{t("common.noResults")}</p>
          </div>
        ) : (
          <ul className="settings-wipe-list">
            {filteredItems.map((item) => {
              const preview = item.value.length > 160
                ? `${item.value.slice(0, 160)}…`
                : item.value || t("settings.wipe.noValue");
              return (
                <li className="settings-wipe-item" key={item.key}>
                  <div className="settings-wipe-item-info">
                    <code className="settings-wipe-key">{item.key}</code>
                    <span className="settings-wipe-size">
                      {t("settings.wipe.size", { size: formatStorageBytes(item.size) })}
                    </span>
                    <pre className="settings-wipe-value" title={item.value}>{preview}</pre>
                  </div>
                  <div className="settings-wipe-item-action">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setWipeKeyOpen(item.key)}
                    >
                      {t("settings.wipe.remove")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <ConfirmModal
          open={wipeAllOpen}
          title={t("settings.wipe.wipeAll")}
          message={t("settings.wipe.wipeAllConfirm", { count: items.length })}
          confirmLabel={t("settings.wipe.wipeAllConfirmBtn")}
          cancelLabel={t("settings.wipe.cancel")}
          onConfirm={wipeAll}
          onCancel={() => setWipeAllOpen(false)}
        />

        <ConfirmModal
          open={wipeKeyOpen !== null}
          title={t("settings.wipe.remove")}
          message={t("settings.wipe.removeConfirm")}
          confirmLabel={t("settings.wipe.remove")}
          cancelLabel={t("settings.wipe.cancel")}
          onConfirm={() => wipeKeyOpen !== null && wipeKey(wipeKeyOpen)}
          onCancel={() => setWipeKeyOpen(null)}
        />
      </SettingsSection>
    </>
  );
}
