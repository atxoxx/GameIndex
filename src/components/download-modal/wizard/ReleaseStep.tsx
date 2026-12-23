import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  FileArchive,
  Globe,
  Layers,
  Star,
} from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import type { CacheCheckStatus, DisplayMatch, IsDownloaded } from "../types";
import type { DownloadFilters, FilterPreset } from "../useFilterPresets";
import type { SourceFilterOption } from "../types";
import { Button } from "../../ui";
import { DownloadToolbar } from "../DownloadToolbar";
import { formatUploadDate } from "../helpers";
import { formatMatchPercent } from "../statusLabels";
import { compareVersions, parseVersionFromTitle } from "../../../utils/gameVersions";
import {
  actionKindLabelKey,
  basisLabelKey,
  isWeakRelease,
  releaseActions,
  sizeBasisOf,
  versionInfoOf,
} from "./wizardModel";

export interface ReleaseStepProps {
  siteName: string;
  isAllSites: boolean;
  releases: DisplayMatch[];
  totalCount: number;
  selectedId: string | null;
  recommendedId: string | null;
  onSelect: (id: string) => void;
  onContinue: (id?: string) => void;
  installedVersion?: string | null;
  isDownloaded: IsDownloaded;
  detailLoading: boolean;
  detailError: string | null;
  onRetryDetail: () => void;
  expert: boolean;
  filters: DownloadFilters;
  onFiltersChange: (patch: Partial<DownloadFilters>) => void;
  onClearFilters: () => void;
  sourceFilterOptions: SourceFilterOption[];
  groupOptions: string[];
  platformValues: string[];
  presets: FilterPreset[];
  activePresetId: string | null;
  onApplyPreset: (preset: FilterPreset) => void;
  onSavePreset: (name: string) => void;
  onDeletePreset: (id: string) => void;
  batchMode: boolean;
  onToggleBatchMode: () => void;
  batchSelected: Set<string>;
  onToggleBatch: (id: string) => void;
  compareIds: Set<string>;
  onToggleCompare: (id: string) => void;
  compareCount: number;
  onOpenCompare: () => void;
  cacheAvailable: boolean;
  cacheStatuses: Map<string, CacheCheckStatus>;
  newerCount: number;
  shownCount: number;
  weakCount: number;
  hiddenWeakCount: number;
  showWeakMatches: boolean;
  onToggleWeak: () => void;
  backendQuery: string;
  onBackendQueryChange: (value: string) => void;
  onBackendQuerySubmit: () => void;
}

function releaseTypeKey(match: DisplayMatch): string {
  const action = releaseActions(match)[0];
  return action ? actionKindLabelKey(action.kind) : "downloadModal.typeUnknown";
}

function isNewerThanInstalled(match: DisplayMatch, installedVersion?: string | null): boolean {
  if (!installedVersion) return false;
  const version = match.version?.trim() || parseVersionFromTitle(match.title);
  return version ? compareVersions(version, installedVersion) > 0 : false;
}

function ReleasePreview({
  match,
  loading,
  error,
  onRetryDetail,
  installedVersion,
  isDownloaded,
}: {
  match: DisplayMatch | null;
  loading: boolean;
  error: string | null;
  onRetryDetail: () => void;
  installedVersion?: string | null;
  isDownloaded: IsDownloaded;
}) {
  const { t, language } = useLanguage();
  if (!match) {
    return (
      <aside className="dlw-preview" aria-label={t("downloadModal.wizardPreviewAria")}>
        <div className="dlw-preview-empty">{t("downloadModal.wizardSelectRelease")}</div>
      </aside>
    );
  }
  const version = versionInfoOf(match);
  const sizeKind = sizeBasisOf(match);
  const actions = releaseActions(match);
  const downloaded = isDownloaded(match);

  return (
    <aside className="dlw-preview" aria-label={t("downloadModal.wizardPreviewAria")}>
      <div className="dlw-preview-head">
        <span className="dlw-eyebrow">{t("downloadModal.wizardSummary")}</span>
        <h4 className="dlw-preview-title" title={match.title}>
          {match.title}
        </h4>
        <div className="dlw-chip-row">
          {downloaded && <span className="dlw-badge dlw-badge--success">{t("downloads.alreadyDownloaded")}</span>}
          {isNewerThanInstalled(match, installedVersion) && (
            <span className="dlw-badge dlw-badge--info">{t("downloads.updateAvailable")}</span>
          )}
          {isWeakRelease(match) && (
            <span className="dlw-badge dlw-badge--warning">{t("downloadModal.partialMatch")}</span>
          )}
        </div>
      </div>

      {loading && (
        <div className="dlw-detail-loading" role="status">
          <span className="dlw-spinner dlw-spinner--sm" aria-hidden />
          {t("downloadModal.wizardLoadingDetail")}
        </div>
      )}
      {error && !loading && (
        <div className="dlw-inline-alert" role="alert">
          <AlertTriangle size={15} aria-hidden />
          <span title={error}>{t("downloadModal.wizardDetailFailed")}</span>
          <Button variant="secondary" size="sm" onClick={onRetryDetail}>
            {t("downloadModal.wizardDetailRetry")}
          </Button>
        </div>
      )}

      <dl className="dlw-facts">
        <div>
          <dt>{t("downloadModal.detailVersion")}</dt>
          <dd>
            {version.value ?? t("downloadModal.unknownVersion")}
            {version.value && (
              <span className="dlw-basis">{t(basisLabelKey(version.kind))}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>{t("downloadModal.detailSize")}</dt>
          <dd>
            {match.fileSize || t("downloadModal.unknownSize")}
            {match.fileSize?.trim() && (
              <span className="dlw-basis">{t(basisLabelKey(sizeKind))}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>{t("downloadModal.detailSource")}</dt>
          <dd>{match.sourceName}</dd>
        </div>
        <div>
          <dt>{t("downloadModal.detailType")}</dt>
          <dd>{t(releaseTypeKey(match))}</dd>
        </div>
        {match.releaseGroup && (
          <div>
            <dt>{t("downloadModal.detailReleaseGroup")}</dt>
            <dd>{match.releaseGroup}</dd>
          </div>
        )}
        {match.platform && (
          <div>
            <dt>{t("downloadModal.detailPlatform")}</dt>
            <dd>{match.platform}</dd>
          </div>
        )}
        <div>
          <dt>{t("downloadModal.detailUploaded")}</dt>
          <dd>{match.uploadDate ? formatUploadDate(match.uploadDate, language) : "—"}</dd>
        </div>
        <div>
          <dt>{t("downloadModal.detailConfidence")}</dt>
          <dd>{formatMatchPercent(match.matchScore)}</dd>
        </div>
      </dl>

      {match.description && (
        <div className="dlw-preview-block">
          <span className="dlw-preview-label">{t("downloadModal.detailDescription")}</span>
          <p className="dlw-preview-description">{match.description}</p>
        </div>
      )}

      {actions.length > 0 && (
        <div className="dlw-preview-block">
          <span className="dlw-preview-label">{t("downloadModal.sectionMirrors")}</span>
          <ul className="dlw-preview-list">
            {actions.map((action, index) => (
              <li key={`${action.uri}-${index}`}>
                <span className={`dlw-type-dot dlw-type-dot--${action.kind}`} aria-hidden />
                <span className="dlw-preview-list-label">{action.label}</span>
                <span className="dlw-preview-list-kind">{t(actionKindLabelKey(action.kind))}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {match.checksums && match.checksums.length > 0 && (
        <div className="dlw-preview-block">
          <span className="dlw-preview-label">{t("downloadModal.detailChecksums")}</span>
          <ul className="dlw-preview-hashes">
            {match.checksums.slice(0, 4).map((sum, index) => (
              <li key={`${sum.algo}-${index}`} title={`${sum.algo}: ${sum.value}`}>
                <span className="dlw-hash-algo">{sum.algo}</span>
                <span className="dlw-hash-value">{sum.value}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {match.fileList && match.fileList.length > 0 && (
        <div className="dlw-preview-block">
          <span className="dlw-preview-label">
            {t("downloadModal.detailFiles")} ({match.fileList.length})
          </span>
          <ul className="dlw-preview-files">
            {match.fileList.slice(0, 6).map((file, index) => (
              <li key={`${file.name}-${index}`} title={file.name}>
                <FileArchive size={13} aria-hidden />
                <span className="dlw-preview-file-name">{file.name}</span>
              </li>
            ))}
            {match.fileList.length > 6 && (
              <li className="dlw-preview-more">
                +{match.fileList.length - 6} {t("downloadModal.detailFiles").toLowerCase()}
              </li>
            )}
          </ul>
        </div>
      )}

      {!match.browserUrl && match.detailUrl && (
        <div className="dlw-preview-link">
          <Globe size={13} aria-hidden />
          <span title={match.detailUrl}>{match.detailUrl}</span>
        </div>
      )}
    </aside>
  );
}

export function ReleaseStep({
  siteName,
  isAllSites,
  releases,
  totalCount,
  selectedId,
  recommendedId,
  onSelect,
  onContinue,
  installedVersion,
  isDownloaded,
  detailLoading,
  detailError,
  onRetryDetail,
  expert,
  filters,
  onFiltersChange,
  onClearFilters,
  sourceFilterOptions,
  groupOptions,
  platformValues,
  presets,
  activePresetId,
  onApplyPreset,
  onSavePreset,
  onDeletePreset,
  batchMode,
  onToggleBatchMode,
  batchSelected,
  onToggleBatch,
  compareIds,
  onToggleCompare,
  compareCount,
  onOpenCompare,
  cacheAvailable,
  cacheStatuses,
  newerCount,
  shownCount,
  weakCount,
  hiddenWeakCount,
  showWeakMatches,
  onToggleWeak,
  backendQuery,
  onBackendQueryChange,
  onBackendQuerySubmit,
}: ReleaseStepProps) {
  const { t, language } = useLanguage();
  const selectedMatch = releases.find((match) => match.id === selectedId) ?? null;
  const [visibleLimit, setVisibleLimit] = useState(60);
  useEffect(() => {
    setVisibleLimit(60);
  }, [siteName, isAllSites, releases.length]);
  const shownReleases = releases.slice(0, visibleLimit);

  return (
    <div className="dlw-step-body">
      <div className="dlw-section-head">
        <div>
          <h3 className="dlw-section-title">
            {t("downloadModal.wizardReleaseTitle")}
            {siteName ? ` — ${siteName}` : ""}
          </h3>
          <p className="dlw-section-hint">
            {isAllSites
              ? t("downloadModal.wizardAllSitesHint")
              : t("downloadModal.wizardReleaseHint", { count: releases.length })}
          </p>
        </div>
      </div>

      {releases.length > 0 && (
        <div className="dlw-sort-bar">
          <button
            type="button"
            className={`dlw-sort-btn${filters.sortBy === "name_asc" ? " is-active" : ""}`}
            aria-label={t("downloadModal.columnRelease")}
            aria-pressed={filters.sortBy === "name_asc"}
            onClick={() => onFiltersChange({ sortBy: "name_asc" })}
          >
            {t("downloadModal.columnRelease")}
          </button>
          <button
            type="button"
            className={`dlw-sort-btn${
              filters.sortBy === "size_desc" || filters.sortBy === "size_asc"
                ? " is-active"
                : ""
            }`}
            aria-label={t("downloadModal.detailSize")}
            aria-pressed={filters.sortBy === "size_desc" || filters.sortBy === "size_asc"}
            onClick={() =>
              onFiltersChange({
                sortBy: filters.sortBy === "size_desc" ? "size_asc" : "size_desc",
              })
            }
          >
            {t("downloadModal.detailSize")}
          </button>
          <button
            type="button"
            className={`dlw-sort-btn${filters.sortBy === "seeds" ? " is-active" : ""}`}
            aria-label={t("downloadModal.columnSeeds")}
            aria-pressed={filters.sortBy === "seeds"}
            onClick={() => onFiltersChange({ sortBy: "seeds" })}
          >
            {t("downloadModal.columnSeeds")}
          </button>
          <button
            type="button"
            className={`dlw-sort-btn${
              filters.sortBy === "recommended" ||
              filters.sortBy === "relevance" ||
              filters.sortBy === "cached"
                ? " is-active"
                : ""
            }`}
            aria-label={t("downloadModal.columnMatch")}
            aria-pressed={
              filters.sortBy === "recommended" ||
              filters.sortBy === "relevance" ||
              filters.sortBy === "cached"
            }
            onClick={() => onFiltersChange({ sortBy: "recommended" })}
          >
            {t("downloadModal.columnMatch")}
          </button>
        </div>
      )}

      {expert && totalCount > 0 && (
        <div className="dlw-expert-toolbar">
          <DownloadToolbar
            filters={filters}
            onChange={onFiltersChange}
            onClearFilters={onClearFilters}
            sourceFilterOptions={sourceFilterOptions}
            groupOptions={groupOptions}
            platformValues={platformValues}
            compareCount={compareCount}
            onOpenCompare={onOpenCompare}
            installedVersion={installedVersion}
            newerCount={newerCount}
            shownCount={shownCount}
            totalCount={totalCount}
            presets={presets}
            activePresetId={activePresetId}
            onApplyPreset={onApplyPreset}
            onSavePreset={onSavePreset}
            onDeletePreset={onDeletePreset}
            batchMode={batchMode}
            onToggleBatchMode={onToggleBatchMode}
            selectedCount={batchSelected.size}
            cacheAvailable={cacheAvailable}
            backendQuery={backendQuery}
            onBackendQueryChange={onBackendQueryChange}
            onBackendQuerySubmit={onBackendQuerySubmit}
          />
        </div>
      )}

      {weakCount > 0 && (
        <div className="dlw-weak-banner">
          <span>
            {hiddenWeakCount > 0
              ? t("downloadModal.weakHiddenBody", {
                  count: hiddenWeakCount,
                  plural: hiddenWeakCount !== 1 ? "s" : "",
                })
              : t("downloadModal.partialMatch")}
          </span>
          <button type="button" className="dlw-link-btn" onClick={onToggleWeak}>
            {showWeakMatches
              ? t("downloadModal.hideWeakMatches")
              : t("downloadModal.showWeakMatches", {
                  count: weakCount,
                  plural: weakCount !== 1 ? "s" : "",
                })}
          </button>
        </div>
      )}

      {releases.length === 0 ? (
        <div className="dlw-state">
          <div className="dlw-state-icon">
            <Layers size={22} aria-hidden />
          </div>
          <h3>{t("downloadModal.wizardNoReleases")}</h3>
          <p>{t("downloadModal.wizardNoReleasesHint")}</p>
        </div>
      ) : (
        <div className="dlw-release-layout">
          <div className="dlw-release-list" role="listbox" aria-label={t("downloadModal.wizardReleaseTitle")}>
            {shownReleases.map((match) => {
              const selected = match.id === selectedId;
              const recommended = match.id === recommendedId;
              const version = versionInfoOf(match);
              const sizeKind = sizeBasisOf(match);
              const action = releaseActions(match)[0];
              const downloaded = isDownloaded(match);
              const newer = isNewerThanInstalled(match, installedVersion);
              const weak = isWeakRelease(match);
              const cacheStatus = cacheStatuses.get(match.id);
              const pinned = compareIds.has(match.id);
              const checked = batchSelected.has(match.id);
              return (
                <div
                  key={match.id}
                  className={`dlw-release-row${selected ? " is-selected" : ""}`}
                  role="option"
                  aria-selected={selected}
                >
                  {expert && batchMode && (
                    <input
                      type="checkbox"
                      className="dlw-row-check"
                      checked={checked}
                      onChange={() => onToggleBatch(match.id)}
                      aria-label={t("downloadModal.checkboxAria")}
                    />
                  )}
                  <button
                    type="button"
                    className="dlw-release-main"
                    onClick={() => onSelect(match.id)}
                    onDoubleClick={() => {
                      onSelect(match.id);
                      onContinue(match.id);
                    }}
                  >
                    <span className={`dlw-radio${selected ? " is-selected" : ""}`} aria-hidden>
                      {selected && <Check size={13} />}
                    </span>
                    <span className="dlw-release-copy">
                      <span className="dlw-release-title-row">
                        <span className="dlw-release-title" title={match.title}>
                          {match.title}
                        </span>
                        <span className="dlw-chip-row">
                          {recommended && (
                            <span className="dlw-badge dlw-badge--accent">
                              <Star size={11} aria-hidden /> {t("downloadModal.recommended")}
                            </span>
                          )}
                          {downloaded && (
                            <span className="dlw-badge dlw-badge--success">
                              {t("downloads.alreadyDownloaded")}
                            </span>
                          )}
                          {newer && (
                            <span className="dlw-badge dlw-badge--info">
                              {t("downloads.updateAvailable")}
                            </span>
                          )}
                          {weak && (
                            <span className="dlw-badge dlw-badge--warning">
                              {t("downloadModal.partialMatch")}
                            </span>
                          )}
                          {expert && cacheStatus === "cached" && (
                            <span className="dlw-badge dlw-badge--info">
                              {t("downloadModal.rowCacheCached")}
                            </span>
                          )}
                          {expert && cacheStatus === "checking" && (
                            <span className="dlw-badge">{t("downloadModal.rowCacheChecking")}</span>
                          )}
                        </span>
                      </span>
                      <span className="dlw-chip-row dlw-meta-row">
                        <span className="dlw-meta">
                          {t("downloadModal.detailVersion")}:{" "}
                          <strong>{version.value ?? t("downloadModal.unknownVersion")}</strong>
                          {version.value && (
                            <span className="dlw-basis">{t(basisLabelKey(version.kind))}</span>
                          )}
                        </span>
                        <span className="dlw-meta">
                          {t("downloadModal.detailSize")}:{" "}
                          <strong>{match.fileSize || t("downloadModal.unknownSize")}</strong>
                          {match.fileSize?.trim() && (
                            <span className="dlw-basis">{t(basisLabelKey(sizeKind))}</span>
                          )}
                        </span>
                        <span className="dlw-meta">
                          {t("downloadModal.detailType")}:{" "}
                          <strong>{action ? t(actionKindLabelKey(action.kind)) : t("downloadModal.typeUnknown")}</strong>
                        </span>
                        {isAllSites && <span className="dlw-meta">{match.sourceName}</span>}
                        {match.uploadDate && (
                          <span className="dlw-meta">
                            {formatUploadDate(match.uploadDate, language)}
                          </span>
                        )}
                        {match.seeds != null && (
                          <span className="dlw-meta">
                            {t("downloadModal.seeds", { count: match.seeds })}
                          </span>
                        )}
                      </span>
                      {match.description && (
                        <span className="dlw-release-desc">{match.description}</span>
                      )}
                    </span>
                  </button>
                  {expert && (
                    <div className="dlw-release-tools">
                      <button
                        type="button"
                        className={`dlw-icon-btn${pinned ? " is-active" : ""}`}
                        onClick={() => onToggleCompare(match.id)}
                        aria-label={pinned ? t("downloadModal.compareUnpin") : t("downloadModal.comparePin")}
                        title={pinned ? t("downloadModal.compareUnpin") : t("downloadModal.comparePin")}
                      >
                        <Layers size={15} aria-hidden />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {releases.length > visibleLimit && (
              <Button
                variant="secondary"
                onClick={() => setVisibleLimit((limit) => limit + 60)}
              >
                {t("downloads.showMore", { count: releases.length - visibleLimit })}
              </Button>
            )}
          </div>

          <ReleasePreview
            match={selectedMatch}
            loading={detailLoading}
            error={detailError}
            onRetryDetail={onRetryDetail}
            installedVersion={installedVersion}
            isDownloaded={isDownloaded}
          />
        </div>
      )}

    </div>
  );
}
