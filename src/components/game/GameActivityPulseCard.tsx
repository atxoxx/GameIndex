import { memo, useMemo, useState } from "react";
import type { Game } from "../../types/game";
import { parsePlayTime } from "../../types/game";
import { useActivity } from "../../context/ActivityContext";
import { useLiveElapsedFor } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { useGameAchievementSummary } from "../achievements/useAchievementSummary";
import { IconActivity, IconClock, IconTrophy } from "./icons";

interface GameActivityPulseCardProps {
  game: Game;
  onNavigateTab: (tab: "activity" | "achievements") => void;
}

function formatSessionDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remainingMins = mins % 60;
  return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`;
}

function GameActivityPulseCard({
  game,
  onNavigateTab,
}: GameActivityPulseCardProps) {
  const { t, language } = useLanguage();
  const { getGameSessions } = useActivity();
  const ach = useGameAchievementSummary(game.id, game.steamAchievements);
  const liveElapsedSeconds = useLiveElapsedFor(game.id);
  const [resyncing, setResyncing] = useState(false);

  const sessions = useMemo(() => getGameSessions(game.id), [getGameSessions, game.id]);

  // Latest session by MAX date — the stored array order is not guaranteed.
  const latestSession = useMemo(() => {
    if (sessions.length === 0) return null;
    return sessions.reduce((max, session) =>
      new Date(session.date).getTime() > new Date(max.date).getTime() ? session : max,
    );
  }, [sessions]);
  const sessionCount = sessions.length;

  const achTotal = ach.total;
  const achPercent = achTotal > 0 ? ach.percent : null;

  // Live elapsed (1s local tick) adds to the displayed playtime while a
  // session is running instead of waiting for the 30s backend heartbeat.
  const liveMinutes = liveElapsedSeconds ? Math.floor(liveElapsedSeconds / 60) : 0;
  const basePlayMinutes = parsePlayTime(game.playTime ?? "0h");
  const displayedPlayMinutes = basePlayMinutes + liveMinutes;
  const isLive = liveElapsedSeconds !== undefined;

  const latestSessionLabel = latestSession
    ? new Date(latestSession.date).toLocaleDateString(language, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;

  const syncedLabel = ach.lastSyncedAt
    ? new Date(ach.lastSyncedAt).toLocaleTimeString(language, {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  const handleResync = async () => {
    if (resyncing) return;
    setResyncing(true);
    try {
      await ach.resync();
    } catch {
      // The hook records the error; the pulse card keeps showing last data.
    } finally {
      setResyncing(false);
    }
  };

  if (sessionCount === 0 && achTotal === 0 && !isLive) {
    return (
      <section className="game-section activity-pulse-card">
        <div className="activity-pulse__header">
          <h2 className="game-section-title">
            <span className="game-section-title__icon" aria-hidden>
              <IconActivity size={16} />
            </span>
            {t("game.activityPulse.title")}
          </h2>
        </div>
        <p className="activity-pulse__empty-hint">{t("game.activityPulse.emptyHint")}</p>
      </section>
    );
  }

  return (
    <section className="game-section activity-pulse-card">
      <div className="activity-pulse__header">
        <h2 className="game-section-title">
          <span className="game-section-title__icon" aria-hidden>
            <IconActivity size={16} />
          </span>
          {t("game.activityPulse.title")}
        </h2>
        {sessionCount > 0 && (
          <button
            type="button"
            className="activity-pulse__jump-btn"
            onClick={() => onNavigateTab("activity")}
          >
            {t("game.activityPulse.viewAllActivity")} →
          </button>
        )}
      </div>

      <div className="activity-pulse__grid">
        {/* Sessions stat */}
        {latestSession || isLive ? (
          <div className="activity-pulse__stat-box">
            <div className="activity-pulse__stat-top">
              <span className="activity-pulse__icon-pill">
                <IconClock size={14} />
              </span>
              <span className="activity-pulse__stat-label">
                {t("game.activityPulse.recentSession")}
              </span>
            </div>
            <div className="activity-pulse__stat-val">
              {isLive
                ? formatSessionDuration(liveElapsedSeconds ?? 0)
                : formatSessionDuration((latestSession?.durationMin ?? 0) * 60)}
            </div>
            <div className="activity-pulse__stat-sub">
              {latestSessionLabel
                ? `${latestSessionLabel} · `
                : ""}
              {t("gameActivity.sessionCount", { count: sessionCount, s: sessionCount > 1 ? "s" : "" })}
              {isLive ? ` · ${formatSessionDuration(displayedPlayMinutes * 60)} ${t("hero.playTime")}` : ""}
            </div>
          </div>
        ) : (
          <div className="activity-pulse__stat-box">
            <div className="activity-pulse__stat-top">
              <span className="activity-pulse__icon-pill">
                <IconClock size={14} />
              </span>
              <span className="activity-pulse__stat-label">
                {t("hero.playTime")}
              </span>
            </div>
            <div className="activity-pulse__stat-val">{game.playTime || "0h"}</div>
            <div className="activity-pulse__stat-sub">{t("game.activityPulse.noSessions")}</div>
          </div>
        )}

        {/* Achievements stat */}
        {achTotal > 0 && achPercent !== null && (
          <div className="activity-pulse__stat-box">
            <div className="activity-pulse__stat-top">
              <span className="activity-pulse__icon-pill activity-pulse__icon-pill--ach">
                <IconTrophy size={14} />
              </span>
              <span className="activity-pulse__stat-label">
                {t("nav.achievements")}
              </span>
              {ach.source && (
                <button
                  type="button"
                  className="activity-pulse__jump-btn"
                  onClick={() => void handleResync()}
                  disabled={resyncing || ach.isLoading}
                  title={t("achievements.syncedAt", { time: syncedLabel ?? "" })}
                >
                  {resyncing ? "…" : "↻"}
                </button>
              )}
            </div>
            <div className="activity-pulse__stat-val">
              {achPercent}%
            </div>
            <div className="activity-pulse__stat-sub">
              {ach.unlocked} / {achTotal}
              {ach.source ? ` · ${t(`achievements.source.${ach.source}`)}` : ""}
              {syncedLabel ? ` · ${t("achievements.syncedAt", { time: syncedLabel })}` : ""}
            </div>
            <div className="activity-pulse__progress-bar">
              <div
                className="activity-pulse__progress-fill"
                style={{ width: `${achPercent}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export default memo(GameActivityPulseCard);
