import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "../ui";
import { useLanguage } from "../../context/LanguageContext";
import { formatByteSize } from "./helpers";
import {
  downloadFolderFor,
  sanitizeFolderName,
  toDisplayPath,
} from "./pathUtils";

interface DiskUsage {
  total: number;
  free: number;
  /** Bytes available to this user (bavail); the number the warning uses. */
  available: number;
}

/**
 * Modern Save-path selector card.
 *
 * Shows the exact folder a download will land in — including the optional
 * game subfolder — so the user never has to guess whether the name was
 * appended already, and warns when the target drive cannot hold the release.
 */
export function SavePathPicker({
  savePath,
  gameName,
  onPickPath,
  createSubfolder = true,
  onToggleSubfolder,
  requiredBytes = null,
}: {
  savePath: string | null;
  gameName: string;
  onPickPath: () => void;
  createSubfolder?: boolean;
  onToggleSubfolder?: (value: boolean) => void;
  requiredBytes?: number | null;
}) {
  const { t } = useLanguage();
  const [disk, setDisk] = useState<DiskUsage | null>(null);
  const [checkingDisk, setCheckingDisk] = useState(false);

  const resolvedFolder = downloadFolderFor(savePath, gameName, createSubfolder);
  const displayPath = resolvedFolder ? toDisplayPath(resolvedFolder) : "";
  const gameFolderName = sanitizeFolderName(gameName);
  const needsDiskCheck = Boolean(savePath) && Number(requiredBytes) > 0;

  // Only the picked folder matters for free space; re-check whenever it moves.
  useEffect(() => {
    if (!savePath || !Number(requiredBytes)) {
      setDisk(null);
      setCheckingDisk(false);
      return;
    }
    let cancelled = false;
    setCheckingDisk(true);
    setDisk(null);
    invoke<DiskUsage>("disk_usage", { path: savePath })
      .then((usage) => {
        if (cancelled) return;
        setDisk(usage);
        setCheckingDisk(false);
      })
      .catch(() => {
        // A failed probe is not actionable — just leave the line out.
        if (!cancelled) setCheckingDisk(false);
      });
    return () => {
      cancelled = true;
    };
  }, [savePath, requiredBytes]);

  const lowSpace = Boolean(
    disk && Number(requiredBytes) > 0 && disk.available < Number(requiredBytes),
  );

  return (
    <div className="dl-destination-card">
      <div className="dl-destination-icon-box">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      </div>

      <div className="dl-destination-content">
        <div className="dl-destination-path-wrap">
          {savePath && (
            <span className="dl-destination-path-label">
              {t("downloadModal.finalSavePathLabel")}
            </span>
          )}
          <span
            className={`dl-destination-path${savePath ? "" : " is-placeholder"}`}
            title={displayPath}
          >
            {savePath ? displayPath : t("downloadModal.noFolderSelected")}
          </span>
        </div>

        {savePath && createSubfolder && (
          <div className="dl-destination-subfolder-row">
            <span className="dl-subfolder-tag">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
              {gameFolderName}
            </span>
            <span className="dl-destination-hint">
              {t("downloadModal.saveLocationHint")}
            </span>
          </div>
        )}

        <label className="dl-destination-subfolder-toggle">
          <input
            type="checkbox"
            checked={createSubfolder}
            onChange={(event) => onToggleSubfolder?.(event.target.checked)}
          />
          <span className="dl-destination-toggle-text">
            <span className="dl-destination-toggle-title">
              {t("downloadModal.createSubfolder")}
            </span>
            <span className="dl-destination-toggle-hint">
              {t("downloadModal.createSubfolderDesc")}
            </span>
          </span>
        </label>

        {needsDiskCheck && checkingDisk && (
          <div className="dl-disk-space">
            {t("downloadModal.diskSpaceChecking")}
          </div>
        )}
        {needsDiskCheck && disk && (
          <div className={`dl-disk-space${lowSpace ? " is-low" : ""}`}>
            {t("downloadModal.diskSpaceSummary", {
              required: formatByteSize(Number(requiredBytes)),
              available: formatByteSize(disk.available),
            })}
            {lowSpace && (
              <span className="dl-disk-space-short">
                {t("downloadModal.diskSpaceInsufficient", {
                  short: formatByteSize(Number(requiredBytes) - disk.available),
                })}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="dl-destination-actions">
        <Button variant="secondary" size="sm" onClick={onPickPath}>
          {savePath ? t("downloadModal.changeFolder") : t("downloadModal.chooseFolder")}
        </Button>
      </div>
    </div>
  );
}
