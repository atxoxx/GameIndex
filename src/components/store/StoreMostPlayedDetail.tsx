import { useMemo, useState } from "react";
import { Activity, X } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import {
  useSteamPlayerHistory,
  type PlayerHistoryRange,
} from "../../hooks/useSteamPlayerHistory";
import {
  formatCompactPlayerCount,
  formatPlayerAxisLabel,
  nicePlayerCeil,
} from "../../utils/playerCount";
import type { MostPlayedGame } from "../../types/mostPlayed";
import type { MostPlayedOwnership } from "./mostPlayedDeltas";
import LineChart from "../charts/LineChart";
import { Button } from "../ui";

const HISTORY_RANGES: PlayerHistoryRange[] = [7, 30, 90, 0];

export interface StoreMostPlayedDetailProps {
  game: MostPlayedGame;
  ownership?: MostPlayedOwnership;
  onClose: () => void;
}

/**
 * Inline history panel rendered under a clicked leaderboard row. History comes
 * from the shared cached `get_steam_player_history` command, so opening a game
 * costs one small IPC on the first click and reuses the cached series after.
 */
export default function StoreMostPlayedDetail({
  game,
  ownership,
  onClose,
}: StoreMostPlayedDetailProps) {
  const { t, language } = useLanguage();
  const [range, setRange] = useState<PlayerHistoryRange>(30);
  const { data, isLoading, error, refresh } = useSteamPlayerHistory(
    game.appId,
    range,
    true,
  );

  const allTime = range === 0;
  const chart = useMemo(() => {
    if (!data || data.points.length === 0) return null;
    return {
      series: [
        {
          data: data.points.map((point) => point.count),
          color: "var(--color-accent)",
          label: t("steamPlayer.currentPlayers"),
        },
      ],
      labels: data.points.map((point) =>
        formatPlayerAxisLabel(
          point.timestamp,
          language,
          allTime,
          !allTime && range <= 7,
        ),
      ),
    };
  }, [data, allTime, language, range, t]);

  const chartMax = data
    ? Math.max(data.peakInRange, ...data.points.map((point) => point.count))
    : 0;

  const stats = data
    ? [
        {
          label: t("steamPlayer.statCurrent"),
          value: formatCompactPlayerCount(data.current),
        },
        {
          label: t("steamPlayer.statAvg"),
          value: formatCompactPlayerCount(Math.round(data.averageInRange)),
        },
        {
          label: t("steamPlayer.statPeak"),
          value: formatCompactPlayerCount(data.peakInRange),
        },
        {
          label: t("steamPlayer.statAllTimePeak"),
          value: formatCompactPlayerCount(data.peakAllTime),
        },
      ]
    : [];

  return (
    <div className="store-mp-detail">
      <div className="store-mp-detail__head">
        <div className="store-mp-detail__heading">
          <Activity size={15} aria-hidden="true" />
          <span>{t("store.mostPlayed.detailTitle")}</span>
        </div>
        <div className="store-mp-detail__tags">
          {game.isFree && (
            <span className="store-mp-tag store-mp-tag--free">
              {t("store.mostPlayed.badgeFree")}
            </span>
          )}
          {ownership?.owned && (
            <span className="store-mp-tag store-mp-tag--owned">
              {t("store.mostPlayed.badgeOwned")}
            </span>
          )}
          {ownership?.wishlisted && (
            <span className="store-mp-tag store-mp-tag--wishlisted">
              {t("store.mostPlayed.badgeWishlisted")}
            </span>
          )}
          {game.releaseYear !== null && (
            <span className="store-mp-detail__meta">{game.releaseYear}</span>
          )}
          {game.genres.slice(0, 3).map((genre) => (
            <span key={genre} className="store-mp-detail__meta">
              {genre}
            </span>
          ))}
        </div>
        <div className="store-mp-detail__controls">
          <div
            className="store-mp-ranges"
            role="group"
            aria-label={t("store.mostPlayed.detailRangeLabel")}
          >
            {HISTORY_RANGES.map((option) => (
              <button
                key={option}
                type="button"
                className={`store-mp-range${range === option ? " is-active" : ""}`}
                aria-pressed={range === option}
                onClick={() => setRange(option)}
              >
                {option === 0
                  ? t("steamPlayer.rangeAllShort")
                  : t("steamPlayer.rangeDaysShort", { days: option })}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="store-mp-icon-btn"
            title={t("store.mostPlayed.detailClose")}
            aria-label={t("store.mostPlayed.detailClose")}
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="store-mp-detail__chart">
        {isLoading && !data ? (
          <div className="store-mp-detail__status">
            <span className="store-spinner" />
            <span>{t("store.mostPlayed.detailLoading")}</span>
          </div>
        ) : error && !data ? (
          <div className="store-mp-detail__status" role="alert">
            <span>{t("steamPlayer.historyUnavailable")}</span>
            <Button variant="ghost" size="sm" onClick={() => void refresh()}>
              {t("steamPlayer.retry")}
            </Button>
          </div>
        ) : chart && data && data.points.length >= 2 ? (
          <LineChart
            series={chart.series}
            labels={chart.labels}
            height={210}
            smooth
            niceMax
            legend={false}
            showExtremes
            fillOpacity={0.16}
            formatValue={formatCompactPlayerCount}
            maxY={nicePlayerCeil(chartMax)}
            thresholds={[
              { value: data.peakInRange, label: t("steamPlayer.statPeak") },
            ]}
          />
        ) : (
          <div className="store-mp-detail__status">
            <span>{t("steamPlayer.noHistoryYet")}</span>
          </div>
        )}
      </div>

      {stats.length > 0 && (
        <div className="store-mp-detail__stats">
          {stats.map((stat) => (
            <div key={stat.label} className="store-mp-detail__stat">
              <span className="store-mp-detail__stat-label">{stat.label}</span>
              <span className="store-mp-detail__stat-value">{stat.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
