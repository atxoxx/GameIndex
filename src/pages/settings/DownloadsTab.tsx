import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useDownloadActions, useDownloadSettings } from "../../context/DownloadContext";
import { useSettings } from "../../context/SettingsContext";
import { useSpeedUnit } from "../../hooks/useSpeedUnit";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { Button } from "../../components/ui";
import type { SpeedUnit } from "../../types/game";
import { MAX_SEGMENT_COUNT } from "../../types/download";
import PostActionEditor from "../../components/downloads/PostActionEditor";
import SettingsSection from "./SettingsSection";
import SettingsRow from "./SettingsRow";
import SettingsSwitch from "./SettingsSwitch";
import { BellIcon, CloudIcon, DownloadIcon, FolderIcon, GaugeIcon, ShieldIcon } from "./settingsIcons";

/**
 * DownloadsTab — download preferences: default save location,
 * completion notifications, bandwidth limits + seeding, blocked
 * domains, and debrid integration.
 *
 * Every row states one decision with its consequence; expert-only
 * sections (engine, blocked domains, debrid) are marked `advanced` so the
 * Essentials filter can keep first-run setup down to the location and
 * notification choices.
 */
export default function DownloadsTab() {
  const { showToast } = useToast();
  const {
    selectSavePath,
    setSeedConfig,
    setSeedLimits,
    setSpeedLimits,
    setDefaultDownloadPath,
    setAlwaysAskPath,
    setNotifyComplete,
    setNotifyOs,
    setDebridProvider,
    setDebridApiKey,
    setDownloadSettings,
  } = useDownloadActions();
  const {
    seedAfterComplete,
    seedLimits,
    speedLimits,
    defaultDownloadPath,
    alwaysAskPath,
    notifyComplete,
    notifyOs,
    debridProvider,
    debridApiKey,
    downloadSettings,
  } = useDownloadSettings();
  const { blockedSourceDomains, setBlockedSourceDomains } = useSettings();
  const { unit: speedUnit, setUnit: setSpeedUnit } = useSpeedUnit();
  const { t } = useLanguage();

  const [testingDebrid, setTestingDebrid] = useState(false);
  const [cleaningProbes, setCleaningProbes] = useState(false);

  const speedLimitsRef = useRef(speedLimits);
  speedLimitsRef.current = speedLimits;
  const seedLimitsRef = useRef(seedLimits);
  seedLimitsRef.current = seedLimits;
  const downloadSettingsRef = useRef(downloadSettings);
  downloadSettingsRef.current = downloadSettings;

  const handleSaveError = (err: unknown) => {
    showToast(t("settings.saveFailedGeneral", { error: String(err) }), "error");
  };
  const guardSave = (p: Promise<unknown>) => {
    void Promise.resolve(p).catch(handleSaveError);
  };

  const updateSettings = (partial: Partial<typeof downloadSettings>) => {
    guardSave(setDownloadSettings({ ...downloadSettingsRef.current, ...partial }));
  };

  // Debounced numeric commits: drafts update instantly, backend writes land
  // after 400ms idle (or immediately on blur/Enter).
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const scheduleCommit = (key: string, commit: () => void) => {
    const existing = timersRef.current[key];
    if (existing) clearTimeout(existing);
    timersRef.current[key] = setTimeout(commit, 400);
  };
  const cancelCommit = (key: string) => {
    const existing = timersRef.current[key];
    if (existing) {
      clearTimeout(existing);
      delete timersRef.current[key];
    }
  };
  useEffect(
    () => () => {
      Object.values(timersRef.current).forEach(clearTimeout);
    },
    [],
  );

  const [downloadLimitDraft, setDownloadLimitDraft] = useState(() =>
    speedLimits.downloadValue ? String(speedLimits.downloadValue) : "",
  );
  const [uploadLimitDraft, setUploadLimitDraft] = useState(() =>
    speedLimits.uploadValue ? String(speedLimits.uploadValue) : "",
  );
  const [seedRatioDraft, setSeedRatioDraft] = useState(() =>
    seedLimits.ratio ? String(seedLimits.ratio) : "",
  );
  const [seedMinutesDraft, setSeedMinutesDraft] = useState(() =>
    seedLimits.minutes ? String(seedLimits.minutes) : "",
  );
  const [segmentDraft, setSegmentDraft] = useState(() =>
    String(downloadSettings.segmentCount),
  );

  useEffect(() => {
    setDownloadLimitDraft(speedLimits.downloadValue ? String(speedLimits.downloadValue) : "");
  }, [speedLimits.downloadValue]);
  useEffect(() => {
    setUploadLimitDraft(speedLimits.uploadValue ? String(speedLimits.uploadValue) : "");
  }, [speedLimits.uploadValue]);
  useEffect(() => {
    setSeedRatioDraft(seedLimits.ratio ? String(seedLimits.ratio) : "");
  }, [seedLimits.ratio]);
  useEffect(() => {
    setSeedMinutesDraft(seedLimits.minutes ? String(seedLimits.minutes) : "");
  }, [seedLimits.minutes]);
  useEffect(() => {
    setSegmentDraft(String(downloadSettings.segmentCount));
  }, [downloadSettings.segmentCount]);

  const commitDownloadLimit = (raw: string) => {
    cancelCommit("downloadLimit");
    const val = parseInt(raw, 10) || 0;
    guardSave(setSpeedLimits({ ...speedLimitsRef.current, downloadValue: val }));
  };
  const commitUploadLimit = (raw: string) => {
    cancelCommit("uploadLimit");
    const val = parseInt(raw, 10) || 0;
    guardSave(setSpeedLimits({ ...speedLimitsRef.current, uploadValue: val }));
  };
  const commitSeedRatio = (raw: string) => {
    cancelCommit("seedRatio");
    guardSave(
      setSeedLimits({
        ...seedLimitsRef.current,
        ratio: Math.max(0, Number(raw) || 0),
      }),
    );
  };
  const commitSeedMinutes = (raw: string) => {
    cancelCommit("seedMinutes");
    guardSave(
      setSeedLimits({
        ...seedLimitsRef.current,
        minutes: Math.max(0, parseInt(raw, 10) || 0),
      }),
    );
  };
  const commitSegmentCount = (raw: string) => {
    cancelCommit("segmentCount");
    const val = Math.min(
      MAX_SEGMENT_COUNT,
      Math.max(1, parseInt(raw, 10) || 1),
    );
    setSegmentDraft(String(val));
    updateSettings({ segmentCount: val });
  };

  const handleOpenDownloadFolder = async () => {
    if (!defaultDownloadPath) return;
    try {
      await invoke("open_folder", { path: defaultDownloadPath });
    } catch (e) {
      showToast(t("settings.saveFailedGeneral", { error: String(e) }), "error");
    }
  };

  const handleTestNotification = async () => {
    try {
      await invoke("show_test_notification", {});
      showToast(t("settings.downloads.testNotificationSent"), "success");
    } catch (e) {
      showToast(
        t("settings.downloads.testNotificationFailed", { error: String(e) }),
        "error",
      );
    }
  };

  const [showDebridKey, setShowDebridKey] = useState(false);
  const [debridDraft, setDebridDraft] = useState("");
  const [hasSavedDebridKey, setHasSavedDebridKey] = useState(false);
  useEffect(() => {
    let cancelled = false;
    invoke<{ hasKey: boolean }>("download_get_debrid_key")
      .then((res) => {
        if (!cancelled) setHasSavedDebridKey(Boolean(res?.hasKey));
      })
      .catch(() => {
        if (!cancelled) setHasSavedDebridKey(Boolean(debridApiKey));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveDebridKey = () => {
    const value = debridDraft.trim();
    if (!value) return;
    setDebridApiKey(value);
    setHasSavedDebridKey(true);
    setDebridDraft("");
    showToast(t("settings.debrid.keySaved"), "success");
  };

  const handlePickDefaultPath = async () => {
    try {
      const path = await selectSavePath();
      if (path) {
        setDefaultDownloadPath(path);
        setAlwaysAskPath(false);
      }
    } catch (e) {
      showToast(t("settings.couldNotOpenFolder", { error: e }), "error");
    }
  };

  const handleTestDebrid = async () => {
    const keyToTest = debridDraft.trim() || debridApiKey;
    if (!keyToTest) return;
    setTestingDebrid(true);
    try {
      const res = await invoke<{ username: string; premium_until: number | null }>("test_debrid_key", {
        provider: debridProvider,
        apikey: keyToTest,
      });
      showToast(t("settings.loginSuccess", { username: res.username }), "success");
    } catch (e) {
      showToast(t("settings.connectionFailed", { error: e }), "error");
    } finally {
      setTestingDebrid(false);
    }
  };

  const handleCleanupProbes = async () => {
    const keyToTest = debridDraft.trim() || debridApiKey;
    if (!keyToTest || debridProvider !== "alldebrid") return;
    setCleaningProbes(true);
    try {
      const count = await invoke<number>("debrid_cleanup_probes", {
        provider: debridProvider,
        apikey: keyToTest,
      });
      showToast(t("settings.debrid.cleanupProbesDone", { count }), "success");
    } catch (e) {
      showToast(t("settings.connectionFailed", { error: e }), "error");
    } finally {
      setCleaningProbes(false);
    }
  };

  return (
    <>
      <SettingsSection
        id="downloads-location"
        helpArticle="downloads"
        icon={<FolderIcon />}
        title={t("settings.section.downloadLocation")}
        desc={
          <>
            {t("settingsPage.downloadLocation")}{" "}
            {t("settings.downloads.alwaysAskEnabledNote")}
          </>
        }
      >
        <SettingsRow
          id="setting-download-path"
          title={
            <span
              className={`dl-save-path-text${defaultDownloadPath ? "" : " placeholder"}`}
              title={defaultDownloadPath}
            >
              {defaultDownloadPath || t("settings.downloads.noFolderPrompt")}
            </span>
          }
          control={
            <div className="dl-save-path-actions">
              <Button variant="secondary" size="sm" onClick={handlePickDefaultPath}>
                {defaultDownloadPath ? t("common.change") : t("settings.downloads.choose")}
              </Button>
              {defaultDownloadPath && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleOpenDownloadFolder()}
                >
                  {t("settings.downloads.openFolder")}
                </Button>
              )}
              {defaultDownloadPath && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDefaultDownloadPath("");
                    setAlwaysAskPath(true);
                  }}
                >
                  {t("common.clear")}
                </Button>
              )}
            </div>
          }
        />

        <SettingsRow
          id="setting-always-ask-path"
          title={t("settings.downloads.askSaveLocation")}
          disabledHint={
            !defaultDownloadPath ? t("settings.downloads.noFolderPrompt") : undefined
          }
          control={
            <SettingsSwitch
              checked={alwaysAskPath}
              disabled={!defaultDownloadPath}
              onChange={setAlwaysAskPath}
              label={t("settings.downloads.askSaveLocation")}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        id="downloads-notifications"
        helpArticle="downloads"
        className="settings-section--bell"
        icon={<BellIcon />}
        title={t("settings.section.notifications")}
        desc={t("settings.downloads.notifyDesc")}
      >
        <SettingsRow
          id="setting-notify-complete"
          title={t("settings.downloads.showToast")}
          control={
            <SettingsSwitch
              checked={notifyComplete}
              onChange={setNotifyComplete}
              label={t("settings.downloads.showToast")}
            />
          }
        />

        <SettingsRow
          title={t("settings.downloads.desktopNotification")}
          disabledHint={!notifyComplete ? t("settings.downloads.notifyDesc") : undefined}
          control={
            <SettingsSwitch
              checked={notifyOs}
              disabled={!notifyComplete}
              onChange={(on) => {
                setNotifyOs(on);
                if (on && typeof Notification !== "undefined" && Notification.permission === "default") {
                  void Notification.requestPermission();
                }
              }}
              label={t("settings.downloads.desktopNotification")}
            />
          }
        />
        <SettingsRow
          title={t("settings.downloads.testNotification")}
          desc={t("settings.downloads.testNotificationDesc")}
          control={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleTestNotification()}
            >
              {t("settings.downloads.testNotification")}
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="downloads-bandwidth"
        helpArticle="torrent-controls" helpHeading="bandwidth-throttling"
        className="settings-section--gauge"
        icon={<GaugeIcon />}
        title={t("settings.section.bandwidth")}
        desc={t("settings.downloads.bandwidthDesc")}
      >
        <SettingsRow
          title={t("settings.label.speedUnit")}
          control={
            <select
              className="settings-select"
              value={speedUnit}
              onChange={(e) => {
                const next = e.target.value as SpeedUnit;
                setSpeedUnit(next);
                showToast(
                  next === "bytes"
                    ? t("settings.downloads.speedNowBytes")
                    : next === "bits"
                    ? t("settings.downloads.speedNowBits")
                    : t("settings.downloads.speedNowBinary"),
                  "success",
                );
              }}
              aria-label={t("settings.label.speedUnit")}
            >
              <option value="bytes">{t("settingsPage.speedBytesDecimal")}</option>
              <option value="bits">{t("settingsPage.speedBits")}</option>
              <option value="binary">{t("settingsPage.speedBytesBinary")}</option>
            </select>
          }
        />

        <SettingsRow
          id="setting-download-limit"
          title={t("settings.downloads.limitDownload")}
          control={
            <SettingsSwitch
              checked={speedLimits.downloadEnabled}
              onChange={(checked) => {
                guardSave(setSpeedLimits({ ...speedLimitsRef.current, downloadEnabled: checked }));
              }}
              label={t("settings.downloads.limitDownload")}
            />
          }
        >
          {speedLimits.downloadEnabled && (
            <div className="settings-limit-value">
              <label htmlFor="dl-download-limit" className="sr-only">
                {t("settings.downloads.limitDownload")}
              </label>
              <input
                id="dl-download-limit"
                type="number"
                className="settings-limit-input"
                min="1"
                value={downloadLimitDraft}
                onChange={(e) => {
                  setDownloadLimitDraft(e.target.value);
                  scheduleCommit("downloadLimit", () =>
                    commitDownloadLimit(e.target.value),
                  );
                }}
                onBlur={(e) => commitDownloadLimit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                placeholder={t("settings.downloads.speedPlaceholder")}
              />
              <span className="settings-limit-unit">{t("settings.downloads.kbps")}</span>
            </div>
          )}
        </SettingsRow>

        <SettingsRow
          id="setting-upload-limit"
          title={t("settings.downloads.limitUpload")}
          disabledHint={speedLimits.disableUpload ? t("settings.downloads.disableUpload") : undefined}
          control={
            <SettingsSwitch
              checked={speedLimits.uploadEnabled}
              disabled={speedLimits.disableUpload}
              onChange={(checked) => {
                guardSave(setSpeedLimits({ ...speedLimitsRef.current, uploadEnabled: checked }));
              }}
              label={t("settings.downloads.limitUpload")}
            />
          }
        >
          {speedLimits.uploadEnabled && !speedLimits.disableUpload && (
            <div className="settings-limit-value">
              <label htmlFor="dl-upload-limit" className="sr-only">
                {t("settings.downloads.limitUpload")}
              </label>
              <input
                id="dl-upload-limit"
                type="number"
                className="settings-limit-input"
                min="1"
                value={uploadLimitDraft}
                onChange={(e) => {
                  setUploadLimitDraft(e.target.value);
                  scheduleCommit("uploadLimit", () =>
                    commitUploadLimit(e.target.value),
                  );
                }}
                onBlur={(e) => commitUploadLimit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                placeholder={t("settings.downloads.speedPlaceholder")}
              />
              <span className="settings-limit-unit">{t("settings.downloads.kbps")}</span>
            </div>
          )}
        </SettingsRow>

        <SettingsRow
          title={t("settings.downloads.disableUpload")}
          desc={t("settings.downloads.disableUploadHint")}
          control={
            <SettingsSwitch
              checked={speedLimits.disableUpload}
              onChange={(checked) => {
                guardSave(setSpeedLimits({ ...speedLimitsRef.current, disableUpload: checked }));
              }}
              label={t("settings.downloads.disableUpload")}
            />
          }
        >
          {speedLimits.disableUpload && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const cap = speedLimits.uploadValue > 0 ? speedLimits.uploadValue : 1024;
                guardSave(setSpeedLimits({
                  ...speedLimitsRef.current,
                  uploadEnabled: true,
                  uploadValue: cap,
                  disableUpload: false,
                }));
                showToast(
                  t("settings.downloads.disableUploadCapApplied", { v: cap }),
                  "success",
                );
              }}
            >
              {t("settings.downloads.disableUploadUseCap", {
                v: speedLimits.uploadValue > 0 ? speedLimits.uploadValue : 1024,
              })}
            </Button>
          )}
        </SettingsRow>

        <SettingsRow
          title={t("settings.downloads.seedAfterComplete")}
          desc={t("settings.downloads.seedAfterCompleteDesc")}
          control={
            <SettingsSwitch
              checked={seedAfterComplete}
              onChange={(checked) => {
                guardSave(setSeedConfig(checked));
              }}
              label={t("settings.downloads.seedAfterComplete")}
            />
          }
        >
          <div className="settings-limit-row">
            <label
              htmlFor="dl-seed-ratio"
              className="settings-checkbox-label settings-checkbox-label--fixed"
            >
              <span>{t("settings.downloads.seedRatioLimit")}</span>
            </label>
            <div className="settings-limit-value">
              <input
                id="dl-seed-ratio"
                type="number"
                className="settings-limit-input"
                min="0"
                step="0.1"
                value={seedRatioDraft}
                disabled={!seedAfterComplete}
                onChange={(e) => {
                  setSeedRatioDraft(e.target.value);
                  scheduleCommit("seedRatio", () =>
                    commitSeedRatio(e.target.value),
                  );
                }}
                onBlur={(e) => commitSeedRatio(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                placeholder={t("settings.downloads.seedUnlimited")}
              />
              <span className="settings-limit-unit">×</span>
            </div>
          </div>

          <div className="settings-limit-row">
            <label
              htmlFor="dl-seed-minutes"
              className="settings-checkbox-label settings-checkbox-label--fixed"
            >
              <span>{t("settings.downloads.seedTimeLimit")}</span>
            </label>
            <div className="settings-limit-value">
              <input
                id="dl-seed-minutes"
                type="number"
                className="settings-limit-input"
                min="0"
                value={seedMinutesDraft}
                disabled={!seedAfterComplete}
                onChange={(e) => {
                  setSeedMinutesDraft(e.target.value);
                  scheduleCommit("seedMinutes", () =>
                    commitSeedMinutes(e.target.value),
                  );
                }}
                onBlur={(e) => commitSeedMinutes(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                placeholder={t("settings.downloads.seedUnlimited")}
              />
              <span className="settings-limit-unit">{t("settings.downloads.minutes")}</span>
            </div>
          </div>
          <p className="settings-helper-text">{t("settings.downloads.seedLimitsHint")}</p>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id="downloads-engine"
        helpArticle="downloads" helpHeading="supported-protocols"
        icon={<DownloadIcon />}
        title={t("settings.section.downloadEngine")}
        desc={t("settings.downloads.engineDesc")}
        advanced
      >
        <SettingsRow
          id="setting-multi-connection"
          title={t("settings.downloads.multiConnection")}
          desc={t("settings.downloads.multiConnectionDesc")}
          control={
            <SettingsSwitch
              checked={downloadSettings.multiConnection}
              onChange={(checked) => updateSettings({ multiConnection: checked })}
              label={t("settings.downloads.multiConnection")}
            />
          }
        >
          <div className="settings-limit-row">
            <label
              htmlFor="dl-segment-count"
              className="settings-checkbox-label settings-checkbox-label--fixed"
            >
              <span>{t("settings.downloads.segmentCount")}</span>
            </label>
            <div className="settings-limit-value">
              <input
                id="dl-segment-count"
                type="number"
                className="settings-limit-input"
                min="1"
                max={MAX_SEGMENT_COUNT}
                value={segmentDraft}
                disabled={!downloadSettings.multiConnection}
                onChange={(e) => {
                  setSegmentDraft(e.target.value);
                  scheduleCommit("segmentCount", () =>
                    commitSegmentCount(e.target.value),
                  );
                }}
                onBlur={(e) => commitSegmentCount(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
              <span className="settings-limit-unit">
                {t("settings.downloads.connections")}
              </span>
            </div>
          </div>
        </SettingsRow>

        <SettingsRow
          title={t("settings.downloads.allowInstallers")}
          desc={t("settings.downloads.allowInstallersDesc")}
          control={
            <SettingsSwitch
              checked={downloadSettings.installerOptIn}
              onChange={(checked) => updateSettings({ installerOptIn: checked })}
              label={t("settings.downloads.allowInstallers")}
            />
          }
        />

        <SettingsRow
          layout="stacked"
          title={t("settings.downloads.postActions")}
          desc={t("settings.downloads.postActionsDesc")}
        >
          <PostActionEditor
            actions={downloadSettings.postActions}
            onChange={(next) => updateSettings({ postActions: next })}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id="downloads-blocked"
        className="settings-section--shield"
        icon={<ShieldIcon />}
        title={t("settings.section.blockedDomains")}
        desc={t("settings.downloads.blockedDesc")}
        advanced
      >
        <SettingsRow
          layout="stacked"
          title={
            blockedSourceDomains.length === 0
              ? t("settings.downloads.blockedNone")
              : t("settings.downloads.blockedCount", {
                  count: blockedSourceDomains.length,
                  s: blockedSourceDomains.length === 1 ? "" : "s",
                })
          }
          desc={t("settingsPage.blockedDomains")}
        >
          <div className="settings-control settings-control--narrow">
            <label htmlFor="dl-blocked-domains" className="settings-label">
              {t("settings.section.blockedDomains")}
            </label>
            <textarea
              id="dl-blocked-domains"
              className="settings-input settings-textarea-mono"
              rows={5}
              placeholder={t("settings.blockedDomainsPlaceholder")}
              value={blockedSourceDomains.join("\n")}
              onChange={(e) => {
                setBlockedSourceDomains(
                  e.target.value.split(/\r?\n/).map((line) => line.trim()),
                );
              }}
              spellCheck={false}
            />
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id="downloads-debrid"
        helpArticle="debrid" helpHeading="supported-services"
        icon={<CloudIcon />}
        title={t("settings.section.debrid")}
        desc={t("settings.downloads.debridDesc")}
        advanced
      >
        <SettingsRow
          title={t("settings.debrid.provider")}
          control={
            <select
              value={debridProvider}
              onChange={(e) => {
                setDebridProvider(e.target.value);
              }}
              className="settings-select settings-select--debrid"
              aria-label={t("settings.debrid.provider")}
            >
              <option value="none">{t("settings.debrid.disabled")}</option>
              <option value="alldebrid">{t("settings.debrid.allDebrid")}</option>
              <option value="realdebrid">{t("settings.debrid.realDebrid")}</option>
              <option value="torbox">{t("settings.debrid.torBox")}</option>
            </select>
          }
        />

        {debridProvider !== "none" && (
          <>
            <SettingsRow layout="stacked" title={t("settings.debrid.apiKeyToken")}>
              <div className="settings-debrid-row">
                <label htmlFor="dl-debrid-key" className="sr-only">
                  {t("settings.debrid.apiKeyToken")}
                </label>
                <input
                  id="dl-debrid-key"
                  type={showDebridKey ? "text" : "password"}
                  value={debridDraft}
                  onChange={(e) => {
                    setDebridDraft(e.target.value);
                  }}
                  placeholder={
                    hasSavedDebridKey || debridApiKey
                      ? t("settings.debrid.savedPlaceholder")
                      : t("settings.debrid.apiKeyPlaceholder")
                  }
                  className="settings-input"
                  aria-label={t("settings.debrid.apiKeyToken")}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowDebridKey((v) => !v)}
                  aria-pressed={showDebridKey}
                >
                  {showDebridKey
                    ? t("settings.debrid.hideKey")
                    : t("settings.debrid.showKey")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleSaveDebridKey}
                  disabled={!debridDraft.trim()}
                >
                  {t("mods.source.save")}
                </Button>
                <Button
                  variant="primary"
                  onClick={handleTestDebrid}
                  disabled={testingDebrid || (!debridDraft.trim() && !debridApiKey)}
                >
                  {testingDebrid ? t("settings.debrid.testing") : t("settings.debrid.testConnection")}
                </Button>
              </div>
            </SettingsRow>

            {debridProvider === "alldebrid" && (
              <div className="settings-limit-row settings-limit-row--stack">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCleanupProbes}
                  disabled={cleaningProbes || (!debridDraft.trim() && !debridApiKey)}
                >
                  {cleaningProbes
                    ? t("settings.debrid.testing")
                    : t("settings.debrid.cleanupProbes")}
                </Button>
              </div>
            )}

            <p className="settings-helper-text settings-helper-text--debrid">
              {t("settingsPage.debridUsage")}
            </p>
          </>
        )}
      </SettingsSection>
    </>
  );
}
