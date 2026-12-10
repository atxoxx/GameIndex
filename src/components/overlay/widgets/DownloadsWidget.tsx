import { Download } from "lucide-react";
import { useDownloadLive } from "../../../context/DownloadContext";
import { useLanguage } from "../../../context/LanguageContext";
import { formatBytesPerSecond, formatEta, formatProgress } from "../../../types/download";
import { Badge, Card } from "../../ui";
import type { OverlayWidgetProps } from "./types";

/** Active download progress (name, %, speed, ETA, bar) from the download store. */
export default function DownloadsWidget({ bare = false }: OverlayWidgetProps) {
  const { activeDownloads, activeCount } = useDownloadLive();
  const { t } = useLanguage();

  return (
    <Card variant="glass" className="overlay-widget">
      {!bare && (
        <div className="overlay-widget__head">
          <span className="overlay-widget__icon" aria-hidden>
            <Download />
          </span>
          <h3 className="overlay-widget__title">{t("overlay.widget.downloads")}</h3>
          {activeCount > 0 && <Badge variant="info">{activeCount}</Badge>}
        </div>
      )}

      {activeCount === 0 ? (
        <p className="overlay-widget__empty">{t("overlay.downloads.none")}</p>
      ) : (
        <ul className="overlay-list overlay-downloads">
          {activeDownloads.slice(0, 4).map((download) => {
            const pct =
              typeof download.progress === "number" && Number.isFinite(download.progress)
                ? Math.round(Math.max(0, Math.min(1, download.progress)) * 100)
                : null;
            const speed =
              typeof download.downloadSpeed === "number" && download.downloadSpeed > 0
                ? formatBytesPerSecond(download.downloadSpeed)
                : "0 B/s";
            const eta = formatEta(
              download.downloaded,
              download.totalSize,
              download.downloadSpeed ?? 0,
              t,
            );
            return (
              <li key={download.id} className="overlay-download-row">
                <span className="overlay-list__name" title={download.name}>
                  {download.name}
                </span>
                <span className="overlay-list__meta overlay-download-row__meta">
                  {formatProgress(download.progress)} · {speed}
                  {eta ? ` · ${eta}` : ""}
                </span>
                <span
                  className="overlay-download-row__bar"
                  role="progressbar"
                  aria-valuenow={pct ?? undefined}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${download.name} ${formatProgress(download.progress)}`}
                >
                  <span
                    className="overlay-download-row__fill"
                    style={{ width: `${pct ?? 100}%` }}
                    data-indeterminate={pct === null ? "true" : undefined}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
