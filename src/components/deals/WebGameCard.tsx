import { memo, useState } from "react";
import {
  Calendar,
  Cpu,
  EyeOff,
  Gamepad2,
  Heart,
  History,
  Library,
  Star,
} from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useOwnedTitles } from "../../hooks/useOwnedTitles";
import { copyTextToClipboard } from "../../utils/clipboard";
import { formatNumber } from "../../utils/localeFormat";
import { formatRelative } from "../../utils/savesTime";
import {
  hideWebGame,
  useRecentWebGames,
  useWebGameFavourite,
  webGameKey,
} from "../../utils/webGamePrefs";
import {
  webGameTechnologyLabel,
  webGameUpdatedAt,
} from "../../pages/deals/webgamesConstants";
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
  /** Direct in-app play; the deals page owns the gate (adult confirm + recents). */
  onPlay?: (game: WebGameSummary) => void;
}

/**
 * `useOwnedTitles` throws outside a GameProvider (tests, previews); the
 * in-library badge is optional there, following the Ports page pattern.
 */
function useSafeOwnedTitles() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useOwnedTitles();
  } catch {
    return null;
  }
}

/**
 * One web-game portal card. Opens the in-app detail modal; the external icon
 * keeps the portal page one click away and the star is a sibling of the card
 * button (never nested inside it) so the markup stays valid. Play goes
 * through the deals page's single handler, which owns the 18+ confirmation
 * and records the game as played only after the player window opens.
 */
function WebGameCard({
  game,
  density,
  index,
  onOpenUrl,
  onInspect,
  onPlay,
}: WebGameCardProps) {
  const { t, language } = useLanguage();
  const { ref, coverUrl } = useWebGameCover(game);
  const { isFavourite, toggle: toggleFavourite } = useWebGameFavourite(game.source, game.id);
  const ownedLookup = useSafeOwnedTitles();
  const [copied, setCopied] = useState(false);

  const key = webGameKey(game.source, game.id);
  const recent = useRecentWebGames();
  const isContinue = recent.some(
    (entry) => webGameKey(entry.game.source, entry.game.id) === key,
  );
  const inLibrary = ownedLookup ? ownedLookup(game.title) : false;

  const copyLink = async () => {
    if (!game.url) return;
    const ok = await copyTextToClipboard(game.url);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const release = game.releasedAt ? new Date(game.releasedAt) : null;
  const releaseTime =
    release && !Number.isNaN(release.getTime()) ? release.getTime() : null;
  const year = release && releaseTime !== null ? release.getFullYear() : null;
  const age = releaseTime === null ? null : Date.now() - releaseTime;
  const isNew = age !== null && age >= 0 && age <= NEW_BADGE_WINDOW_MS;

  const updatedRaw = webGameUpdatedAt(game);
  const updatedDate = updatedRaw ? new Date(updatedRaw) : null;
  const updatedTime =
    updatedDate && !Number.isNaN(updatedDate.getTime()) ? updatedDate.getTime() : null;
  const updatedLabel =
    updatedTime !== null ? formatRelative(updatedTime, language) : null;

  const sourceLabel = t(`webgames.source.${game.source}`);
  const technologyLabel = webGameTechnologyLabel(game);

  const alsoOn = (game.alsoOn ?? [])
    .filter((source) => source !== game.source)
    .map((source) => t(`webgames.source.${source}`));
  const alsoOnLabel =
    alsoOn.length > 0 ? t("webgames.alsoOn", { sources: alsoOn.join(", ") }) : null;

  const playable = game.playable && Boolean(onPlay);
  const cardLabel = `${t("webgames.openGame", { game: game.title })} — ${sourceLabel}${
    technologyLabel ? ` — ${technologyLabel}` : ""
  }`;
  const srOnly = "webgame-card__sr-only";

  return (
    <div className="webgame-card" ref={ref} data-webgame-key={key}>
      <DealsCard
        kind="web"
        title={game.title}
        subtitle={game.author}
        description={game.blurb}
        image={coverUrl}
        fallbackLabel={game.source}
        tint={webGameTint(game.source)}
        price={null}
        priceNote={game.genres[0] ?? null}
        meta={
          <>
            {game.rating !== null && (
              <span
                className="deals-tile__meta-item"
                title={
                  game.ratingCount !== null && game.ratingCount > 0
                    ? t("webgames.ratings", { count: game.ratingCount })
                    : undefined
                }
              >
                <Star size={12} aria-hidden="true" />
                <span className={srOnly}>{t("webgames.rating")}:</span>
                {game.rating.toFixed(1)}
                {game.ratingCount !== null && game.ratingCount > 0 && (
                  <>
                    <span aria-hidden="true">({formatNumber(game.ratingCount)})</span>
                    <span className={srOnly}>
                      {t("webgames.ratings", { count: game.ratingCount })}
                    </span>
                  </>
                )}
              </span>
            )}
            {game.likes !== undefined && game.likes > 0 && (
              <span className="deals-tile__meta-item">
                <Heart size={12} aria-hidden="true" />
                <span className={srOnly}>{t("webgames.likes")}:</span>
                {formatNumber(game.likes)}
              </span>
            )}
            {game.plays !== null && game.plays > 0 && (
              <span className="deals-tile__meta-item">
                <Gamepad2 size={12} aria-hidden="true" />
                <span className={srOnly}>
                  {t("webgames.plays", { count: game.plays })}
                </span>
                <span aria-hidden="true">{formatNumber(game.plays)}</span>
              </span>
            )}
            {technologyLabel && (
              <span className="deals-tile__meta-item webgame-card__tech">
                <Cpu size={12} aria-hidden="true" />
                {technologyLabel}
              </span>
            )}
            {year !== null && (
              <span className="deals-tile__meta-item">
                <Calendar size={12} aria-hidden="true" />
                <span className={srOnly}>{t("webgames.released")}:</span>
                {year}
              </span>
            )}
            {updatedLabel && (
              <span className="deals-tile__meta-item" title={updatedRaw ?? undefined}>
                <History size={12} aria-hidden="true" />
                <span className={srOnly}>{t("webgames.updatedBadge")}:</span>
                {updatedLabel}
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
            <span className="deals-tile__badge webgame-card__badge--source">
              {sourceLabel}
            </span>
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
            {inLibrary && (
              <span className="deals-tile__badge webgame-card__badge--library">
                <Library size={10} aria-hidden="true" />
                {t("deals.inLibrary")}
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
          copy: {
            label: copied ? t("gameInfo.copied") : t("deals.copyLink"),
            done: copied,
            onClick: () => {
              void copyLink();
            },
          },
          open: {
            label: t("webgames.openPortal"),
            onClick: () => onOpenUrl(game.url),
          },
        }}
        playAction={
          playable
            ? {
                label: t("webgames.play"),
                onClick: () => onPlay?.(game),
              }
            : undefined
        }
        onOpen={() => onInspect(game)}
        ariaLabel={cardLabel}
        index={index}
        density={density}
      />

      <button
        type="button"
        className="webgame-card__fav webgame-card__hide"
        title={t("common.hide")}
        aria-label={`${t("common.hide")}: ${game.title}`}
        onClick={(event) => {
          event.stopPropagation();
          hideWebGame(key);
        }}
      >
        <EyeOff size={15} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={`webgame-card__fav${isFavourite ? " is-active" : ""}`}
        title={isFavourite ? t("ports.favourite.remove") : t("ports.favourite.add")}
        aria-label={isFavourite ? t("ports.favourite.remove") : t("ports.favourite.add")}
        aria-pressed={isFavourite}
        onClick={(event) => {
          event.stopPropagation();
          toggleFavourite(game);
        }}
      >
        <Star size={15} fill={isFavourite ? "currentColor" : "none"} aria-hidden="true" />
      </button>
    </div>
  );
}

export default memo(WebGameCard);
