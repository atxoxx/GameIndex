import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDownloadLive, useDownloadSettings } from "../../context/DownloadContext";
import { formatBytesShort, isActiveStatus } from "../../types/download";
import { useSizeUnit } from "../../hooks/useSizeUnit";
import { useLanguage } from "../../context/LanguageContext";
import type { MountUsage } from "../../pages/storage/mounts";
import { HardDriveIcon } from "./DownloadIcons";

interface DiskUsageResult {
  total: number;
  free: number;
  available: number;
  mountPoint?: string;
}

/** How often the destination's free space is re-read while the band is on screen. */
const DISK_REFRESH_MS = 15_000;

export default function DriveSpaceWidget() {
  const { downloads } = useDownloadLive();
  const { defaultDownloadPath } = useDownloadSettings();
  const { unit } = useSizeUnit();
  const { t } = useLanguage();
  const [diskStats, setDiskStats] = useState<DiskUsageResult | null>(null);

  // The download list gets a fresh identity on every 2 s progress tick, so the
  // path — not the array — keys the disk probe. Only the destination string
  // changing (or the widget mounting) re-runs `resolve_mounts`.
  const targetPath = useMemo(() => {
    if (defaultDownloadPath) return defaultDownloadPath;
    return downloads.find((d) => d.savePath)?.savePath ?? "";
  }, [downloads, defaultDownloadPath]);

  useEffect(() => {
    if (!targetPath) {
      setDiskStats(null);
      return;
    }

    let cancelled = false;
    // `resolve_mounts` returns the real mount point, so the widget
    // labels the actual disk on Linux instead of guessing from a
    // hardcoded drive letter. The queue rewrites its rows every 2 s, which
    // is far too often to stat the filesystem, so the probe runs on the
    // destination changing and then on a slow refresh while the page is open.
    const probe = () => {
      invoke<MountUsage[]>("resolve_mounts", { paths: [targetPath] })
        .then((rows) => {
          const row = rows[0];
          if (cancelled || !row || row.total <= 0) return;
          setDiskStats({
            total: row.total,
            free: row.free,
            available: row.available,
            mountPoint: row.mountPoint,
          });
        })
        .catch(() => {
          if (!cancelled) setDiskStats(null);
        });
    };

    probe();
    // The probe is a filesystem stat: keep it off while the window is hidden
    // (the band is not visible then) and re-read once on return so the free
    // space is not stale.
    let refresh: number | undefined;
    const startRefresh = () => {
      if (refresh === undefined) refresh = window.setInterval(probe, DISK_REFRESH_MS);
    };
    const stopRefresh = () => {
      if (refresh !== undefined) {
        window.clearInterval(refresh);
        refresh = undefined;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stopRefresh();
      } else {
        probe();
        startRefresh();
      }
    };
    if (!document.hidden) startRefresh();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      stopRefresh();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [targetPath]);

  // Compute total size required by active/queued downloads that are not finished
  const queueRequiredBytes = downloads.reduce((acc, d) => {
    if (isActiveStatus(d.status) && d.totalSize && d.totalSize > d.downloaded) {
      return acc + (d.totalSize - d.downloaded);
    }
    return acc;
  }, 0);

  if (!diskStats) return null;

  const usedBytes = Math.max(0, diskStats.total - diskStats.free);
  const usedPercent = Math.min(100, Math.max(0, (usedBytes / diskStats.total) * 100));
  const isLowSpace = diskStats.free < 10 * 1024 * 1024 * 1024; // < 10GB
  const isQueueExceeding = queueRequiredBytes > diskStats.free;

  // Extract drive letter / label
  let driveLabel = diskStats.mountPoint || targetPath;
  try {
    if (!diskStats.mountPoint) {
      const match = targetPath.match(/^([A-Za-z]:)/);
      if (match) {
        driveLabel = match[1];
      } else if (targetPath.startsWith("/")) {
        const parts = targetPath.split("/").filter(Boolean);
        driveLabel = parts.length > 0 ? `/${parts[0]}` : "/";
      }
    }
  } catch {}

  return (
    <div
      className={`dl-drive-widget${isLowSpace || isQueueExceeding ? " dl-drive-widget--warning" : ""}`}
      role="region"
      aria-label={t("downloads.driveDestination")}
    >
      <div className="dl-drive-header">
        <div className="dl-drive-info">
          <span className="dl-drive-icon" aria-hidden="true">
            <HardDriveIcon style={{ width: 14, height: 14 }} />
          </span>
          <span className="dl-drive-name">{driveLabel}</span>
          <span className="dl-drive-free">
            {formatBytesShort(diskStats.free, unit)} {t("downloads.driveFree")}
          </span>
        </div>
        <div className="dl-drive-meta">
          {queueRequiredBytes > 0 && (
            <span
              className={`dl-drive-queue-tag${isQueueExceeding ? " exceed" : ""}`}
              title={t("downloads.driveRequired")}
            >
              {t("downloads.driveRequired")}: {formatBytesShort(queueRequiredBytes, unit)}
            </span>
          )}
          <span className="dl-drive-total">
            / {formatBytesShort(diskStats.total, unit)}
          </span>
        </div>
      </div>

      <div className="dl-drive-bar">
        <div
          className={`dl-drive-bar-fill${usedPercent > 90 || isQueueExceeding ? " danger" : usedPercent > 75 ? " warning" : ""}`}
          style={{ width: `${usedPercent}%` }}
        />
        {queueRequiredBytes > 0 && !isQueueExceeding && (
          <div
            className="dl-drive-bar-queue"
            style={{
              left: `${usedPercent}%`,
              width: `${Math.min(100 - usedPercent, (queueRequiredBytes / diskStats.total) * 100)}%`,
            }}
            title={`${t("downloads.driveRequired")}: ${formatBytesShort(queueRequiredBytes, unit)}`}
          />
        )}
      </div>

      {isQueueExceeding && (
        <div className="dl-drive-alert">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ width: 12, height: 12, flexShrink: 0 }} aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <span>{t("downloads.driveLowWarning")}</span>
        </div>
      )}
    </div>
  );
}
