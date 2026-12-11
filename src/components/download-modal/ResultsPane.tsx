import { Fragment, memo, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import type { CacheCheckStatus, DisplayMatch, IsDownloaded, SortKey } from "./types";
import { ResultRow } from "./ResultRow";
import { EntrySourceBadge } from "./EntryBadges";
import { EmptyState } from "./StepStates";
import { useLanguage } from "../../context/LanguageContext";
import type { ParsedQuery } from "./searchQuery";
import type { SourceReliability } from "./reliability";
import type { SourceMatchGroup } from "./sourceNavigation";

/** Rows mounted per page in the flat (ungrouped) list; the rest stays
 *  reachable through the "show more" button and selection extension. */
const FLAT_PAGE_SIZE = 150;

function ResultsPaneImpl({
  matches,
  selectedId,
  onSelect,
  isDownloaded,
  installedVersion,
  highlightQuery,
  reliabilityFor,
  recommendedId,
  batchMode,
  batchSelected,
  onToggleBatch,
  compareIds,
  onToggleCompare,
  totalRawMatchesCount,
  searchProgress,
  hasActiveFilters,
  onClearFilters,
  weakCount,
  hiddenWeakCount = 0,
  showWeakMatches,
  onToggleWeak,
  cacheStatuses,
  onRetrySearch,
  groups,
  expandedGroups,
  onToggleGroup,
  sortBy,
  onSortChange,
}: {
  matches: DisplayMatch[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  isDownloaded: IsDownloaded;
  installedVersion?: string | null;
  highlightQuery?: ParsedQuery;
  reliabilityFor: (sourceName: string) => SourceReliability | undefined;
  recommendedId: string | null;
  batchMode: boolean;
  batchSelected: Set<string>;
  onToggleBatch: (id: string) => void;
  compareIds: Set<string>;
  onToggleCompare: (id: string) => void;
  totalRawMatchesCount: number;
  searchProgress?: {
    completed: number;
    total: number;
    activeSource: string;
    isDone: boolean;
  } | null;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  weakCount: number;
  /** Weak results currently trimmed from the list; explained up front. */
  hiddenWeakCount?: number;
  showWeakMatches: boolean;
  onToggleWeak: () => void;
  cacheStatuses?: Map<string, CacheCheckStatus>;
  /** Re-run the source search after a completed search returned nothing. */
  onRetrySearch?: () => void;
  /** Grouped source cards. Omitted by callers that still want the flat list. */
  groups?: SourceMatchGroup[];
  expandedGroups?: Set<string>;
  onToggleGroup?: (id: string) => void;
  /** Current sort, driven by the table column headers. */
  sortBy: SortKey;
  onSortChange: (key: SortKey) => void;
}) {
  const { t } = useLanguage();

  // Flat-list reveal window. Grouped mode is already bounded (one
  // representative row per source group), so the cap only gates the flat
  // path below. A new result set (search/filter/sort) starts at page one.
  const [flatVisibleCount, setFlatVisibleCount] = useState(FLAT_PAGE_SIZE);
  useEffect(() => {
    setFlatVisibleCount(FLAT_PAGE_SIZE);
  }, [matches]);

  if (totalRawMatchesCount === 0) {
    if (searchProgress && searchProgress.total > 1 && !searchProgress.isDone) {
      return (
        <div className="dl-results-empty">
          <div className="dl-search-progress-bar dl-search-progress-bar--standalone">
            <div className="dl-search-progress-header">
              <div className="dl-search-progress-label">
                <span className="dl-spinner-mini" aria-hidden />
                <span>
                  {searchProgress.activeSource
                    ? t("downloadModal.searchingSourceActive", {
                        source: searchProgress.activeSource,
                        completed: searchProgress.completed,
                        total: searchProgress.total,
                      })
                    : t("downloadModal.searchingSources", {
                        completed: searchProgress.completed,
                        total: searchProgress.total,
                      })}
                </span>
              </div>
              <span className="dl-search-progress-percent">
                {Math.round((searchProgress.completed / searchProgress.total) * 100)}%
              </span>
            </div>
            <div className="dl-search-progress-track">
              <div
                className="dl-search-progress-fill"
                style={{
                  width: `${Math.max(6, (searchProgress.completed / searchProgress.total) * 100)}%`,
                }}
              />
            </div>
          </div>
          <p className="dl-results-empty-hint">{t("downloadModal.stepSearching")}</p>
        </div>
      );
    }

    return <EmptyState kind="no-entries" onRetry={onRetrySearch} />;
  }

  if (matches.length === 0) {
    return (
      <div className="dl-filter-empty-state">
        <div className="dl-filter-empty-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </div>
        <p className="dl-filter-empty-text">{t("downloadModal.noMatchesForFilter")}</p>
        {hasActiveFilters && (
          <button type="button" className="dl-clear-filters-btn" onClick={onClearFilters}>
            {t("downloadModal.clearFilter")}
          </button>
        )}
      </div>
    );
  }

  const renderRow = (match: DisplayMatch) => (
    <ResultRow
      key={match.id}
      layout="table"
      match={match}
      selected={selectedId === (match.id ?? null)}
      onSelect={onSelect}
      isDownloaded={isDownloaded}
      installedVersion={installedVersion}
      highlightQuery={highlightQuery}
      reliability={reliabilityFor(match.sourceName)}
      recommended={match.id === recommendedId}
      batchMode={batchMode}
      batchChecked={batchSelected.has(match.id)}
      onToggleBatch={onToggleBatch}
      comparePinned={compareIds.has(match.id)}
      onToggleCompare={onToggleCompare}
      cacheStatus={cacheStatuses?.get(match.id)}
    />
  );

  const grouped = Boolean(groups && groups.length > 0);

  // Flat window: first `flatLimit` rows of the sorted list. The window
  // always extends to include the selected row, so selection (including
  // keyboard navigation in flat callers) can reach every result; the
  // slicing preserves sort order and the plugin-block divider logic,
  // which only looks at the previous row.
  const selectedFlatIndex =
    grouped || !selectedId ? -1 : matches.findIndex((m) => m.id === selectedId);
  const flatLimit = Math.max(flatVisibleCount, selectedFlatIndex + 1);
  const flatMatches = grouped ? matches : matches.slice(0, flatLimit);

  const sortHeader = (label: string, keys: SortKey[], onClick: () => void) => {
    const active = keys.includes(sortBy);
    const descending =
      sortBy === "size_desc" || sortBy === "seeds" || sortBy === "date";
    return (
      <button
        type="button"
        className={`dl-results-table-sortbtn${active ? " is-active" : ""}`}
        onClick={onClick}
        aria-label={label}
        aria-sort={active ? (descending ? "descending" : "ascending") : undefined}
      >
        <span>{label}</span>
        {active ? (
          descending ? (
            <ArrowDown size={12} aria-hidden />
          ) : (
            <ArrowUp size={12} aria-hidden />
          )
        ) : (
          <ChevronsUpDown size={12} aria-hidden />
        )}
      </button>
    );
  };

  return (
    <div className="dl-results-scrollable-list">
      <div
        className={`dl-results-table-head${batchMode ? " is-batch" : ""}`}
        role="row"
      >
        {batchMode && <span aria-hidden />}
        {sortHeader(t("downloadModal.columnRelease"), ["name_asc"], () =>
          onSortChange("name_asc"),
        )}
        {sortHeader(t("downloadModal.detailSize"), ["size_desc", "size_asc"], () =>
          onSortChange(sortBy === "size_desc" ? "size_asc" : "size_desc"),
        )}
        {sortHeader(t("downloadModal.columnSeeds"), ["seeds"], () =>
          onSortChange("seeds"),
        )}
        {sortHeader(
          t("downloadModal.columnMatch"),
          ["recommended", "relevance", "cached"],
          () => onSortChange("recommended"),
        )}
        <span aria-hidden />
      </div>

      {hiddenWeakCount > 0 && (
        <div className="dl-weak-notice" role="status">
          <div className="dl-weak-notice-body">
            <span className="dl-weak-notice-title">{t("downloadModal.weakHiddenTitle")}</span>
            <span className="dl-weak-notice-text">
              {t("downloadModal.weakHiddenBody", {
                count: hiddenWeakCount,
                plural: hiddenWeakCount !== 1 ? "s" : "",
              })}
            </span>
          </div>
          <button type="button" className="dl-weak-notice-btn" onClick={onToggleWeak}>
            {t("downloadModal.showWeakMatches", {
              count: hiddenWeakCount,
              plural: hiddenWeakCount !== 1 ? "es" : "",
            })}
          </button>
        </div>
      )}
      {grouped
        ? groups!.map((group) => {
            const multi = group.matches.length > 1;
            const expanded = multi && (expandedGroups?.has(group.id) ?? false);
            // Pinned representative: the group's best row under the current
            // sort. It never changes with selection, so the collapsed group
            // does not silently swap its visible title as you click around.
            const representative = group.matches[0];
            if (!representative) return null;
            const rows = multi && expanded ? group.matches : [representative];

            return (
              <section className="dl-source-group" key={group.id}>
                {multi && (
                  <button
                    type="button"
                    className="dl-source-group-header"
                    aria-expanded={expanded}
                    onClick={() => onToggleGroup?.(group.id)}
                  >
                    <EntrySourceBadge
                      name={group.label}
                      isPlugin={group.provider === "plugin"}
                      pluginTitle={t("downloadModal.pluginBadgeTitle")}
                    />
                    <span className="dl-source-group-count">
                      {t("downloadModal.versionCount", { count: group.matches.length })}
                    </span>
                    <span className="dl-source-group-pinned" title={representative.title}>
                      {representative.title}
                    </span>
                    <svg
                      className={`dl-source-group-chevron${expanded ? " open" : ""}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </button>
                )}
                <div className="dl-source-group-rows">{rows.map(renderRow)}</div>
              </section>
            );
          })
        : flatMatches.map((match, index) => {
            const prev = index > 0 ? flatMatches[index - 1] : undefined;
            const startsPluginBlock =
              match.provider === "plugin" && (!prev || prev.provider !== "plugin");

            return (
              <Fragment key={match.id ?? `${match.sourceId}-${index}`}>
                {startsPluginBlock && (
                  <div className="dl-group-divider">
                    <div className="dl-group-divider-line" />
                    <span className="dl-group-divider-label">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                      </svg>
                      {t("downloadModal.pluginResults")}
                    </span>
                    <div className="dl-group-divider-line" />
                  </div>
                )}
                {renderRow(match)}
              </Fragment>
            );
          })}

      {!grouped && matches.length > flatLimit && (
        <button
          type="button"
          className="dl-weak-matches-toggle"
          onClick={() => setFlatVisibleCount((count) => count + FLAT_PAGE_SIZE)}
        >
          <span>
            {t("common.showMoreCount", { count: matches.length - flatLimit })}
          </span>
        </button>
      )}

      {showWeakMatches && weakCount > 0 && (
        <button
          type="button"
          className="dl-weak-matches-toggle"
          onClick={onToggleWeak}
          aria-expanded={showWeakMatches}
        >
          <svg
            className="dl-weak-chevron open"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
          <span>{t("downloadModal.hideWeakMatches")}</span>
        </button>
      )}
    </div>
  );
}

/**
 * Memoized pane: the modal re-renders on every download-progress tick, but
 * the results only change when matches/filters/cache probes do. With the
 * caller's callbacks stabilized, a tick now bails out here instead of
 * re-creating a page of row elements (the rows themselves already bail via
 * ResultRow's custom equality).
 */
export const ResultsPane = memo(ResultsPaneImpl);
