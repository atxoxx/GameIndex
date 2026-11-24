import type {
  HistoryEntry,
  NewsCardItem,
  NewsCluster,
  NewsFilterState,
  NewsTab,
  SavedArticle,
} from "../../types/news";
import {
  clusterToCardItem,
  historyToCardItem,
  savedToCardItem,
} from "../../utils/news/cards";
import { filterCardItems } from "../../utils/news/filters";

export interface NewsListInput {
  tab: NewsTab;
  /** Clusters that already passed the toolbar filters. */
  feedClusters: NewsCluster[];
  saved: SavedArticle[];
  history: HistoryEntry[];
  readLinks: Set<string>;
  categoryBySource: Map<string, string>;
  filters: NewsFilterState;
}

const EMPTY_ITEMS: NewsCardItem[] = [];

/**
 * Build the card rows for the one list the reader is looking at.
 *
 * The briefing keeps no flat list. Feed conversion is O(clusters), and the
 * Saved/History lists only need card objects while their tab is active; the
 * counts shown in the toolbar can be derived without constructing rows for
 * every inactive destination.
 */
export function deriveActiveNewsList(
  input: NewsListInput,
  convertCluster: (cluster: NewsCluster) => NewsCardItem = clusterToCardItem,
): NewsCardItem[] {
  const { tab, feedClusters, saved, history, readLinks, categoryBySource, filters } =
    input;

  if (tab === "overview") return EMPTY_ITEMS;

  if (tab === "feed") return feedClusters.map(convertCluster);

  if (tab === "saved") {
    return filterCardItems(
      saved.map((entry) => savedToCardItem(entry, readLinks, categoryBySource)),
      filters,
      { ignoreUnread: true, ignoreTime: true },
    );
  }

  return filterCardItems(
    history.map((entry) => historyToCardItem(entry, categoryBySource)),
    filters,
    { ignoreUnread: true, ignoreTime: true },
  );
}

/** Toolbar count for a card-backed destination. The rows are discarded. */
export function countCardDestination(
  destination: "saved" | "history",
  input: Omit<NewsListInput, "tab" | "feedClusters">,
): number {
  return deriveActiveNewsList(
    {
      ...input,
      tab: destination,
      feedClusters: [],
    },
  ).length;
}
