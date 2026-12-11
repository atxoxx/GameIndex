import { memo, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useActivity } from "../../context/ActivityContext";
import { useGames } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { formatPlayTime } from "../../types/game";
import { WeeklyHeatmap } from "../activity/WeeklyHeatmap";
import { formatNumber } from "../../utils/localeFormat";
import HomeSection from "./HomeSection";

function HomeActivityRecapBase() {
  const navigate = useNavigate();
  const { sessions } = useActivity();
  const { games, launchGame, runningGameIds } = useGames();
  const { t, language } = useLanguage();

  const week = useMemo(() => {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const weekSessions = sessions.filter((s) => {
      const tMs = new Date(s.date).getTime();
      return tMs >= cutoff && tMs <= Date.now();
    });

    const totalMin = weekSessions.reduce((sum, s) => sum + s.durationMin, 0);
    const gameMinutes = new Map<string, { id: string; name: string; minutes: number }>();
    for (const s of weekSessions) {
      const entry = gameMinutes.get(s.gameId) ?? { id: s.gameId, name: s.gameName, minutes: 0 };
      entry.minutes += s.durationMin;
      gameMinutes.set(s.gameId, entry);
    }
    const mostPlayed = Array.from(gameMinutes.values()).sort(
      (a, b) => b.minutes - a.minutes
    )[0] ?? null;

    return {
      totalMin,
      sessionsCount: weekSessions.length,
      gamesPlayed: gameMinutes.size,
      mostPlayed,
    };
  }, [sessions]);

  const mostPlayedGame = useMemo(() => {
    if (!week.mostPlayed) return null;
    return games.find((g) => g.id === week.mostPlayed?.id) ?? null;
  }, [games, week.mostPlayed]);

  const isMostPlayedRunning = mostPlayedGame
    ? runningGameIds.includes(mostPlayedGame.id)
    : false;

  const cells = useMemo(() => [
    { label: t("activityDash.totalPlaytime"), value: formatPlayTime(week.totalMin) },
    { label: t("activityDash.sessions"), value: formatNumber(week.sessionsCount, language) },
    { label: t("home.activity.gamesPlayed"), value: formatNumber(week.gamesPlayed, language) },
  ], [t, language, week.totalMin, week.sessionsCount, week.gamesPlayed]);

  return (
    <HomeSection
      className="home-activity"
      icon={
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
        </svg>
      }
      title={t("home.activity.title")}
      subtitle={t("home.activity.subtitle")}
      viewAllPath="/activity"
    >
      {week.totalMin === 0 ? (
        <div className="home-activity__empty">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          <span>{t("home.activity.empty")}</span>
        </div>
      ) : (
        <>
          <div className="home-activity__stats">
            {cells.map((c) => (
              <div key={c.label} className="home-activity__stat">
                <span className="home-activity__stat-value">{c.value}</span>
                <span className="home-activity__stat-label">{c.label}</span>
              </div>
            ))}
          </div>

          {week.mostPlayed && (
            <div
              className="home-activity__most-played"
              onClick={() => {
                if (week.mostPlayed) navigate(`/library/${week.mostPlayed.id}`);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (week.mostPlayed) navigate(`/library/${week.mostPlayed.id}`);
                }
              }}
              title={week.mostPlayed.name}
            >
              <div className="home-activity__most-played-info">
                <span className="home-activity__most-played-label">
                  {t("home.activity.mostPlayed")}
                </span>
                <span className="home-activity__most-played-name">
                  {week.mostPlayed.name}
                </span>
              </div>
              <span className="home-activity__most-played-time">
                {formatPlayTime(week.mostPlayed.minutes)}
              </span>
              {mostPlayedGame && (
                <button
                  type="button"
                  className={`home-activity__launch-btn${isMostPlayedRunning ? " running" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    launchGame(mostPlayedGame);
                  }}
                  title={isMostPlayedRunning ? t("game.resume") : t("game.play")}
                  aria-label={isMostPlayedRunning ? t("game.resume") : t("game.play")}
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                    <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                </button>
              )}
            </div>
          )}

          <div className="home-activity__heatmap">
            <WeeklyHeatmap sessions={sessions} timeframeDays={7} />
          </div>
        </>
      )}
    </HomeSection>
  );
}

/** Memoised: no props; activity/game/language context changes still re-render it. */
export default memo(HomeActivityRecapBase);
