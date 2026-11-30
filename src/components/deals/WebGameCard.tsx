import { memo } from "react";
import { Calendar, Gamepad2, Heart, History, Star } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { formatNumber } from "../../utils/localeFormat";
import {
  rememberWebGamePlayed,
  useRecentWebGames,
  useWebGameFavourite,
  webGameKey,
} from "../../utils/webGamePrefs";
import DealsCard from "./DealsCard";
import { useWebGameCover } from "./useWebGameCover";
import { webGameTint } from "../../pages/deals/dealsConstants";
import "./WebGameCard.css";

const NEW_BADGE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

interface WebGameCardProps {
  game: WebGameSummary;
  density: ViewDensity;
  index: number;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (game: WebGameSummary) => void;
  /** Direct in-app play; the deals page owns the player window. */
  onPlay?: (game: WebGameSummary) => void;
}

/**
 * One web-game portal card. Opens the in-app detail modal; the external icon
 * keeps the portal page one click away and the star is a sibling of the card
 * button (never nested inside it) so the markup stays valid.
 */
function WebGameCard({
  game,
  density,
  index,
  onOpenUrl,
  onInspect,
  onPlay,
}: WebGameCardProps) {
  const { t } = useLanguage();
  const { ref, coverUrl } = useWebGameCover(game);
  const { isFavourite, toggle: toggleFavourite } = useWebGameFavourite(game.source, game.id);

  const key = webGameKey(game.source, game.id);
  const recent = useRecentWebGames();
  const latest = recent[0];
  const isContinue = latest
    ? webGameKey(latest.game.source, latest.game.id) === key
    : false;

  const release = game.releasedAt ? new Date(game.releasedAt) : null;
  const releaseTime =
    release && !Number.isNaN(release.getTime()) ? release.getTime() : null;
  const year = release && releaseTime !== null ? release.getFullYear() : null;
  const age = releaseTime === null ? null : Date.now() - releaseTime;
  const isNew = age !== null && age >= 0 && age <= NEW_BADGE_WINDOW_MS;

  const alsoOn = (game.alsoOn ?? [])
    .filter((source) => source !== game.source)
    .map((source) => t(`webgames.source.${source}`));
  const alsoOnLabel =
    alsoOn.length > 0 ? t("webgames.alsoOn", { sources: alsoOn.join(", ") }) : null;

  const playable = game.playable && Boolean(onPlay);
  const adult = (game.minAge ?? 0) >= 18;

  return (
    <div className="webgame-card" ref={ref} data-webgame-key={key}>
      <DealsCard
        kind="web"
        title={game.title}
        subtitle={game.author}
        image={coverUrl}
        fallbackLabel={game.source}
        tint={webGameTint(game.source)}
        price={null}
        priceNote={game.genres[0] ?? null}
        meta={
          <>
            {game.rating !== null && (
              <span className="deals-tile__meta-item">
                <Star size={12} aria-hidden="true" />
                {game.rating.toFixed(1)}
              </span>
            )}
            {game.likes !== undefined && game.likes > 0 && (
              <span className="deals-tile__meta-item">
                <Heart size={12} aria-hidden="true" />
                {formatNumber(game.likes)}
              </span>
            )}
            {game.plays !== null && game.plays > 0 && (
              <span className="deals-tile__meta-item">
                <Gamepad2 size={12} aria-hidden="true" />
                {formatNumber(game.plays)}
              </span>
            )}
            {year !== null && (
              <span className="deals-tile__meta-item">
                <Calendar size={12} aria-hidden="true" />
                {year}
              </span>
            )}
            {alsoOnLabel && (
              <span className="deals-tile__meta-item webgame-card__also-on" title={alsoOnLabel}>
                {alsoOnLabel}
              </span>
            )}
          </>
        }
        topBadges={
          <>
            {game.minAge !== undefined && game.minAge >= 18 && (
              <span
                className="deals-tile__badge deals-tile__badge--mature"
                title={t("webgames.adultBadge")}
              >
                {t("webgames.adultBadge")}
              </span>
            )}
            {isContinue && (
              <span className="deals-tile__badge webgame-card__badge--continue">
                <History size={10} aria-hidden="true" />
                {t("webgames.continue")}
              </span>
            )}
            {isNew && (
              <span className="deals-tile__badge webgame-card__badge--new">
                {t("ports.card.new")}
              </span>
            )}
            {game.playable ? (
              <span className="deals-tile__badge deals-tile__badge--owned">
                <Gamepad2 size={10} aria-hidden="true" />
                {t("webgames.playInApp")}
              </span>
            ) : (
              <span className="deals-tile__badge webgame-card__badge--muted">
                {t("webgames.externalOnly")}
              </span>
            )}
          </>
        }
        actions={{
          open: {
            label: t("webgames.openPortal"),
            onClick: () => onOpenUrl(game.url),
          },
        }}
        playAction={
          playable
            ? {
                label: t("webgames.play"),
                onClick: () => {
                  // 18+ games must pass the confirmation in the detail modal;
                  // the card's play overlay opens it instead of launching.
                  if (adult) {
                    onInspect(game);
                    return;
                  }
                  rememberWebGamePlayed(game);
                  onPlay?.(game);
                },
              }
            : undefined
        }
        onOpen={() => onInspect(game)}
        ariaLabel={t("webgames.openGame", { game: game.title })}
        index={index}
        density={density}
      />

      <button
        type="button"
        className={`webgame-card__fav${isFavourite ? " is-active" : ""}`}
        title={isFavourite ? t("ports.favourite.remove") : t("ports.favourite.add")}
        aria-label={isFavourite ? t("ports.favourite.remove") : t("ports.favourite.add")}
        aria-pressed={isFavourite}
        onClick={(event) => {
          event.stopPropagation();
          toggleFavourite();
        }}
      >
        <Star size={15} fill={isFavourite ? "currentColor" : "none"} aria-hidden="true" />
      </button>
    </div>
  );
}

export default memo(WebGameCard);
