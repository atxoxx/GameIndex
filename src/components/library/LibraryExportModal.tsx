import { useMemo, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import type { Game } from "../../types/game";
import { parsePlayTime } from "../../types/game";
import { ExportModal } from "../ui/ExportModal";
import { SegmentedControl } from "../ui/SegmentedControl";
import {
  buildLibraryExportHtml,
  type LibraryExportOptions,
  type LibraryExportSort,
  type LibraryExportTheme,
} from "../../utils/libraryExportHtml";
import {
  defaultExportBase,
  type ExportFormatId,
} from "../../export/types";
import {
  toCsv,
  toHtmlTable,
  toMarkdownTable,
  toPlainText,
  toPrettyJson,
  type ExportColumn,
  type ExportRow,
} from "../../export/serialize";

interface LibraryExportModalProps {
  games: Game[];
  filteredGames: Game[];
  onClose: () => void;
}

function releaseYear(game: Game): number | null {
  const match = game.releaseDate?.match(/\b(19\d{2}|20\d{2})\b/);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  return year >= 1970 && year <= 2100 ? year : null;
}

function ratingLabel(game: Game): string {
  if (game.rating != null) return `${game.rating}/5`;
  if (game.igdbRating != null) return `${Math.round(game.igdbRating)}`;
  return "";
}

export default function LibraryExportModal({
  games,
  filteredGames,
  onClose,
}: LibraryExportModalProps) {
  const { t, language } = useLanguage();
  const [scope, setScope] = useState<"current" | "all">("current");
  const [sort, setSort] = useState<LibraryExportSort>("name");
  const [theme, setTheme] = useState<LibraryExportTheme>("dark");
  const [groupByPlatform, setGroupByPlatform] = useState(true);
  const [includeCovers, setIncludeCovers] = useState(true);
  const [includePlaytime, setIncludePlaytime] = useState(true);
  const [includePlatforms, setIncludePlatforms] = useState(true);
  const [includeGenres, setIncludeGenres] = useState(true);
  const [includeRating, setIncludeRating] = useState(false);
  const [includeYear, setIncludeYear] = useState(false);

  const targetGames = useMemo(() => {
    const list = scope === "current" ? filteredGames : games;
    const sorted = [...list];
    if (sort === "recent") sorted.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
    else if (sort === "played") {
      // Parse each playtime once instead of on every comparison.
      const playtimes = new Map<string, number>();
      for (const game of sorted) playtimes.set(game.id, parsePlayTime(game.playTime));
      sorted.sort((a, b) => (playtimes.get(b.id) ?? 0) - (playtimes.get(a.id) ?? 0));
    } else sorted.sort((a, b) => a.name.localeCompare(b.name, language));
    return sorted;
  }, [scope, filteredGames, games, sort, language]);

  const columns = useMemo<ExportColumn[]>(() => {
    const list: ExportColumn[] = [
      { key: "name", label: t("libraryExport.colName") },
    ];
    if (includePlatforms) list.push({ key: "platform", label: t("libraryExport.includePlatforms") });
    if (includeGenres) list.push({ key: "genres", label: t("libraryExport.includeGenres") });
    if (includePlaytime) list.push({ key: "playTime", label: t("libraryExport.includePlaytime") });
    if (includeRating) list.push({ key: "rating", label: t("libraryExport.includeRating") });
    if (includeYear) list.push({ key: "year", label: t("libraryExport.includeYear") });
    return list;
  }, [t, includePlatforms, includeGenres, includePlaytime, includeRating, includeYear]);

  const rows = useMemo<ExportRow[]>(
    () =>
      targetGames.map((game) => ({
        name: game.name,
        platform: game.platform,
        genres: (game.genres ?? []).join(", "),
        playTime: game.playTime,
        rating: ratingLabel(game),
        year: releaseYear(game) ?? "",
      })),
    [targetGames],
  );

  const htmlOptions: LibraryExportOptions = {
    includeCovers,
    includePlaytime,
    includePlatforms,
    includeGenres,
    includeRating,
    includeYear,
    groupByPlatform,
    sort,
    theme,
  };

  const buildContent = (format: ExportFormatId): string => {
    if (format === "html") {
      return buildLibraryExportHtml(targetGames, htmlOptions);
    }
    if (format === "json") {
      return toPrettyJson({
        exportedAt: new Date().toISOString(),
        scope,
        sort,
        total: targetGames.length,
        games: targetGames.map((game) => ({
          name: game.name,
          ...(includePlatforms ? { platform: game.platform } : {}),
          ...(includeGenres ? { genres: game.genres ?? [] } : {}),
          ...(includePlaytime ? { playTime: game.playTime } : {}),
          ...(includeRating
            ? { rating: game.rating ?? null, igdbRating: game.igdbRating ?? null }
            : {}),
          ...(includeYear ? { releaseYear: releaseYear(game) } : {}),
          ...(includeCovers && game.coverArtUrl
            ? { coverUrl: game.coverArtUrl }
            : {}),
        })),
      });
    }
    const table = { columns, rows };
    if (format === "csv") return toCsv(table);
    if (format === "markdown") return toMarkdownTable(table);
    if (format === "text") return toPlainText(table);
    return toHtmlTable(table, t("libraryExport.title"));
  };

  const renderOptions = (format: ExportFormatId) => (
    <>
      <section className="export-modal__section">
        <span className="export-modal__label">{t("libraryExport.scope")}</span>
        <SegmentedControl
          options={[
            { value: "current", label: t("libraryExport.scopeCurrent") },
            { value: "all", label: t("libraryExport.scopeAll") },
          ]}
          value={scope}
          onChange={setScope}
          ariaLabel={t("libraryExport.scope")}
        />
      </section>

      <section className="export-modal__section">
        <span className="export-modal__label">{t("libraryExport.sort")}</span>
        <SegmentedControl
          options={[
            { value: "name", label: t("libraryExport.sortName") },
            { value: "recent", label: t("libraryExport.sortRecent") },
            { value: "played", label: t("libraryExport.sortPlayed") },
          ]}
          value={sort}
          onChange={setSort}
          ariaLabel={t("libraryExport.sort")}
        />
      </section>

      {format === "html" && (
        <>
          <section className="export-modal__section">
            <span className="export-modal__label">{t("libraryExport.theme")}</span>
            <SegmentedControl
              options={[
                { value: "dark", label: t("libraryExport.themeDark") },
                { value: "light", label: t("libraryExport.themeLight") },
              ]}
              value={theme}
              onChange={setTheme}
              ariaLabel={t("libraryExport.theme")}
            />
          </section>
          <label className="export-modal__check">
            <input
              type="checkbox"
              checked={groupByPlatform}
              onChange={(event) => setGroupByPlatform(event.target.checked)}
            />
            <span className="export-modal__check-text">
              <span className="export-modal__check-title">
                {t("libraryExport.groupByPlatform")}
              </span>
              <span className="export-modal__check-desc">
                {t("libraryExport.groupByPlatformDesc")}
              </span>
            </span>
          </label>
        </>
      )}

      <section className="export-modal__section">
        <span className="export-modal__label">{t("libraryExport.include")}</span>
        <div className="export-modal__checks">
          {format === "html" && (
            <label className="export-modal__check">
              <input
                type="checkbox"
                checked={includeCovers}
                onChange={(event) => setIncludeCovers(event.target.checked)}
              />
              <span className="export-modal__check-text">
                <span className="export-modal__check-title">
                  {t("libraryExport.includeCovers")}
                </span>
                <span className="export-modal__check-desc">
                  {t("libraryExport.includeCoversDesc")}
                </span>
              </span>
            </label>
          )}
          <label className="export-modal__check">
            <input
              type="checkbox"
              checked={includePlaytime}
              onChange={(event) => setIncludePlaytime(event.target.checked)}
            />
            <span className="export-modal__check-text">
              <span className="export-modal__check-title">
                {t("libraryExport.includePlaytime")}
              </span>
              <span className="export-modal__check-desc">
                {t("libraryExport.includePlaytimeDesc")}
              </span>
            </span>
          </label>
          <label className="export-modal__check">
            <input
              type="checkbox"
              checked={includePlatforms}
              onChange={(event) => setIncludePlatforms(event.target.checked)}
            />
            <span className="export-modal__check-text">
              <span className="export-modal__check-title">
                {t("libraryExport.includePlatforms")}
              </span>
              <span className="export-modal__check-desc">
                {t("libraryExport.includePlatformsDesc")}
              </span>
            </span>
          </label>
          <label className="export-modal__check">
            <input
              type="checkbox"
              checked={includeGenres}
              onChange={(event) => setIncludeGenres(event.target.checked)}
            />
            <span className="export-modal__check-text">
              <span className="export-modal__check-title">
                {t("libraryExport.includeGenres")}
              </span>
              <span className="export-modal__check-desc">
                {t("libraryExport.includeGenresDesc")}
              </span>
            </span>
          </label>
          <label className="export-modal__check">
            <input
              type="checkbox"
              checked={includeRating}
              onChange={(event) => setIncludeRating(event.target.checked)}
            />
            <span className="export-modal__check-text">
              <span className="export-modal__check-title">
                {t("libraryExport.includeRating")}
              </span>
              <span className="export-modal__check-desc">
                {t("libraryExport.includeRatingDesc")}
              </span>
            </span>
          </label>
          <label className="export-modal__check">
            <input
              type="checkbox"
              checked={includeYear}
              onChange={(event) => setIncludeYear(event.target.checked)}
            />
            <span className="export-modal__check-text">
              <span className="export-modal__check-title">
                {t("libraryExport.includeYear")}
              </span>
              <span className="export-modal__check-desc">
                {t("libraryExport.includeYearDesc")}
              </span>
            </span>
          </label>
        </div>
      </section>
    </>
  );

  return (
    <ExportModal
      open
      onClose={onClose}
      title={t("libraryExport.title")}
      subtitle={t("libraryExport.subtitle")}
      filenameBase={defaultExportBase("library")}
      count={targetGames.length}
      countLabel={t("libraryExport.count", { count: targetGames.length })}
      renderOptions={renderOptions}
      onBuild={buildContent}
    />
  );
}
