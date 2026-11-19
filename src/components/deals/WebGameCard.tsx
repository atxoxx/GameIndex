import { useNavigate } from "react-router-dom";
import { Gamepad2, Star } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { WebGameSource, WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { formatNumber } from "../../utils/localeFormat";
import DealsCard from "./DealsCard";
import { storeTint } from "../../pages/deals/dealsConstants";

/** Brand accent per portal, from the shared store-tint table. */
const SOURCE_TINT_NAME: Record<WebGameSource, string> = {
  gx: "gx.games",
  newgrounds: "Newgrounds",
  browsercraft: "BrowserCraft",
  foundplay: "FoundPlay",
};

interface WebGameCardProps {
  game: WebGameSummary;
  density: ViewDensity;
  index: number;
  onOpenUrl: (url: string | null | undefined) => void;
}

/**
 * One web-game portal card. Opens the in-app game page; the external icon keeps
 * the portal page one click away.
 */
export default function WebGameCard({ game, density, index, onOpenUrl }: WebGameCardProps) {
  const { t } = useLanguage();
  const navigate = useNavigate();

  return (
    <DealsCard
      kind="web"
      title={game.title}
      subtitle={game.author}
      image={game.coverUrl}
      fallbackLabel={game.source}
      tint={storeTint(SOURCE_TINT_NAME[game.source])}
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
      onOpen={() => navigate(`/webgames/${game.source}/${encodeURIComponent(game.id)}`)}
      ariaLabel={t("webgames.openGame", { game: game.title })}
      index={index}
      density={density}
    />
  );
}
