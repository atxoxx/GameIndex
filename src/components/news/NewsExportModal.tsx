import { useMemo } from "react";
import type { NewsFeed, SavedArticle } from "../../types/news";
import { useLanguage } from "../../context/LanguageContext";
import { ExportModal } from "../../components/ui/ExportModal";
import { defaultExportBase, type ExportFormatId } from "../../export/types";
import {
  toCsv,
  toHtmlTable,
  toMarkdownTable,
  toPlainText,
  toPrettyJson,
  type ExportColumn,
  type ExportRow,
} from "../../export/serialize";
import { buildOpml, exportSavedArticlesMarkdown } from "../../utils/news/feed";
import { formatDateTime } from "../../utils/localeFormat";

interface NewsExportModalProps {
  open: boolean;
  mode: "feeds" | "saved";
  feeds: NewsFeed[];
  saved: SavedArticle[];
  onClose: () => void;
}

export function NewsExportModal({
  open,
  mode,
  feeds,
  saved,
  onClose,
}: NewsExportModalProps) {
  const { t, language } = useLanguage();

  const feedRows = useMemo<ExportRow[]>(
    () => feeds.map((feed) => ({ name: feed.name, url: feed.url, category: feed.category ?? "" })),
    [feeds],
  );
  const savedRows = useMemo<ExportRow[]>(
    () =>
      saved.map((article) => ({
        title: article.title,
        source: article.sourceName,
        published: formatDateTime(article.pubDate, language) || article.pubDate,
        link: article.link,
      })),
    [saved],
  );

  const feedColumns: ExportColumn[] = [
    { key: "name", label: "Name" },
    { key: "url", label: "Feed URL" },
    { key: "category", label: "Category" },
  ];
  const savedColumns: ExportColumn[] = [
    { key: "title", label: "Title" },
    { key: "source", label: "Source" },
    { key: "published", label: "Published" },
    { key: "link", label: "Link" },
  ];

  const build = (format: ExportFormatId): string => {
    if (mode === "feeds") {
      if (format === "opml") return buildOpml(feeds);
      if (format === "json")
        return toPrettyJson({
          exportedAt: new Date().toISOString(),
          feeds: feeds.map((feed) => ({
            name: feed.name,
            url: feed.url,
            category: feed.category ?? null,
            enabled: feed.enabled,
            isDefault: feed.isDefault,
          })),
        });
      const table = { columns: feedColumns, rows: feedRows };
      if (format === "csv") return toCsv(table);
      if (format === "markdown") return toMarkdownTable(table);
      if (format === "html") return toHtmlTable(table, t("news.opmlTitle"));
      return toPlainText(table);
    }

    if (format === "markdown") return exportSavedArticlesMarkdown(saved, language);
    if (format === "json")
      return toPrettyJson({ exportedAt: new Date().toISOString(), articles: saved });
    const table = { columns: savedColumns, rows: savedRows };
    if (format === "csv") return toCsv(table);
    if (format === "html") return toHtmlTable(table, t("news.exportBookmarksMd"));
    return toPlainText(table);
  };

  return (
    <ExportModal
      open={open}
      onClose={onClose}
      title={mode === "feeds" ? t("newsPage.exportOpml") : t("news.exportBookmarksMd")}
      formats={
        mode === "feeds"
          ? ["opml", "json", "csv", "markdown", "html", "text"]
          : ["json", "csv", "markdown", "html", "text"]
      }
      defaultFormat={mode === "feeds" ? "opml" : "markdown"}
      filenameBase={defaultExportBase(mode === "feeds" ? "news-feeds" : "news-saved")}
      count={mode === "feeds" ? feeds.length : saved.length}
      disabled={(mode === "feeds" ? feeds.length : saved.length) === 0}
      onBuild={build}
    />
  );
}

export default NewsExportModal;
