import { useMemo } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ChevronDown,
  ExternalLink,
  Flame,
  MonitorPlay,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { formatDateTime, formatNumber } from "../../utils/localeFormat";
import type { MostPlayedGame } from "../../types/mostPlayed";
import type {
  MostPlayedDelta,
  MostPlayedOwnership,
} from "./mostPlayedDeltas";
import StoreMostPlayedDetail from "./StoreMostPlayedDetail";

const NEAR_PEAK_RATIO = 0.85;
const COOLING_RATIO = 0.5;

interface MomentumMetric {
  game: MostPlayedGame;
  ratio: number;
  delta?: MostPlayedDelta;
}

export interface StoreMostPlayedMomentumProps {
  games: MostPlayedGame[];
  ownership: ReadonlyMap<number, MostPlayedOwnership>;
  deltas: Record<number, MostPlayedDelta>;
  snapshotAt: number | null;
  selectedAppId: number | null;
  onToggleGame: (appId: number) => void;
  onOpenGame: (game: MostPlayedGame, ownership?: MostPlayedOwnership) => void;
}

function openExternal(url: string): void {
  void openUrl(url).catch(() => undefined);
}

function deltaLabel(delta: MostPlayedDelta, formatAbs: (value: number) => string): string {
  if (delta.currentDelta === 0) return "0%";
  if (delta.percent !== null) {
    const sign = delta.percent > 0 ? "+" : "";
    return `${sign}${delta.percent}%`;
  }
  const sign = delta.currentDelta > 0 ? "+" : "-";
  return `${sign}${formatAbs(Math.abs(delta.currentDelta))}`;
}

/**
 * Momentum tab: games closest to their recent peak, plus biggest risers and
 * fallers compared with the previous locally stored chart snapshot.
 */
export default function StoreMostPlayedMomentum({
  games,
  ownership,
  deltas,
  snapshotAt,
  selectedAppId,
  onToggleGame,
  onOpenGame,
}: StoreMostPlayedMomentumProps) {
  const { t, language } = useLanguage();

  const metrics = useMemo<MomentumMetric[]>(() => {
    return games
      .map((game) => ({
        game,
        ratio:
          game.peakPlayers > 0
            ? Math.min(1, game.currentPlayers / game.peakPlayers)
            : 0,
        delta: deltas[game.appId],
      }))
      .sort((a, b) => b.ratio - a.ratio || a.game.rank - b.game.rank);
  }, [games, deltas]);

  const summary = useMemo(() => {
    if (metrics.length === 0) return null;
    let nearPeak = 0;
    let cooling = 0;
    let ratioSum = 0;
    for (const metric of metrics) {
      if (metric.ratio >= NEAR_PEAK_RATIO) nearPeak += 1;
      if (metric.ratio < COOLING_RATIO) cooling += 1;
      ratioSum += metric.ratio;
    }
    return {
      nearPeak,
      cooling,
      avgUtilization: Math.round((ratioSum / metrics.length) * 100),
    };
  }, [metrics]);

  const movers = useMemo(() => {
    const changed = metrics.filter(
      (metric) => metric.delta && metric.delta.currentDelta !== 0,
    );
    const score = (metric: MomentumMetric): number =>
      metric.delta?.percent ?? metric.delta?.currentDelta ?? 0;
    const sorted = [...changed].sort((a, b) => score(b) - score(a));
    return {
      risers: sorted.filter((metric) => score(metric) > 0).slice(0, 5),
      fallers: sorted
        .filter((metric) => score(metric) < 0)
        .reverse()
        .slice(0, 5),
    };
  }, [metrics]);

  const hasDelta = snapshotAt !== null && Object.keys(deltas).length > 0;
  const snapshotLabel =
    snapshotAt !== null
      ? t("store.mostPlayed.momentum.since", {
          when: formatDateTime(snapshotAt, language, {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
        })
      : null;

  const formatAbs = (value: number) => formatNumber(value, language);

  return (
    <div className="store-mp-panel" role="tabpanel" aria-label={t("store.mostPlayed.tabMomentum")}>
      {summary && (
        <div className="store-mp-stats">
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.momentum.nearPeak")}
            </span>
            <span className="store-mp-stat__value">
              {formatNumber(summary.nearPeak, language)}
            </span>
          </div>
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.momentum.cooling")}
            </span>
            <span className="store-mp-stat__value">
              {formatNumber(summary.cooling, language)}
            </span>
          </div>
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.momentum.avgUtilization")}
            </span>
            <span className="store-mp-stat__value">{summary.avgUtilization}%</span>
          </div>
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.momentum.snapshot")}
            </span>
            <span className="store-mp-stat__value store-mp-stat__value--name">
              {snapshotLabel ?? "—"}
            </span>
          </div>
        </div>
      )}

      {!hasDelta ? (
        <div className="store-mp-hint-card">
          <Flame size={16} aria-hidden="true" />
          <span>{t("store.mostPlayed.momentum.noDelta")}</span>
        </div>
      ) : (
        <div className="store-mp-movers">
          <div className="store-mp-mover-card">
            <div className="store-mp-mover-card__head">
              <TrendingUp size={15} aria-hidden="true" />
              <span>{t("store.mostPlayed.momentum.risers")}</span>
            </div>
            {movers.risers.length === 0 ? (
              <span className="store-mp-mover-card__empty">
                {t("store.mostPlayed.momentum.noMovers")}
              </span>
            ) : (
              movers.risers.map((metric) => (
                <div key={metric.game.appId} className="store-mp-mover">
                  <span className="store-mp-mover__name">{metric.game.name}</span>
                  <span className="store-mp-delta store-mp-delta--positive">
                    {metric.delta ? deltaLabel(metric.delta, formatAbs) : ""}
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="store-mp-mover-card">
            <div className="store-mp-mover-card__head">
              <TrendingDown size={15} aria-hidden="true" />
              <span>{t("store.mostPlayed.momentum.fallers")}</span>
            </div>
            {movers.fallers.length === 0 ? (
              <span className="store-mp-mover-card__empty">
                {t("store.mostPlayed.momentum.noMovers")}
              </span>
            ) : (
              movers.fallers.map((metric) => (
                <div key={metric.game.appId} className="store-mp-mover">
                  <span className="store-mp-mover__name">{metric.game.name}</span>
                  <span className="store-mp-delta store-mp-delta--negative">
                    {metric.delta ? deltaLabel(metric.delta, formatAbs) : ""}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <div className="store-mp-list store-mp-list--momentum">
        <div className="store-mp-momentum-head" aria-hidden="true">
          <span>#</span>
          <span>{t("store.mostPlayed.game")}</span>
          <span>{t("store.mostPlayed.momentum.currentPeak")}</span>
          <span>{t("store.mostPlayed.momentum.utilization")}</span>
          <span>{t("store.mostPlayed.momentum.change")}</span>
          <span />
        </div>
        <div
          className="store-mp-rows"
          role="list"
          aria-label={t("store.mostPlayed.tabMomentum")}
        >
          {metrics.map((metric, index) => {
            const game = metric.game;
            const expanded = selectedAppId === game.appId;
            const state = ownership.get(game.appId);
            const pct = Math.max(2, Math.round(metric.ratio * 100));
            const nearPeak = metric.ratio >= NEAR_PEAK_RATIO;
            const cooling = metric.ratio < COOLING_RATIO;
            const delta = metric.delta;
            const changeText = delta ? deltaLabel(delta, formatAbs) : "-";
            const changeTone =
              !delta || delta.currentDelta === 0
                ? "neutral"
                : delta.currentDelta > 0
                  ? "positive"
                  : "negative";
            return (
              <div key={game.appId} className="store-mp-row-group" role="listitem">
                <div
                  className={`store-mp-momentum-row${expanded ? " is-expanded" : ""}`}
                  onClick={() => onToggleGame(game.appId)}
                >
                  <span className="store-mp-rank">{index + 1}</span>
                  <div className="store-mp-game">
                    <div className="store-mp-art">
                      {game.headerUrl && (
                        <img
                          src={game.headerUrl}
                          alt=""
                          loading="lazy"
                          onError={(event) => {
                            const img = event.currentTarget;
                            if (game.capsuleUrl && img.dataset.fallback !== "1") {
                              img.dataset.fallback = "1";
                              img.src = game.capsuleUrl;
                            } else {
                              img.style.display = "none";
                            }
                          }}
                        />
                      )}
                    </div>
                    <div className="store-mp-game__text">
                      <span className="store-mp-name">{game.name}</span>
                      <div className="store-mp-game__meta">
                        <span className="store-mp-appid">AppID {game.appId}</span>
                        {state?.owned && (
                          <span className="store-mp-tag store-mp-tag--owned">
                            {t("store.mostPlayed.badgeOwned")}
                          </span>
                        )}
                        {state?.wishlisted && (
                          <span className="store-mp-tag store-mp-tag--wishlisted">
                            {t("store.mostPlayed.badgeWishlisted")}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className="store-mp-momentum-counts">
                    {formatNumber(game.currentPlayers, language)}
                    <span className="store-mp-momentum-counts__sep"> / </span>
                    {formatNumber(game.peakPlayers, language)}
                  </span>
                  <div className="store-mp-momentum-util">
                    <div className="store-mp-momentum-util__head">
                      <span
                        className={`store-mp-momentum-util__pct${nearPeak ? " is-near" : cooling ? " is-cooling" : ""}`}
                      >
                        {Math.round(metric.ratio * 100)}%
                      </span>
                      {nearPeak && (
                        <span className="store-mp-tag store-mp-tag--near">
                          {t("store.mostPlayed.momentum.nearPeakBadge")}
                        </span>
                      )}
                      {cooling && (
                        <span className="store-mp-tag store-mp-tag--cooling">
                          {t("store.mostPlayed.momentum.coolingBadge")}
                        </span>
                      )}
                    </div>
                    <span
                      className={`store-mp-bar store-mp-momentum-bar${nearPeak ? " is-near" : cooling ? " is-cooling" : ""}`}
                      aria-hidden="true"
                    >
                      <span style={{ width: `${pct}%` }} />
                    </span>
                  </div>
                  <span className={`store-mp-delta store-mp-delta--${changeTone}`}>
                    {changeText}
                  </span>
                  <div className="store-mp-actions">
                    <button
                      type="button"
                      className="store-mp-icon-btn"
                      title={t("store.mostPlayed.openGameIndex")}
                      aria-label={t("store.mostPlayed.openGameIndex")}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenGame(game, state);
                      }}
                    >
                      <MonitorPlay size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="store-mp-icon-btn"
                      title={t("store.mostPlayed.openSteamDb")}
                      aria-label={t("store.mostPlayed.openSteamDb")}
                      onClick={(event) => {
                        event.stopPropagation();
                        openExternal(game.steamDbUrl);
                      }}
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`store-mp-icon-btn store-mp-expand-btn${expanded ? " is-expanded" : ""}`}
                      title={t("store.mostPlayed.toggleDetails", { game: game.name })}
                      aria-label={t("store.mostPlayed.toggleDetails", { game: game.name })}
                      aria-expanded={expanded}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleGame(game.appId);
                      }}
                    >
                      <ChevronDown size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div className="store-mp-row-detail">
                    <StoreMostPlayedDetail
                      game={game}
                      ownership={state}
                      onClose={() => onToggleGame(game.appId)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
