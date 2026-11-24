// DownloadRow — one download's name, progress bar and actions row.
// Owns its focusable hooks unconditionally (rules-of-hooks).

import { useLanguage } from "../../../context/LanguageContext";
import { useFocusable } from "../../../hooks/useFocusable";
import type { TorrentDownload } from "../../../context/DownloadContext";

export default function DownloadRow({
  dl,
  focusKey,
  virtualKey,
  onPause,
  onResume,
  onCancel,
}: {
  dl: TorrentDownload;
  focusKey?: string;
  virtualKey?: string;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
}) {
  const { t } = useLanguage();
  const resumeProps = useFocusable(onResume);
  const pauseProps = useFocusable(onPause);
  const cancelProps = useFocusable(onCancel);

  const isDownloading =
    dl.status.kind === "downloading" || dl.status.kind === "fetchingMetadata";

  // Human status label — the six shared kinds reuse the desktop
  // `download.status.*` keys; `seeding` has no desktop key yet.
  const statusLabel =
    dl.status.kind === "seeding"
      ? t("bigscreen.system.statusSeeding")
      : t(`download.status.${dl.status.kind}`);

  const primaryFocusAttrs = {
    "data-focus-key": focusKey,
    "data-virtual-key": virtualKey,
  };

  return (
    <div className="system-download-row">
      <div className="dl-row-header">
        <span className="dl-name">{dl.name}</span>
        <span className="dl-status-badge">{statusLabel}</span>
      </div>
      <div className="dl-progress-container">
        <div className="dl-progress-bar">
          <div className="dl-progress-fill" style={{ width: `${(dl.progress || 0) * 100}%` }} />
        </div>
        <span className="dl-percent">{Math.round((dl.progress || 0) * 100)}%</span>
      </div>
      <div className="dl-actions-row">
        {isDownloading ? (
          <button
            type="button"
            className="dl-action-btn dl-btn-pause"
            {...pauseProps}
            {...primaryFocusAttrs}
          >
            {t("bigscreen.system.pause")}
          </button>
        ) : (
          <button
            type="button"
            className="dl-action-btn dl-btn-play"
            {...resumeProps}
            {...primaryFocusAttrs}
          >
            {t("bigscreen.system.resume")}
          </button>
        )}
        <button type="button" className="dl-action-btn dl-btn-cancel" {...cancelProps}>
          {t("bigscreen.system.cancel")}
        </button>
      </div>
    </div>
  );
}
