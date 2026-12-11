import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Gamepad2, Play, X } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useVisibleInterval } from "../../hooks/useVisibleInterval";
import {
  clearRecentWebGames,
  removeWebGameRecent,
  useRecentWebGames,
  webGameKey,
} from "../../utils/webGamePrefs";
import { formatRelative } from "../../utils/savesTime";
import { formatDate } from "../../utils/localeFormat";
import { webGameRetrySeconds, type WebGameErrorInfo } from "../../pages/deals/webGameErrors";
import { Button } from "../ui";
import DealsResults from "./DealsResults";
import { DealsErrorState } from "./DealsEmptyState";
import WebGameCard from "./WebGameCard";
import type { WebGamesGroupSource } from "./WebGamesSourceTabs";

/** How far past the bottom sentinel a server page preloads. */
const AUTO_LOAD_PX = 700;

/** Stable identities: DealsResults keys its pagination diff on `getItemKey`. */
const getItemKey = (game: WebGameSummary) => `${game.source}:${game.id}`;
const EMPTY_ICON = <Gamepad2 size={22} strokeWidth={1.6} />;

interface WebGamesPanelProps {
  source: WebGamesGroupSource;
  games: WebGameSummary[];
  total: number;
  loading: boolean;
  error: string | null;
  errorInfo?: WebGameErrorInfo | null;
  /** Page 2+ failure with rows on screen; retrying refetches the same page. */
  loadMoreError?: string | null;
  loadMoreErrorInfo?: WebGameErrorInfo | null;
  stale?: boolean;
  fetchedAt?: number | null;
  density: ViewDensity;
  hasMore: boolean;
  loadingMore: boolean;
  topOnly: boolean;
  /** True once the feed stopped accumulating at its retained-games cap. */
  capped?: boolean;
  /** True for the merged "All portals" view. */
  allView?: boolean;
  onLoadMore: () => void;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (game: WebGameSummary) => void;
  onPlay?: (game: WebGameSummary) => void;
  onReload: () => void;
  onResetFilters: () => void;
}

/**
 * Source grid for one portal - and for the merged "All portals" view, which
 * reuses the same grid but has no server pagination.
 *
 * Itch.io keeps its own richer panel, so this component never renders it.
 */
function WebGamesPanelBase({
  source,
  games,
  total,
  loading,
  error,
  errorInfo,
  loadMoreError,
  stale = false,
  fetchedAt,
  density,
  hasMore,
  loadingMore,
  topOnly,
  capped = false,
  allView = false,
  onLoadMore,
  onOpenUrl,
  onInspect,
  onPlay,
  onReload,
  onResetFilters,
}: WebGamesPanelProps) {
  const { t, language } = useLanguage();
  const copy = useCopyToClipboard();
  const recent = useRecentWebGames();
  const [now, setNow] = useState(() => Date.now());

  const sourceLabel = t(`webgames.source.${source}`);
  const rateSeconds =
    errorInfo?.rateLimited && errorInfo.retryAt
      ? webGameRetrySeconds(errorInfo.retryAt, now)
      : 0;
  const rateLimited = errorInfo?.rateLimited === true && rateSeconds > 0;

  // Tick only while a rate-limit cooldown is actually counting down.
  useVisibleInterval(() => setNow(Date.now()), 1000, rateLimited);

  const visibleRecents = useMemo(() => {
    const list =
      source === "all" ? recent : recent.filter((entry) => entry.game.source === source);
    return list.slice(0, 6);
  }, [recent, source]);

  const renderItem = useCallback(
    (game: WebGameSummary, index: number) => (
      <WebGameCard
        key={`${game.source}-${game.id}`}
        game={game}
        density={density}
        index={index}
        onOpenUrl={onOpenUrl}
        onInspect={onInspect}
        onPlay={onPlay}
      />
    ),
    [density, onOpenUrl, onInspect, onPlay],
  );

  const showStaleNotice = stale && games.length > 0;
  const showFatalError = Boolean(error) && games.length === 0;
  const gridLoading = loading && games.length === 0;

  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Server-side pagination: the manual button stays as the fallback, but the
  // next page starts loading before the reader has to reach it.
  useEffect(() => {
    if (
      !hasMore ||
      capped ||
      loadingMore ||
      loading ||
      topOnly ||
      error ||
      loadMoreError ||
      games.length === 0
    ) {
      return;
    }
    const node = sentinelRef.current;
    if (!node) return;

    let fired = false;
    let frame = 0;
    const check = () => {
      frame = 0;
      if (fired) return;
      const rect = node.getBoundingClientRect();
      const viewport = window.innerHeight || document.documentElement.clientHeight;
      if (rect.top <= viewport + AUTO_LOAD_PX) {
        fired = true;
        onLoadMore();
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
  }, [
    hasMore,
    capped,
    loadingMore,
    loading,
    topOnly,
    error,
    loadMoreError,
    games.length,
    onLoadMore,
  ]);

  return (
    <div className="deals-webgames">
      {visibleRecents.length > 0 && (
        <div className="webgames-recent">
          <div className="webgames-recent__head">
            <span className="webgames-recent__title">{t("webgames.recent")}</span>
            <button
              type="button"
              className="webgames-recent__clear"
              onClick={() => clearRecentWebGames()}
            >
              {t("common.clear")}
            </button>
          </div>
          <div className="webgames-recent__list">
            {visibleRecents.map((entry) => {
              const entryKey = webGameKey(entry.game.source, entry.game.id);
              const playedLabel = formatRelative(entry.playedAt, language);
              return (
                <div key={entryKey} className="webgames-recent__chip">
                  <button
                    type="button"
                    className="webgames-recent__open"
                    onClick={() => onInspect(entry.game)}
                    title={entry.game.title}
                  >
                    {entry.game.coverUrl ? (
                      <img
                        className="webgames-recent__cover"
                        src={entry.game.coverUrl}
                        alt=""
                        loading="lazy"
                      />
                    ) : (
                      <span className="webgames-recent__cover is-fallback" aria-hidden="true">
                        <Gamepad2 size={14} />
                      </span>
                    )}
                    <span className="webgames-recent__text">
                      <span className="webgames-recent__label">{entry.game.title}</span>
                      {playedLabel && (
                        <span className="webgames-recent__when">{playedLabel}</span>
                      )}
                    </span>
                  </button>
                  {onPlay && entry.game.playable && (
                    <button
                      type="button"
                      className="webgames-recent__play"
                      onClick={() => onPlay(entry.game)}
                      aria-label={t("webgames.play")}
                      title={t("webgames.continue")}
                    >
                      <Play size={12} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="webgames-recent__remove"
                    onClick={() => removeWebGameRecent(entryKey)}
                    aria-label={`${t("common.remove")}: ${entry.game.title}`}
                    title={`${t("common.remove")}: ${entry.game.title}`}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showStaleNotice && (
        <p className="webgames-notice" role="status">
          {fetchedAt
            ? t("webgames.staleNotice", {
                date: formatDate(fetchedAt, language),
                source: sourceLabel,
              })
            : t("webgames.cached")}
        </p>
      )}

      {showFatalError ? (
        <DealsErrorState
          title={`${t("webgames.errorTitle")} · ${sourceLabel}`}
          message={
            rateLimited
              ? t("webgames.rateLimited", {
                  source: sourceLabel,
                  seconds: rateSeconds,
                })
              : t("webgames.errorFeed")
          }
          hint={rateLimited ? undefined : t("webgames.errorHint")}
          details={errorInfo?.message ?? error ?? undefined}
          onCopy={() => void copy(errorInfo?.message ?? error ?? "")}
          onRetry={onReload}
          retryDisabled={rateLimited}
          retryLabel={
            rateLimited ? t("webgames.retryIn", { seconds: rateSeconds }) : undefined
          }
        />
      ) : (
        <DealsResults
          loading={gridLoading}
          error={null}
          empty={!loading && games.length === 0}
          shown={games.length}
          total={total}
          density={density}
          items={games}
          getItemKey={getItemKey}
          renderItem={renderItem}
          skeletonCount={12}
          emptyIcon={EMPTY_ICON}
          emptyMessage={t("webgames.empty", { source: sourceLabel })}
          onRetry={onReload}
          onReset={onResetFilters}
        />
      )}

      {allView && !loading && games.length > 0 && (
        <p className="webgames-top-note">{t("webgames.allHint")}</p>
      )}

      {!allView && topOnly && !loading && !error && games.length > 0 && (
        <p className="webgames-top-note">{t("webgames.topResults")}</p>
      )}

      {capped && !loading && games.length > 0 && (
        <p className="webgames-notice" role="status">
          Showing first 300 games — refine filters to see more
        </p>
      )}

      {loadMoreError && games.length > 0 && (
        <div className="webgames-loadmore-error" role="alert">
          <span>{loadMoreError}</span>
          <Button variant="secondary" size="sm" onClick={onLoadMore}>
            {t("common.retry")}
          </Button>
        </div>
      )}

      {!topOnly &&
        !capped &&
        !loading &&
        !error &&
        !loadMoreError &&
        hasMore &&
        games.length > 0 && (
        <>
          <div ref={sentinelRef} className="deals-results__sentinel" aria-hidden="true" />
          <div className="deals-load-more">
            <Button variant="secondary" size="md" isLoading={loadingMore} onClick={onLoadMore}>
              {t("deals.loadMore")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export default memo(WebGamesPanelBase);
