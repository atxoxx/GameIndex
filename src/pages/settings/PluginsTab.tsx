import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { Button, ConfirmModal } from "../../components/ui";
import SettingsSection from "./SettingsSection";
import PluginsBulkImportModal, {
  type BulkSkippedFile,
} from "./PluginsBulkImportModal";
import { ListIcon, PluginIcon } from "./settingsIcons";
import { formatBytesShort } from "../../types/download";
import type {
  PluginBulkToggleResult,
  PluginCandidate,
  PluginConfigField,
  PluginInfo,
  PluginRawResult,
} from "../../types/plugins";

/** Date formatter cached per language: `Intl.DateTimeFormat` construction
 *  is the expensive part, and it ran once per plugin row per render. */
let importedDateCache: {
  language: string;
  formatter: Intl.DateTimeFormat | null;
} | null = null;

function formatImportedDate(unixSeconds: number, language: string): string {
  if (!importedDateCache || importedDateCache.language !== language) {
    let formatter: Intl.DateTimeFormat | null = null;
    try {
      formatter = new Intl.DateTimeFormat(language, { dateStyle: "medium" });
    } catch {
      formatter = null;
    }
    importedDateCache = { language, formatter };
  }
  return importedDateCache.formatter
    ? importedDateCache.formatter.format(new Date(unixSeconds * 1000))
    : String(unixSeconds);
}

/**
 * PluginsTab — manage download-search plugins.
 *
 * A plugin is a `.js` file the user imports from disk. Importing only
 * reads + validates the file (`plugins_import_file`); the result is
 * shown in a trust-gate card (metadata, source URL, SHA-256, and a
 * plain-language warning) before `plugins_install` actually writes and
 * enables it. The installed list supports enable/disable, remove, and
 * surfaces any runtime `lastError` the backend recorded.
 */
export default function PluginsTab() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();

  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Import flow
  const [scanning, setScanning] = useState(false);
  const [candidate, setCandidate] = useState<PluginCandidate | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);

  // Bulk import flow
  const [bulkScanning, setBulkScanning] = useState(false);
  const [bulkCandidates, setBulkCandidates] = useState<PluginCandidate[]>([]);
  const [bulkSkipped, setBulkSkipped] = useState<BulkSkippedFile[]>([]);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);

  // Per-row busy states so toggles/remove don't double-fire.
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PluginInfo | null>(null);
  const [pendingBulkToggle, setPendingBulkToggle] = useState<boolean | null>(null);
  // Busy state for the bulk enable/disable-all header controls.
  const [bulkBusy, setBulkBusy] = useState(false);

  const loadPlugins = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const list = await invoke<PluginInfo[]>("plugins_list");
      if (Array.isArray(list)) setPlugins(list);
    } catch (e) {
      console.error("[PluginsTab] plugins_list failed:", e);
      setListError(String(e));
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const handleImport = async () => {
    try {
      const picked = await open({
        multiple: false,
        directory: false,
        title: t("settings.plugins.importDialogTitle"),
        filters: [{ name: t("settings.plugins.jsFilterName"), extensions: ["js"] }],
      });
      if (!picked || typeof picked !== "string") return;
      setScanning(true);
      setImportError(null);
      const c = await invoke<PluginCandidate>("plugins_import_file", { path: picked });
      setCandidate(c);
    } catch (e) {
      console.error("[PluginsTab] plugins_import_file failed:", e);
      setImportError(String(e));
      setCandidate(null);
    } finally {
      setScanning(false);
    }
  };

  const handleBulkImport = async () => {
    let picked: string | string[] | null;
    try {
      picked = await open({
        multiple: true,
        directory: false,
        title: t("settings.plugins.bulkDialogTitle"),
        filters: [{ name: t("settings.plugins.jsFilterName"), extensions: ["js"] }],
      });
    } catch (e) {
      console.error("[PluginsTab] bulk file picker failed:", e);
      showToast(t("settings.plugins.importError", { error: String(e) }), "error");
      return;
    }
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    if (paths.length === 0) return;

    setBulkScanning(true);
    const candidates: PluginCandidate[] = [];
    const skipped: BulkSkippedFile[] = [];
    for (const path of paths) {
      try {
        const c = await invoke<PluginCandidate>("plugins_import_file", { path });
        candidates.push(c);
      } catch (e) {
        console.error(`[PluginsTab] bulk import ${path} failed:`, e);
        skipped.push({ path, error: String(e) });
      }
    }
    setBulkScanning(false);

    if (candidates.length === 0) {
      showToast(t("settings.plugins.bulkAllFailed"), "error");
      return;
    }
    setBulkCandidates(candidates);
    setBulkSkipped(skipped);
    setBulkModalOpen(true);
  };

  const handleBulkInstalled = (installed: number, failed: number) => {
    setBulkModalOpen(false);
    if (failed > 0) {
      // Report failures even when nothing installed — the modal closing is
      // not feedback, and staying silent reads as success.
      showToast(
        t("settings.plugins.bulkPartialToast", { installed, failed }),
        installed > 0 ? "warning" : "error",
      );
    } else if (installed > 0) {
      showToast(
        t("settings.plugins.bulkDoneToast", { count: installed }),
        "success",
      );
    }
    if (installed > 0) void loadPlugins();
  };

  const handleCancelImport = () => {
    setCandidate(null);
    setImportError(null);
  };

  const handleInstall = async () => {
    if (!candidate) return;
    setInstalling(true);
    setImportError(null);
    try {
      await invoke("plugins_install", { candidate });
      setCandidate(null);
      setCopiedHash(false);
      showToast(t("settings.plugins.installedToast", { name: candidate.name }), "success");
      await loadPlugins();
    } catch (e) {
      console.error("[PluginsTab] plugins_install failed:", e);
      setImportError(String(e));
    } finally {
      setInstalling(false);
    }
  };

  const handleToggle = async (plugin: PluginInfo) => {
    setBusyId(plugin.id);
    try {
      await invoke("plugins_toggle", { id: plugin.id });
      setPlugins((prev) =>
        prev.map((p) => (p.id === plugin.id ? { ...p, enabled: !p.enabled } : p)),
      );
    } catch (e) {
      console.error("[PluginsTab] plugins_toggle failed:", e);
      showToast(t("settings.plugins.toggleError", { error: String(e) }), "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleBulkToggle = async (enabled: boolean) => {
    setBulkBusy(true);
    try {
      const res = await invoke<PluginBulkToggleResult>("plugins_set_all_enabled", {
        enabled,
      });
      if (res.failed.length > 0) {
        showToast(
          t("settings.plugins.bulkFailedToast", {
            count: res.failed.length,
            error: res.failed.join(", "),
          }),
          "warning",
        );
      } else {
        showToast(
          enabled
            ? t("settings.plugins.enabledAllToast")
            : t("settings.plugins.disabledAllToast"),
          "success",
        );
      }
      await loadPlugins();
    } catch (e) {
      console.error("[PluginsTab] plugins_set_all_enabled failed:", e);
      showToast(t("settings.plugins.bulkToggleError", { error: String(e) }), "error");
    } finally {
      setBulkBusy(false);
    }
  };

  const handleRemove = async (plugin: PluginInfo) => {
    setBusyId(plugin.id);
    try {
      await invoke("plugins_remove", { id: plugin.id });
      setPlugins((prev) => prev.filter((p) => p.id !== plugin.id));
      showToast(t("settings.plugins.removedToast", { name: plugin.name }), "success");
    } catch (e) {
      console.error("[PluginsTab] plugins_remove failed:", e);
      showToast(t("settings.plugins.removeError", { error: String(e) }), "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedHash(true);
      window.setTimeout(() => setCopiedHash(false), 1200);
    } catch {
      // Clipboard unavailable — nothing to show, the hash stays visible.
    }
  };

  const isDuplicate = candidate != null && plugins.some((p) => p.id === candidate.id);
  const hashLabel = (hash: string) =>
    hash.length > 24 ? `${hash.slice(0, 16)}…${hash.slice(-8)}` : hash;

  const allEnabled = useMemo(
    () => plugins.length > 0 && plugins.every((p) => p.enabled),
    [plugins],
  );
  const anyEnabled = useMemo(
    () => plugins.some((p) => p.enabled),
    [plugins],
  );

  const categoryBadge = (cat?: string) => {
    switch ((cat ?? "").toLowerCase()) {
      case "console":
        return { label: t("settings.plugins.categoryConsole"), cls: "console" };
      case "hybrid":
      case "both":
        return { label: t("settings.plugins.categoryHybrid"), cls: "hybrid" };
      default:
        return { label: t("settings.plugins.categoryPc"), cls: "pc" };
    }
  };

  return (
    <>
      {/* ── Standing download-risk disclaimer (only once a plugin exists) ── */}
      {plugins.length > 0 && (
        <div className="settings-plugins-risk" role="status">
          <span className="settings-plugins-risk-icon" aria-hidden>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </span>
          <div className="settings-plugins-risk-text">
            <h3 className="settings-plugins-risk-title">
              {t("settings.plugins.downloadRiskTitle")}
            </h3>
            <p className="settings-plugins-risk-body">
              {t("settings.plugins.downloadRiskBody")}
            </p>
          </div>
        </div>
      )}

      {/* ── Import + trust gate ─────────────────────────────────────────── */}
      <SettingsSection
        id="plugins-import"
        helpArticle="plugins" helpHeading="installing-a-plugin"
        className="settings-section--plugins"
        icon={<PluginIcon />}
        title={t("settings.section.pluginsImport")}
        desc={t("settings.plugins.importDesc")}
      >
        <div className="settings-card">
          {!candidate ? (
            <>
              <div className="settings-plugins-import-row">
                <div className="settings-plugins-import-buttons">
                  <Button
                    variant="secondary"
                    onClick={handleImport}
                    isLoading={scanning}
                    leftIcon={
                      !scanning ? (
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden
                        >
                          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                          <polyline points="17 8 12 3 7 8" />
                          <line x1="12" y1="3" x2="12" y2="15" />
                        </svg>
                      ) : undefined
                    }
                  >
                    {t("settings.plugins.import")}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={handleBulkImport}
                    isLoading={bulkScanning}
                    leftIcon={
                      !bulkScanning ? (
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden
                        >
                          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                          <circle cx="9" cy="7" r="4" />
                          <line x1="19" y1="8" x2="19" y2="14" />
                          <line x1="22" y1="11" x2="16" y2="11" />
                        </svg>
                      ) : undefined
                    }
                  >
                    {t("settings.plugins.bulkImport")}
                  </Button>
                </div>
                <p className="settings-helper-text">{t("settings.plugins.importHint")}</p>
              </div>
              {importError && (
                <p className="settings-plugins-error" role="alert">
                  {t("settings.plugins.importError", { error: importError })}
                </p>
              )}
            </>
          ) : (
            <div className="settings-plugins-gate" aria-label={candidate.name}>
              <div className="settings-plugins-gate-head">
                <span className="settings-plugins-gate-icon" aria-hidden>
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </span>
                <div className="settings-plugins-gate-head-text">
                  <h3 className="settings-plugins-gate-title">
                    {t("settings.plugins.warningTitle")}
                  </h3>
                  <p className="settings-plugins-gate-warning">
                    {t("settings.plugins.securityWarning")}
                  </p>
                </div>
              </div>

              <dl className="settings-plugins-gate-meta">
                <div className="settings-plugins-gate-meta-item">
                  <dt>{t("settings.plugins.name")}</dt>
                  <dd>{candidate.name}</dd>
                </div>
                <div className="settings-plugins-gate-meta-item">
                  <dt>{t("settings.plugins.version")}</dt>
                  <dd>{candidate.version || "—"}</dd>
                </div>
                <div className="settings-plugins-gate-meta-item">
                  <dt>{t("settings.plugins.author")}</dt>
                  <dd>{candidate.author || "—"}</dd>
                </div>
                <div className="settings-plugins-gate-meta-item settings-plugins-gate-meta-item--full">
                  <dt>{t("settings.plugins.source")}</dt>
                  <dd className="settings-plugins-source">
                    {candidate.sourceUrl || "—"}
                  </dd>
                </div>
                {candidate.description && (
                  <div className="settings-plugins-gate-meta-item settings-plugins-gate-meta-item--full">
                    <dt>{t("settings.plugins.description")}</dt>
                    <dd>{candidate.description}</dd>
                  </div>
                )}
                <div className="settings-plugins-gate-meta-item settings-plugins-gate-meta-item--full">
                  <dt>{t("settings.plugins.hash")}</dt>
                  <dd>
                    <button
                      type="button"
                      className={`settings-plugins-hash${copiedHash ? " copied" : ""}`}
                      title={candidate.fileHash}
                      onClick={() => void handleCopyHash(candidate.fileHash)}
                    >
                      {copiedHash ? t("settings.plugins.copied") : hashLabel(candidate.fileHash)}
                    </button>
                  </dd>
                </div>
              </dl>

              {isDuplicate && (
                <p className="settings-plugins-gate-note" role="status">
                  {t("settings.plugins.duplicate")}
                </p>
              )}
              {importError && (
                <p className="settings-plugins-error" role="alert">
                  {t("settings.plugins.importError", { error: importError })}
                </p>
              )}

              <div className="settings-plugins-gate-actions">
                <Button variant="ghost" onClick={handleCancelImport} disabled={installing}>
                  {t("common.cancel")}
                </Button>
                <Button
                  variant="primary"
                  onClick={handleInstall}
                  isLoading={installing}
                  leftIcon={
                    !installing ? (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    ) : undefined
                  }
                >
                  {t("settings.plugins.install")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </SettingsSection>

      {/* ── Installed plugins ───────────────────────────────────────────── */}
      <SettingsSection
        id="plugins-installed"
        helpArticle="plugins" helpHeading="managing-installed-plugins"
        className="settings-section--plugins"
        icon={<ListIcon />}
        title={t("settings.section.pluginsInstalled")}
        desc={t("settings.plugins.installedDesc")}
        actions={
          plugins.length > 0 ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPendingBulkToggle(true)}
                disabled={bulkBusy || allEnabled}
              >
                {t("settings.plugins.enableAll")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPendingBulkToggle(false)}
                disabled={bulkBusy || !anyEnabled}
              >
                {t("settings.plugins.disableAll")}
              </Button>
            </>
          ) : undefined
        }
      >
        {loadingList ? (
          <div className="settings-plugins-empty">
            <p>{t("settings.plugins.loading")}</p>
          </div>
        ) : listError ? (
          <div className="settings-plugins-empty">
            <p className="settings-plugins-error" role="alert">
              {t("settings.plugins.listError", { error: listError })}
            </p>
            <Button variant="secondary" size="sm" onClick={loadPlugins}>
              {t("settings.plugins.retry")}
            </Button>
          </div>
        ) : plugins.length === 0 ? (
          <div className="settings-plugins-empty">
            <span className="settings-plugins-empty-icon" aria-hidden>
              <PluginIcon />
            </span>
            <p>{t("settings.plugins.empty")}</p>
          </div>
        ) : (
          <div className="settings-plugins-list">
            {plugins.map((plugin) => (
              <div className="settings-plugins-item" key={plugin.id}>
                <div className="settings-plugins-item-main">
                  <div className="settings-plugins-item-info">
                    <div className="settings-plugins-item-title">
                      <span className="settings-plugins-item-name">{plugin.name}</span>
                      {plugin.version && (
                        <span className="settings-plugins-item-version">
                          v{plugin.version}
                        </span>
                      )}
                      <span
                        className={`settings-plugins-item-badge settings-plugins-item-badge--${
                          categoryBadge(plugin.platformCategory).cls
                        }`}
                      >
                        {categoryBadge(plugin.platformCategory).label}
                      </span>
                    </div>
                    <div className="settings-plugins-item-sub">
                      {plugin.author
                        ? `${t("settings.plugins.author")}: ${plugin.author}`
                        : ""}
                      {plugin.author && plugin.importedAt > 0 ? " · " : ""}
                      {plugin.importedAt > 0
                        ? t("settings.plugins.importedOn", {
                            date: formatImportedDate(plugin.importedAt, language),
                          })
                        : ""}
                    </div>
                    {plugin.lastError && (
                      <p className="settings-plugins-item-error" role="status">
                        {t("settings.plugins.lastError", { error: plugin.lastError })}
                      </p>
                    )}
                  </div>
                  <div className="settings-plugins-item-actions">
                    <label className="settings-plugins-toggle">
                      <span className="settings-plugins-toggle-switch">
                        <input
                          type="checkbox"
                          aria-label={t("settings.plugins.toggleAria", { name: plugin.name })}
                          checked={plugin.enabled}
                          disabled={busyId === plugin.id}
                          onChange={() => void handleToggle(plugin)}
                        />
                        <span className="settings-plugins-toggle-track" aria-hidden>
                          <span className="settings-plugins-toggle-thumb" />
                        </span>
                      </span>
                      <span
                        className={`settings-plugins-toggle-state${
                          plugin.enabled ? " enabled" : ""
                        }`}
                      >
                        {plugin.enabled
                          ? t("settings.plugins.enabled")
                          : t("settings.plugins.disabled")}
                      </span>
                    </label>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setPendingRemove(plugin)}
                      disabled={busyId === plugin.id}
                      leftIcon={
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden
                        >
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      }
                    >
                      {t("settings.plugins.remove")}
                    </Button>
                  </div>
                </div>
                <PluginExtras plugin={plugin} />
              </div>
            ))}
          </div>
        )}
      </SettingsSection>

      <ConfirmModal
        open={pendingRemove !== null}
        title={t("settings.plugins.removeConfirmTitle", { name: pendingRemove?.name ?? "" })}
        message={t("settings.plugins.removeConfirmMessage")}
        confirmLabel={t("settings.plugins.remove")}
        confirmVariant="danger"
        onConfirm={() => {
          const target = pendingRemove;
          setPendingRemove(null);
          if (target) void handleRemove(target);
        }}
        onCancel={() => setPendingRemove(null)}
      />

      <ConfirmModal
        open={pendingBulkToggle !== null}
        title={t(
          pendingBulkToggle
            ? "settings.plugins.enableAllConfirmTitle"
            : "settings.plugins.disableAllConfirmTitle",
        )}
        message={t("settings.plugins.bulkConfirmMessage")}
        confirmLabel={
          pendingBulkToggle
            ? t("settings.plugins.enableAll")
            : t("settings.plugins.disableAll")
        }
        onConfirm={() => {
          const enabled = pendingBulkToggle;
          setPendingBulkToggle(null);
          if (enabled !== null) void handleBulkToggle(enabled);
        }}
        onCancel={() => setPendingBulkToggle(null)}
      />

      {/* ── Bulk import review modal ────────────────────────────────────
          Mounted only while open; the modal resets its selection in an
          open-keyed effect, so a fresh mount matches the old always-on one. */}
      {bulkModalOpen && (
        <PluginsBulkImportModal
          open={bulkModalOpen}
          candidates={bulkCandidates}
          skipped={bulkSkipped}
          onClose={() => setBulkModalOpen(false)}
          onInstalled={handleBulkInstalled}
        />
      )}
    </>
  );
}

/**
 * PluginExtras — the per-plugin collapsible configuration form and the
 * "Test search" probe. Rendered once per installed plugin under its row.
 *
 * Config values are write-only from the UI's perspective: the backend
 * exposes which keys are stored (`plugins_config_status`) but never
 * returns a stored secret, so inputs always start empty and only the
 * "set / not set" state is shown.
 *
 * Memoized on the plugin object: toggling/removing one row replaces only
 * that row's object, so every other plugin's extras (config forms, test
 * probe, discard modal) skip the re-render.
 */
const PluginExtras = memo(function PluginExtras({ plugin }: { plugin: PluginInfo }) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();

  const configFields: PluginConfigField[] = plugin.manifest?.config ?? [];
  const hasConfig = configFields.length > 0;

  const [configOpen, setConfigOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);

  // Config state — `status` is key -> has a stored value.
  const [status, setStatus] = useState<Record<string, boolean> | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [showDiscardConfig, setShowDiscardConfig] = useState(false);

  const hasDirtyConfig = Object.values(drafts).some((value) => value.trim().length > 0);
  useEffect(() => {
    if (!hasDirtyConfig) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDirtyConfig]);

  // Test-search state.
  const [query, setQuery] = useState("");
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<PluginRawResult[] | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const s = await invoke<Record<string, boolean>>("plugins_config_status", {
        id: plugin.id,
      });
      setStatus(s && typeof s === "object" ? s : {});
    } catch (e) {
      console.error("[PluginsTab] plugins_config_status failed:", e);
      setStatus({});
    } finally {
      setStatusLoading(false);
    }
  }, [plugin.id]);

  const toggleConfig = () => {
    const next = !configOpen;
    if (!next && hasDirtyConfig) {
      setShowDiscardConfig(true);
      return;
    }
    setConfigOpen(next);
    if (next && status === null) void loadStatus();
  };

  const handleSave = async (field: PluginConfigField) => {
    const value = (drafts[field.key] ?? "").trim();
    if (!value) return;
    setBusyKey(field.key);
    try {
      await invoke("plugins_set_config", {
        id: plugin.id,
        key: field.key,
        value,
      });
      setStatus((prev) => ({ ...(prev ?? {}), [field.key]: true }));
      setDrafts((prev) => ({ ...prev, [field.key]: "" }));
      showToast(
        t("settings.plugins.configSavedToast", { label: field.label || field.key }),
        "success",
      );
    } catch (e) {
      console.error("[PluginsTab] plugins_set_config failed:", e);
      showToast(t("settings.plugins.configError", { error: String(e) }), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleClear = async (field: PluginConfigField) => {
    setBusyKey(field.key);
    try {
      await invoke("plugins_clear_config", { id: plugin.id, key: field.key });
      setStatus((prev) => ({ ...(prev ?? {}), [field.key]: false }));
      setDrafts((prev) => ({ ...prev, [field.key]: "" }));
      showToast(
        t("settings.plugins.configClearedToast", { label: field.label || field.key }),
        "success",
      );
    } catch (e) {
      console.error("[PluginsTab] plugins_clear_config failed:", e);
      showToast(t("settings.plugins.configError", { error: String(e) }), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleTest = async () => {
    const q = query.trim();
    if (!q) return;
    setTesting(true);
    setTestError(null);
    setResults(null);
    try {
      const res = await invoke<PluginRawResult[]>("plugins_test_search", {
        id: plugin.id,
        query: q,
      });
      setResults(Array.isArray(res) ? res : []);
    } catch (e) {
      console.error("[PluginsTab] plugins_test_search failed:", e);
      setTestError(String(e));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="settings-plugins-extras">
      <div className="settings-plugins-extras-toggles">
        {hasConfig && (
          <button
            type="button"
            className="settings-plugins-extras-toggle"
            aria-expanded={configOpen}
            onClick={toggleConfig}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`settings-plugins-extras-caret${configOpen ? " open" : ""}`}
              aria-hidden
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
            {t("settings.plugins.configTitle")}
          </button>
        )}
        <button
          type="button"
          className="settings-plugins-extras-toggle"
          aria-expanded={testOpen}
          onClick={() => setTestOpen((v) => !v)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`settings-plugins-extras-caret${testOpen ? " open" : ""}`}
            aria-hidden
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
          {t("settings.plugins.testTitle")}
        </button>
      </div>

      {hasConfig && configOpen && (
        <div className="settings-plugins-config">
          {statusLoading ? (
            <p className="settings-helper-text">
              {t("settings.plugins.configLoading")}
            </p>
          ) : (
            <div className="settings-plugins-config-fields">
              {configFields.map((field) => {
                const isSet = status?.[field.key] ?? false;
                const isRevealed = !!revealed[field.key];
                const busy = busyKey === field.key;
                return (
                  <div className="settings-plugins-config-field" key={field.key}>
                    <div className="settings-plugins-config-label">
                      <span className="settings-plugins-config-label-text">
                        {field.label || field.key}
                      </span>
                      {field.required && (
                        <span className="settings-plugins-config-required">
                          {t("settings.plugins.configRequired")}
                        </span>
                      )}
                      <span
                        className={`settings-plugins-config-status${
                          isSet ? " set" : ""
                        }`}
                      >
                        {isSet
                          ? t("settings.plugins.configSet")
                          : t("settings.plugins.configNotSet")}
                      </span>
                    </div>
                    {field.description && (
                      <p className="settings-plugins-config-desc">
                        {field.description}
                      </p>
                    )}
                    <div className="settings-plugins-config-input-row">
                      <input
                        aria-label={field.label || field.key}
                        type={field.secret && !isRevealed ? "password" : "text"}
                        className="settings-plugins-config-input"
                        value={drafts[field.key] ?? ""}
                        placeholder={field.placeholder ?? ""}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }))
                        }
                      />
                      {field.secret && (
                        <button
                          type="button"
                          className="settings-plugins-config-reveal"
                          onClick={() =>
                            setRevealed((prev) => ({
                              ...prev,
                              [field.key]: !prev[field.key],
                            }))
                          }
                        >
                          {isRevealed
                            ? t("settings.plugins.configHideSecret")
                            : t("settings.plugins.configShowSecret")}
                        </button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        isLoading={busy}
                        disabled={busy || !(drafts[field.key] ?? "").trim()}
                        onClick={() => void handleSave(field)}
                      >
                        {t("settings.plugins.configSave")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy || !isSet}
                        onClick={() => void handleClear(field)}
                      >
                        {t("settings.plugins.configClear")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {testOpen && (
        <div className="settings-plugins-test">
          <div className="settings-plugins-test-row">
            <input
              aria-label={t("settings.plugins.testAria")}
              type="text"
              className="settings-plugins-test-input"
              value={query}
              placeholder={t("settings.plugins.testPlaceholder")}
              autoComplete="off"
              spellCheck={false}
              disabled={testing}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleTest();
              }}
            />
            <Button
              variant="secondary"
              size="sm"
              isLoading={testing}
              disabled={testing || !query.trim()}
              onClick={() => void handleTest()}
            >
              {t("settings.plugins.testRun")}
            </Button>
          </div>

          {testError && (
            <p className="settings-plugins-error" role="alert">
              {t("settings.plugins.testError", { error: testError })}
            </p>
          )}

          {testing ? (
            <p className="settings-helper-text">{t("settings.plugins.testing")}</p>
          ) : testError ? null : results === null ? (
            <p className="settings-helper-text">{t("settings.plugins.testIdle")}</p>
          ) : results.length === 0 ? (
            <p className="settings-helper-text">
              {t("settings.plugins.testNoResults")}
            </p>
          ) : (
            <>
              <p className="settings-plugins-test-count">
                {t("settings.plugins.testResultCount", { count: results.length })}
              </p>
              <ul className="settings-plugins-test-list">
                {results.map((r, i) => (
                  <li className="settings-plugins-test-item" key={r.id || i}>
                    <span className="settings-plugins-test-title" title={r.title}>
                      {r.title || t("settings.plugins.testUntitled")}
                    </span>
                    <span className="settings-plugins-test-meta">
                      {(r.size || r.sizeBytes) && (
                        <span className="settings-plugins-test-size">
                          {r.size || formatBytesShort(r.sizeBytes, undefined, language)}
                        </span>
                      )}
                      {r.platform && (
                        <span className="settings-plugins-test-platform">
                          {r.platform}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {/* One ConfirmModal per installed plugin: only mount the one whose
          discard prompt is actually showing. */}
      {showDiscardConfig && (
        <ConfirmModal
          open={showDiscardConfig}
          title={t("settings.plugins.discardConfigTitle")}
          message={t("settings.plugins.discardConfigMessage")}
          confirmLabel={t("settings.plugins.configClear")}
          onConfirm={() => {
            setDrafts({});
            setShowDiscardConfig(false);
            setConfigOpen(false);
          }}
          onCancel={() => setShowDiscardConfig(false)}
        />
      )}
    </div>
  );
});
