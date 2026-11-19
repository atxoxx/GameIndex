import { Gamepad2, Star } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { formatNumber } from "../../utils/localeFormat";
import DealsCard from "./DealsCard";
import { webGameTint } from "../../pages/deals/dealsConstants";

interface WebGameCardProps {
  game: WebGameSummary;
  density: ViewDensity;
  index: number;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (game: WebGameSummary) => void;
}

/**
 * One web-game portal card. Opens the in-app detail modal; the external icon
 * keeps the portal page one click away.
 */
export default function WebGameCard({
  game,
  density,
  index,
  onOpenUrl,
  onInspect,
}: WebGameCardProps) {
  const { t } = useLanguage();

  return (
    <DealsCard
      kind="web"
      title={game.title}
      subtitle={game.author}
      image={game.coverUrl}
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
          {game.plays !== null && game.plays > 0 && (
            <span className="deals-tile__meta-item">
              <Gamepad2 size={12} aria-hidden="true" />
              {formatNumber(game.plays)}
            </span>
          )}
        </>
      }
      topBadges={
        game.playable ? (
          <span className="deals-tile__badge deals-tile__badge--owned">
            <Gamepad2 size={10} aria-hidden="true" />
            {t("webgames.playInApp")}
          </span>
        ) : null
      }
      actions={{
        open: {
          label: t("webgames.openPortal"),
          onClick: () => onOpenUrl(game.url),
        },
      }}
      onOpen={() => onInspect(game)}
      ariaLabel={t("webgames.openGame", { game: game.title })}
      index={index}
      density={density}
    />
  );
}
