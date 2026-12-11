import { memo, useCallback, useMemo } from "react";
import { useNewsDemand } from "../../context/NewsContext";
import { formatArticleDate } from "../../utils/news/feed";
import type { NewsArticle } from "../../types/news";
import { useLanguage } from "../../context/LanguageContext";
import HomeSection from "./HomeSection";

const MAX_ITEMS = 6;

interface HomeNewsRailProps {
  onSelectArticle: (article: NewsArticle) => void;
}

/**
 * HomeNewsRail — the newest headlines as a compact horizontal strip.
 * Uses the same `useNewsFeeds` hook as the News page (5-minute cache),
 * so the widget shows instantly and refreshes on a short TTL. Clicking
 * a card marks it read, records it in history, and opens the shared
 * NewsArticlePreview modal via the `onSelectArticle` callback.
 */
function HomeNewsRailBase({ onSelectArticle }: HomeNewsRailProps) {
  const { t } = useLanguage();
  const {
    articles,
    loading,
    readLinks,
    markRead,
    addToHistory,
    savedLinks,
    toggleSaved,
  } = useNewsDemand();

  const latest = useMemo(() => {
    const withImages = articles.filter((article) => article.imageUrl);
    const pool = withImages.length >= 3 ? withImages : articles;
    return pool.slice(0, MAX_ITEMS);
  }, [articles]);

  const handleClick = useCallback(
    (article: NewsArticle) => {
      markRead(article.link);
      addToHistory(article);
      onSelectArticle(article);
    },
    [markRead, addToHistory, onSelectArticle],
  );

  const handleToggleSave = useCallback(
    (article: NewsArticle) => {
      void toggleSaved(article);
    },
    [toggleSaved],
  );

  return (
    <HomeSection
      className="home-news"
      icon={
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 11a9 9 0 0 1 9 9" />
          <path d="M4 4a16 16 0 0 1 16 16" />
          <circle cx="5" cy="19" r="1" />
        </svg>
      }
      title={t("home.news.title")}
      subtitle={latest.length > 0 ? t("home.news.subtitle") : undefined}
      viewAllPath="/news"
    >
      {loading && latest.length === 0 ? (
        <div className="home-news__loading">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="home-news__skeleton" />
          ))}
        </div>
      ) : latest.length === 0 ? (
        <div className="home-news__empty">{t("home.news.empty")}</div>
      ) : (
        <div className="home-rail-track home-rail-track--news">
          {latest.map((article, i) => (
            <HomeNewsCard
              key={`${article.link}-${i}`}
              article={article}
              read={readLinks.has(article.link)}
              saved={savedLinks.has(article.link)}
              onOpen={handleClick}
              onToggleSave={handleToggleSave}
            />
          ))}
        </div>
      )}
    </HomeSection>
  );
}

/** Memoised on the article object + read/saved flags; handlers are stable. */
const HomeNewsCard = memo(function HomeNewsCard({
  article,
  read,
  saved,
  onOpen,
  onToggleSave,
}: {
  article: NewsArticle;
  read: boolean;
  saved: boolean;
  onOpen: (article: NewsArticle) => void;
  onToggleSave: (article: NewsArticle) => void;
}) {
  const { t, language } = useLanguage();
  return (
    <article
      className={`home-news-card${read ? " is-read" : ""}`}
      onClick={() => onOpen(article)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(article);
        }
      }}
    >
      <div className="home-news-card__cover">
        {article.imageUrl ? (
          <img src={article.imageUrl} alt="" loading="lazy" />
        ) : (
          <div className="home-news-card__placeholder">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </div>
        )}
        <span className="home-news-card__source">{article.sourceName}</span>
        {!read && <span className="home-news-card__unread" aria-hidden />}
      </div>
      <div className="home-news-card__body">
        <h4 className="home-news-card__title" title={article.title}>
          {article.title}
        </h4>
        <div className="home-news-card__footer">
          <span className="home-news-card__date">
            {article.pubDate ? formatArticleDate(article.pubDate, language) : ""}
          </span>
          <button
            type="button"
            className={`home-news-card__save${saved ? " saved" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSave(article);
            }}
            title={saved ? t("news.removeBookmark") : t("news.saveForLater")}
            aria-label={saved ? t("news.removeBookmark") : t("news.saveForLater")}
          >
            <svg viewBox="0 0 24 24" fill={saved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
            </svg>
          </button>
        </div>
      </div>
    </article>
  );
});

/** Memoised: bails unless the article-selection handler or news data change. */
export default memo(HomeNewsRailBase);
