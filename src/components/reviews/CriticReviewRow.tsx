import { useRef, useState } from "react";
import { Bookmark, Quote } from "lucide-react";
import { type ReviewItem } from "./types";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { BbCodeRenderer } from "./BbCodeRenderer";
import { useFocusProps } from "./focusable";
import { formatDate } from "../../utils/localeFormat";

interface CriticReviewRowProps {
  review: ReviewItem;
  searchQuery?: string;
  bookmarked?: boolean;
  onBookmark?: (review: ReviewItem) => void;
  onSaveQuote?: (review: ReviewItem, excerpt: string) => void;
}

function SourceMonogram({ source }: { source: ReviewItem["source"] }) {
  if (source === "metacritic") {
    return <span className="rv-mono" aria-hidden="true">MC</span>;
  }
  if (source === "opencritic") {
    return <span className="rv-mono" aria-hidden="true">OC</span>;
  }
  return <span className="rv-mono" aria-hidden="true">CR</span>;
}

function formatShortDate(ts: number | undefined, language: string): string {
  if (!ts) return "";
  return formatDate(new Date(ts), language, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function CriticReviewRow({
  review,
  searchQuery,
  bookmarked = false,
  onBookmark,
  onSaveQuote,
}: CriticReviewRowProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const [expanded, setExpanded] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const isPos = review.sentiment === "positive" || (review.rating !== null && review.rating >= 60);

  const handleCopyReview = async () => {
    try {
      await navigator.clipboard.writeText(review.content);
      showToast(t("reviewsTab.reviewCopiedToast"), "info");
    } catch {
      // ignore
    }
  };

  const handleSaveQuote = () => {
    if (!onSaveQuote) return;
    const selection = window.getSelection();
    let excerpt = "";
    if (selection && !selection.isCollapsed && selection.rangeCount > 0 && contentRef.current) {
      const range = selection.getRangeAt(0);
      if (contentRef.current.contains(range.commonAncestorContainer)) {
        excerpt = selection.toString().trim();
      }
    }
    if (!excerpt) excerpt = review.content.replace(/\s+/g, " ").trim().slice(0, 320);
    if (excerpt) onSaveQuote(review, excerpt);
  };

  const isLong = review.content.length > 400;

  const copyFocus = useFocusProps(handleCopyReview);
  const expandFocus = useFocusProps(() => setExpanded((p) => !p));
  const quoteFocus = useFocusProps(handleSaveQuote);
  const bookmarkFocus = useFocusProps(() => onBookmark?.(review));

  return (
    <article className={`rv-row rv-critic-row rv-source-${review.source}`}>
      <header className="rv-critic-header">
        <span className="rv-critic-mono" aria-hidden="true">
          <SourceMonogram source={review.source} />
        </span>
        <div className="rv-critic-meta">
          <span className="rv-critic-source">{review.sourceLabel}</span>
          <span className="rv-critic-author">{review.username || review.sourceLabel}</span>
        </div>

        {review.rating !== null && review.rating !== undefined && (
          <span
            className={`rv-critic-score${isPos ? " rv-critic-score-pos" : " rv-critic-score-neg"}`}
            title={isPos ? t("review.recommended") : t("review.notRecommended")}
          >
            <span className="rv-critic-score-value">{Math.round(review.rating)}</span>
            <span className="rv-critic-score-denom">/100</span>
          </span>
        )}

        <div className="rv-row-top-actions">
          {onSaveQuote && (
            <button
              ref={quoteFocus.ref}
              tabIndex={quoteFocus.tabIndex}
              type="button"
              className="rv-copy-review-btn"
              onClick={quoteFocus.onClick}
              onMouseDown={(event) => event.preventDefault()}
              title={t("review.saveQuote")}
              aria-label={t("review.saveQuote")}
            >
              <Quote size={13} />
            </button>
          )}
          {onBookmark && (
            <button
              ref={bookmarkFocus.ref}
              tabIndex={bookmarkFocus.tabIndex}
              type="button"
              className={`rv-copy-review-btn${bookmarked ? " is-bookmarked" : ""}`}
              onClick={bookmarkFocus.onClick}
              aria-pressed={bookmarked}
              title={bookmarked ? t("review.savedBookmark") : t("review.saveBookmark")}
              aria-label={bookmarked ? t("review.savedBookmark") : t("review.saveBookmark")}
            >
              <Bookmark size={13} fill={bookmarked ? "currentColor" : "none"} />
            </button>
          )}
          <button
            ref={copyFocus.ref}
            tabIndex={copyFocus.tabIndex}
            type="button"
            className="rv-copy-review-btn"
            onClick={copyFocus.onClick}
            title={t("reviewsTab.copyReviewText")}
            aria-label={t("reviewsTab.copyReviewText")}
          >
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
        </div>
      </header>

      {review.title && <h3 className="rv-critic-title">“{review.title}”</h3>}

      {review.content && (
        <div className="rv-critic-body">
          <div
            ref={contentRef}
            className={`rv-critic-content${!expanded && isLong ? " clamp" : ""}`}
          >
            <BbCodeRenderer text={review.content} highlightQuery={searchQuery} />
          </div>
          {isLong && (
            <button
              ref={expandFocus.ref}
              tabIndex={expandFocus.tabIndex}
              type="button"
              className="rv-expand-btn"
              onClick={expandFocus.onClick}
              aria-expanded={expanded}
            >
              {t(expanded ? "review.showLess" : "review.showMore")}
              <svg
                className={`rv-expand-chevron${expanded ? " open" : ""}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
          )}
        </div>
      )}

      <footer className="rv-critic-footer">
        {review.dateAdded ? (
          <span className="rv-critic-date">{formatShortDate(review.dateAdded, language)}</span>
        ) : (
          <span />
        )}
        <span className={`rv-critic-verdict${isPos ? " rv-critic-verdict-pos" : " rv-critic-verdict-neg"}`}>
          {isPos ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 10v12" />
              <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M17 14V2" />
              <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
            </svg>
          )}
          {isPos ? t("review.recommended") : t("review.notRecommended")}
        </span>
      </footer>
    </article>
  );
}
