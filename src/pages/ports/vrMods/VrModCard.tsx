import { memo, useMemo, useState, type CSSProperties } from "react";
import { Layers, Star } from "lucide-react";

import { ArtworkImage } from "../../../components/ui/ArtworkImage";
import { useLanguage } from "../../../context/LanguageContext";
import { formatCount, initials, platformAccent, shortPlatform } from "../portFormat";
import { useReveal } from "../usePortCover";
import type { VrModGameGroup } from "../../../types/vrMod";
import { useVrModFavourite } from "./vrModPrefs";
import { formatVrRelativeDate, vrKindLabelKey, vrKindTone } from "./vrModFormat";
import "../PortCard.css";
import "./VrModCard.css";

const CARD_PLATFORMS = new Set(["Windows", "macOS", "Linux", "PCVR", "Quest", "Pico"]);

interface VrModCardProps {
  group: VrModGameGroup;
  onOpen: (group: VrModGameGroup) => void;
  /** Set by the tab for groups that were not in the previous visit. */
  isNew?: boolean;
}

/** One card per game, laid out like the Ports card so the virtual grid matches.
 *
 * The wrapper (not the card button) is the grid cell, so the favourite star can
 * be a sibling: a button nested in a button is invalid HTML. The star and the
 * NEW badge overlay the art, leaving the fixed 104px body untouched.
 */
function VrModCard({ group, onOpen, isNew = false }: VrModCardProps) {
  const { t, language } = useLanguage();
  const { ref, revealed } = useReveal<HTMLButtonElement>();
  const { isFavourite, toggle } = useVrModFavourite(group.key);
  const [failed, setFailed] = useState(false);
  const primaryKind = group.kinds[0] ?? "unknown";
  const modCount = group.entries.length;
  const platform = group.platforms[0] ?? "PCVR";
  const cardPlatforms = useMemo(
    () => group.platforms.filter((value) => CARD_PLATFORMS.has(value)),
    [group.platforms],
  );
  const repoCount = group.githubLinks.length;
  // Catalog data only: repository/README metadata stays in the modal, which is
  // the only place that makes the rate-limited GitHub requests.
  const sourceCount = group.sources.length;
  const entryDate = useMemo(
    () => formatVrRelativeDate(group.date, language),
    [group.date, language],
  );
  const title = `${group.title} - ${t("ports.vrMods.modCount", { count: modCount })}`;
  const favouriteLabel = t(isFavourite ? "ports.favourite.remove" : "ports.favourite.add");

  return (
    <div className="ports-card-wrap">
      <button
        ref={ref}
        type="button"
        className="ports-card vrmod-card"
        onClick={() => onOpen(group)}
        title={title}
      >
        <span
          className="ports-card__art"
          style={{ "--port-accent": platformAccent(platform) } as CSSProperties}
        >
          {group.image && !failed ? (
            <ArtworkImage
              className="ports-card__img"
              src={group.image}
              alt=""
              fetchPriority={revealed ? "high" : undefined}
              onError={() => setFailed(true)}
            />
          ) : (
            <span className="ports-card__placeholder" aria-hidden>
              <span className="ports-card__initials">{initials(group.title)}</span>
            </span>
          )}
          <span className="ports-card__platform" title={group.platforms.join(" / ")}>
            {platform}
          </span>
          {repoCount > 0 ? (
            <span className="ports-card__signals">
              <span className="ports-card__signal" title={t("ports.vrMods.githubLinks")}>
                <span aria-hidden>⌥</span> {formatCount(repoCount)}
              </span>
            </span>
          ) : null}
        </span>

        <span className="ports-card__body">
          <span className="ports-card__game">{group.title}</span>
          <span className="ports-card__projects">
            <Layers size={11} aria-hidden /> {t("ports.vrMods.modCount", { count: modCount })}
          </span>
          {cardPlatforms.length > 0 ? (
            <span className="ports-card__platforms">
              {cardPlatforms.slice(0, 3).map((value) => (
                <span key={value} className="ports-card__os">
                  {shortPlatform(value)}
                </span>
              ))}
            </span>
          ) : null}
          <span className="ports-card__meta">
            <span className={`ports-chip is-${vrKindTone(primaryKind)}`}>
              {t(vrKindLabelKey(primaryKind))}
            </span>
            {sourceCount > 0 || entryDate ? (
              <span className="ports-card__facts">
                {entryDate ? (
                  <span className="vrmod-card__date">{entryDate}</span>
                ) : null}
                {sourceCount > 0 ? (
                  <span
                    className="ports-card__sources"
                    title={t("ports.card.sources", { count: sourceCount })}
                  >
                    <Layers size={10} aria-hidden />
                    <span className="ports-card__sources-text">
                      {t("ports.card.sources", { count: sourceCount })}
                    </span>
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
        </span>
      </button>

      <button
        type="button"
        className={`ports-card__fav${isFavourite ? " is-active" : ""}`}
        onClick={(event) => {
          event.stopPropagation();
          toggle();
        }}
        aria-pressed={isFavourite}
        aria-label={favouriteLabel}
        title={favouriteLabel}
      >
        <Star size={14} aria-hidden fill={isFavourite ? "currentColor" : "none"} />
      </button>

      {isNew ? <span className="ports-card__new">{t("ports.card.new")}</span> : null}
    </div>
  );
}

/** Group objects and `onOpen` are stable, so scrolling and modal opens skip
 * re-rendering the cards that are already on screen. */
export default memo(VrModCard);
