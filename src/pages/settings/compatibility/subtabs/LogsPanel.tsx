import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, FileText, Loader2, RefreshCw } from "lucide-react";
import { useLanguage } from "../../../../context/LanguageContext";
import { useToast } from "../../../../context/ToastContext";
import { Badge, Button } from "../../../../components/ui";
import { copyTextToClipboard } from "../../../../utils/clipboard";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { formatBytes } from "../types";

/** Mirrors `WineLogSummary` in `electron/main/features/compatibility/logs.ts`. */
interface WineLogSummary {
  gameId: string | null;
  gameTitle: string | null;
  fileName: string;
  logPath: string;
  sizeBytes: number;
  /** Epoch milliseconds (file mtime). */
  lastModified: number;
  source: "direct" | "steam";
}

/** Mirrors `WineLogPreview` in `electron/main/features/compatibility/logs.ts`. */
interface WineLogPreview {
  gameId: string | null;
  gameTitle: string | null;
  logContent: string;
  exists: boolean;
  truncated: boolean;
  lastModified: number | null;
  sizeBytes: number;
  logPath: string;
  source: "direct" | "steam";
}

const LOG_LIST_LIMIT = 100;

/**
 * Cross-game launch-log browser for Settings → Compatibility.
 *
 * Lists recent Wine/Proton logs across every game (newest first, via the
 * read-only `list_wine_logs` command) and previews the selected file through
 * the size-capped, folder-confined `read_wine_log` command. Copying uses the
 * same `copyTextToClipboard` helper as the per-game Wine logs modal; the
 * copied text is exactly the preview shown, truncation note included.
 */
export function LogsPanel() {
  const { t } = useLanguage();
  const { showToast } = useToast();

  const [logs, setLogs] = useState<WineLogSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<WineLogPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Guards against a slow preview fetch resolving after the user picked a
  // different log (or refreshed the list).
  const previewRequestRef = useRef(0);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedPathRef = useRef<string | null>(null);

  const setSelection = useCallback((logPath: string | null) => {
    selectedPathRef.current = logPath;
    setSelectedPath(logPath);
  }, []);

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const loadList = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const entries = await invoke<WineLogSummary[]>("list_wine_logs", { limit: LOG_LIST_LIMIT });
      setLogs(entries);
      const current = selectedPathRef.current;
      if (current && !entries.some((entry) => entry.logPath === current)) {
        previewRequestRef.current += 1;
        setSelection(null);
        setPreview(null);
        setPreviewError(null);
        setCopied(false);
      }
    } catch (err) {
      setListError(String(err));
    } finally {
      setLoadingList(false);
    }
  }, [setSelection]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openLog = useCallback(async (logPath: string) => {
    const request = (previewRequestRef.current += 1);
    setSelection(logPath);
    setPreview(null);
    setPreviewError(null);
    setCopied(false);
    setLoadingPreview(true);
    try {
      const result = await invoke<WineLogPreview>("read_wine_log", { logPath });
      if (previewRequestRef.current !== request) return;
      setPreview(result);
    } catch (err) {
      if (previewRequestRef.current !== request) return;
      setPreviewError(String(err));
    } finally {
      if (previewRequestRef.current === request) setLoadingPreview(false);
    }
  }, [setSelection]);

  const handleCopyContent = async () => {
    if (!preview?.logContent) return;
    const ok = await copyTextToClipboard(preview.logContent);
    showToast(ok ? t("wineLogs.copiedToast") : t("common.copyFailed"), ok ? "success" : "error");
    if (ok) {
      setCopied(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleCopyPath = async () => {
    if (!preview?.logPath) return;
    const ok = await copyTextToClipboard(preview.logPath);
    showToast(
      ok ? t("wineLogs.pathCopiedToast") : t("common.copyFailed"),
      ok ? "success" : "error",
    );
  };

  const selectedEntry = logs.find((entry) => entry.logPath === selectedPath) ?? null;

  const formatDate = (timestamp: number) => new Date(timestamp).toLocaleString();

  return (
    <SettingsSection
      id="compat-logs"
      helpArticle="troubleshooting"
      icon={<CompatibilityIcon />}
      title={t("wineLogs.title")}
      desc="Recent Wine/Proton launch logs across all games, newest first. Select one to preview it here."
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadList()}
          disabled={loadingList}
        >
          {loadingList ? (
            <Loader2 size={14} className="runner-spin" />
          ) : (
            <RefreshCw size={14} />
          )}
          {t("common.refresh")}
        </Button>
      }
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))",
          gap: "var(--space-md)",
          alignItems: "start",
        }}
      >
        {/* ── Log list ─────────────────────────────────────────────────── */}
        <div className="settings-behavior-card">
          {loadingList ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-sm)",
                color: "var(--color-text-muted)",
              }}
            >
              <Loader2 size={16} className="runner-spin" />
              <span>{t("wineLogs.reading")}</span>
            </div>
          ) : listError ? (
            <div>
              <p style={{ color: "var(--color-text-muted)", marginTop: 0 }}>
                {t("wineLogs.fetchError", { error: listError })}
              </p>
              <Button variant="secondary" size="sm" onClick={() => void loadList()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : logs.length === 0 ? (
            <div>
              <p style={{ marginTop: 0, fontWeight: 600 }}>{t("wineLogs.noLogsTitle")}</p>
              <p style={{ color: "var(--color-text-muted)", marginBottom: 0 }}>
                {t("wineLogs.noLogsDesc")}
              </p>
            </div>
          ) : (
            <ul
              style={{
                listStyle: "none",
                margin: 0,
                padding: 0,
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-xs)",
                maxHeight: 560,
                overflowY: "auto",
              }}
            >
              {logs.map((entry) => {
                const isSelected = entry.logPath === selectedPath;
                return (
                  <li key={entry.logPath}>
                    <button
                      type="button"
                      onClick={() => void openLog(entry.logPath)}
                      aria-pressed={isSelected}
                      title={entry.logPath}
                      style={{
                        width: "100%",
                        textAlign: "left",
                        cursor: "pointer",
                        padding: "var(--space-sm)",
                        borderRadius: "var(--radius-sm)",
                        border: "1px solid var(--color-border)",
                        background: isSelected
                          ? "var(--color-surface-hover)"
                          : "transparent",
                        color: "inherit",
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <span
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "var(--space-xs)",
                          minWidth: 0,
                        }}
                      >
                        <FileText size={14} style={{ flexShrink: 0 }} />
                        <strong
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {entry.gameTitle ?? entry.gameId ?? entry.fileName}
                        </strong>
                        <Badge variant={entry.source === "steam" ? "accent" : "default"} style={{ flexShrink: 0 }}>
                          {entry.source === "steam" ? "Steam" : "Direct"}
                        </Badge>
                      </span>
                      <span
                        style={{
                          color: "var(--color-text-muted)",
                          fontSize: "var(--text-xs)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {entry.fileName}
                      </span>
                      <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)" }}>
                        {formatDate(entry.lastModified)} · {t("wineLogs.size")}{" "}
                        {formatBytes(entry.sizeBytes)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* ── Viewer pane ──────────────────────────────────────────────── */}
        <div className="settings-behavior-card">
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "var(--space-sm)",
              marginBottom: "var(--space-sm)",
            }}
          >
            <strong style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {preview?.gameTitle ?? selectedEntry?.gameTitle ?? t("wineLogs.noLogsYet")}
            </strong>
            {preview?.truncated && <Badge variant="warning" style={{ flexShrink: 0 }}>Truncated preview</Badge>}
            <span style={{ flex: 1 }} />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCopyPath()}
              disabled={!preview?.logPath}
              title={t("wineLogs.copyPath")}
            >
              {t("wineLogs.logFilePath")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleCopyContent()}
              disabled={!preview?.logContent || loadingPreview}
            >
              <Copy size={14} />
              {copied ? t("wineLogs.copied") : t("common.copy")}
            </Button>
          </div>

          {preview && (
            <p
              style={{
                color: "var(--color-text-muted)",
                fontSize: "var(--text-xs)",
                marginTop: 0,
                marginBottom: "var(--space-sm)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={preview.logPath}
            >
              {preview.logPath}
              {preview.lastModified !== null &&
                ` · ${t("wineLogs.updated")} ${formatDate(preview.lastModified)} · ${formatBytes(preview.sizeBytes)}`}
            </p>
          )}

          {loadingPreview ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-sm)",
                color: "var(--color-text-muted)",
              }}
            >
              <Loader2 size={16} className="runner-spin" />
              <span>{t("wineLogs.reading")}</span>
            </div>
          ) : previewError ? (
            <div>
              <p style={{ color: "var(--color-text-muted)", marginTop: 0 }}>{previewError}</p>
              {selectedPath && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void openLog(selectedPath)}
                >
                  {t("common.retry")}
                </Button>
              )}
            </div>
          ) : !selectedPath ? (
            <p style={{ color: "var(--color-text-muted)", margin: 0 }}>
              Select a log from the list to preview it here.
            </p>
          ) : !preview || !preview.exists ? (
            <div>
              <p style={{ marginTop: 0, fontWeight: 600 }}>{t("wineLogs.noLogsTitle")}</p>
              <p style={{ color: "var(--color-text-muted)", marginBottom: 0 }}>
                This log file no longer exists — it may have been cleared. Refresh the list.
              </p>
            </div>
          ) : (
            <pre
              style={{
                margin: 0,
                maxHeight: 480,
                overflow: "auto",
                padding: "var(--space-sm)",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--color-border)",
                background: "var(--color-bg-tertiary)",
                fontFamily: "var(--font-mono, monospace)",
                fontSize: "var(--text-xs)",
                lineHeight: 1.5,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {preview.logContent || t("wineLogs.noLogsYet")}
            </pre>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}
