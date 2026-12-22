import { useMemo } from "react";
import { AlertTriangle, ChevronRight, Globe, RefreshCw, Server, Zap } from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import type { SearchSourceDescriptor, SearchSourceStatus } from "../../../types/plugins";
import { Button } from "../../ui";
import type { CacheCheckStatus, DisplayMatch } from "../types";
import type { SourceReliability } from "../reliability";
import { rankByRecommendation } from "../ranking";
import { cacheMagnetFor } from "../cacheCheck";
import { cacheStatusLabelKey } from "../statusLabels";
import {
  actionKindLabelKey,
  basisLabelKey,
  releaseActions,
  siteKeyOfMatch,
  sizeBasisOf,
  versionInfoOf,
} from "./wizardModel";

interface SiteEntry {
  descriptor: SearchSourceDescriptor;
  matches: DisplayMatch[];
  status: SearchSourceStatus;
  best: DisplayMatch | null;
}

function siteMatchesFor(matches: DisplayMatch[], sourceId: string): DisplayMatch[] {
  return matches.filter((match) => siteKeyOfMatch(match) === sourceId);
}

export function SiteStep({
  sources,
  statuses,
  matches,
  searching,
  searchError,
  reliabilityFor,
  expert,
  allDebridConfigured,
  cacheStatuses,
  onSelectAllSites,
  onSelectSite,
  onRetrySource,
  onOpenUrl,
  onOpenDebridSettings,
  onRetryAll,
}: {
  sources: SearchSourceDescriptor[];
  statuses: Record<string, SearchSourceStatus>;
  matches: DisplayMatch[];
  searching: boolean;
  searchError: string | null;
  reliabilityFor: (sourceName: string) => SourceReliability | undefined;
  expert: boolean;
  /** True when the configured debrid provider is AllDebrid with an API key. */
  allDebridConfigured: boolean;
  /** Per-match AllDebrid cache verdicts (absent for matches without a magnet). */
  cacheStatuses: Map<string, CacheCheckStatus>;
  onSelectAllSites: () => void;
  onSelectSite: (sourceId: string) => void;
  onRetrySource: (sourceId: string) => void;
  onOpenUrl: (url: string) => void;
  onOpenDebridSettings?: () => void;
  onRetryAll: () => void;
}) {
  const { t } = useLanguage();

  const entries = useMemo<SiteEntry[]>(() => {
    const visibleSources = sources.filter(
      (descriptor) =>
        descriptor.sourceId !== "sources" ||
        sources.length === 1 ||
        matches.some((match) => siteKeyOfMatch(match) === "sources"),
    );
    const mapped = visibleSources.map((descriptor) => {
      const siteMatches = siteMatchesFor(matches, descriptor.sourceId);
      const status: SearchSourceStatus =
        statuses[descriptor.sourceId] ??
        ({
          ...descriptor,
          status: siteMatches.length > 0 ? "ok" : searching ? "searching" : "empty",
          resultCount: siteMatches.length,
        } as SearchSourceStatus);
      const ranked =
        siteMatches.length > 0
          ? rankByRecommendation(siteMatches, (match) => ({
              reliability: reliabilityFor(match.sourceName)?.successRate ?? null,
            }))
          : [];
      return { descriptor, matches: siteMatches, status, best: ranked[0] ?? null };
    });
    const rank = (entry: SiteEntry): number => {
      if (entry.matches.length > 0) return 0;
      if (entry.status.status === "searching") return 1;
      if (entry.status.status === "error") return 3;
      return 2;
    };
    return mapped.sort((a, b) => {
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return a.descriptor.sourceName.localeCompare(b.descriptor.sourceName, undefined, {
        sensitivity: "base",
      });
    });
  }, [sources, statuses, matches, searching, reliabilityFor]);

  if (sources.length === 0) {
    return (
      <div className="dlw-step-body">
        <div className="dlw-state">
          {searching ? (
            <>
              <span className="dlw-spinner" aria-hidden />
              <h3>{t("downloadModal.checkingState")}</h3>
              <p>{t("downloadModal.checkingHint")}</p>
            </>
          ) : searchError ? (
            <>
              <div className="dlw-state-icon dlw-state-icon--danger">
                <AlertTriangle size={22} aria-hidden />
              </div>
              <h3>{t("downloadModal.errorTitle")}</h3>
              <p>{searchError}</p>
              <Button variant="primary" onClick={onRetryAll}>
                {t("downloadModal.tryAgain")}
              </Button>
            </>
          ) : (
            <>
              <div className="dlw-state-icon">
                <Server size={22} aria-hidden />
              </div>
              <h3>{t("downloadModal.wizardNoSourcesTitle")}</h3>
              <p>{t("downloadModal.addMoreSources")}</p>
              <Button variant="secondary" onClick={onRetryAll}>
                {t("downloadModal.tryAgain")}
              </Button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="dlw-step-body">
      {searchError && (
        <div className="dlw-inline-alert" role="alert">
          <AlertTriangle size={15} aria-hidden />
          <span>{searchError}</span>
          <Button variant="secondary" size="sm" onClick={onRetryAll}>
            {t("downloadModal.tryAgain")}
          </Button>
        </div>
      )}
      <div className="dlw-section-head dlw-site-head">
        <div>
          <h3 className="dlw-section-title">{t("downloadModal.wizardSiteTitle")}</h3>
          <p className="dlw-section-hint">{t("downloadModal.wizardSelectSiteHint")}</p>
        </div>
        <div
          className={`dlw-debrid-status${allDebridConfigured ? " is-ready" : " is-missing"}`}
        >
          <span className="dlw-debrid-status-dot" aria-hidden />
          <span className="dlw-debrid-status-text">
            {allDebridConfigured
              ? t("downloadModal.allDebridConfigured")
              : t("downloadModal.allDebridNotConfigured")}
          </span>
          {!allDebridConfigured && onOpenDebridSettings && (
            <button
              type="button"
              className="dlw-debrid-status-btn"
              onClick={onOpenDebridSettings}
            >
              {t("downloadModal.debridSetupButton")}
            </button>
          )}
        </div>
      </div>

      {expert && matches.length > 0 && (
        <button type="button" className="dlw-all-sites-card" onClick={onSelectAllSites}>
          <span className="dlw-site-icon" aria-hidden>
            <Server size={18} />
          </span>
          <span className="dlw-site-copy">
            <span className="dlw-site-name-row">
              <span className="dlw-site-name">{t("downloadModal.wizardAllSites")}</span>
              <span className="dlw-badge dlw-badge--accent">
                {t("downloadModal.wizardReleaseCount", { count: matches.length })}
              </span>
            </span>
            <span className="dlw-site-best">{t("downloadModal.wizardAllSitesHint")}</span>
          </span>
          <span className="dlw-site-chevron" aria-hidden>
            <ChevronRight size={18} />
          </span>
        </button>
      )}

      <div className="dlw-site-list" role="list">
        {entries.map(({ descriptor, matches: siteMatches, status, best }) => {
          const ready = siteMatches.length > 0;
          const error = status.status === "error";
          const isSearching = !ready && status.status === "searching" && searching;
          const action = best ? releaseActions(best)[0] : null;
          const version = best ? versionInfoOf(best) : null;
          const sizeKind = best ? sizeBasisOf(best) : "unknown";
          const cacheable = Boolean(best && cacheMagnetFor(best));
          const cacheStatus: CacheCheckStatus | "unavailable" | null = best
            ? cacheable
              ? (cacheStatuses.get(best.id) ?? "checking")
              : "unavailable"
            : null;
          const showDebridChip = Boolean(best && (allDebridConfigured || cacheable));
          const cacheLabel =
            cacheStatus === "unavailable"
              ? t("downloadModal.allDebridNoTorrent")
              : cacheStatus
                ? t(cacheStatusLabelKey(cacheStatus))
                : "";
          return (
            <div
              key={descriptor.sourceId}
              className={`dlw-site-card${ready ? " is-ready" : ""}${error ? " is-error" : ""}`}
              role="listitem"
            >
              <button
                type="button"
                className="dlw-site-main"
                disabled={!ready}
                onClick={() => ready && onSelectSite(descriptor.sourceId)}
                aria-label={
                  ready
                    ? t("downloadModal.wizardOpenSiteAria", {
                        site: descriptor.sourceName,
                        count: siteMatches.length,
                      })
                    : descriptor.sourceName
                }
              >
                <span className="dlw-site-icon" aria-hidden>
                  {error ? <AlertTriangle size={18} /> : <Server size={18} />}
                </span>
                <span className="dlw-site-copy">
                  <span className="dlw-site-name-row">
                    <span className="dlw-site-name">{descriptor.sourceName}</span>
                    {ready && (
                      <span className="dlw-badge dlw-badge--accent">
                        {t("downloadModal.wizardReleaseCount", { count: siteMatches.length })}
                      </span>
                    )}
                  </span>
                  {ready && best ? (
                    <>
                      <span className="dlw-site-best" title={best.title}>
                        {t("downloadModal.wizardBestRelease")}: {best.title}
                      </span>
                      <span className="dlw-chip-row">
                        <span className="dlw-chip">
                          {t("downloadModal.detailVersion")}:{" "}
                          {version?.value ?? t("downloadModal.unknownVersion")}
                          {version?.value ? ` · ${t(basisLabelKey(version.kind))}` : ""}
                        </span>
                        <span className="dlw-chip">
                          {best.fileSize || t("downloadModal.unknownSize")} ·{" "}
                          {t(basisLabelKey(sizeKind))}
                        </span>
                        {action && (
                          <span className="dlw-chip">{t(actionKindLabelKey(action.kind))}</span>
                        )}
                        {showDebridChip &&
                          (allDebridConfigured ? (
                            <span
                              className={`dlw-chip dlw-cache-chip dlw-cache-chip--${cacheStatus ?? "checking"}`}
                            >
                              {cacheStatus === "checking" ? (
                                <span className="dlw-spinner dlw-spinner--xs" aria-hidden />
                              ) : (
                                <Zap size={11} aria-hidden />
                              )}
                              <span className="dlw-cache-chip-provider">AllDebrid</span>
                              <span>{cacheLabel}</span>
                            </span>
                          ) : (
                            <span className="dlw-chip dlw-cache-chip dlw-cache-chip--unconfigured">
                              <Zap size={11} aria-hidden />
                              <span>{t("downloadModal.allDebridNotConfigured")}</span>
                            </span>
                          ))}
                      </span>
                    </>
                  ) : isSearching ? (
                    <span className="dlw-site-status">
                      <span className="dlw-spinner dlw-spinner--sm" aria-hidden />
                      {t("downloadModal.wizardSiteSearching")}
                    </span>
                  ) : error ? (
                    <span className="dlw-site-status dlw-site-status--error" title={status.error ?? ""}>
                      {status.error || t("downloadModal.wizardSiteError")}
                    </span>
                  ) : (
                    <span className="dlw-site-status">
                      {t("downloadModal.wizardSiteEmpty")}
                    </span>
                  )}
                </span>
                {ready && (
                  <span className="dlw-site-chevron" aria-hidden>
                    <ChevronRight size={18} />
                  </span>
                )}
              </button>
              {!ready && !isSearching && (
                <div className="dlw-site-actions">
                  {error && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onRetrySource(descriptor.sourceId)}
                      leftIcon={<RefreshCw size={13} aria-hidden />}
                    >
                      {t("downloadModal.wizardSiteRetry")}
                    </Button>
                  )}
                  {descriptor.sourceUrl && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onOpenUrl(descriptor.sourceUrl!)}
                      leftIcon={<Globe size={13} aria-hidden />}
                    >
                      {t("downloadModal.wizardSiteOpen")}
                    </Button>
                  )}
                  {!error && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onRetrySource(descriptor.sourceId)}
                      leftIcon={<RefreshCw size={13} aria-hidden />}
                    >
                      {t("downloadModal.wizardSiteRetry")}
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
