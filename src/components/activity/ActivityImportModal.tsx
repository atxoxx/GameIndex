import { useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Link2,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useActivity } from "../../context/ActivityContext";
import { useLanguage } from "../../context/LanguageContext";
import { useSessionNotes } from "../../context/SessionNotesContext";
import { useToast } from "../../context/ToastContext";
import type { Game, GameSession } from "../../types/game";
import { formatPlayTime, gameDisplayName } from "../../types/game";
import {
  IMPORT_DELIMITER_OPTIONS,
  IMPORT_FIELDS,
  MAX_CSV_CHARS,
  autoMapColumns,
  buildImportPreview,
  parseCsv,
  previewRowToInput,
  type ImportColumnMapping,
  type ImportDelimiter,
  type ImportField,
  type ImportPreviewResult,
  type ImportPreviewRow,
  type ImportRowReason,
  type CsvTable,
} from "../../utils/activity/importSessions";
import {
  analyzeDataQuality,
  type DataQualityIssue,
  type DataQualityIssueType,
  type DataQualityReport,
} from "../../utils/activity/dataQuality";
import { formatSessionDay } from "../../utils/activity/sessionTime";
import { Button, ConfirmModal } from "../ui";
import "./activity-extras.css";

export interface ActivityImportModalProps {
  open: boolean;
  onClose: () => void;
  /** Full session history (used for duplicate detection and cleanup). */
  sessions: GameSession[];
  games: Game[];
  onOpenGame?: (gameId: string) => void;
}

type ImportTab = "import" | "cleanup";

const EMPTY_TABLE: CsvTable = {
  headers: [],
  rows: [],
  delimiter: ",",
  truncated: false,
};

const EMPTY_QUALITY_REPORT: DataQualityReport = {
  counts: {
    total: 0,
    missingGame: 0,
    invalidDuration: 0,
    implausibleDuration: 0,
    overlap: 0,
    duplicate: 0,
    affectedSessions: 0,
  },
  issues: [],
  truncated: false,
};

const EMPTY_PREVIEW: ImportPreviewResult = {
  rows: [],
  summary: { total: 0, ready: 0, invalid: 0, duplicate: 0, unmatched: 0 },
};

const CSV_PARSE_DEBOUNCE_MS = 180;
/** Small pastes parse immediately; larger histories wait for typing to settle. */
const CSV_EAGER_PARSE_CHARS = 20_000;

const FIELD_LABEL_KEYS: Record<ImportField, string> = {
  date: "activityImport.field.date",
  game: "activityImport.field.game",
  gameId: "activityImport.field.gameId",
  steamAppId: "activityImport.field.steamAppId",
  duration: "activityImport.field.duration",
  source: "activityImport.field.source",
  notes: "activityImport.field.notes",
};

function reasonKey(reason: ImportRowReason | undefined): string {
  switch (reason) {
    case "missingDate":
      return "activityImport.reason.missingDate";
    case "invalidDate":
      return "activityImport.reason.invalidDate";
    case "missingDuration":
      return "activityImport.reason.missingDuration";
    case "invalidDuration":
      return "activityImport.reason.invalidDuration";
    case "durationTooLong":
      return "activityImport.reason.durationTooLong";
    case "missingGame":
      return "activityImport.reason.unmatched";
    case "duplicate":
      return "activityImport.reason.duplicate";
    default:
      return "activityImport.reason.invalid";
  }
}

function issueTypeKey(type: DataQualityIssueType): string {
  return `activityCleanup.type.${type}`;
}

export function ActivityImportModal({
  open,
  onClose,
  sessions,
  games,
  onOpenGame,
}: ActivityImportModalProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const { importSessions, deleteSession, relinkSessionsForGame } = useActivity();
  const { setNote, setTags } = useSessionNotes();

  const [tab, setTab] = useState<ImportTab>("import");

  // ── Import state ──────────────────────────────────────────────────────────
  const [csvText, setCsvText] = useState("");
  const [deferredCsv, setDeferredCsv] = useState("");
  const [delimiter, setDelimiter] = useState<ImportDelimiter | "auto">("auto");
  const [hasHeader, setHasHeader] = useState(true);
  const [manualMapping, setManualMapping] = useState<Partial<ImportColumnMapping>>({});
  const [manualGameIds, setManualGameIds] = useState<Record<number, string>>({});
  const [previewLimit, setPreviewLimit] = useState(50);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const importingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Parsing up to 5000 CSV rows is synchronous and comparatively expensive;
  // debounce it away from every keystroke. Timers are cleared on text change,
  // close and unmount.
  useEffect(() => {
    if (!open || !csvText || csvText === deferredCsv) return;
    const timer = window.setTimeout(() => setDeferredCsv(csvText), CSV_PARSE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [open, csvText, deferredCsv]);

  const table = useMemo(
    () =>
      open && deferredCsv.trim()
        ? parseCsv(deferredCsv, { delimiter, hasHeader })
        : EMPTY_TABLE,
    [open, deferredCsv, delimiter, hasHeader],
  );
  const hasCsv = open && csvText.trim().length > 0;
  const parsePending = open && csvText !== deferredCsv;
  const tableReady = hasCsv && !parsePending && table.rows.length > 0;
  const autoMapping = useMemo(() => autoMapColumns(table.headers), [table.headers]);
  const mapping = useMemo<ImportColumnMapping>(
    () => ({ ...autoMapping, ...manualMapping }),
    [autoMapping, manualMapping],
  );
  const preview = useMemo(
    () =>
      tableReady
        ? buildImportPreview({ table, mapping, games, sessions, manualGameIds })
        : EMPTY_PREVIEW,
    [tableReady, table, mapping, games, sessions, manualGameIds],
  );
  const rowsLimited = preview.rows.slice(0, previewLimit);

  const resetImportInputs = () => {
    setManualMapping({});
    setManualGameIds({});
    setPreviewLimit(50);
    setImportError(null);
  };

  const handleCsvText = (value: string) => {
    if (value.length > MAX_CSV_CHARS) {
      setImportError(t("activityImport.error.tooLarge"));
      return;
    }
    setCsvText(value);
    if (!value) setDeferredCsv("");
    else if (value.length <= CSV_EAGER_PARSE_CHARS) setDeferredCsv(value);
    resetImportInputs();
  };

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_CSV_CHARS) {
      setImportError(t("activityImport.error.tooLarge"));
      return;
    }
    try {
      const text = await file.text();
      if (!mountedRef.current || !openRef.current) return;
      if (text.length > MAX_CSV_CHARS) {
        setImportError(t("activityImport.error.tooLarge"));
        return;
      }
      setCsvText(text);
      setDeferredCsv(text);
      setDelimiter("auto");
      setHasHeader(true);
      resetImportInputs();
      setTab("import");
    } catch {
      if (!mountedRef.current || !openRef.current) return;
      setImportError(t("activityImport.error.readFile"));
    }
  };

  const setManualGame = (rowIndex: number, gameId: string) => {
    setManualGameIds((previous) => ({ ...previous, [rowIndex]: gameId }));
  };

  const handleImport = async () => {
    if (importingRef.current) return;
    const readyRows = preview.rows.filter((row) => row.status === "ready");
    const inputs = readyRows
      .map((row) => previewRowToInput(row))
      .filter((input): input is NonNullable<typeof input> => input !== null);
    if (inputs.length === 0) return;
    importingRef.current = true;
    setImporting(true);
    setImportError(null);
    try {
      const result = await importSessions(inputs);
      for (const entry of result.records) {
        if (entry.id === null) continue;
        const row = readyRows[entry.index];
        if (!row) continue;
        const id = String(entry.id);
        if (row.notes.trim()) setNote(id, row.notes.trim());
        if (row.source.trim()) {
          setTags(id, [row.source.trim().slice(0, 32)]);
        }
      }
      if (!mountedRef.current) return;
      if (result.imported > 0) {
        showToast(
          t("activityImport.imported", {
            imported: result.imported,
            skipped: result.skipped,
          }),
          result.skipped > 0 ? "warning" : "success",
        );
        setCsvText("");
        setDeferredCsv("");
        resetImportInputs();
      } else {
        showToast(t("activityImport.nothingImported"), "warning");
      }
    } catch (error) {
      console.error("Failed to import sessions:", error);
      if (mountedRef.current) {
        setImportError(t("activityImport.error.importFailed", { error: String(error) }));
        showToast(t("activityImport.error.importFailed", { error: String(error) }), "error");
      }
    } finally {
      importingRef.current = false;
      if (mountedRef.current) setImporting(false);
    }
  };

  // ── Cleanup state ─────────────────────────────────────────────────────────
  const report = useMemo(
    () => (open ? analyzeDataQuality(sessions, games) : EMPTY_QUALITY_REPORT),
    [open, sessions, games],
  );
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [cleanupLimit, setCleanupLimit] = useState(20);
  const [pendingDelete, setPendingDelete] = useState<{
    session: GameSession;
    issueId: string;
  } | null>(null);
  const [relinkTargets, setRelinkTargets] = useState<Record<string, string>>({});
  const [relinkingIssueId, setRelinkingIssueId] = useState<string | null>(null);

  const sessionById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions],
  );
  const sortedGames = useMemo(
    () =>
      [...games].sort((a, b) =>
        gameDisplayName(a).localeCompare(gameDisplayName(b), language, { sensitivity: "base" }),
      ),
    [games, language],
  );
  const visibleIssues = useMemo(
    () => report.issues.filter((issue) => !dismissed.has(issue.id)),
    [report.issues, dismissed],
  );
  const issuesLimited = visibleIssues.slice(0, cleanupLimit);

  const dismissIssue = (issueId: string) => {
    setDismissed((previous) => {
      const next = new Set(previous);
      next.add(issueId);
      return next;
    });
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    deleteSession(pendingDelete.session.id);
    dismissIssue(pendingDelete.issueId);
    setPendingDelete(null);
  };

  const handleRelink = async (issue: DataQualityIssue) => {
    const targetId = relinkTargets[issue.id];
    if (!targetId || targetId === issue.gameId) return;
    const target = sortedGames.find((game) => game.id === targetId);
    if (!target) return;
    setRelinkingIssueId(issue.id);
    try {
      const updated = await relinkSessionsForGame(
        issue.gameId,
        target.id,
        gameDisplayName(target) || target.name,
      );
      showToast(
        t("activityCleanup.relinked", {
          count: updated,
          name: gameDisplayName(target) || target.name,
        }),
        "success",
      );
      if (mountedRef.current) dismissIssue(issue.id);
    } catch (error) {
      console.error("Failed to relink sessions:", error);
      showToast(t("activityCleanup.relinkFailed", { error: String(error) }), "error");
    } finally {
      if (mountedRef.current) setRelinkingIssueId(null);
    }
  };

  useEffect(() => {
    if (!open) {
      setImporting(false);
      setPendingDelete(null);
      setRelinkingIssueId(null);
      setImportError(null);
      setDeferredCsv("");
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || importing || pendingDelete) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, importing, pendingDelete, onClose]);

  if (!open) return null;

  const closeIfIdle = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (!importing) onClose();
  };

  const summary = preview.summary;
  const reportCounts = report.counts;

  return createPortal(
    <>
      <div
        className="modal-backdrop activity-import-backdrop"
        onMouseDown={closeIfIdle}
        role="presentation"
      >
        <div
          className="modal activity-import-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="activity-import-title"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="modal-header">
            <div className="modal-header-icon" aria-hidden="true">
              <Upload size={18} />
            </div>
            <div className="modal-header-text">
              <h2 id="activity-import-title" className="modal-title">
                {t("activityImport.title")}
              </h2>
              <p className="modal-subtitle">{t("activityImport.subtitle")}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              disabled={importing}
              leftIcon={<X size={15} />}
              aria-label={t("common.close")}
              title={t("common.close")}
              onClick={onClose}
            />
          </div>

          <div className="activity-import-tabs" role="tablist" aria-label={t("activityImport.tabsLabel")}>
            <button
              type="button"
              role="tab"
              id="activity-import-tab-import"
              aria-selected={tab === "import"}
              aria-controls="activity-import-panel-import"
              className={`activity-import-tab${tab === "import" ? " is-active" : ""}`}
              onClick={() => setTab("import")}
            >
              <Upload size={13} aria-hidden="true" />
              {t("activityImport.tab.import")}
            </button>
            <button
              type="button"
              role="tab"
              id="activity-import-tab-cleanup"
              aria-selected={tab === "cleanup"}
              aria-controls="activity-import-panel-cleanup"
              className={`activity-import-tab${tab === "cleanup" ? " is-active" : ""}`}
              onClick={() => setTab("cleanup")}
            >
              <AlertTriangle size={13} aria-hidden="true" />
              {t("activityImport.tab.cleanup")}
              {reportCounts.affectedSessions > 0 && (
                <span className="activity-import-tab__count">{reportCounts.affectedSessions}</span>
              )}
            </button>
          </div>

          <div className="modal-body activity-import-body">
            {tab === "import" && (
              <div
                role="tabpanel"
                id="activity-import-panel-import"
                aria-labelledby="activity-import-tab-import"
                className="activity-import-panel"
              >
                <section className="activity-import-source">
                  <div className="activity-import-source__row">
                    <label className="activity-import-file">
                      <Upload size={14} aria-hidden="true" />
                      <span>{t("activityImport.chooseFile")}</span>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".csv,text/csv,text/plain"
                        className="activity-import-file__input"
                        onChange={(event) => void handleFile(event)}
                      />
                    </label>
                    <label className="activity-import-inline-field">
                      <span>{t("activityImport.delimiter")}</span>
                      <select
                        value={delimiter}
                        onChange={(event) => {
                          setDelimiter(event.target.value as ImportDelimiter | "auto");
                          resetImportInputs();
                        }}
                      >
                        <option value="auto">{t("activityImport.delimiterAuto")}</option>
                        {IMPORT_DELIMITER_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {option === "\t" ? t("activityImport.delimiterTab") : option}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="activity-import-check">
                      <input
                        type="checkbox"
                        checked={hasHeader}
                        onChange={(event) => {
                          setHasHeader(event.target.checked);
                          resetImportInputs();
                        }}
                      />
                      <span>{t("activityImport.hasHeader")}</span>
                    </label>
                  </div>
                  <textarea
                    className="activity-import-textarea"
                    rows={5}
                    value={csvText}
                    spellCheck={false}
                    placeholder={t("activityImport.pastePlaceholder")}
                    aria-label={t("activityImport.pasteLabel")}
                    onChange={(event) => handleCsvText(event.target.value)}
                  />
                  <span className="activity-import-hint">
                    {t("activityImport.formatHint")}
                  </span>
                  {!parsePending && table.truncated && (
                    <p className="activity-import-warning" role="note">
                      {t("activityImport.truncated")}
                    </p>
                  )}
                  {importError && (
                    <p className="activity-import-error" role="alert">
                      {importError}
                    </p>
                  )}
                </section>

                {tableReady && (
                  <>
                    <section className="activity-import-mapping" aria-label={t("activityImport.mappingLabel")}>
                      <h3 className="activity-import-section-title">
                        <FileText size={13} aria-hidden="true" />
                        {t("activityImport.mappingLabel")}
                      </h3>
                      <div className="activity-import-mapping__grid">
                        {IMPORT_FIELDS.map((field) => (
                          <label key={field} className="activity-import-field">
                            <span>{t(FIELD_LABEL_KEYS[field])}</span>
                            <select
                              value={mapping[field]}
                              onChange={(event) =>
                                setManualMapping((previous) => {
                                  const next: Partial<ImportColumnMapping> = { ...previous };
                                  next[field] = Number(event.target.value);
                                  return next;
                                })
                              }
                            >
                              <option value={-1}>{t("activityImport.ignoreColumn")}</option>
                              {table.headers.map((header, index) => (
                                <option key={`${field}-${index}`} value={index}>
                                  {header}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                      <p className="activity-import-hint">
                        {t("activityImport.mappingHint", {
                          delimiter:
                            table.delimiter === "\t"
                              ? t("activityImport.delimiterTab")
                              : table.delimiter,
                        })}
                      </p>
                    </section>

                    <section className="activity-import-preview" aria-label={t("activityImport.previewLabel")}>
                      <div className="activity-import-summary" role="status">
                        <span className="activity-import-summary__pill activity-import-summary__pill--ready">
                          <CheckCircle2 size={12} aria-hidden="true" />
                          {t("activityImport.summary.ready", { count: summary.ready })}
                        </span>
                        <span className="activity-import-summary__pill activity-import-summary__pill--unmatched">
                          {t("activityImport.summary.unmatched", { count: summary.unmatched })}
                        </span>
                        <span className="activity-import-summary__pill activity-import-summary__pill--duplicate">
                          {t("activityImport.summary.duplicate", { count: summary.duplicate })}
                        </span>
                        <span className="activity-import-summary__pill activity-import-summary__pill--invalid">
                          {t("activityImport.summary.invalid", { count: summary.invalid })}
                        </span>
                      </div>
                      <div className="activity-import-table-wrap">
                        <table className="activity-import-table">
                          <thead>
                            <tr>
                              <th scope="col">{t("activityImport.column.line")}</th>
                              <th scope="col">{t("activityImport.column.status")}</th>
                              <th scope="col">{t("activityImport.column.date")}</th>
                              <th scope="col">{t("activityImport.column.duration")}</th>
                              <th scope="col">{t("activityImport.column.game")}</th>
                              <th scope="col">{t("activityImport.column.notes")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rowsLimited.map((row) => (
                              <PreviewRow
                                key={row.rowIndex}
                                row={row}
                                games={sortedGames}
                                onSelectGame={(gameId) => setManualGame(row.rowIndex, gameId)}
                                onOpenGame={onOpenGame}
                              />
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {preview.rows.length > previewLimit && (
                        <button
                          type="button"
                          className="activity-import-more"
                          onClick={() => setPreviewLimit((value) => value + 100)}
                        >
                          {t("activityImport.showMore", {
                            shown: rowsLimited.length,
                            total: preview.rows.length,
                          })}
                        </button>
                      )}
                    </section>
                  </>
                )}

                {!hasCsv && (
                  <p className="activity-import-muted">{t("activityImport.empty")}</p>
                )}

                <div className="activity-import-actions">
                  <span className="activity-import-actions__count">
                    {t("activityImport.readyCount", { count: summary.ready })}
                  </span>
                  <div className="activity-import-actions__buttons">
                    <Button variant="ghost" size="sm" disabled={importing} onClick={onClose}>
                      {t("common.cancel")}
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={<Upload size={14} />}
                      isLoading={importing}
                      disabled={importing || summary.ready === 0}
                      onClick={() => void handleImport()}
                    >
                      {t("activityImport.importButton", { count: summary.ready })}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {tab === "cleanup" && (
              <div
                role="tabpanel"
                id="activity-import-panel-cleanup"
                aria-labelledby="activity-import-tab-cleanup"
                className="activity-import-panel"
              >
                <div className="activity-cleanup-summary">
                  <div className="activity-cleanup-stat">
                    <span className="activity-cleanup-stat__value">{reportCounts.total}</span>
                    <span className="activity-cleanup-stat__label">{t("activityCleanup.summary.total")}</span>
                  </div>
                  <div className="activity-cleanup-stat">
                    <span className="activity-cleanup-stat__value">{reportCounts.affectedSessions}</span>
                    <span className="activity-cleanup-stat__label">{t("activityCleanup.summary.affected")}</span>
                  </div>
                  <div className="activity-cleanup-stat">
                    <span className="activity-cleanup-stat__value">{reportCounts.missingGame}</span>
                    <span className="activity-cleanup-stat__label">{t("activityCleanup.type.missingGame")}</span>
                  </div>
                  <div className="activity-cleanup-stat">
                    <span className="activity-cleanup-stat__value">{reportCounts.overlap}</span>
                    <span className="activity-cleanup-stat__label">{t("activityCleanup.type.overlap")}</span>
                  </div>
                  <div className="activity-cleanup-stat">
                    <span className="activity-cleanup-stat__value">{reportCounts.duplicate}</span>
                    <span className="activity-cleanup-stat__label">{t("activityCleanup.type.duplicate")}</span>
                  </div>
                  <div className="activity-cleanup-stat">
                    <span className="activity-cleanup-stat__value">
                      {reportCounts.invalidDuration + reportCounts.implausibleDuration}
                    </span>
                    <span className="activity-cleanup-stat__label">{t("activityCleanup.summary.duration")}</span>
                  </div>
                </div>

                {reportCounts.missingGame > 0 && (
                  <p className="activity-cleanup-note" role="note">
                    {t("activityCleanup.missingHint")}
                  </p>
                )}

                {dismissed.size > 0 && (
                  <div className="activity-cleanup-toolbar">
                    <span>{t("activityCleanup.dismissedCount", { count: dismissed.size })}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      leftIcon={<RotateCcw size={12} />}
                      onClick={() => setDismissed(new Set())}
                    >
                      {t("activityCleanup.restoreDismissed")}
                    </Button>
                  </div>
                )}

                {report.issues.length === 0 ? (
                  <div className="activity-cleanup-clean">
                    <CheckCircle2 size={22} aria-hidden="true" />
                    <p>{t("activityCleanup.empty")}</p>
                  </div>
                ) : visibleIssues.length === 0 ? (
                  <p className="activity-import-muted">{t("activityCleanup.allDismissed")}</p>
                ) : (
                  <>
                    <ul className="activity-cleanup-list">
                      {issuesLimited.map((issue) => (
                        <CleanupIssueRow
                          key={issue.id}
                          issue={issue}
                          sessionById={sessionById}
                          language={language}
                          games={sortedGames}
                          relinkTarget={relinkTargets[issue.id] ?? ""}
                          relinking={relinkingIssueId === issue.id}
                          onRelinkTarget={(gameId) =>
                            setRelinkTargets((previous) => ({ ...previous, [issue.id]: gameId }))
                          }
                          onRelink={() => void handleRelink(issue)}
                          onDelete={(session) => setPendingDelete({ session, issueId: issue.id })}
                          onDismiss={() => dismissIssue(issue.id)}
                          onOpenGame={onOpenGame}
                        />
                      ))}
                    </ul>
                    {visibleIssues.length > cleanupLimit && (
                      <button
                        type="button"
                        className="activity-import-more"
                        onClick={() => setCleanupLimit((value) => value + 40)}
                      >
                        {t("activityCleanup.showMore", {
                          shown: issuesLimited.length,
                          total: visibleIssues.length,
                        })}
                      </button>
                    )}
                    {report.truncated && (
                      <p className="activity-import-warning" role="note">
                        {t("activityCleanup.truncated")}
                      </p>
                    )}
                  </>
                )}

                <div className="activity-import-actions">
                  <span className="activity-import-actions__count">
                    {t("activityCleanup.note", { count: visibleIssues.length })}
                  </span>
                  <div className="activity-import-actions__buttons">
                    <Button variant="ghost" size="sm" onClick={onClose}>
                      {t("common.close")}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={pendingDelete !== null}
        title={t("activitySessions.deleteConfirmTitle")}
        message={
          pendingDelete
            ? t("activitySessions.deleteConfirmBody", {
                game: pendingDelete.session.gameName || pendingDelete.session.gameId,
                date: formatSessionDay(pendingDelete.session, language),
              })
            : ""
        }
        confirmLabel={t("common.delete")}
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />
    </>,
    document.body,
  );
}

function PreviewRow({
  row,
  games,
  onSelectGame,
  onOpenGame,
}: {
  row: ImportPreviewRow;
  games: Game[];
  onSelectGame: (gameId: string) => void;
  onOpenGame?: (gameId: string) => void;
}) {
  const { t, language } = useLanguage();
  const dateLabel =
    row.startedAtMs !== null
      ? new Date(row.startedAtMs).toLocaleString(language, {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : row.dateText || "—";
  const statusLabel =
    row.status === "ready"
      ? t("activityImport.status.ready")
      : row.status === "unmatched"
        ? t("activityImport.status.unmatched")
        : row.status === "duplicate"
          ? t("activityImport.status.duplicate")
          : t(reasonKey(row.reason));
  return (
    <tr className={`activity-import-row activity-import-row--${row.status}`}>
      <td className="activity-import-row__line">{row.line}</td>
      <td>
        <span className={`activity-import-status activity-import-status--${row.status}`}>
          {statusLabel}
        </span>
      </td>
      <td>{dateLabel}</td>
      <td>{row.durationMin !== null ? formatPlayTime(row.durationMin) : "—"}</td>
      <td className="activity-import-row__game">
        {row.status === "invalid" ? (
          <span className="activity-import-row__game-text">
            {row.gameName || row.matchedGameName || "—"}
          </span>
        ) : (
          <>
            <select
              value={row.matchedGameId ?? ""}
              aria-label={t("activityImport.column.game")}
              onChange={(event) => onSelectGame(event.target.value)}
            >
              <option value="">{t("activityImport.status.unmatched")}</option>
              {games.map((game) => (
                <option key={game.id} value={game.id}>
                  {gameDisplayName(game)}
                </option>
              ))}
            </select>
            {row.matchedGameId && onOpenGame && (
              <button
                type="button"
                className="activity-import-link"
                onClick={() => onOpenGame(row.matchedGameId!)}
              >
                {t("activityImport.openGame")}
              </button>
            )}
            {row.matchedGameName && row.matchMethod !== "manual" && (
              <span className="activity-import-row__match">
                {t(`activityImport.match.${row.matchMethod}`)}
              </span>
            )}
            {!row.matchedGameName && row.gameName && (
              <span className="activity-import-row__game-name">{row.gameName}</span>
            )}
          </>
        )}
      </td>
      <td className="activity-import-row__notes">{row.notes || row.source || "—"}</td>
    </tr>
  );
}

function CleanupIssueRow({
  issue,
  sessionById,
  language,
  games,
  relinkTarget,
  relinking,
  onRelinkTarget,
  onRelink,
  onDelete,
  onDismiss,
  onOpenGame,
}: {
  issue: DataQualityIssue;
  sessionById: Map<string, GameSession>;
  language: string;
  games: Game[];
  relinkTarget: string;
  relinking: boolean;
  onRelinkTarget: (gameId: string) => void;
  onRelink: () => void;
  onDelete: (session: GameSession) => void;
  onDismiss: () => void;
  onOpenGame?: (gameId: string) => void;
}) {
  const { t } = useLanguage();
  const sessions = issue.sessionIds
    .map((id) => sessionById.get(id))
    .filter((session): session is GameSession => session !== undefined);
  const detail =
    issue.type === "overlap"
      ? t("activityCleanup.detail.overlap", { minutes: issue.overlapMinutes ?? 0 })
      : issue.type === "implausibleDuration"
        ? t("activityCleanup.detail.implausible", { duration: formatPlayTime(issue.durationMin ?? 0) })
        : issue.type === "invalidDuration"
          ? t("activityCleanup.detail.invalid")
          : issue.type === "duplicate"
            ? t("activityCleanup.detail.duplicate", { duration: formatPlayTime(issue.durationMin ?? 0) })
            : t("activityCleanup.detail.missingGame");
  return (
    <li className={`activity-cleanup-item activity-cleanup-item--${issue.type}`}>
      <header className="activity-cleanup-item__head">
        <div className="activity-cleanup-item__title-group">
          <span className={`activity-cleanup-badge activity-cleanup-badge--${issue.severity}`}>
            <AlertTriangle size={11} aria-hidden="true" />
            {t(issueTypeKey(issue.type))}
          </span>
          {issue.type === "missingGame" && onOpenGame ? (
            <button
              type="button"
              className="activity-cleanup-item__game activity-import-link"
              onClick={() => onOpenGame(issue.gameId)}
            >
              {issue.gameName}
            </button>
          ) : (
            <span className="activity-cleanup-item__game">{issue.gameName}</span>
          )}
          <span className="activity-cleanup-item__detail">{detail}</span>
        </div>
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          {t("activityCleanup.dismiss")}
        </Button>
      </header>

      <ul className="activity-cleanup-sessions">
        {sessions.map((session) => (
          <li key={session.id} className="activity-cleanup-session">
            <span className="activity-cleanup-session__meta">
              {formatSessionDay(session, language, {
                weekday: "short",
                day: "numeric",
                month: "short",
                year: "numeric",
              })}
              {" · "}
              {formatPlayTime(session.durationMin)}
            </span>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<Trash2 size={12} />}
              onClick={() => onDelete(session)}
            >
              {t("activitySessions.delete")}
            </Button>
          </li>
        ))}
      </ul>

      {issue.type === "missingGame" && (
        <div className="activity-cleanup-relink">
          <label className="activity-cleanup-relink__field">
            <span>{t("activityCleanup.relinkLabel")}</span>
            <select
              value={relinkTarget}
              disabled={relinking}
              onChange={(event) => onRelinkTarget(event.target.value)}
            >
              <option value="">{t("activityCleanup.relinkPlaceholder")}</option>
              {games
                .filter((game) => game.id !== issue.gameId)
                .map((game) => (
                  <option key={game.id} value={game.id}>
                    {gameDisplayName(game)}
                  </option>
                ))}
            </select>
          </label>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Link2 size={12} />}
            disabled={!relinkTarget || relinking}
            isLoading={relinking}
            onClick={onRelink}
          >
            {t("activityCleanup.relink")}
          </Button>
        </div>
      )}
    </li>
  );
}
