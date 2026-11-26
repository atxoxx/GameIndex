import type {
  ResolverCaptureConfirmationRequest,
  ResolverCaptureKind,
  ResolverCaptureView,
} from "../../../shared/resolver";
import { formatBytesShort } from "../../types/download";
import { useLanguage } from "../../context/LanguageContext";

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
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </svg>
  );
}

const KIND_LABEL_KEYS: Record<ResolverCaptureKind, string> = {
  file: "downloadModal.resolverKindFile",
  torrent: "downloadModal.resolverKindTorrent",
  magnet: "downloadModal.resolverKindMagnet",
  multipart: "downloadModal.resolverKindMultipart",
};

export function ResolverCapturePanel({
  request,
  capture,
  commandError,
}: {
  request: ResolverCaptureConfirmationRequest;
  capture: ResolverCaptureView;
  commandError?: string | null;
}) {
  const { t } = useLanguage();
  const isTorrent = capture.kind === "magnet" || capture.kind === "torrent";
  const imported = capture.state === "imported";
  const failed = capture.state === "failed";
  const active =
    (capture.state === "staging" || capture.state === "importing") &&
    !request.started;
  const awaitingConfirmation =
    request.started || capture.state === "available" || capture.state === "completed";
  const percent =
    capture.totalBytes && capture.totalBytes > 0
      ? Math.min(100, Math.round((capture.receivedBytes / capture.totalBytes) * 100))
      : null;

  const title = imported
    ? t("downloadModal.resolverCompleteTitle")
    : failed
      ? t("downloadModal.resolverFailedTitle")
      : active
        ? isTorrent
          ? t("downloadModal.resolverPreparingTorrent")
          : t("downloadModal.resolverDownloadingTitle")
        : isTorrent
          ? t("downloadModal.resolverTorrentConfirmTitle")
          : t("downloadModal.resolverFileConfirmTitle");

  const description = imported
    ? t("downloadModal.resolverCompleteBody")
    : failed
      ? commandError || capture.error || t("downloadModal.resolverFailedBody")
      : awaitingConfirmation
        ? request.paused
          ? t("downloadModal.resolverPausedBody")
          : t("downloadModal.resolverStartedBody")
        : capture.state === "importing"
          ? t("downloadModal.resolverImportingBody")
          : active
            ? t("downloadModal.resolverDownloadingBody")
            : t("downloadModal.resolverConfirmBody");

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
      </div>

      {awaitingConfirmation && !failed && !imported && (
        <div className="dlm-resolver-trust">
          <span aria-hidden>⚠</span>
          <span>{t("downloadModal.resolverTrustWarning")}</span>
        </div>
      )}

      {active && (
        <div className="dlm-state-progress" aria-hidden>
          <div className="dlm-state-progress-track">
            <span
              className="dlm-state-progress-fill"
              style={{ width: `${capture.state === "importing" ? 100 : percent ?? 8}%` }}
            />
          </div>
          <div className="dlm-state-progress-meta">
            <span>
              {capture.state === "importing"
                ? t("downloadModal.resolverImporting")
                : `${formatBytesShort(capture.receivedBytes)} · ${t("download.downloading")}`}
            </span>
            {percent != null && capture.state !== "importing" && (
              <span className="dlm-state-progress-percent">{percent}%</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
