import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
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
import CleanupSection from "./CleanupSection";
import { BellIcon, GlobeIcon, ShieldIcon, TrashIcon } from "./settingsIcons";

/** Local defaults used until (or unless) the backend prefs load. */
const WEBGAME_PREF_DEFAULTS: Required<WebGamePlayerPrefs> = {
  defaultVolume: 1,
  fullscreenOnOpen: false,
  pauseWhenMinimised: true,
  blockTrackers: true,
};

/** localStorage keys that look like they hold a credential — their values
 *  are never shown in the wipe list. Hoisted so the regex doesn't recompile
 *  per row per render. */
const SECRET_KEY_RE = /api[-_]?key|token|secret|password|credential/i;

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

  const totalSize = useMemo(
    () => items.reduce((acc, curr) => acc + curr.size, 0),
    [items],
  );

  // The wipe list can hold hundreds of localStorage keys; defer the filter
  // recompute so typing in the search box never blocks on the list repaint.
  const deferredSearchFilter = useDeferredValue(searchFilter);
  const filteredItems = useMemo(() => {
    const q = deferredSearchFilter.toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.key.toLowerCase().includes(q));
  }, [items, deferredSearchFilter]);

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
          err instanceof Error ? err.message : t("settings.webGames.saveFailed"),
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
        t("settings.webGames.clearedToast", {
          portal: t(`webgames.source.${wgClearSource}`),
        }),
        "success",
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.webGames.clearFailed"),
        "error",
      );
    } finally {
      setWgClearing(false);
      setWgClearOpen(false);
    }
  }, [showToast, t, wgClearSource]);

  const settingsImportRef = useRef<HTMLInputElement>(null);

  const handleExportSettings = async () => {
    try {
      const values: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith("gamelib.")) {
          values[key] = localStorage.getItem(key) ?? "";
        }
      }
      let appSettings: unknown = null;
      try {
        appSettings = await invoke("get_renderer_settings_snapshot");
      } catch {
        try {
          appSettings = await invoke("get_launcher_settings");
        } catch {
          appSettings = null;
        }
      }
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        localStorage: values,
        appSettings,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "gameindex-settings.json";
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast(
        t("settings.wipe.exportFailed", { error: String(err) }),
        "error",
      );
    }
  };

  const handleImportSettingsFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as {
        version?: unknown;
        localStorage?: Record<string, unknown>;
        appSettings?: unknown;
      };
      if (
        !parsed ||
        parsed.version !== 1 ||
        typeof parsed.localStorage !== "object" ||
        parsed.localStorage === null
      ) {
        throw new Error("invalid");
      }
      for (const [key, value] of Object.entries(parsed.localStorage)) {
        if (key.startsWith("gamelib.") && typeof value === "string") {
          try {
            localStorage.setItem(key, value);
          } catch {
            /* best-effort per key */
          }
        }
      }
      if (parsed.appSettings != null) {
        // Renderer-snapshot exports carry their values as a flat
        // gamelib.* map: fold them into localStorage (the import above
        // already applied the top-level map). Launcher-shaped exports
        // (get_launcher_settings output) have no renderer setter, so
        // their toggles are left to the snapshot command when present.
        const snapshotValues = (
          parsed.appSettings as { values?: Record<string, unknown> }
        ).values;
        if (snapshotValues && typeof snapshotValues === "object") {
          for (const [key, value] of Object.entries(snapshotValues)) {
            if (key.startsWith("gamelib.") && typeof value === "string") {
              try {
                localStorage.setItem(key, value);
              } catch {
                /* best-effort per key */
              }
            }
          }
        } else {
          await invoke("set_renderer_settings_snapshot", {
            snapshot: parsed.appSettings,
          }).catch(() => undefined);
        }
      }
      window.location.reload();
    } catch {
      showToast(t("settings.wipe.importInvalid"), "error");
    }
  };

  const wipeAll = async () => {
    await invoke("reset_app_settings").catch(() => undefined);
    // Pure-settings KV documents reset alongside the app-settings doc:
    // the overlay HUD settings and the web-game player prefs. Each is
    // best-effort — a missing command or document must not block the wipe.
    for (const document of ["overlay", "webgame-player-prefs"]) {
      await invoke("reset_kv_document", { domain: "kv", document }).catch(
        () => undefined,
      );
    }
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("gamelib.") && k !== "gamelib.first_launch") {
        keys.push(k);
      }
    }
    keys.forEach((k) => localStorage.removeItem(k));
    setWipeAllOpen(false);
    window.location.reload();
  };

  return (
    <>
      <SettingsSection
        id="privacy-friends"
        helpArticle="community"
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
        helpArticle="web-previews" helpHeading="cookie-consent-handling"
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
        helpArticle="webgames"
        icon={<GlobeIcon />}
        title={t("settings.webGames.title")}
        desc={t("settings.webGames.desc")}
      >
        <SettingsRow
          id="setting-webgame-volume"
          layout="stacked"
          title={t("settings.webGames.defaultVolume")}
          badge={`${wgVolume}%`}
          desc={t("settings.webGames.defaultVolumeDesc")}
        >
          <input
            type="range"
            className="hw-range"
            min={0}
            max={100}
            step={1}
            value={wgVolume}
            aria-label={t("settings.webGames.defaultVolume")}
            onChange={(e) => setWgVolume(Number(e.target.value))}
            onPointerUp={() =>
              saveWebGamePrefs({ defaultVolume: wgVolume / 100 })
            }
            onBlur={() => saveWebGamePrefs({ defaultVolume: wgVolume / 100 })}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.webGames.fullscreenOnOpen")}
          desc={t("settings.webGames.fullscreenDesc")}
          control={
            <SettingsSwitch
              label={t("settings.webGames.fullscreenOnOpen")}
              checked={wgFullscreen}
              onChange={(on) => {
                setWgFullscreen(on);
                saveWebGamePrefs({ fullscreenOnOpen: on });
              }}
            />
          }
        />

        <SettingsRow
          title={t("settings.webGames.pauseWhenMinimised")}
          desc={t("settings.webGames.pauseDesc")}
          control={
            <SettingsSwitch
              label={t("settings.webGames.pauseWhenMinimised")}
              checked={wgPause}
              onChange={(on) => {
                setWgPause(on);
                saveWebGamePrefs({ pauseWhenMinimised: on });
              }}
            />
          }
        />

        <SettingsRow
          title={t("settings.webGames.blockTrackers")}
          desc={t("settings.webGames.blockTrackersDesc")}
          control={
            <SettingsSwitch
              label={t("settings.webGames.blockTrackers")}
              checked={wgBlockTrackers}
              onChange={(on) => {
                setWgBlockTrackers(on);
                saveWebGamePrefs({ blockTrackers: on });
              }}
            />
          }
        />

        <SettingsRow
          title={t("settings.webGames.clearSavedData")}
          desc={t("settings.webGames.clearDesc")}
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
              aria-label={t("settings.webGames.portalLabel")}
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
              {t("settings.webGames.clearSavedData")}
            </Button>
          </div>
        </SettingsRow>

        <ConfirmModal
          open={wgClearOpen}
          title={t("settings.webGames.clearSavedData")}
          message={t("settings.webGames.clearConfirmMessage", {
            portal: t(`webgames.source.${wgClearSource}`),
          })}
          confirmLabel={t("settings.webGames.clearSavedData")}
          confirmVariant="danger"
          onConfirm={() => void clearWebGameStorage()}
          onCancel={() => setWgClearOpen(false)}
        />
      </SettingsSection>

      <SettingsSection
        id="privacy-storage"
        helpArticle="database-internals"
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
              variant="secondary"
              size="sm"
              onClick={() => void handleExportSettings()}
            >
              {t("settings.wipe.exportSettings")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => settingsImportRef.current?.click()}
            >
              {t("settings.wipe.importSettings")}
            </Button>
            <input
              ref={settingsImportRef}
              type="file"
              accept=".json,application/json"
              hidden
              aria-label={t("settings.wipe.importSettings")}
              onChange={(e) => void handleImportSettingsFile(e)}
            />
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
              const isSecretShaped = SECRET_KEY_RE.test(item.key);
              return (
                <li className="settings-wipe-item" key={item.key}>
                  <div className="settings-wipe-item-info">
                    <code className="settings-wipe-key">{item.key}</code>
                    <span className="settings-wipe-size">
                      {t("settings.wipe.size", { size: formatStorageBytes(item.size) })}
                    </span>
                    <span className="settings-wipe-value">
                      {isSecretShaped
                        ? t("settings.wipe.hiddenValue")
                        : formatStorageBytes(item.size)}
                    </span>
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
          message={t("settings.wipe.allConfirmNew")}
          confirmLabel={t("settings.wipe.wipeAllConfirmBtn")}
          cancelLabel={t("settings.wipe.cancel")}
          onConfirm={() => void wipeAll()}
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

      <CleanupSection />
    </>
  );
}
