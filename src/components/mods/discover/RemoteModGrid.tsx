import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, PackageSearch, SearchX, ServerCrash } from "lucide-react";
import { Button, Skeleton } from "../../ui";
import { useLanguage } from "../../../context/LanguageContext";
import type { RemoteModSummary } from "../../../types/mods";
import RemoteModCard from "./RemoteModCard";
import RemoteModRow from "./RemoteModRow";
import RemoteModCompactRow from "./RemoteModCompactRow";
import { useRemoteModPagination } from "./useRemoteModPagination";
import "./mods-discover.css";

export type DiscoverView = "grid" | "list" | "compact";

interface RemoteModGridProps {
  results: RemoteModSummary[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  hasSource: boolean;
  view: DiscoverView;
  total?: number;
  installedKeys: Set<string>;
  isBookmarked?: (source: string, id: string) => boolean;
  onOpen: (mod: RemoteModSummary) => void;
  onOpenExternal: (mod: RemoteModSummary) => void;
  onToggleBookmark?: (mod: RemoteModSummary) => void;
  onQuickInstall?: (mod: RemoteModSummary) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onConfigure: () => void;
  onClearFilters?: () => void;
}

function RemoteModGrid({
  results,
  loading,
  loadingMore,
  error,
  hasMore,
  hasSource,
  view,
  installedKeys,
  isBookmarked,
  onOpen,
  onOpenExternal,
  onToggleBookmark,
  onQuickInstall,
  onLoadMore,
  onRetry,
  onConfigure,
  onClearFilters,
}: RemoteModGridProps) {
  const { t } = useLanguage();
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [showBackToTop, setShowBackToTop] = useState(false);

  // The app shell scrolls inside `.app-main`; fall back to the window.
  const scrollerRef = useRef<HTMLElement | null>(null);
  const getScroller = useCallback(() => {
    const cached = scrollerRef.current;
    if (cached?.isConnected) return cached;
    const found = containerRef.current?.closest<HTMLElement>(".app-main") ?? null;
    scrollerRef.current = found;
    return found;
  }, []);

  const requestLoadMore = useRemoteModPagination({
    sentinelRef,
    enabled: hasMore && !loading && !loadingMore && !error && results.length > 0,
    loading,
    loadingMore,
    onLoadMore,
    resetKey: `${view}:${results.length}`,
  });

  // Back-to-top only. Pagination has one owner above, so a scroll never starts
  // two requests through different code paths.
  useEffect(() => {
    let frame = 0;
    let shown = false;
    const handleScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const scroller = getScroller();
        const top = scroller
          ? scroller.scrollTop
          : window.scrollY || document.documentElement.scrollTop;
        const next = top > 400;
        if (next === shown) return;
        shown = next;
        setShowBackToTop(next);
      });
    };

    document.addEventListener("scroll", handleScroll, {
      passive: true,
      capture: true,
    });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      document.removeEventListener("scroll", handleScroll, true);
    };
  }, [getScroller]);

  const scrollToTop = () => {
    const scroller = getScroller();
    if (scroller) scroller.scrollTo({ top: 0, behavior: "smooth" });
    else window.scrollTo({ top: 0, behavior: "smooth" });
  };

  if (!hasSource) {
    return (
      <div className="mods-discover-empty">
        <PackageSearch size={40} className="mods-discover-empty-icon" />
        <h3>{t("mods.discover.noGame")}</h3>
        <p>{t("mods.discover.setupSourcesHint")}</p>
        <Button variant="primary" size="sm" onClick={onConfigure}>
          {t("mods.discover.setupSources")}
        </Button>
      </div>
    );
  }

  if (loading && results.length === 0) {
    return (
      <div
        className={
          view === "grid"
            ? "mods-discover-grid"
            : view === "list"
            ? "mods-discover-list"
            : "mods-discover-compact"
        }
        aria-busy="true"
      >
        {Array.from({ length: view === "grid" ? 12 : view === "list" ? 8 : 14 }).map(
          (_, i) => (
            <div
              key={i}
              className={`mods-discover-skeleton mods-discover-skeleton--${view}`}
            >
              {view === "grid" ? (
                <>
                  <Skeleton shape="rect" width="100%" height="150px" />
                  <Skeleton width="85%" height="16px" />
                  <Skeleton width="55%" height="12px" />
                  <Skeleton width="90%" height="12px" />
                  <Skeleton width="70%" height="12px" />
                  <div style={{ display: "flex", gap: 6 }}>
                    <Skeleton width="58px" height="16px" />
                    <Skeleton width="48px" height="16px" />
                  </div>
                </>
              ) : view === "list" ? (
                <>
                  <Skeleton shape="rect" width="72px" height="48px" />
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                    <Skeleton width="60%" height="16px" />
                    <Skeleton width="90%" height="12px" />
                    <Skeleton width="30%" height="12px" />
                  </div>
                </>
              ) : (
                <div style={{ display: "flex", gap: 12, alignItems: "center", width: "100%", padding: "var(--space-sm) var(--space-md)" }}>
                  <Skeleton shape="rect" width="60px" height="18px" />
                  <Skeleton width="40%" height="14px" />
                  <Skeleton width="20%" height="14px" />
                  <Skeleton width="15%" height="14px" />
                </div>
              )}
            </div>
          ),
        )}
      </div>
    );
  }

  if (error && results.length === 0) {
    return (
      <div className="mods-discover-empty">
        <ServerCrash size={40} className="mods-discover-empty-icon" />
        <h3>{t("mods.discover.error")}</h3>
        <p>{error}</p>
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {t("mods.discover.retry")}
        </Button>
      </div>
    );
  }

  if (results.length === 0) {
    return (
      <div className="mods-discover-empty">
        <SearchX size={40} className="mods-discover-empty-icon" />
        <h3>{t("mods.discover.empty")}</h3>
        <p>{t("mods.discover.emptyHint")}</p>
        {onClearFilters && (
          <Button variant="secondary" size="sm" onClick={onClearFilters}>
            {t("mods.source.clear")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="mods-discover-results" ref={containerRef}>
      {view === "grid" ? (
        <div className="mods-discover-grid">
          {results.map((mod) => (
            <RemoteModCard
              key={`${mod.source}:${mod.id}`}
              mod={mod}
              installed={installedKeys.has(`${mod.source}:${mod.id}`)}
              isBookmarked={isBookmarked?.(mod.source, mod.id)}
              onOpen={onOpen}
              onOpenExternal={onOpenExternal}
              onToggleBookmark={onToggleBookmark}
              onQuickInstall={onQuickInstall}
            />
          ))}
        </div>
      ) : view === "list" ? (
        <div className="mods-discover-list">
          {results.map((mod) => (
            <RemoteModRow
              key={`${mod.source}:${mod.id}`}
              mod={mod}
              installed={installedKeys.has(`${mod.source}:${mod.id}`)}
              isBookmarked={isBookmarked?.(mod.source, mod.id)}
              onOpen={onOpen}
              onOpenExternal={onOpenExternal}
              onToggleBookmark={onToggleBookmark}
              onQuickInstall={onQuickInstall}
            />
          ))}
        </div>
      ) : (
        <div className="mods-discover-compact">
          {results.map((mod) => (
            <RemoteModCompactRow
              key={`${mod.source}:${mod.id}`}
              mod={mod}
              installed={installedKeys.has(`${mod.source}:${mod.id}`)}
              isBookmarked={isBookmarked?.(mod.source, mod.id)}
              onOpen={onOpen}
              onOpenExternal={onOpenExternal}
              onToggleBookmark={onToggleBookmark}
              onQuickInstall={onQuickInstall}
            />
          ))}
        </div>
      )}

      {/* Sentinel for infinite scroll */}
      <div ref={sentinelRef} className="mods-discover-sentinel" aria-hidden="true" />

      {/* Load more indicator */}
      {loadingMore && (
        <div className="mods-discover-loading-more">
          <div className="mods-discover-spinner" />
          <span>{t("mods.discover.loadingMore")}</span>
        </div>
      )}

      {/* A failed page append keeps the loaded results, but pagination is
          disabled while `error` is set — surface the failure with a retry
          instead of leaving a dead Load more button and no explanation. */}
      {error && (
        <div className="mods-discover-load-more-row" role="alert">
          <span>{error}</span>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {t("mods.discover.retry")}
          </Button>
        </div>
      )}

      {hasMore && !loadingMore && (
        <div className="mods-discover-load-more-row">
          <Button variant="ghost" size="sm" onClick={requestLoadMore}>
            {t("mods.discover.loadMore")}
          </Button>
        </div>
      )}

      {/* Floating Back to Top button */}
      {showBackToTop && (
        <button
          type="button"
          className="mods-discover-back-to-top"
          onClick={scrollToTop}
          title={t("mods.discover.backToTop")}
          aria-label={t("mods.discover.backToTop")}
        >
          <ArrowUp size={16} />
        </button>
      )}
    </div>
  );
}

export default memo(RemoteModGrid);
