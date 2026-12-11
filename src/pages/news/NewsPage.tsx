import { useCallback, useMemo, useState } from "react";
import { Bookmark, CheckCheck, RefreshCw, Rss, Trash2 } from "lucide-react";
import { Button, ConfirmModal, PageHeader } from "../../components/ui";
import { DocsHelpButton } from "../../components/docs/DocsHelp";
import PageWidget from "../../components/PageWidget";
import { useLanguage } from "../../context/LanguageContext";
import NewsToolbar from "../../components/news/NewsToolbar";
import NewsOverview from "../../components/news/NewsOverview";
import NewsArticleGrid from "../../components/news/NewsArticleGrid";
import NewsArticlePreview from "../../components/news/NewsArticlePreview";
import NewsSourcesDrawer from "../../components/news/NewsSourcesDrawer";
import { useNewsPageController } from "./useNewsPageController";
import "./NewsPage.css";
import "../../styles/game-news.css";

/**
 * News page.
 *
 * Four destinations only: the briefing (Overview), the Feed, Bookmarks and
 * History. Topics are filters inside the Feed instead of tabs, so the strip no
 * longer mixes "what kind of story" with "what I saved". All state lives in
 * `useNewsPageController`; all durability lives in `NewsContext`.
 */
export default function NewsPage() {
  const { t } = useLanguage();
  const page = useNewsPageController();
  const { news } = page;
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  // Stable handlers for the memoised grid/overview: inline lambdas here
  // re-rendered the whole result surface on unrelated page state changes
  // (opening the sources drawer, the clear-history confirm, ...).
  const openSavedTab = useCallback(() => page.setTab("saved"), [page.setTab]);
  const openSources = useCallback(() => page.setSourcesOpen(true), [page.setSourcesOpen]);
  const closeSources = useCallback(() => page.setSourcesOpen(false), [page.setSourcesOpen]);
  const retryRefresh = useCallback(() => {
    void news.refresh(true);
  }, [news.refresh]);

  const listTab = page.tab === "saved" || page.tab === "history" ? page.tab : "feed";

  /**
   * Store errors are SQL/IPC details; feed errors are outlet names. Neither
   * belongs on screen verbatim, so the reader gets the translated summary and
   * the console keeps the technical message.
   */
  const friendlyError = useMemo(() => {
    if (!news.error) return null;
    if (news.failedFeeds.length > 0) {
      return t("news.errorFeeds", { names: news.failedFeeds.join(", ") });
    }
    if (/no such column|SELECT |at offset|invoke|undefined/i.test(news.error)) {
      return t("news.errorStore");
    }
    return news.error;
  }, [news.error, news.failedFeeds, t]);

  return (
    <div className="news-page page">
      <PageWidget page="news" widget="newsHeader">
        <div className="ui-item-newsHeader">
          <PageHeader
            eyebrow={t("news.eyebrow")}
            title={t("news.title")}
            description={t("news.description")}
            icon={<Rss size={20} aria-hidden />}
            actions={
              <>
                <DocsHelpButton articleId="news" />
                {page.unreadTotal > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={page.markAllRead}
                    leftIcon={<CheckCheck size={15} />}
                    title={t("newsPage.markAllRead")}
                  >
                    {t("news.markRead")}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  onClick={() => void news.refresh(true)}
                  leftIcon={
                    <RefreshCw
                      size={15}
                      aria-hidden="true"
                      className={news.refreshing ? "news-spin" : undefined}
                    />
                  }
                  title={t("common.refresh")}
                  aria-label={t("common.refresh")}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => page.setSourcesOpen(true)}
                  leftIcon={<Rss size={15} />}
                  title={t("news.manageSources")}
                >
                  {t("news.sources")}
                </Button>
              </>
            }
          />
        </div>
      </PageWidget>

      <PageWidget page="news" widget="newsToolbar">
        <div className="ui-item-newsToolbar">
          <NewsToolbar
            tab={page.tab}
            onTabChange={page.setTab}
            counts={page.counts}
            filters={page.filters}
            onFiltersChange={page.updateFilters}
            onResetFilters={page.resetFilters}
            topics={page.topics}
            followedTopics={news.followedTopics}
            mutedTopics={news.mutedTopics}
            onToggleFollowTopic={news.toggleFollowTopic}
            onToggleMuteTopic={news.toggleMuteTopic}
            sourceNames={news.sourceNames}
            density={page.density}
            onDensityChange={page.setDensity}
          />
        </div>
      </PageWidget>

      {page.pendingNewCount > 0 && (
        <button type="button" className="news-new-pill" onClick={page.applyNewStories}>
          {page.pendingNewCount === 1
            ? t("news.newStoryPill", { count: page.pendingNewCount })
            : t("news.newStoriesPill", { count: page.pendingNewCount })}
        </button>
      )}

      {page.tab !== "overview" && (
        <div className="news-bulkbar">
          <span>{t("news.shownCount", { count: page.visibleItems.length })}</span>
          <Button variant="ghost" size="sm" leftIcon={<CheckCheck size={14} />} onClick={page.markVisibleRead}>
            {t("news.markShownRead")}
          </Button>
          <Button variant="ghost" size="sm" leftIcon={<Bookmark size={14} />} onClick={page.saveVisible}>
            {t("news.saveShown")}
          </Button>
          {page.tab === "history" && (
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<Trash2 size={14} />}
              onClick={() => setConfirmClearHistory(true)}
            >
              {t("news.clearHistory")}
            </Button>
          )}
        </div>
      )}

      {page.tab === "overview" ? (
        <PageWidget page="news" widget="newsOverview">
          <div className="ui-item-newsOverview">
            <NewsOverview
              clusters={page.overviewClusters}
              savedLinks={news.savedLinks}
              savedCount={news.saved.length}
              unreadCount={page.unreadTotal}
              sourceCount={news.enabledFeeds.length}
              failingCount={news.failedFeeds.length}
              previousVisit={news.previousVisit}
              density={page.density}
              relatedGames={news.relatedGames}
              followedTopics={news.followedTopics}
              loading={news.loading}
              error={friendlyError}
              onOpen={page.openOverviewItem}
              onToggleSave={page.toggleSave}
              onToggleRead={page.toggleRead}
              onSelectTopic={page.selectTopic}
              onCatchUp={page.startCatchUp}
              onOpenFeed={page.openFeed}
              onOpenSaved={openSavedTab}
              onOpenSources={openSources}
              onRefresh={retryRefresh}
            />
          </div>
        </PageWidget>
      ) : (
        <PageWidget page="news" widget="newsGrid">
          <div className="ui-item-newsGrid">
            <NewsArticleGrid
              items={page.visibleItems}
              total={page.totalVisible}
              tab={listTab}
              density={page.density}
              loading={news.loading}
              error={friendlyError}
              hasMore={page.hasMore}
              searching={page.filters.query.trim().length > 0}
              filtering={page.filterCount > 0}
              sourceCount={news.enabledFeeds.length}
              savedLinks={news.savedLinks}
              relatedGames={news.relatedGames}
              onOpen={page.openItem}
              onToggleSave={page.toggleSave}
              onToggleRead={page.toggleRead}
              onSelectTopic={page.selectTopic}
              onLoadMore={page.loadMore}
              onRetry={retryRefresh}
              onResetFilters={page.resetFilters}
              onOpenSources={openSources}
              onGoToFeed={page.openFeed}
            />
          </div>
        </PageWidget>
      )}

      <NewsArticlePreview
        article={page.selectedArticle ?? null}
        saved={page.savedSelected}
        onClose={page.closePreview}
        onToggleSave={() => {
          if (page.selected) page.toggleSave(page.selected);
        }}
        onToggleRead={() => {
          if (page.selected) page.toggleRead(page.selected);
        }}
        isRead={page.selected ? news.readLinks.has(page.selected.article.link) : false}
        relatedOutlets={page.selected?.related ?? []}
        onPrevArticle={page.goPrev}
        onNextArticle={page.goNext}
        hasPrev={page.hasPrev}
        hasNext={page.hasNext}
      />

      <ConfirmModal
        open={confirmClearHistory}
        title={t("news.clearHistoryTitle")}
        message={t("news.clearHistoryBody")}
        confirmLabel={t("news.clearHistory")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          news.clearHistory();
          setConfirmClearHistory(false);
        }}
        onCancel={() => setConfirmClearHistory(false)}
      />

      <NewsSourcesDrawer open={page.sourcesOpen} onClose={closeSources} />
    </div>
  );
}
