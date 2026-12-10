// Topnav-anchored popover for managing downloads.
//
// Opens when the user clicks the download button in the topnav.
// Shows the full list of downloads split into "Active" and "History"
// (completed) tabs. Each card has inline pause/resume/remove actions,
// and the History tab exposes a "Clear history" affordance so the
// completed list doesn't accumulate forever.
//
// Replaces the previous floating "live activity" widget:
//
//   * Same data source (`DownloadContext`), so state stays in sync with
//     the engine in real time.
//   * Discoverability: anchored to a button that always shows the
//     active count, so users don't need to wait for a download to
//     start before knowing where to look.
//   * Consistency: the topnav right-hand cluster is the place every
//     other app puts a "system tray"-style entry point, so users
//     who muscle-memory reach for it will find the downloads UI.
//
// Behavior:
//   * Click outside the popover or the button → closes.
//   * Escape key → closes.
//   * Tabs auto-switch if a tab becomes empty (so an Open → none-active
//     transition swaps to History automatically).
//   * The History tab's "Clear history" removes every completed
//     download; if you want per-item delete, use the card's Remove
//     button instead.

import { useState, useEffect, useRef, type RefObject } from "react";
import { useNavigate } from "react-router-dom";
import { useDownloadActions, useDownloadLive } from "../context/DownloadContext";
import {
  formatBytesPerSecond,
  formatBytesShort,
  formatProgress,
  getStatusError,
  getStatusLabel,
  getStatusClassSuffix,
  getActivityMessage,
  getDownloadDisplayName,
  isActiveStatus,
  formatEta,
  type TorrentDownload,
} from "../types/download";
import { useToast } from "../context/ToastContext";
import { useSizeUnit } from "../hooks/useSizeUnit";
import { useSpeedUnit } from "../hooks/useSpeedUnit";
import { useLanguage } from "../context/LanguageContext";
import { ConfirmModal } from "./ui";
import "../styles/download.css";

import React from "react";
import {
  PlayIcon,
  PauseIcon,
  RemoveIcon,
  TrashIcon,
  PeersIcon,
  SeedsIcon,
} from "./downloads/DownloadIcons";

interface DownloadPopoverProps {
  open: boolean;
  onClose: () => void;
  /** Button (or trigger) that opened the popover. Clicks inside this
   *  element are ignored by the click-outside handler so the user
   *  can toggle the popover by tapping the button twice. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Optional id used for ARIA linking with the trigger button's
   *  `aria-controls`. Required for screen-reader correctness. */
  id?: string;
}

type TabKey = "active" | "history";

/**
 * Per-card actions. Each action is a small icon button — we keep the
 * surface minimal so a 380px panel can fit 2-3 cards before scrolling.
 *
 * Mirrors the layout of the old floating widget so anyone who used
 * that surface will recognise it instantly.
 */
const DownloadCard = React.memo(({
  download,
  onPause,
  onResume,
  onRemove,
  onDeleteFiles,
}: {
  download: TorrentDownload;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRemove: (id: string) => void;
  /** Parent opens a confirmation dialog before invoking the actual
   * `removeDownload(id, true)` — we pass the whole record so the
   * dialog can render size / name / save path context. */
  onDeleteFiles: (download: TorrentDownload) => void;
}) => {
  const { unit: sizeUnit } = useSizeUnit();
  const { unit: speedUnit } = useSpeedUnit();
  const { t } = useLanguage();
  const status = download.status;
  const errorMessage = getStatusError(status);
  const indeterminate = download.progress == null && isActiveStatus(status);
  const isPaused = status.kind === "paused";
  const isCompleted = status.kind === "completed";
  const isError = status.kind === "error";
  const isDirect =
    download.kind === "direct" || download.kind === "debrid";
  const activity = getActivityMessage(download, t);
  const displayName = getDownloadDisplayName(download, t);
  // Same stalled-detect heuristic as the row — peers connected but
  // zero bytes/sec while status === "downloading". Tints the
  // activity line warning-yellow so a user glancing at the popover
  // notices the row needs attention without opening the full page.
  const isStalledActivity =
    !isDirect &&
    status.kind === "downloading" &&
    download.peers > 0 &&
    download.downloadSpeed === 0 &&
    (download.totalSize ?? 0) > 0;

  // Border tint + indeterminate bar animation
  const cardClass = [
    "dl-progress-card",
    isError && "error",
    isCompleted && "completed",
    indeterminate && "indeterminate",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cardClass}>
      <div className="dl-progress-card-header">
        <span className="dl-progress-card-name" title={displayName}>
          {displayName}
          {download.kind === "direct" && (
            <span style={{ marginLeft: "var(--space-xs)", fontSize: "var(--text-2xs)", padding: "var(--space-3xs) var(--space-2xs)", background: "color-mix(in srgb, var(--color-accent) 15%, transparent)", color: "var(--color-accent)", borderRadius: "var(--radius-xs)", fontWeight: "bold" }}>DIRECT</span>
          )}
          {download.kind === "debrid" && (
            <span style={{ marginLeft: "var(--space-xs)", fontSize: "var(--text-2xs)", padding: "var(--space-3xs) var(--space-2xs)", background: "color-mix(in srgb, var(--brand-debrid) 15%, transparent)", color: "var(--brand-debrid)", borderRadius: "var(--radius-xs)", fontWeight: "bold" }}>DEBRID</span>
          )}
        </span>
        <span className="dl-progress-card-status">
          {getStatusLabel(status, t)}
        </span>
      </div>

      <div className="dl-progress-card-bar">
        <div
          className={`dl-progress-card-fill dl-progress-card-fill--${getStatusClassSuffix(status)}`}
          style={{ width: `${Math.min(100, Math.max(0, (download.progress ?? 0) * 100))}%` }}
        />
      </div>

      {activity && (
        <div
          className={`dl-progress-card-activity dl-progress-card-activity--${status.kind}${
            isStalledActivity ? " dl-progress-card-activity--stalled" : ""
          }`}
          title={activity}
        >
          <span className="dl-progress-card-activity-dot" aria-hidden />
          <span className="dl-progress-card-activity-text">{activity}</span>
        </div>
      )}

      <div className="dl-progress-card-footer">
        <div className="dl-progress-card-stats">
          <div className="dl-progress-card-stats-row">
            <span>
              <strong>{formatProgress(download.progress)}</strong>
              {download.totalSize != null ? (
                <> · {formatBytesShort(download.downloaded, sizeUnit)} / {formatBytesShort(download.totalSize, sizeUnit)}</>
              ) : (
                download.downloaded > 0 && <> · {formatBytesShort(download.downloaded, sizeUnit)}</>
              )}
            </span>
            {isActiveStatus(status) && download.downloadSpeed > 0 && (
              <span
                className="dl-progress-card-stat-dl"
                title={t("downloads.downloadSpeed")}
                aria-label={t("downloads.downloadSpeedAria", { speed: formatBytesPerSecond(download.downloadSpeed, speedUnit) })}
              >
                <span className="dl-progress-card-stat-icon" aria-hidden>↓</span>
                {formatBytesPerSecond(download.downloadSpeed, speedUnit)}
              </span>
            )}
            {isCompleted && download.totalSize != null && (
              <span className="dl-progress-card-stat-meta">
                {t("downloads.viaSource", { source: download.sourceName })}
              </span>
            )}
          </div>
          {isActiveStatus(status) && download.downloadSpeed > 0 && download.totalSize != null && (
            <div className="dl-progress-card-stats-row" style={{ fontSize: "var(--text-2xs)", color: "var(--color-text-muted)", marginTop: "var(--space-4xs)" }}>
              <span>{formatEta(download.downloaded, download.totalSize, download.downloadSpeed, t)}</span>
            </div>
          )}
          {(() => {
            const isPaused = status.kind === "paused";
            const hasSwarm = download.peers > 0 || download.seeds > 0;
            const hasUl = isActiveStatus(status) && download.uploadSpeed > 0;
            const showSecondary = isActiveStatus(status)
              ? hasUl || hasSwarm
              : isPaused && hasSwarm;
            if (!showSecondary) return null;
            return (
              <div className="dl-progress-card-stats-row secondary">
                {hasUl && (
                  <span
                    className="dl-progress-card-stat-ul"
                    title={t("downloads.uploadSpeed")}
                    aria-label={t("downloads.uploadSpeedAria", { speed: formatBytesPerSecond(download.uploadSpeed, speedUnit) })}
                  >
                    <span
                      className="dl-progress-card-stat-icon"
                      aria-hidden
                    >↑</span>
                    {formatBytesPerSecond(download.uploadSpeed, speedUnit)}
                  </span>
                )}
                <span
                  className="dl-progress-card-stat-seeds"
                  title={t("downloads.knownPeersTitle")}
                  aria-label={t("downloads.knownPeersAria", { count: download.seeds })}
                >
                  <SeedsIcon className="dl-progress-card-stat-svg" />
                  {download.seeds}
                </span>
                <span
                  className="dl-progress-card-stat-peers"
                  title={t("downloads.connectedPeersTitle")}
                  aria-label={t("downloads.connectedPeersAria", { count: download.peers })}
                >
                  <PeersIcon className="dl-progress-card-stat-svg" />
                  {download.peers}
                </span>
              </div>
            );
          })()}
        </div>
        <div className="dl-progress-card-actions">
          {isActiveStatus(status) && !isPaused && (
            <button
              type="button"
              className="dl-progress-card-btn"
              onClick={() => onPause(download.id)}
              title={t("downloads.pauseTitle")}
              aria-label={t("downloads.pauseAria")}
            >
              <PauseIcon />
            </button>
          )}
          {isPaused && (
            <button
              type="button"
              className="dl-progress-card-btn"
              onClick={() => onResume(download.id)}
              title={t("downloads.resumeTitle")}
              aria-label={t("downloads.resumeAria")}
            >
              <PlayIcon />
            </button>
          )}
          <button
            type="button"
            className="dl-progress-card-btn danger"
            onClick={() => onRemove(download.id)}
            title={t(isCompleted ? "downloads.removeFromHistoryTitle" : "downloads.removeShortTitle")}
            aria-label={t("downloads.removeAria")}
          >
            <RemoveIcon />
          </button>
          <button
            type="button"
            className="dl-progress-card-btn danger-fill"
            onClick={() => onDeleteFiles(download)}
            title={t("downloads.deleteFromDiskTitle")}
            aria-label={t("downloads.deleteFromDiskAria")}
          >
            <TrashIcon />
          </button>
        </div>
      </div>

      {isError && errorMessage && (
        <div className="dl-progress-card-error" role="alert">
          {errorMessage}
        </div>
      )}
    </div>
  );
}, (prevProps, nextProps) => {
  const a = prevProps.download;
  const b = nextProps.download;
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.downloaded !== b.downloaded ||
    a.totalSize !== b.totalSize ||
    a.progress !== b.progress ||
    a.downloadSpeed !== b.downloadSpeed ||
    a.uploadSpeed !== b.uploadSpeed ||
    a.peers !== b.peers ||
    a.seeds !== b.seeds ||
    a.status.kind !== b.status.kind ||
    // `sourceUri` drives the direct-download hostname in
    // `getActivityMessage` — must invalidate when the mirror
    // dropdown switches hosters, otherwise the activity line
    // would stay stuck on the previous host until the next
    // progress tick.
    a.sourceUri !== b.sourceUri
  ) {
    return false;
  }
  if (a.status.kind === "error" && b.status.kind === "error") {
    return a.status.message === b.status.message;
  }
  return true;
});
DownloadCard.displayName = "DownloadCard";

export default function DownloadPopover({
  open,
  onClose,
  anchorRef,
  id,
}: DownloadPopoverProps) {
  const { activeDownloads, completedDownloads } = useDownloadLive();
  const { pauseDownload, resumeDownload, removeDownload } = useDownloadActions();
  const { showToast } = useToast();
  const { unit } = useSizeUnit();
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [tab, setTab] = useState<TabKey>("active");
  const [clearing, setClearing] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  // ── "Delete from disk" confirmation state ────────────────────────
  // At most one modal per popover instance. The dialog is rendered
  // via a React Portal inside `ConfirmModal`, which is critical
  // here — the popover has `overflow: hidden` and would otherwise
  // clip the overlay.
  const [deletingContext, setDeletingContext] = useState<TorrentDownload | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  function handleDeleteFiles(download: TorrentDownload) {
    setDeletingContext(download);
  }

  async function confirmDelete() {
    if (!deletingContext) return;
    const target = deletingContext;
    setDeletingBusy(true);
    try {
      await removeDownload(target.id, true);
      showToast(
        target.autoExtract
          ? `Deleted archives for "${target.name}"; installed files kept`
          : `Deleted "${target.name}" from disk`,
        "info",
      );
      setDeletingContext(null);
    } catch (err) {
      showToast(`Delete failed: ${err}`, "error");
    } finally {
      setDeletingBusy(false);
    }
  }

  // Navigate to the dedicated Downloads page and close the popover.
  // We close the popover explicitly (rather than relying on
  // unmount) so the click-outside effect doesn't fight the route
  // change.
  function handleViewAll() {
    onClose();
    navigate("/downloads");
  }

  // ── Click outside + Escape to close ─────────────────────────────────
  // Critical: when the user has a "Delete from disk" confirmation
  // modal open (which renders into `document.body` via React Portal),
  // clicks INSIDE that modal also count as "outside the popover" by
  // the naive `popoverRef.contains` / `anchorRef.contains` check,
  // which would otherwise fire `onClose` and orphan the dialog
  // mid-confirmation. We additionally exclude any mousedown whose
  // target is inside a `.modal-backdrop`.
  //
  // TypeScript note: `closest` is defined on `Element`, not on the
  // abstract `Node` interface, so we narrow the target to Element
  // before calling it (and short-circuit on Text nodes etc. which
  // have no `closest`).
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      const inModal = target instanceof Element
        ? target.closest(".modal-backdrop")
        : null;
      if (inModal) return;
      const inPopover = popoverRef.current?.contains(target ?? null);
      const inAnchor = anchorRef.current?.contains(target ?? null);
      if (!inPopover && !inAnchor) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose, anchorRef, deletingContext]);

  // ── Auto-switch tabs when one becomes empty ─────────────────────────
  // Smooth UX so a user who just finished their last download isn't
  // left looking at "No active downloads" — the panel flips to
  // History automatically.
  useEffect(() => {
    if (!open) return;
    if (tab === "active" && activeDownloads.length === 0 && completedDownloads.length > 0) {
      setTab("history");
    }
    if (tab === "history" && completedDownloads.length === 0 && activeDownloads.length > 0) {
      setTab("active");
    }
  }, [open, tab, activeDownloads.length, completedDownloads.length]);

  async function handlePause(id: string) {
    try {
      await pauseDownload(id);
    } catch (err) {
      showToast(`Pause failed: ${err}`, "error");
    }
  }
  async function handleResume(id: string) {
    try {
      await resumeDownload(id);
    } catch (err) {
      showToast(`Resume failed: ${err}`, "error");
    }
  }
  async function handleRemove(id: string) {
    try {
      await removeDownload(id, false);
      showToast("Download removed", "info");
    } catch (err) {
      showToast(`Remove failed: ${err}`, "error");
    }
  }

  async function handleClearHistory() {
    if (clearing) return;
    setClearing(true);
    const ids = completedDownloads.map((d) => d.id);
    let success = 0;
    let failed = 0;
    try {
      // Fire sequentially — Rust side does file-system work per call
      // and we don't want a thundering herd against the engine.
      for (const id of ids) {
        try {
          await removeDownload(id, false);
          success++;
        } catch {
          failed++;
        }
      }
      if (failed === 0) {
        showToast(`Cleared ${success} from history`, "info");
      } else {
        showToast(`Cleared ${success}, ${failed} failed`, "error");
      }
    } finally {
      setClearing(false);
    }
  }

  if (!open) return null;

  const activeCount = activeDownloads.length;
  const historyCount = completedDownloads.length;
  const list = tab === "active" ? activeDownloads : completedDownloads;
  const totalCount = activeCount + historyCount;

  return (
    <div
      id={id}
      className="dl-popover"
      ref={popoverRef}
      role="dialog"
      aria-label={t("downloads.managerAria")}
    >
      <div className="dl-popover-header">
        <div className="dl-popover-tabs" role="tablist">
          <button
            role="tab"
            type="button"
            aria-selected={tab === "active"}
            className={`dl-popover-tab${tab === "active" ? " active" : ""}`}
            onClick={() => setTab("active")}
          >
            {t("downloads.tabActive")}
            {activeCount > 0 && (
              <span className={`dl-popover-tab-count${activeCount > 0 && tab !== "active" ? " pulse" : ""}`}>
                {activeCount}
              </span>
            )}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={tab === "history"}
            className={`dl-popover-tab${tab === "history" ? " active" : ""}`}
            onClick={() => setTab("history")}
          >
            {t("downloads.tabHistory")}
            {historyCount > 0 && (
              <span className="dl-popover-tab-count">{historyCount}</span>
            )}
          </button>
        </div>
        <button
          type="button"
          className="dl-popover-open-full"
          onClick={() => {
            onClose();
            navigate("/downloads");
          }}
          title={t("downloads.openFullPage")}
          aria-label={t("downloads.openFullPage")}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      <div className="dl-popover-body" role="tabpanel">
        {list.length === 0 ? (
          <div className="dl-popover-empty">
            <svg
              className="dl-popover-empty-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <p className="dl-popover-empty-title">
              {tab === "active"
                ? totalCount === 0
                  ? t("downloads.noDownloadsYet")
                  : t("downloads.noActiveDownloads")
                : t("downloads.noCompletedDownloads")}
            </p>
            <p className="dl-popover-empty-hint">
              {tab === "active"
                ? t("downloads.emptyHintActive")
                : t("downloads.emptyHintHistory")}
            </p>
          </div>
        ) : (
          list.map((d) => (
            <DownloadCard
              key={d.id}
              download={d}
              onPause={handlePause}
              onResume={handleResume}
              onRemove={handleRemove}
              onDeleteFiles={handleDeleteFiles}
            />
          ))
        )}
      </div>

      {tab === "history" && historyCount > 0 && (
        <div className="dl-popover-footer">
          <button
            type="button"
            className="dl-popover-footer-btn"
            onClick={handleClearHistory}
            disabled={clearing}
          >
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
              <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6" />
              <path d="M14 11v6" />
              <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
            </svg>
            {clearing ? t("downloads.clearing") : t("downloads.clearHistory")}
          </button>
        </div>
      )}

      {/* Always-on footer link to the dedicated Downloads page.
       *  Sits below whatever the tab-specific footer (clear-history
       *  button, if any) renders, so it's visible on both the
       *  Active and History tabs. The link is the natural
       *  next-step once a popover user wants the full table view,
       *  bulk actions, or the magnet quick-add bar. */}
      <div className="dl-popover-footer dl-popover-footer--viewall">
        <button
          type="button"
          className="dl-popover-footer-link"
          onClick={handleViewAll}
          title={t("downloads.openFullPage")}
        >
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
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          {t("downloads.viewAllDownloads")}
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
            style={{ width: 12, height: 12, marginLeft: "auto" }}
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      </div>

      {/* ── "Delete from disk" confirmation modal ────────────────
       * Rendered via Portal inside `ConfirmModal` so the popover's
       * `overflow: hidden` doesn't clip the overlay. The dialog
       * carries the same rich copy as the page-level modal: bytes
       * that will be wiped, save path, and a yellow warning when
       * auto-extract keeps the installed game files. */}
      <ConfirmModal
        open={deletingContext !== null}
        title={
          deletingContext ? (
            <>
              Delete <strong>{deletingContext.name}</strong> from disk?
            </>
          ) : (
            "Delete from disk?"
          )
        }
        message={
          deletingContext && (
            <>
              This will permanently remove{" "}
              <strong>
                {formatBytesShort(deletingContext.downloaded, unit)}
              </strong>{" "}
              from{" "}
              <code title={deletingContext.savePath}>
                {deletingContext.savePath}
              </code>
              . This action cannot be undone.
            </>
          )
        }
        warning={
          deletingContext?.autoExtract && (
            <>
              This download was auto-extracted. If any source archive files
              remain, only those will be removed — extracted game files in
              the same folder will stay on disk.
            </>
          )
        }
        confirmLabel={`Delete from disk${deletingContext?.autoExtract ? " (archives only)" : ""}`}
        busy={deletingBusy}
        onConfirm={confirmDelete}
        onCancel={() => {
          if (!deletingBusy) setDeletingContext(null);
        }}
      />
    </div>
  );
}
