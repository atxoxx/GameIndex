import type {
  ResolverCaptureConfirmationRequest,
  ResolverCaptureView,
} from "../../../shared/resolver";
import { formatBytesShort } from "../../types/download";
import { useLanguage } from "../../context/LanguageContext";
import { StatePanel } from "./StatePanel";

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
  const awaitingConfirmation = request.started;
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

  return (
    <StatePanel
      tone={imported ? "success" : failed ? "danger" : active && !awaitingConfirmation ? "accent" : "warning"}
      icon={isTorrent ? <FilesIcon /> : <DownloadIcon />}
      eyebrow={request.gameName}
      title={title}
      description={description}
      busy={active && !awaitingConfirmation}
      role={failed ? "alert" : "status"}
    >
      {commandError && (
        <div className="dlm-resolver-error" role="alert">
          {commandError}
        </div>
      )}

      <dl className="dlm-resolver-details">
        <div>
          <dt>{t("downloadModal.resolverFile")}</dt>
          <dd title={capture.filename}>{capture.filename}</dd>
        </div>
        <div>
          <dt>{t("downloadModal.resolverSource")}</dt>
          <dd>{capture.host || "—"}</dd>
        </div>
        <div>
          <dt>{t("downloadModal.resolverSize")}</dt>
          <dd>
            {formatBytesShort(capture.totalBytes)}
            {capture.partCount ? ` · ${t("downloadModal.resolverParts", { count: capture.partCount })}` : ""}
          </dd>
        </div>
        <div className="dlm-resolver-destination">
          <dt>{t("downloadModal.resolverDestination")}</dt>
          <dd title={request.savePath}>{request.savePath}</dd>
        </div>
      </dl>

      {active && !awaitingConfirmation && (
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
    </StatePanel>
  );
}
