import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { gameDisplayName, type Game } from "../../types/game";
import { preloadGameDetail } from "../../utils/routePreload";
import { useGameCardActions, useGames, useRunningIds } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { thumbVariantUrl } from "../../utils/artworkUrl";
import HomeSection from "./HomeSection";
import { selectQuickLaunchGames } from "./homeLibraryProjections";

interface HomeQuickLaunchProps {
  quickGames?: Game[];
  runningGameIds?: string[];
}

export default function HomeQuickLaunch(props: HomeQuickLaunchProps) {
  if (props.quickGames && props.runningGameIds) {
    return (
      <HomeQuickLaunchView
        quickGames={props.quickGames}
        runningGameIds={props.runningGameIds}
      />
    );
  }
  return <ConnectedHomeQuickLaunch />;
}

function ConnectedHomeQuickLaunch() {
  const { games } = useGames();
  const runningGameIds = useRunningIds();
  const quickGames = useMemo(
    () => selectQuickLaunchGames(games, runningGameIds),
    [games, runningGameIds],
  );
  return (
    <HomeQuickLaunchView quickGames={quickGames} runningGameIds={runningGameIds} />
  );
}

function HomeQuickLaunchView({
  quickGames,
  runningGameIds,
}: {
  quickGames: Game[];
  runningGameIds: string[];
}) {
  const navigate = useNavigate();
  const { launchGame } = useGameCardActions();
  const { t } = useLanguage();

  if (quickGames.length === 0) return null;

  return (
    <HomeSection
      className="home-quick-launch"
      icon={
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
        </svg>
      }
      title={t("home.quickLaunch.title")}
      subtitle={t("home.quickLaunch.subtitle")}
      viewAllPath="/library"
    >
      <div className="home-quick-launch__list">
        {quickGames.map((game) => {
          const isRunning = runningGameIds.includes(game.id);
          const cover = game.coverArtUrl
            ? (thumbVariantUrl(game.coverArtUrl) ?? game.coverArtUrl)
            : null;
          return (
            <div
              key={game.id}
              className={`home-quick-launch__item${isRunning ? " is-running" : ""}`}
              data-game-detail-route={`/library/${game.id}`}
              data-game-detail-title={gameDisplayName(game)}
              onClick={() => navigate(`/library/${game.id}`)}
              onPointerEnter={preloadGameDetail}
              onFocus={preloadGameDetail}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  navigate(`/library/${game.id}`);
                }
              }}
            >
              <div className="home-quick-launch__cover">
                {cover ? (
                  <img src={cover} alt="" loading="lazy" decoding="async" />
                ) : (
                  <div className="home-quick-launch__placeholder">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                    </svg>
                  </div>
                )}
                {isRunning && <span className="home-quick-launch__pulse-dot" aria-hidden />}
              </div>

              <div className="home-quick-launch__info">
                <span className="home-quick-launch__name" title={gameDisplayName(game)}>
                  {gameDisplayName(game)}
                </span>
                <span className="home-quick-launch__meta">
                  {isRunning ? (
                    <span className="home-quick-launch__running-label">
                      {t("home.spotlight.running")}
                    </span>
                  ) : (
                    game.platform
                  )}
                  {game.playTime ? ` · ${game.playTime}` : ""}
                </span>
              </div>

              <button
                type="button"
                className={`home-quick-launch__btn${isRunning ? " is-active" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  launchGame(game);
                }}
                title={isRunning ? t("game.resume") : t("game.play")}
                aria-label={isRunning ? t("game.resume") : t("game.play")}
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
    </HomeSection>
  );
}
