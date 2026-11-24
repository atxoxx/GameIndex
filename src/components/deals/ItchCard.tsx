import { memo, useState } from "react";
import { Gamepad2 } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { ItchGameSummary } from "../../types/itch";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { copyTextToClipboard } from "../../utils/clipboard";
import { formatItchPrice } from "../../pages/deals/itchConstants";
import { storeTint } from "../../pages/deals/dealsConstants";
import DealsCard from "./DealsCard";

/** itch's brand accent, taken from the shared store tint table. */
const ITCH_TINT = storeTint("itch.io");

interface ItchCardProps {
  game: ItchGameSummary;
  density: ViewDensity;
  index: number;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (game: ItchGameSummary) => void;
}

/**
 * One itch.io browse card. Opens the in-app detail modal; the external icon
 * keeps the store page one click away for purchases and comments.
 */
function ItchCard({
  game,
  density,
  index,
  onOpenUrl,
  onInspect,
}: ItchCardProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const [copied, setCopied] = useState(false);

  const copyLink = async () => {
    const ok = await copyTextToClipboard(game.url);
    showToast(
      ok ? t("sidebar.copiedToClipboard") : t("sidebar.copyFailed"),
      ok ? "success" : "error",
    );
  };

  const price = formatItchPrice(game.price, t("deals.freePrice"));
  const originalPrice =
    game.originalPrice !== null &&
    game.originalPrice > (game.price ?? 0) &&
    game.discountPercent > 0
      ? formatItchPrice(game.originalPrice, t("deals.freePrice"))
      : null;

  return (
    <DealsCard
      kind="itch"
      title={game.title}
      subtitle={game.author || null}
      image={game.coverUrl}
      fallbackLabel="itch.io"
      tint={ITCH_TINT}
      discount={game.discountPercent}
      price={price}
      originalPrice={originalPrice}
      priceNote={game.genre}
      meta={
        <>
          {game.playableInBrowser && (
            <span className="deals-tile__meta-item">
              <Gamepad2 size={12} aria-hidden="true" />
              {t("itch.playableInApp")}
            </span>
          )}
          {game.platforms.length > 0 && (
            <span className="deals-tile__meta-item">
              {game.platforms.join(" · ")}
            </span>
          )}
        </>
      }
      topBadges={
        game.playableInBrowser ? (
          <span className="deals-tile__badge deals-tile__badge--owned">
            <Gamepad2 size={10} aria-hidden="true" />
            {t("itch.playInApp")}
          </span>
        ) : null
      }
      actions={{
        copy: {
          label: copied ? t("gameInfo.copied") : t("deals.copyLink"),
          done: copied,
          onClick: async () => {
            await copyLink();
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          },
        },
        open: {
          label: t("itch.openOnItch"),
          onClick: () => onOpenUrl(game.url),
        },
      }}
      onOpen={() => onInspect(game)}
      ariaLabel={t("itch.openGame", { game: game.title })}
      index={index}
      density={density}
    />
  );
}

export default memo(ItchCard);
