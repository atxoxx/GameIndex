import { useMemo, useState } from "react";
import { Button } from "../ui";
import { useLanguage } from "../../context/LanguageContext";
import { useSizeUnit } from "../../hooks/useSizeUnit";
import {
  formatBytesShort,
  formatProgress,
  formatSpeed,
  getStatusLabel,
  isActiveStatus,
  isCompletedStatus,
  type TorrentDownload,
} from "../../types/download";

const MAX_ROWS = 5;

/**
 * Collapsible strip showing the live download queue inside the modal, so
 * users keep context while browsing sources. Rows stay read-only unless the
 * caller wires the open / pause / resume callbacks.
 */
export function QueuePreview({
  downloads,
  onOpenDownload,
  onPauseDownload,
  onResumeDownload,
}: {
  downloads: TorrentDownload[];
  onOpenDownload?: (id: string) => void;
  onPauseDownload?: (id: string) => void;
  onResumeDownload?: (id: string) => void;
}) {
  const { t } = useLanguage();
  const { unit } = useSizeUnit();
  const [open, setOpen] = useState(true);

  const activeCount = useMemo(
    () => downloads.filter((d) => isActiveStatus(d.status)).length,
    [downloads],
  );

  const rows = useMemo(() => {
    const active = downloads.filter((d) => isActiveStatus(d.status));
    const recent = downloads.filter((d) => isCompletedStatus(d.status));
    return [...active, ...recent].slice(0, MAX_ROWS);
  }, [downloads]);

  if (rows.length === 0) return null;

  return (
    <section className={`dl-queue-preview${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="dl-queue-preview-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={
          open
            ? t("downloadModal.queueToggleHide")
            : t("downloadModal.queueToggleShow")
        }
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
          <line x1="8" y1="6" x2="21" y2="6" />
          <line x1="8" y1="12" x2="21" y2="12" />
          <line x1="8" y1="18" x2="21" y2="18" />
          <line x1="3" y1="6" x2="3.01" y2="6" />
          <line x1="3" y1="12" x2="3.01" y2="12" />
          <line x1="3" y1="18" x2="3.01" y2="18" />
        </svg>
        <span className="dl-queue-preview-title">
          {t("downloadModal.queueTitle")}
        </span>
        {activeCount > 0 && (
          <span className="dl-queue-preview-count">
            {t("downloadModal.queueActive", { count: activeCount })}
          </span>
        )}
        <svg
          className={`dl-queue-preview-chevron${open ? " open" : ""}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <>
          <ul className="dl-queue-preview-list">
            {rows.map((d) => {
              const done = isCompletedStatus(d.status);
              const pct = done ? 1 : d.progress;
              const isPaused = d.status.kind === "paused";
              const showPause =
                !done &&
                !isPaused &&
                isActiveStatus(d.status) &&
                onPauseDownload !== undefined;
              const showResume = isPaused && onResumeDownload !== undefined;
              return (
                <li key={d.id} className="dl-queue-preview-row">
                  {onOpenDownload ? (
                    <button
                      type="button"
                      className="dl-queue-preview-name dl-queue-preview-name-btn"
                      title={d.name}
                      onClick={() => onOpenDownload(d.id)}
                    >
                      {d.name}
                    </button>
                  ) : (
                    <span className="dl-queue-preview-name" title={d.name}>
                      {d.name}
                    </span>
                  )}
                  <span className="dl-queue-preview-pct">
                    {done ? "100%" : formatProgress(d.progress)}
                  </span>
                  <span className="dl-queue-preview-track">
                    <span
                      className={`dl-queue-preview-fill${done ? " is-done" : ""}`}
                      style={{ width: `${Math.round((pct ?? 0) * 100)}%` }}
                    />
                  </span>
                  <span className="dl-queue-preview-meta">
                    <span className="dl-queue-preview-status">
                      {getStatusLabel(d.status, t)}
                    </span>
                    {d.downloadSpeed > 0 && (
                      <span className="dl-queue-preview-speed">
                        {formatSpeed(d.downloadSpeed)}
                      </span>
                    )}
                    <span className="dl-queue-preview-size">
                      {formatBytesShort(d.downloaded, unit)}
                      {d.totalSize ? ` / ${formatBytesShort(d.totalSize, unit)}` : ""}
                    </span>
                    {(showPause || showResume) && (
                      <span className="dl-queue-preview-actions">
                        {showPause ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={t("downloadRow.pauseDownload")}
                            title={t("downloadRow.pauseDownload")}
                            onClick={() => onPauseDownload?.(d.id)}
                          >
                            <span aria-hidden>❚❚</span>
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={t("downloadRow.resumeDownload")}
                            title={t("downloadRow.resumeDownload")}
                            onClick={() => onResumeDownload?.(d.id)}
                          >
                            <span aria-hidden>▶</span>
                          </Button>
                        )}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {downloads.length > rows.length && (
            <div className="dl-queue-preview-more">
              {t("common.showMoreCount", {
                count: downloads.length - rows.length,
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
