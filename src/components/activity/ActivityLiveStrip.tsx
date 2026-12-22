import { useEffect, useMemo, useRef } from "react";
import { Gamepad2, ExternalLink, X } from "lucide-react";
import { useGames, useLiveElapsed, useRunningGames } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { formatPlayTime, gameDisplayName, type Game } from "../../types/game";
import { GameThumbnail } from "./GameThumbnail";
import {
  ActivityLiveControls,
  formatBreakClock,
  useLiveBreakTimer,
} from "./ActivityLiveControls";
import "./activity-extras.css";

interface ActivityLiveStripProps {
  onOpenGame: (gameId: string) => void;
}

function elapsedLabel(seconds: number | undefined, startingLabel: string): string {
  if (!seconds || seconds < 60) return startingLabel;
  return formatPlayTime(Math.round(seconds / 60));
}

function LiveEntry({
  gameId,
  game,
  elapsedSeconds,
  launchAt,
  onOpenGame,
}: {
  gameId: string;
  game?: Game;
  elapsedSeconds: number | undefined;
  launchAt: number;
  onOpenGame: (gameId: string) => void;
}) {
  const { t } = useLanguage();
  const name = game ? gameDisplayName(game) : gameId;
  const breakState = useLiveBreakTimer(gameId, launchAt, elapsedSeconds);

  return (
    <div className="activity-live__item">
      <div className="activity-live__entry">
        <span className="activity-live__cover">
          <GameThumbnail
            iconUrl={game?.iconUrl}
            coverArtUrl={game?.coverArtUrl}
            steamAppId={game?.steamAppId}
            name={name}
            className="activity-live__cover-img"
          />
        </span>
        <span className="activity-live__meta">
          <span className="activity-live__name">{name}</span>
          <span className="activity-live__time">
            {elapsedLabel(breakState.effectiveSeconds, t("activityWs.live.starting"))}
            {breakState.paused && (
              <span className="activity-live__break" title={t("activityLive.onBreakHint")}>
                {t("activityLive.onBreak", { time: formatBreakClock(breakState.breakSeconds) })}
              </span>
            )}
          </span>
        </span>
        <button
          type="button"
          className="activity-live__open"
          onClick={() => onOpenGame(gameId)}
        >
          <ExternalLink size={12} aria-hidden="true" />
          {t("activityWs.live.open")}
        </button>
        <ActivityLiveControls
          gameId={gameId}
          game={game}
          gameName={name}
          launchAt={launchAt}
          effectiveSeconds={breakState.effectiveSeconds}
          paused={breakState.paused}
          onToggleBreak={breakState.togglePause}
        />
      </div>
      {breakState.reminderVisible && (
        <div className="activity-live__reminder" role="status">
          <span>{t("activityLive.breakReminder", { hours: 2 })}</span>
          <button
            type="button"
            className="activity-live__reminder-dismiss"
            aria-label={t("activityLive.dismissReminder")}
            title={t("activityLive.dismissReminder")}
            onClick={breakState.dismissReminder}
          >
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The only live thing on the page: a slim, accent-tinted strip that appears
 * while a game is running. It reads before the historical figures because
 * "what am I playing right now" is the question the launcher can answer.
 */
export function ActivityLiveStrip({ onOpenGame }: ActivityLiveStripProps) {
  const { t } = useLanguage();
  const { games } = useGames();
  const running = useRunningGames();
  const elapsed = useLiveElapsed();
  const launchRef = useRef<Map<string, number>>(new Map());
  const gameById = useMemo(() => new Map(games.map((game) => [game.id, game])), [games]);

  useEffect(() => {
    const active = new Set(running);
    for (const id of launchRef.current.keys()) {
      if (!active.has(id)) launchRef.current.delete(id);
    }
  }, [running]);

  if (running.length === 0) return null;

  const visible = running.slice(0, 2);
  const remaining = running.length - visible.length;
  const launchAtFor = (gameId: string): number => {
    const existing = launchRef.current.get(gameId);
    if (existing !== undefined) return existing;
    const estimated = Date.now() - (elapsed[gameId] ?? 0) * 1000;
    launchRef.current.set(gameId, estimated);
    return estimated;
  };

  return (
    <div className="activity-live" aria-live="polite">
      <span className="activity-live__pulse" aria-hidden="true" />
      <span className="activity-live__eyebrow">
        <Gamepad2 size={13} aria-hidden="true" />
        {t("activityWs.live.title")}
      </span>
      <div className="activity-live__entries">
        {visible.map((gameId) => {
          const game = gameById.get(gameId);
          return (
            <LiveEntry
              key={gameId}
              gameId={gameId}
              game={game}
              elapsedSeconds={elapsed[gameId]}
              launchAt={launchAtFor(gameId)}
              onOpenGame={onOpenGame}
            />
          );
        })}
      </div>
      {remaining > 0 && (
        <span className="activity-live__more">
          {t("activityWs.live.more", { count: remaining })}
        </span>
      )}
    </div>
  );
}
