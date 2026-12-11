import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { ViewDensity } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";
import DealsEmptyState, { DealsErrorState } from "./DealsEmptyState";
import DealsSkeletonGrid from "./DealsSkeletonGrid";

interface DealsResultsProps<T> {
  loading: boolean;
  error: string | null;
  empty: boolean;
  /** Number of items after client-side filtering. */
  shown: number;
  /** Number of items before filtering. */
  total: number;
  density: ViewDensity;
  skeletonCount?: number;
  items: T[];
  getItemKey: (item: T) => string;
  renderItem: (item: T, index: number) => ReactNode;
  emptyIcon: ReactNode;
  emptyMessage: string;
  onRetry: () => void;
  onReset: () => void;
}

/** Cards mounted per batch. */
const CHUNK = 36;
/** How far past the sentinel a batch preloads. */
const PRELOAD_PX = 700;

/**
 * DealsResults - the shared results region for every source tab.
 *
 * Owns the "showing X of Y" ledger, the loading/empty/error states, the grid
 * and incremental rendering. ITAD can return hundreds of grouped games, so only
 * the first batch is mounted; a passive scroll check appends more as the
 * sentinel approaches the viewport.
 *
 * Pagination is keyed by item identity, not array identity. A countdown tick or
 * a background refresh that returns the same rows does not collapse a grid the
 * reader has already paged through, and a refresh keeps those rows visible with
 * a small status indicator instead of replacing them with a skeleton.
 */
function DealsResultsBase<T>({
  loading,
  error,
  empty,
  shown,
  total,
  density,
  skeletonCount = 8,
  items,
  getItemKey,
  renderItem,
  emptyIcon,
  emptyMessage,
  onRetry,
  onReset,
}: DealsResultsProps<T>) {
  const { t } = useLanguage();
  const filtered = total > 0 && shown === 0;
  const hasItems = items.length > 0;

  const [visible, setVisible] = useState(CHUNK);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const previousKeysRef = useRef<string[] | null>(null);

  // Keep the mounted batch when rows are appended. A genuinely different
  // result set (new search/filter/source) starts from one batch again.
  useEffect(() => {
    const nextKeys = items.map(getItemKey);
    const previous = previousKeysRef.current;
    const appended =
      previous !== null &&
      nextKeys.length >= previous.length &&
      previous.every((key, index) => key === nextKeys[index]);
    previousKeysRef.current = nextKeys;
    if (!appended) setVisible(CHUNK);
  }, [items, getItemKey]);

  const hasMore = visible < items.length;

  useEffect(() => {
    if (!hasMore) return;
    const node = sentinelRef.current;
    if (!node) return;

    let frame = 0;
    const check = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const viewport = window.innerHeight || document.documentElement.clientHeight;
      if (rect.top <= viewport + PRELOAD_PX) {
        setVisible((current) => Math.min(items.length, current + CHUNK));
      }
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(check);
    };

    // `.app-main` owns the scroll; fall back to the window for other shells.
    let scroller: EventTarget = window;
    let parent = node.parentElement;
    while (parent) {
      const { overflowY } = getComputedStyle(parent);
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
        scroller = parent;
        break;
      }
      parent = parent.parentElement;
    }

    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [hasMore, items.length, visible]);

  return (
    <section className="deals-results" aria-busy={loading}>
      {total > 0 && (
        <div className="deals-results__meta">
          <span>{t("deals.showingCount", { count: shown, total })}</span>
          {shown !== total && (
            <button type="button" className="deals-results__reset" onClick={onReset}>
              {t("deals.resetFilters")}
            </button>
          )}
          {loading && hasItems && (
            <span className="deals-results__refresh" role="status">
              <span className="deals-results__spinner" aria-hidden="true" />
              {t("common.loading")}
            </span>
          )}
          {error && hasItems && (
            <span className="deals-results__stale" role="alert" title={error}>
              {t("webgames.cached")}
            </span>
          )}
        </div>
      )}

      {loading && !hasItems && (
        <DealsSkeletonGrid density={density} count={skeletonCount} />
      )}

      {!loading && error && !hasItems && (
        <DealsErrorState message={error} onRetry={onRetry} />
      )}

      {!hasItems && !loading && !error && (empty || filtered) && (
        <DealsEmptyState
          icon={emptyIcon}
          message={filtered ? t("deals.noMatchingDeals") : emptyMessage}
          onRetry={filtered ? undefined : onRetry}
        />
      )}

      {hasItems && (
        <>
          <div className={`deals-grid deals-grid--${density}`}>
            {items.slice(0, visible).map((item, index) => renderItem(item, index))}
          </div>

          {hasMore && (
            <>
              <div
                ref={sentinelRef}
                className="deals-results__sentinel"
                aria-hidden="true"
              />
              <div className="deals-load-more">
                <button
                  type="button"
                  className="deals-state__action"
                  onClick={() =>
                    setVisible((current) => Math.min(items.length, current + CHUNK))
                  }
                >
                  {t("deals.loadMore")}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Memoised: the source panels pass stable `getItemKey`/`renderItem`, so an
 * unrelated page re-render (search keystrokes, the giveaway clock tick) no
 * longer re-creates every visible card element. Internal scroll state still
 * re-renders this component on its own updates.
 */
export default memo(DealsResultsBase) as typeof DealsResultsBase;
