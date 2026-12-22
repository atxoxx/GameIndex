import { AlertTriangle, FileArchive, Globe, HardDrive } from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import type { PostAction } from "../../../types/download";
import type { CacheCheckStatus, DisplayMatch, IsDownloaded } from "../types";
import { Button } from "../../ui";
import { OptionsSection } from "../OptionsSection";
import { SavePathPicker } from "../SavePathPicker";
import { formatUploadDate } from "../helpers";
import {
  actionKindLabelKey,
  basisLabelKey,
  type ReleaseAction,
  sizeBasisOf,
  versionInfoOf,
} from "./wizardModel";

export function DownloadStep({
  match,
  actions,
  selectedActionIndex,
  onSelectAction,
  installedVersion,
  isDownloaded,
  detailLoading,
  detailError,
  onRetryDetail,
  savePath,
  gameName,
  onPickPath,
  createSubfolder,
  onToggleSubfolder,
  requiredBytes,
  onDiskStateChange,
  autoExtract,
  onAutoExtract,
  expert,
  chooseFiles,
  onChooseFiles,
  onSelectFiles,
  isFetchingFiles,
  useDebrid,
  onUseDebrid,
  debridConfigured,
  cacheStatus,
  postActions,
  onPostActionsChange,
  onOpenDebridSettings,
}: {
  match: DisplayMatch | null;
  actions: ReleaseAction[];
  selectedActionIndex: number;
  onSelectAction: (index: number) => void;
  installedVersion?: string | null;
  isDownloaded: IsDownloaded;
  detailLoading: boolean;
  detailError: string | null;
  onRetryDetail: () => void;
  savePath: string | null;
  gameName: string;
  onPickPath: () => void;
  createSubfolder: boolean;
  onToggleSubfolder: (value: boolean) => void;
  requiredBytes: number | null;
  onDiskStateChange: (state: {
    lowSpace: boolean;
    checking: boolean;
    available: number | null;
    required: number | null;
  }) => void;
  autoExtract: boolean;
  onAutoExtract: (value: boolean) => void;
  expert: boolean;
  chooseFiles: boolean;
  onChooseFiles: (value: boolean) => void;
  onSelectFiles: () => void;
  isFetchingFiles: boolean;
  useDebrid: boolean;
  onUseDebrid: (value: boolean) => void;
  debridConfigured: boolean;
  cacheStatus: CacheCheckStatus;
  postActions: PostAction[] | null;
  onPostActionsChange: (next: PostAction[] | null) => void;
  onOpenDebridSettings: () => void;
}) {
  const { t, language } = useLanguage();
  if (!match) {
    return (
      <div className="dlw-step-body">
        <div className="dlw-state">
          <div className="dlw-state-icon">
            <HardDrive size={22} aria-hidden />
          </div>
          <h3>{t("downloadModal.wizardNoReleaseSelected")}</h3>
          <p>{t("downloadModal.wizardSelectRelease")}</p>
        </div>
      </div>
    );
  }

  const version = versionInfoOf(match);
  const sizeKind = sizeBasisOf(match);
  const selectedAction = actions[selectedActionIndex] ?? actions[0] ?? null;
  const isBrowserAction = selectedAction?.kind === "browser" || selectedAction?.kind === "web";
  const isDirectAction = selectedAction?.kind === "direct";
  const downloaded = isDownloaded(match);

  return (
    <div className="dlw-step-body">
      <div className="dlw-section-head">
        <div>
          <h3 className="dlw-section-title">{t("downloadModal.wizardDownloadTitle")}</h3>
          <p className="dlw-section-hint">{t("downloadModal.wizardCheckRelease")}</p>
        </div>
      </div>

      <section className="dlw-summary-card" aria-label={t("downloadModal.wizardSummary")}>
        <div className="dlw-summary-main">
          <span className="dlw-eyebrow">{match.sourceName}</span>
          <h4 className="dlw-summary-title" title={match.title}>
            {match.title}
          </h4>
          <div className="dlw-chip-row">
            <span className="dlw-chip">
              {t("downloadModal.detailVersion")}:{" "}
              {version.value ?? t("downloadModal.unknownVersion")}
              {version.value && <span className="dlw-basis">{t(basisLabelKey(version.kind))}</span>}
            </span>
            <span className="dlw-chip">
              {match.fileSize || t("downloadModal.unknownSize")}
              {match.fileSize?.trim() && (
                <span className="dlw-basis">{t(basisLabelKey(sizeKind))}</span>
              )}
            </span>
            {selectedAction && (
              <span className="dlw-chip">{t(actionKindLabelKey(selectedAction.kind))}</span>
            )}
            {downloaded && (
              <span className="dlw-badge dlw-badge--success">
                {t("downloads.alreadyDownloaded")}
              </span>
            )}
          </div>
          {match.description && <p className="dlw-summary-desc">{match.description}</p>}
          {detailLoading && (
            <span className="dlw-detail-loading" role="status">
              <span className="dlw-spinner dlw-spinner--sm" aria-hidden />
              {t("downloadModal.wizardLoadingDetail")}
            </span>
          )}
          {detailError && !detailLoading && (
            <div className="dlw-inline-alert" role="alert">
              <AlertTriangle size={15} aria-hidden />
              <span>{t("downloadModal.wizardDetailFailed")}</span>
              <Button variant="secondary" size="sm" onClick={onRetryDetail}>
                {t("downloadModal.wizardDetailRetry")}
              </Button>
            </div>
          )}
        </div>
        <dl className="dlw-facts dlw-facts--compact">
          {match.releaseGroup && (
            <div>
              <dt>{t("downloadModal.detailReleaseGroup")}</dt>
              <dd>{match.releaseGroup}</dd>
            </div>
          )}
          {installedVersion && version.value && (
            <div>
              <dt>{t("downloadModal.installedVersionLabel")}</dt>
              <dd>{installedVersion}</dd>
            </div>
          )}
          {match.uploadDate && (
            <div>
              <dt>{t("downloadModal.detailUploaded")}</dt>
              <dd>{formatUploadDate(match.uploadDate, language)}</dd>
            </div>
          )}
          {match.checksums && match.checksums.length > 0 && (
            <div>
              <dt>{t("downloadModal.detailChecksums")}</dt>
              <dd>{t("downloadModal.checksumCount", { count: match.checksums.length })}</dd>
            </div>
          )}
          {match.fileList && match.fileList.length > 0 && (
            <div>
              <dt>{t("downloadModal.detailFiles")}</dt>
              <dd>
                <FileArchive size={13} aria-hidden /> {match.fileList.length}
              </dd>
            </div>
          )}
        </dl>
      </section>

      {actions.length > 0 && (
        <section className="dlw-panel">
          <h4 className="dlw-panel-title">{t("downloadModal.wizardMirrors")}</h4>
          <div className="dlw-action-list" role="radiogroup" aria-label={t("downloadModal.selectMirror")}>
            {actions.map((action, index) => {
              const selected = index === Math.min(selectedActionIndex, actions.length - 1);
              return (
                <button
                  key={`${action.uri}-${index}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`dlw-action-row${selected ? " is-selected" : ""}`}
                  onClick={() => onSelectAction(index)}
                >
                  <span className={`dlw-type-dot dlw-type-dot--${action.kind}`} aria-hidden />
                  <span className="dlw-action-copy">
                    <span className="dlw-action-label">
                      {action.kind === "browser" ? (
                        <Globe size={14} aria-hidden />
                      ) : null}
                      {action.kind === "browser"
                        ? t("downloadModal.openInBrowserResolver")
                        : action.label}
                    </span>
                    <span className="dlw-action-hint">
                      {action.kind === "browser"
                        ? t("downloadModal.wizardActionBrowserHint")
                        : t(actionKindLabelKey(action.kind))}
                    </span>
                  </span>
                  <span className="dlw-meta">{action.hostName}</span>
                </button>
              );
            })}
          </div>
          {selectedAction?.kind === "browser" && (
            <p className="dlw-panel-note">{t("downloadModal.browserResolverDesc")}</p>
          )}
          {selectedAction?.kind === "web" && (
            <p className="dlw-panel-note">{t("downloadModal.webHint")}</p>
          )}
        </section>
      )}

      <section className="dlw-panel">
        <h4 className="dlw-panel-title">{t("downloadModal.destinationFolder")}</h4>
        <SavePathPicker
          savePath={savePath}
          gameName={gameName}
          onPickPath={onPickPath}
          createSubfolder={createSubfolder}
          onToggleSubfolder={onToggleSubfolder}
          requiredBytes={isBrowserAction ? null : requiredBytes}
          onDiskStateChange={onDiskStateChange}
          highlight={!savePath}
        />
      </section>

      {expert ? (
        <section className="dlw-panel">
          <h4 className="dlw-panel-title">{t("downloadModal.wizardExpertTools")}</h4>
          <OptionsSection
            autoExtract={autoExtract}
            onAutoExtract={onAutoExtract}
            chooseFiles={chooseFiles}
            onChooseFiles={onChooseFiles}
            onSelectFiles={onSelectFiles}
            isFetchingFiles={isFetchingFiles}
            isDirect={isDirectAction || isBrowserAction}
            useDebrid={useDebrid}
            onUseDebrid={onUseDebrid}
            debridAvailable={debridConfigured}
            debridConfigured={debridConfigured}
            showDebridSetup
            cacheStatus={cacheStatus}
            onOpenDebridSettings={onOpenDebridSettings}
            postActions={postActions}
            onPostActionsChange={onPostActionsChange}
          />
        </section>
      ) : (
        <section className="dlw-panel">
          <h4 className="dlw-panel-title">{t("downloadModal.options")}</h4>
          <label className="dlw-toggle-row">
            <span>
              <span className="dlw-toggle-title">{t("downloadModal.autoExtract")}</span>
              <span className="dlw-toggle-desc">{t("downloadModal.autoExtractDesc")}</span>
            </span>
            <input
              type="checkbox"
              checked={autoExtract}
              onChange={(event) => onAutoExtract(event.target.checked)}
            />
          </label>
        </section>
      )}
    </div>
  );
}
