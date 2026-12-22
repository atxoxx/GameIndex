import { useMemo } from "react";
import { BarChart3, Globe, Layers } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { formatNumber } from "../../utils/localeFormat";
import type { MostPlayedGame } from "../../types/mostPlayed";

export interface StoreMostPlayedInsightsProps {
  games: MostPlayedGame[];
}

interface CountRow {
  label: string;
  count: number;
}

/**
 * Insights tab: aggregates the Steam store metadata already enriched for the
 * chart — free-to-play share, top genres, release decades and year extremes.
 */
export default function StoreMostPlayedInsights({
  games,
}: StoreMostPlayedInsightsProps) {
  const { t, language } = useLanguage();

  const insights = useMemo(() => {
    const freeCount = games.filter((game) => game.isFree).length;
    const paidCount = games.length - freeCount;
    const freePct = games.length > 0 ? Math.round((freeCount / games.length) * 100) : 0;
    const paidPct = games.length > 0 ? 100 - freePct : 0;

    const genreCounts = new Map<string, number>();
    const decadeCounts = new Map<number, number>();
    let yearSum = 0;
    let yearCount = 0;
    let oldest: { game: MostPlayedGame; year: number } | null = null;
    let newest: { game: MostPlayedGame; year: number } | null = null;

    for (const game of games) {
      for (const genre of game.genres) {
        if (genre.toLowerCase() === "free to play") continue;
        genreCounts.set(genre, (genreCounts.get(genre) ?? 0) + 1);
      }
      if (game.releaseYear !== null) {
        yearSum += game.releaseYear;
        yearCount += 1;
        const decade = Math.floor(game.releaseYear / 10) * 10;
        decadeCounts.set(decade, (decadeCounts.get(decade) ?? 0) + 1);
        if (!oldest || game.releaseYear < oldest.year) {
          oldest = { game, year: game.releaseYear };
        }
        if (!newest || game.releaseYear > newest.year) {
          newest = { game, year: game.releaseYear };
        }
      }
    }

    const genres: CountRow[] = [...genreCounts.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 8);
    const decades: CountRow[] = [...decadeCounts.entries()]
      .map(([year, count]) => ({ label: `${year}s`, count }))
      .sort((a, b) => a.label.localeCompare(b.label));

    return {
      freeCount,
      paidCount,
      freePct,
      paidPct,
      avgYear: yearCount > 0 ? Math.round(yearSum / yearCount) : null,
      yearCount,
      oldest,
      newest,
      genres,
      decades,
    };
  }, [games]);

  const maxGenre = insights.genres.reduce((max, row) => Math.max(max, row.count), 1);
  const maxDecade = insights.decades.reduce((max, row) => Math.max(max, row.count), 1);
  const yearCoverage = games.length > 0 ? Math.round((insights.yearCount / games.length) * 100) : 0;

  return (
    <div className="store-mp-panel" role="tabpanel" aria-label={t("store.mostPlayed.tabInsights")}>
      <div className="store-mp-stats">
        <div className="store-mp-stat">
          <span className="store-mp-stat__label">
            {t("store.mostPlayed.insights.free")}
          </span>
          <span className="store-mp-stat__value">
            {formatNumber(insights.freeCount, language)}
          </span>
          <span className="store-mp-stat__detail">{insights.freePct}%</span>
        </div>
        <div className="store-mp-stat">
          <span className="store-mp-stat__label">
            {t("store.mostPlayed.insights.paid")}
          </span>
          <span className="store-mp-stat__value">
            {formatNumber(insights.paidCount, language)}
          </span>
          <span className="store-mp-stat__detail">{insights.paidPct}%</span>
        </div>
        <div className="store-mp-stat">
          <span className="store-mp-stat__label">
            {t("store.mostPlayed.insights.avgYear")}
          </span>
          <span className="store-mp-stat__value">
            {insights.avgYear ?? "—"}
          </span>
          <span className="store-mp-stat__detail">{yearCoverage}%</span>
        </div>
        <div className="store-mp-stat">
          <span className="store-mp-stat__label">
            {t("store.mostPlayed.insights.oldest")}
          </span>
          <span className="store-mp-stat__value store-mp-stat__value--name">
            {insights.oldest?.game.name ?? "—"}
          </span>
          <span className="store-mp-stat__detail">
            {insights.oldest?.year ?? ""}
          </span>
        </div>
        <div className="store-mp-stat">
          <span className="store-mp-stat__label">
            {t("store.mostPlayed.insights.newest")}
          </span>
          <span className="store-mp-stat__value store-mp-stat__value--name">
            {insights.newest?.game.name ?? "—"}
          </span>
          <span className="store-mp-stat__detail">
            {insights.newest?.year ?? ""}
          </span>
        </div>
      </div>

      <div className="store-mp-insights-grid">
        <section className="store-mp-insight-card">
          <header className="store-mp-insight-card__head">
            <Globe size={15} aria-hidden="true" />
            <h3>{t("store.mostPlayed.insights.freeVsPaid")}</h3>
          </header>
          <div className="store-mp-share" aria-hidden="true">
            <span
              className="store-mp-share__free"
              style={{ width: `${insights.freePct}%` }}
            />
            <span
              className="store-mp-share__paid"
              style={{ width: `${insights.paidPct}%` }}
            />
          </div>
          <div className="store-mp-insight-legend">
            <span className="store-mp-insight-legend__item">
              <span className="store-mp-legend-dot store-mp-legend-dot--free" aria-hidden="true" />
              {t("store.mostPlayed.insights.free")}
              <strong>{formatNumber(insights.freeCount, language)}</strong>
            </span>
            <span className="store-mp-insight-legend__item">
              <span className="store-mp-legend-dot store-mp-legend-dot--paid" aria-hidden="true" />
              {t("store.mostPlayed.insights.paid")}
              <strong>{formatNumber(insights.paidCount, language)}</strong>
            </span>
          </div>
        </section>

        {insights.genres.length > 0 && (
          <section className="store-mp-insight-card">
            <header className="store-mp-insight-card__head">
              <Layers size={15} aria-hidden="true" />
              <h3>{t("store.mostPlayed.insights.genres")}</h3>
            </header>
            <div className="store-mp-bars">
              {insights.genres.map((row) => (
                <div key={row.label} className="store-mp-bar-row">
                  <span className="store-mp-bar-row__label">{row.label}</span>
                  <span className="store-mp-bar-row__count">
                    {formatNumber(row.count, language)}
                  </span>
                  <span className="store-mp-bar-row__track" aria-hidden="true">
                    <span style={{ width: `${Math.max(4, Math.round((row.count / maxGenre) * 100))}%` }} />
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {insights.decades.length > 0 && (
          <section className="store-mp-insight-card">
            <header className="store-mp-insight-card__head">
              <BarChart3 size={15} aria-hidden="true" />
              <h3>{t("store.mostPlayed.insights.decades")}</h3>
            </header>
            <div className="store-mp-bars">
              {insights.decades.map((row) => (
                <div key={row.label} className="store-mp-bar-row">
                  <span className="store-mp-bar-row__label">{row.label}</span>
                  <span className="store-mp-bar-row__count">
                    {formatNumber(row.count, language)}
                  </span>
                  <span className="store-mp-bar-row__track" aria-hidden="true">
                    <span style={{ width: `${Math.max(4, Math.round((row.count / maxDecade) * 100))}%` }} />
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {insights.genres.length === 0 && insights.decades.length === 0 && (
          <section className="store-mp-insight-card">
            <span className="store-mp-mover-card__empty">
              {t("store.mostPlayed.insights.noMetadata")}
            </span>
          </section>
        )}
      </div>
    </div>
  );
}
