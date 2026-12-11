import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNewsDemand } from "../../context/NewsContext";
import { usePersistedState } from "../../hooks/usePersistedState";
import { useViewDensity } from "../../hooks/useViewDensity";
import type {
  NewsCardItem,
  NewsCluster,
  NewsFilterState,
  NewsTab,
  NewsTopicId,
} from "../../types/news";
import { clusterToCardItem } from "../../utils/news/cards";
import { activeFilterCount, emptyFilterState, filterClusters } from "../../utils/news/filters";
import { categoryMapFromFeeds, countTopics } from "../../utils/news/topics";
import { clustersSince } from "../../utils/news/ranking";
import { countCardDestination, deriveActiveNewsList } from "./newsLists";

const PAGE_SIZE = 24;
const TAB_KEY = "gamelib.news.tab_v2";
const FILTER_KEY = "gamelib.news.filters_v2";
const TABS: NewsTab[] = ["overview", "feed", "saved", "history"];

function readFilters(): NewsFilterState {
  const base = emptyFilterState();
  try {
    const raw = localStorage.getItem(FILTER_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<NewsFilterState>;
    return {
      query: typeof parsed.query === "string" ? parsed.query : base.query,
      source: typeof parsed.source === "string" ? parsed.source : null,
      topics: Array.isArray(parsed.topics)
        ? (parsed.topics.filter((topic) => typeof topic === "string") as NewsTopicId[])
        : [],
      unreadOnly: parsed.unreadOnly === true,
      timeRange:
        parsed.timeRange === "today" || parsed.timeRange === "3days" || parsed.timeRange === "week"
          ? parsed.timeRange
          : "all",
      hasImagesOnly: parsed.hasImagesOnly === true,
      sort:
        parsed.sort === "newest" || parsed.sort === "oldest" || parsed.sort === "source"
          ? parsed.sort
          : "signal",
    };
  } catch {
    return base;
  }
}

/**
 * All News page state in one place.
 *
 * The page itself only renders: tabs, tab content, reader and drawer. Filters,
 * persistence, the catch-up queue and pagination live here so the page stays a
 * layout file and the behaviour can be reasoned about (and tested) on its own.
 */
export function useNewsPageController() {
  const news = useNewsDemand();
  const { density, setDensity } = useViewDensity();

  const [tab, setTab] = usePersistedState<NewsTab>(TAB_KEY, "overview", TABS);
  const [filters, setFilters] = useState<NewsFilterState>(readFilters);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<NewsCardItem | null>(null);
  const [queue, setQueue] = useState<NewsCardItem[] | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const returnFocusKeyRef = useRef<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify(filters));
    } catch {
      /* storage unavailable — filters still work for this session */
    }
  }, [filters]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [tab, filters]);

  const categoryBySource = useMemo(() => categoryMapFromFeeds(news.feeds), [news.feeds]);

  const newClusters = useMemo(
    () => clustersSince(news.rankedClusters, news.previousVisit),
    [news.rankedClusters, news.previousVisit],
  );

  const feedClusters = useMemo(
    () => filterClusters(news.rankedClusters, filters),
    [news.rankedClusters, filters],
  );

  const listInput = useMemo(
    () => ({
      feedClusters,
      saved: news.saved,
      history: news.history,
      readLinks: news.readLinks,
      categoryBySource,
      filters,
    }),
    [
      feedClusters,
      news.saved,
      news.history,
      news.readLinks,
      categoryBySource,
      filters,
    ],
  );

  // Only the visible destination gets card rows. Overview builds neither a
  // flat feed nor the inactive Saved/History arrays.
  const activeItems = useMemo(
    () => deriveActiveNewsList({ ...listInput, tab }),
    [listInput, tab],
  );

  // Overview search applies to the briefing itself (query only); it no
  // longer silently jumps to the Feed tab.
  const overviewClusters = useMemo(() => {
    if (!filters.query.trim()) return news.rankedClusters;
    return filterClusters(news.rankedClusters, { ...emptyFilterState(), query: filters.query });
  }, [news.rankedClusters, filters.query]);

  // ── Auto-refresh (visibility-aware) + pending-new pill ──────────────────
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const articlesRef = useRef(news.articles);
  articlesRef.current = news.articles;
  const refreshRef = useRef(news.refresh);
  refreshRef.current = news.refresh;
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) return;
      const before = new Set(articlesRef.current.map((a) => a.link));
      void refreshRef
        .current(true)
        .then(() => {
          const added = articlesRef.current.filter((a) => !before.has(a.link)).length;
          if (added > 0) setPendingNewCount((n) => n + added);
        })
        .catch(() => undefined);
    }, 10 * 60_000);
    return () => window.clearInterval(id);
  }, []);

  const applyNewStories = useCallback(() => {
    setPendingNewCount(0);
    setTab("feed");
  }, [setTab]);

  /** The briefing's reader queue: the head of the ranked feed. */
  const overviewQueue = useMemo(
    () =>
      tab === "overview"
        ? overviewClusters.slice(0, 40).map((cluster) => clusterToCardItem(cluster))
        : [],
    [tab, overviewClusters],
  );

  const visibleItems = useMemo(
    () => (tab === "overview" ? activeItems : activeItems.slice(0, visibleCount)),
    [tab, activeItems, visibleCount],
  );

  const markVisibleRead = useCallback(() => {
    news.markAllRead(visibleItems.map((item) => item.article.link));
  }, [news, visibleItems]);

  const saveVisible = useCallback(() => {
    for (const item of visibleItems) {
      if (!news.savedLinks.has(item.article.link)) void news.toggleSaved(item.article);
    }
  }, [news, visibleItems]);

  const unreadTotal = useMemo(
    () => news.rankedClusters.filter((cluster) => cluster.unread).length,
    [news.rankedClusters],
  );

  const savedCount = useMemo(
    () =>
      tab === "saved"
        ? activeItems.length
        : countCardDestination("saved", listInput),
    [tab, activeItems.length, listInput],
  );
  const historyCount = useMemo(
    () =>
      tab === "history"
        ? activeItems.length
        : countCardDestination("history", listInput),
    [tab, activeItems.length, listInput],
  );

  const counts = useMemo<Record<NewsTab, number>>(
    () => ({
      overview: newClusters.length > 0 ? newClusters.length : news.rankedClusters.length,
      feed: feedClusters.length,
      saved: savedCount,
      history: historyCount,
    }),
    [
      newClusters.length,
      news.rankedClusters.length,
      feedClusters.length,
      savedCount,
      historyCount,
    ],
  );

  const topics = useMemo(
    () => countTopics(news.articles, categoryBySource),
    [news.articles, categoryBySource],
  );

  /* ── actions ─────────────────────────────────────────────────────── */

  const updateFilters = useCallback((patch: Partial<NewsFilterState>) => {
    // Search applies to the current tab (Overview filters its own clusters
    // by query); there is no silent tab jump.
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetFilters = useCallback(() => setFilters(emptyFilterState()), []);

  const openItem = useCallback(
    (item: NewsCardItem, nextQueue?: NewsCardItem[] | null) => {
      returnFocusKeyRef.current = item.key;
      news.markRead(item.article.link);
      news.addToHistory(item.article);
      setQueue(nextQueue ?? null);
      setSelected(item);
      // List rows carry no body; pull it for the reader only.
      if (!item.article.content) void news.loadArticle(item.article.link);
    },
    [news],
  );

  const openCluster = useCallback(
    (cluster: NewsCluster) => openItem(clusterToCardItem(cluster)),
    [openItem],
  );

  /** Rail cards open with the briefing queue so next/prev stays in context. */
  const openOverviewItem = useCallback(
    (item: NewsCardItem) => openItem(item, overviewQueue),
    [openItem, overviewQueue],
  );

  const closePreview = useCallback(() => {
    const returnKey = returnFocusKeyRef.current;
    returnFocusKeyRef.current = null;
    setSelected(null);
    setQueue(null);
    if (!returnKey) return;
    // The virtual window may remount the card after the modal closes; wait one
    // frame, then restore the row the reader opened.
    window.requestAnimationFrame(() => {
      const card = [...document.querySelectorAll<HTMLElement>("[data-news-key]")].find(
        (element) => element.dataset.newsKey === returnKey,
      );
      card?.focus({ preventScroll: true });
    });
  }, []);

  const toggleSave = useCallback(
    (item: NewsCardItem) => {
      void news.toggleSaved(item.article);
    },
    [news],
  );

  // Cards are memoised on their data, so the handler they hold can predate a
  // read toggle. Read the current set through a ref instead of the closure.
  const readLinksRef = useRef(news.readLinks);
  readLinksRef.current = news.readLinks;

  const toggleRead = useCallback(
    (item: NewsCardItem) => {
      news.setRead(item.article.link, !readLinksRef.current.has(item.article.link));
    },
    [news],
  );

  const markAllRead = useCallback(() => {
    news.markAllRead(news.articles.map((article) => article.link));
  }, [news]);

  const selectTopic = useCallback(
    (topic: NewsTopicId) => {
      setTab("feed");
      setFilters((prev) => ({
        ...prev,
        topics: prev.topics.includes(topic)
          ? prev.topics.filter((entry) => entry !== topic)
          : [...prev.topics, topic],
      }));
    },
    [setTab],
  );

  const startCatchUp = useCallback(
    (clusters: NewsCluster[]) => {
      const items = clusters.map((cluster) => clusterToCardItem(cluster));
      if (items.length === 0) return;
      setTab("feed");
      openItem(items[0], items);
    },
    [openItem, setTab],
  );

  const openFeed = useCallback(
    (options: { unreadOnly?: boolean; topics?: NewsTopicId[] } = {}) => {
      setTab("feed");
      setFilters((prev) => ({
        ...prev,
        unreadOnly: options.unreadOnly ?? false,
        topics: options.topics ?? [],
        source: null,
      }));
    },
    [setTab],
  );

  /* ── preview navigation ──────────────────────────────────────────── */

  const navigationQueue = queue ?? activeItems;
  const selectedIndex = useMemo(() => {
    if (!selected) return -1;
    return navigationQueue.findIndex((item) => item.key === selected.key);
  }, [selected, navigationQueue]);

  /** The reader shows the store's copy so a freshly loaded body is visible. */
  const selectedArticle = useMemo(() => {
    if (!selected) return null;
    return (
      news.articles.find((article) => article.link === selected.article.link) ?? selected.article
    );
  }, [selected, news.articles]);

  const goTo = useCallback(
    (offset: -1 | 1) => {
      if (selectedIndex < 0) return;
      const next = navigationQueue[selectedIndex + offset];
      if (!next) return;
      news.markRead(next.article.link);
      news.addToHistory(next.article);
      setSelected(next);
    },
    [navigationQueue, news, selectedIndex],
  );

  const loadMore = useCallback(
    () => setVisibleCount((count) => count + PAGE_SIZE),
    [],
  );

  const goPrev = useCallback(() => goTo(-1), [goTo]);
  const goNext = useCallback(() => goTo(1), [goTo]);

  return {
    news,
    density,
    setDensity,
    tab,
    setTab,
    filters,
    updateFilters,
    resetFilters,
    filterCount: activeFilterCount(filters),
    topics,
    counts,
    unreadTotal,
    newClusters,
    overviewClusters,
    visibleItems,
    totalVisible: activeItems.length,
    hasMore: tab !== "overview" && visibleCount < activeItems.length,
    loadMore,
    selected,
    selectedArticle,
    savedSelected: selected ? news.savedLinks.has(selected.article.link) : false,
    hasPrev: selectedIndex > 0,
    hasNext: selectedIndex >= 0 && selectedIndex < navigationQueue.length - 1,
    goPrev,
    goNext,
    openItem,
    openCluster,
    openOverviewItem,
    closePreview,
    toggleSave,
    toggleRead,
    markAllRead,
    markVisibleRead,
    saveVisible,
    pendingNewCount,
    applyNewStories,
    selectTopic,
    startCatchUp,
    openFeed,
    sourcesOpen,
    setSourcesOpen,
  };
}
