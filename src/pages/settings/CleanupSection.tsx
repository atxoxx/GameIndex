import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { Button, ConfirmModal } from "../../components/ui";
import { formatDateTime } from "../../utils/localeFormat";
import { formatSize } from "../../types/game";
import { useSizeUnit } from "../../hooks/useSizeUnit";
import {
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  type CleanupCategory,
  type CleanupPreview,
  type CleanupRunResult,
  type CleanupSettings,
} from "../../types/cleanup";
import { RefreshIcon, TrashIcon } from "./settingsIcons";
import SettingsRow from "./SettingsRow";
import SettingsSection from "./SettingsSection";
import SettingsSwitch from "./SettingsSwitch";

const SAFE_CATEGORIES: readonly CleanupCategory[] = [
  "metadata",
  "storeCache",
  "news",
  "achievements",
];

const CATEGORY_LABEL_KEYS: Record<CleanupCategory, string> = {
  metadata: "settings.diagnostics.cleanup.categoryMetadata",
  storeCache: "settings.diagnostics.cleanup.categoryStore",
  news: "settings.diagnostics.cleanup.categoryNews",
  achievements: "settings.diagnostics.cleanup.categoryAchievements",
  artwork: "settings.diagnostics.cleanup.categoryArtwork",
};

const CATEGORY_DESC_KEYS: Record<CleanupCategory, string> = {
  metadata: "settings.diagnostics.cleanup.categoryMetadataDesc",
  storeCache: "settings.diagnostics.cleanup.categoryStoreDesc",
  news: "settings.diagnostics.cleanup.categoryNewsDesc",
  achievements: "settings.diagnostics.cleanup.categoryAchievementsDesc",
  artwork: "settings.diagnostics.cleanup.categoryArtworkDesc",
};

const CATEGORIES: readonly CleanupCategory[] = [
  "metadata",
  "storeCache",
  "news",
  "achievements",
  "artwork",
];

/**
 * Cache & housekeeping section (Settings → Diagnostics).
 *
 * Reads the same kv-backed preferences the main-process scheduler uses, so the
 * automatic sweep and a manual run always agree on the retention window. The
 * manual path is preview-first: the dialog lists each eligible bucket with its
 * size and count, and only the safe caches start ticked.
 */
export default function CleanupSection() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const { unit } = useSizeUnit();

  const [settings, setSettings] = useState<CleanupSettings | null>(null);
  const [retentionDraft, setRetentionDraft] = useState(
    String(DEFAULT_RETENTION_DAYS),
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selected, setSelected] = useState<Set<CleanupCategory>>(new Set());
  const [running, setRunning] = useState(false);

  const applySettings = useCallback((next: CleanupSettings) => {
    setSettings(next);
    setRetentionDraft(String(next.retentionDays));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await invoke<CleanupSettings>("get_cleanup_settings");
      applySettings(next);
    } catch (error) {
      showToast(
        t("settings.diagnostics.cleanup.loadFailed", { error: String(error) }),
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [applySettings, showToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(
    async (patch: { retentionDays?: number; auto?: boolean }) => {
      setSaving(true);
      try {
        const next = await invoke<CleanupSettings>("save_cleanup_settings", patch);
        applySettings(next);
      } catch (error) {
        showToast(
          t("settings.diagnostics.cleanup.saveFailed", { error: String(error) }),
          "error",
        );
      } finally {
        setSaving(false);
      }
    },
    [applySettings, showToast, t],
  );

  const commitRetention = useCallback(() => {
    const parsed = Number.parseInt(retentionDraft, 10);
    const clamped = Number.isFinite(parsed)
      ? Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, parsed))
      : DEFAULT_RETENTION_DAYS;
    setRetentionDraft(String(clamped));
    if (clamped !== settings?.retentionDays) void save({ retentionDays: clamped });
  }, [retentionDraft, save, settings?.retentionDays]);

  const draftRetentionDays = useCallback(() => {
    const parsed = Number.parseInt(retentionDraft, 10);
    if (!Number.isFinite(parsed)) return DEFAULT_RETENTION_DAYS;
    return Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, parsed));
  }, [retentionDraft]);

  const openPreview = useCallback(async () => {
    setPreviewing(true);
    try {
      const next = await invoke<CleanupPreview>("scan_app_cleanup", {
        retentionDays: draftRetentionDays(),
      });
      setPreview(next);
      const hasDeferred = CATEGORIES.some(
        (category) => (next.categories[category].deferredCount ?? 0) > 0,
      );
      if (next.totalCount === 0 && !hasDeferred) {
        showToast(t("settings.diagnostics.cleanup.nothing"), "info");
        return;
      }
      const initial = new Set<CleanupCategory>();
      for (const category of SAFE_CATEGORIES) {
        if (next.categories[category].count > 0) initial.add(category);
      }
      setSelected(initial);
      setDialogOpen(true);
    } catch (error) {
      showToast(
        t("settings.diagnostics.cleanup.scanFailed", { error: String(error) }),
        "error",
      );
    } finally {
      setPreviewing(false);
    }
  }, [draftRetentionDays, showToast, t]);

  const toggleCategory = useCallback((category: CleanupCategory) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(category)) {
        // Keep at least one bucket selected so the confirm button is never a
        // silent no-op.
        if (next.size <= 1) {
          showToast(t("settings.diagnostics.cleanup.lastCategory"), "warning");
          return previous;
        }
        next.delete(category);
      } else {
        next.add(category);
      }
      return next;
    });
  }, [showToast, t]);

  const runSelected = useCallback(async () => {
    if (selected.size === 0) return;
    setRunning(true);
    try {
      const result = await invoke<CleanupRunResult>("run_app_cleanup", {
        categories: [...selected],
        retentionDays: preview?.retentionDays ?? settings?.retentionDays,
      });
      setDialogOpen(false);
      setPreview(null);
      showToast(
        t("settings.diagnostics.cleanup.cleaned", {
          size: formatSize(result.totalBytes, unit, language),
          count: result.totalCount,
        }),
        "success",
      );
      if (result.errors.length > 0) {
        showToast(
          t("settings.diagnostics.cleanup.partial", { count: result.errors.length }),
          "warning",
        );
      }
      await load();
    } catch (error) {
      showToast(
        t("settings.diagnostics.cleanup.cleanFailed", { error: String(error) }),
        "error",
      );
    } finally {
      setRunning(false);
    }
  }, [language, load, preview?.retentionDays, selected, settings?.retentionDays, showToast, t, unit]);

  const lastRun = settings?.lastRun ?? null;
  const selectedBytes = useMemo(() => {
    if (!preview) return 0;
    let bytes = 0;
    for (const category of selected) bytes += preview.categories[category].bytes;
    return bytes;
  }, [preview, selected]);
  const selectedCount = useMemo(() => {
    if (!preview) return 0;
    let count = 0;
    for (const category of selected) count += preview.categories[category].count;
    return count;
  }, [preview, selected]);

  return (
    <>
      <SettingsSection
        id="diagnostics-cleanup"
        helpArticle="disk-cleanup"
        icon={<TrashIcon />}
        title={t("settings.diagnostics.cleanup.title")}
        desc={t("settings.diagnostics.cleanup.desc")}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void openPreview()}
            leftIcon={<RefreshIcon />}
            isLoading={previewing}
            disabled={loading || saving}
          >
            {t("settings.diagnostics.cleanup.preview")}
          </Button>
        }
      >
        <SettingsRow
          id="setting-cleanup-auto"
          title={t("settings.diagnostics.cleanup.auto")}
          desc={t("settings.diagnostics.cleanup.autoDesc")}
          control={
            <SettingsSwitch
              checked={settings?.auto ?? true}
              onChange={(checked) => void save({ auto: checked })}
              disabled={loading || saving}
              label={t("settings.diagnostics.cleanup.auto")}
            />
          }
        />

        <SettingsRow
          id="setting-cleanup-retention"
          title={t("settings.diagnostics.cleanup.retention")}
          desc={t("settings.diagnostics.cleanup.retentionDesc")}
          control={
            <div className="settings-limit-value">
              <input
                type="number"
                className="settings-limit-input"
                min={MIN_RETENTION_DAYS}
                max={MAX_RETENTION_DAYS}
                value={retentionDraft}
                disabled={loading || saving}
                onChange={(event) => setRetentionDraft(event.target.value)}
                onBlur={commitRetention}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
                aria-label={t("settings.diagnostics.cleanup.retention")}
              />
              <span className="settings-limit-unit">
                {t("settings.diagnostics.cleanup.days")}
              </span>
            </div>
          }
        />

        <SettingsRow
          id="setting-cleanup-last-run"
          title={t("settings.diagnostics.cleanup.lastRun")}
          desc={
            lastRun
              ? t("settings.diagnostics.cleanup.lastRunDetail", {
                  size: formatSize(lastRun.totalBytes, unit, language),
                  count: lastRun.totalCount,
                  trigger: t(
                    lastRun.trigger === "manual"
                      ? "settings.diagnostics.cleanup.triggerManual"
                      : "settings.diagnostics.cleanup.triggerAuto",
                  ),
                })
              : t("settings.diagnostics.cleanup.lastRunNone")
          }
          control={
            <span className="cleanup-last-run">
              {lastRun ? formatDateTime(lastRun.at, language) : "—"}
            </span>
          }
        />
      </SettingsSection>

      <ConfirmModal
        open={dialogOpen}
        title={t("settings.diagnostics.cleanup.dialogTitle")}
        message={
          preview ? (
            <div className="cleanup-preview">
              <p className="cleanup-preview-intro">
                {t("settings.diagnostics.cleanup.dialogMessage", {
                  size: formatSize(preview.totalBytes, unit, language),
                })}
              </p>
              <div className="cleanup-preview-list">
                {CATEGORIES.map((category) => {
                  const info = preview.categories[category];
                  const disabled = info.count === 0;
                  return (
                    <label
                      key={category}
                      className={`cleanup-preview-row${disabled ? " is-empty" : ""}`}
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(category)}
                        disabled={disabled}
                        onChange={() => toggleCategory(category)}
                      />
                      <span className="cleanup-preview-text">
                        <span className="cleanup-preview-name">
                          {t(CATEGORY_LABEL_KEYS[category])}
                        </span>
                        <span className="cleanup-preview-desc">
                          {t(CATEGORY_DESC_KEYS[category])}
                        </span>
                        {(info.deferredCount ?? 0) > 0 && (
                          <span className="cleanup-preview-deferred">
                            {t("settings.diagnostics.cleanup.categoryGrace", {
                              count: info.deferredCount,
                            })}
                          </span>
                        )}
                      </span>
                      <span className="cleanup-preview-size">
                        {formatSize(info.bytes, unit, language)}
                        <span className="cleanup-preview-count">
                          {t("settings.diagnostics.cleanup.itemCount", {
                            count: info.count,
                          })}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="cleanup-preview-total">
                {t("settings.diagnostics.cleanup.selectedTotal", {
                  size: formatSize(selectedBytes, unit, language),
                  count: selectedCount,
                })}
              </p>
            </div>
          ) : null
        }
        confirmLabel="settings.diagnostics.cleanup.clean"
        cancelLabel="common.cancel"
        busy={running}
        confirmDisabled={selected.size === 0}
        onConfirm={() => void runSelected()}
        onCancel={() => {
          setDialogOpen(false);
          setPreview(null);
        }}
      />
    </>
  );
}
