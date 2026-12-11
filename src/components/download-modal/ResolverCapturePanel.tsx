import type {
  ResolverCaptureConfirmationRequest,
  ResolverCaptureKind,
  ResolverCaptureView,
} from "../../../shared/resolver";
import { formatBytesShort } from "../../types/download";
import { useLanguage } from "../../context/LanguageContext";
import {
  resolverCaptureIsActive,
  resolverCapturePhase,
} from "./resolverCaptureState";

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function FilesIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="17" x2="13" y2="17" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </svg>
  );
}

const KIND_LABEL_KEYS: Record<ResolverCaptureKind, string> = {
  file: "downloadModal.resolverKindFile",
  torrent: "downloadModal.resolverKindTorrent",
  magnet: "downloadModal.resolverKindMagnet",
  multipart: "downloadModal.resolverKindMultipart",
};

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `${rounded}s`;
  const minutes = Math.floor(rounded / 60);
  const remainder = rounded % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

export function ResolverCapturePanel({
  request,
  capture,
  queue,
  activeCaptureId,
  onSelectCapture,
  commandError,
  busy = false,
  onChangeFolder,
  onToggleAutoExtract,
}: {
  request: ResolverCaptureConfirmationRequest;
  capture: ResolverCaptureView;
  queue: ResolverCaptureView[];
  activeCaptureId: string;
  onSelectCapture?: (captureId: string) => void;
  commandError?: string | null;
  busy?: boolean;
  onChangeFolder?: () => void;
  onToggleAutoExtract?: () => void;
}) {
  const { t } = useLanguage();
  const isTorrent = capture.kind === "magnet" || capture.kind === "torrent";
  const phase = resolverCapturePhase(capture, request);
  const imported = phase === "imported";
  const failed = phase === "failed";
  const active = resolverCaptureIsActive(capture, request);
  const awaitingConfirmation = phase === "awaiting-confirmation";
  const knownTotal = capture.totalBytes != null && capture.totalBytes > 0;
  const percent = knownTotal
    ? Math.min(100, Math.round((capture.receivedBytes / capture.totalBytes!) * 100))
    : null;
  const speed = capture.speedBytesPerSecond ?? 0;
  const eta =
    active && phase === "downloading" && speed > 0 && knownTotal
      ? formatEta(Math.max(0, capture.totalBytes! - capture.receivedBytes) / speed)
      : "";

  const title = imported
    ? t("downloadModal.resolverCompleteTitle")
    : failed
      ? t("downloadModal.resolverFailedTitle")
      : phase === "importing"
        ? t("downloadModal.resolverImporting")
        : phase === "downloading"
          ? isTorrent
            ? t("downloadModal.resolverPreparingTorrent")
            : t("downloadModal.resolverDownloadingTitle")
          : isTorrent
            ? t("downloadModal.resolverTorrentConfirmTitle")
            : t("downloadModal.resolverFileConfirmTitle");

  const description = imported
    ? t("downloadModal.resolverCompleteBody")
    : failed
      ? capture.error || t("downloadModal.resolverFailedBody")
      : phase === "importing"
        ? t("downloadModal.resolverImportingBody")
        : phase === "downloading"
          ? t("downloadModal.resolverDownloadingBody")
          : awaitingConfirmation
            ? request.paused
              ? t("downloadModal.resolverPausedBody")
              : request.started
                ? t("downloadModal.resolverStartedBody")
                : t("downloadModal.resolverConfirmBody")
            : t("downloadModal.resolverConfirmBody");

  const whatNow = failed
    ? t("downloadModal.resolverWhatNowFailed")
    : awaitingConfirmation
      ? isTorrent
        ? t("downloadModal.resolverWhatNowTorrent")
        : t("downloadModal.resolverWhatNowCapture")
      : t("downloadModal.resolverWhatNowWaiting");

  const tone = imported
    ? "success"
    : failed
      ? "danger"
      : active
        ? "accent"
        : "warning";

  return (
    <section
      className={`dlm-resolver-review dlm-resolver-review--${tone}`}
      role={failed ? "alert" : "status"}
      aria-live={failed ? "assertive" : "polite"}
      aria-busy={active || undefined}
    >
      <header className="dlm-resolver-review-head">
        <div className="dlm-resolver-review-icon" aria-hidden>
          {isTorrent ? <FilesIcon /> : <DownloadIcon />}
        </div>
        <div className="dlm-resolver-review-heading">
          <span className="dlm-resolver-review-eyebrow">{request.gameName}</span>
          <h2 className="dlm-resolver-review-title">{title}</h2>
          <p className="dlm-resolver-review-desc">{description}</p>
        </div>
      </header>

      <p className="dlm-resolver-what-now">{whatNow}</p>

      {queue.length > 1 && (
        <div className="dlm-resolver-queue" aria-label={t("downloadModal.queueTitle")}>
          {queue.map((item) => (
            <button
              key={item.id}
              type="button"
              className="dlm-resolver-queue-item"
              aria-pressed={item.id === activeCaptureId}
              disabled={busy}
              onClick={() => onSelectCapture?.(item.id)}
              title={item.filename}
            >
              <span>{item.filename}</span>
              <small>{t(KIND_LABEL_KEYS[item.kind])}</small>
            </button>
          ))}
        </div>
      )}

      {commandError && (
        <div className="dlm-resolver-error" role="alert">
          {commandError}
        </div>
      )}

      <div className="dlm-resolver-file-card">
        <div className="dlm-resolver-file-main">
          <span className="dlm-resolver-label">{t("downloadModal.resolverFile")}</span>
          <strong className="dlm-resolver-filename" title={capture.filename}>
            {capture.filename}
          </strong>
          <span className="dlm-resolver-host">{capture.host || "—"}</span>
          {capture.sourcePage && capture.sourcePage !== capture.url && (
            <span className="dlm-resolver-source-page" title={capture.sourcePage}>
              {capture.sourcePage}
            </span>
          )}
        </div>

        <div className="dlm-resolver-stats">
          <div className="dlm-resolver-stat">
            <span className="dlm-resolver-label">{t("downloadModal.resolverType")}</span>
            <strong>{t(KIND_LABEL_KEYS[capture.kind])}</strong>
          </div>
          <div className="dlm-resolver-stat">
            <span className="dlm-resolver-label">{t("downloadModal.resolverSize")}</span>
            <strong>
              {formatBytesShort(capture.totalBytes)}
              {capture.partCount
                ? ` · ${t("downloadModal.resolverParts", { count: capture.partCount })}`
                : ""}
            </strong>
          </div>
          <div className="dlm-resolver-stat">
            <span className="dlm-resolver-label">{t("downloadModal.resolverSource")}</span>
            <strong title={capture.host}>{capture.host || "—"}</strong>
          </div>
        </div>
      </div>

      <div className="dlm-resolver-destination">
        <span className="dlm-resolver-destination-icon" aria-hidden>
          <FolderIcon />
        </span>
        <span className="dlm-resolver-destination-copy">
          <span className="dlm-resolver-label">{t("downloadModal.resolverDestination")}</span>
          <strong title={request.savePath}>{request.savePath}</strong>
        </span>
        {onChangeFolder && (
          <button
            type="button"
            className="dlm-resolver-destination-change"
            onClick={onChangeFolder}
            disabled={busy || phase === "importing"}
          >
            {t("downloadModal.changeFolder")}
          </button>
        )}
      </div>

      <label className="dlm-resolver-auto-extract">
        <input
          type="checkbox"
          checked={request.autoExtract}
          onChange={onToggleAutoExtract}
          disabled={busy || !onToggleAutoExtract || phase === "importing"}
        />
        <span>{t("downloadModal.autoExtract")}</span>
      </label>

      {awaitingConfirmation && !failed && !imported && (
        <div className="dlm-resolver-trust">
          <span aria-hidden>⚠</span>
          <span>{t("downloadModal.resolverTrustWarning")}</span>
        </div>
      )}

      {active && (
        <div
          className="dlm-state-progress"
          role="progressbar"
          aria-label={t("downloadModal.resolverDownloadingTitle")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={phase === "downloading" && percent != null ? percent : undefined}
          aria-valuetext={
            phase === "importing"
              ? t("downloadModal.resolverImporting")
              : percent != null
                ? `${percent}%`
                : t("download.downloading")
          }
        >
          <div className={`dlm-state-progress-track${percent == null ? " indeterminate" : ""}`}>
            <span
              className="dlm-state-progress-fill"
              style={percent != null ? { width: `${percent}%` } : undefined}
            />
          </div>
          <div className="dlm-state-progress-meta">
            <span>
              {phase === "importing"
                ? t("downloadModal.resolverImporting")
                : `${formatBytesShort(capture.receivedBytes)} · ${t("download.downloading")}`}
            </span>
            <span className="dlm-state-progress-percent">
              {percent != null && phase !== "importing" ? `${percent}%` : ""}
              {speed > 0 && phase === "downloading" ? ` · ${formatBytesShort(speed)}/s` : ""}
              {eta ? ` · ${eta}` : ""}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
