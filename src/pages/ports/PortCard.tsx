import { memo, useEffect, useMemo, useState, type CSSProperties } from "react";
import { Check, Clock, Download, Layers, Star } from "lucide-react";

import { ArtworkImage } from "../../components/ui/ArtworkImage";
import { useLanguage } from "../../context/LanguageContext";
import {
  extendedProject,
  formatCount,
  hasDownloadLink,
  initials,
  originTone,
  parseLanguages,
  platformAccent,
  projectUpdatedAt,
  relativeUpdatedLabel,
  shortPlatform,
  statusTone,
} from "./portFormat";
import type { PortGameGroup } from "./portGroups";
import { usePortFavourite } from "./portPrefs";
import { RepoMark } from "./portIcons";
import { usePortCover, useReveal } from "./usePortCover";
import "./PortCard.css";

const CARD_TARGET_PLATFORMS = new Set([
  "Windows",
  "macOS",
  "Linux",
  "Steam Deck",
  "Nintendo Switch",
  "Android",
  "iOS",
]);

interface PortCardProps {
  group: PortGameGroup;
  onOpen: (group: PortGameGroup) => void;
  /** Set by the page for groups that were not in the previous visit. */
  isNew?: boolean;
  /** A library game with the same normalized title exists. */
  inLibrary?: boolean;
}

/**
 * One catalog card, representing every port of one game on one platform.
 * A single-project card shows the project name; a grouped card shows the
 * project count and the modal opens on a project switcher.
 *
 * The grid cell is the wrapper, not the card button, so the favourite star can
 * live beside the card: a button inside a button is invalid HTML.
 */
function PortCard({ group, onOpen, isNew = false, inLibrary = false }: PortCardProps) {
  const { t } = useLanguage();
  const { ref, revealed } = useReveal<HTMLButtonElement>();
  const { isFavourite, toggle } = usePortFavourite(group.key);
  const directImage = useMemo(
    () => group.primary.imageUrl ?? group.projects.find((p) => p.imageUrl)?.imageUrl ?? null,
    [group],
  );
  const cover = usePortCover(group.game, { enabled: revealed, initialUrl: directImage });
  const [src, setSrc] = useState<string | null>(
    () => directImage ?? cover?.thumbUrl ?? cover?.url ?? null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(directImage ?? (cover?.thumbUrl || cover?.url || null));
    setFailed(false);
  }, [directImage, cover]);

  const project = group.primary;
  const status = group.status || t("ports.status.unknown");
  const origin = group.origin || t("ports.origin.mixed");
  const originKey = group.origin ? originTone(group.origin) : "default";
  const favouriteLabel = t(isFavourite ? "ports.favourite.remove" : "ports.favourite.add");

  // Everything below only depends on the (memo-stable) group, so derive it once
  // per group instead of per render: a card also re-renders when its cover
  // arrives or its star flips. `sourceLabel` was previously built twice.
  const derived = useMemo(() => {
    const count = group.projects.length;
    const sourceNames = (group.sources ?? []).map((source) => source.name);
    const sourceLabel =
      sourceNames.length > 2
        ? `${sourceNames.slice(0, 2).join(", ")} +${sourceNames.length - 2}`
        : sourceNames.length > 0
          ? sourceNames.slice(0, 2).join(", ")
          : t("ports.card.sources", { count: group.sources?.length ?? 0 });
    const extraPlatforms = Math.max(0, group.originalPlatforms.length - 1);
    const updatedDate = group.updatedAt ?? projectUpdatedAt(project) ?? group.createdAt;
    const languages =
      group.languagesList?.length > 0
        ? group.languagesList
        : parseLanguages(project.languages);
    return {
      count,
      sourceCount: group.sources?.length ?? 0,
      sourceLabel,
      repoLink: group.primary.links?.find((link) => link.kind !== "website") ?? null,
      platformLabel:
        extraPlatforms > 0 ? `${group.platform} +${extraPlatforms}` : group.platform,
      cardPlatforms: group.platforms.filter((platform) => CARD_TARGET_PLATFORMS.has(platform)),
      updatedDate,
      updatedLabel:
        relativeUpdatedLabel(updatedDate) ??
        extendedProject(project).activityLabel ??
        null,
      downloadable: group.hasDownload || group.projects.some((item) => hasDownloadLink(item)),
      languages,
      languageLabel:
        languages.length > 2
          ? `${languages.slice(0, 2).join(", ")} +${languages.length - 2}`
          : languages.join(", "),
    };
  }, [group, project, t]);

  const {
    count,
    sourceCount,
    sourceLabel,
    repoLink,
    platformLabel,
    cardPlatforms,
    updatedDate,
    updatedLabel,
    downloadable,
    languages,
    languageLabel,
  } = derived;

  const title =
    count > 1
      ? `${group.game} - ${t("ports.projectCount", { count })}`
      : `${group.game} - ${project.portName}`;

  return (
    <div className="ports-card-wrap">
      <button
        ref={ref}
        type="button"
        className="ports-card"
        onClick={() => onOpen(group)}
        title={title}
      >
        <span
          className="ports-card__art"
          style={{ "--port-accent": platformAccent(group.platform) } as CSSProperties}
        >
          {src && !failed ? (
            <ArtworkImage
              className="ports-card__img"
              src={src}
              alt=""
              fetchPriority={revealed ? "high" : undefined}
              onError={() => {
                if (cover?.fallbackUrl && src !== cover.fallbackUrl) setSrc(cover.fallbackUrl);
                else setFailed(true);
              }}
            />
          ) : (
            <span className="ports-card__placeholder" aria-hidden>
              <span className="ports-card__initials">{initials(group.game)}</span>
            </span>
          )}
          <span className="ports-card__platform" title={group.originalPlatforms.join(" / ")}>
            {platformLabel}
          </span>
          <span className={`ports-card__status is-${statusTone(group.status)}`}>{status}</span>
          {group.stars != null || group.communityRating != null ? (
            <span className="ports-card__signals">
              {group.stars != null ? (
                <span className="ports-card__signal" title={t("ports.stars")}>
                  <Star size={10} aria-hidden /> {formatCount(group.stars)}
                </span>
              ) : null}
              {group.communityRating != null ? (
                <span className="ports-card__signal ports-card__signal--rating" title={t("ports.rating")}>
                  {group.communityRating.toFixed(1)}/5
                </span>
              ) : null}
            </span>
          ) : null}
          {downloadable || inLibrary ? (
            <span className="ports-card__art-badges">
              {downloadable ? (
                <span className="ports-card__badge" title="Downloadable">
                  <Download size={10} aria-hidden /> Download
                </span>
              ) : null}
              {inLibrary ? (
                <span className="ports-card__badge is-library" title="In library">
                  <Check size={10} aria-hidden /> In library
                </span>
              ) : null}
            </span>
          ) : null}
        </span>

        <span className="ports-card__body">
          <span className="ports-card__game">{group.game}</span>
          <span className="ports-card__line">
            {count > 1 ? (
              <span className="ports-card__projects">
                <Layers size={11} aria-hidden /> {t("ports.projectCount", { count })}
              </span>
            ) : (
              <span className="ports-card__port">{project.portName}</span>
            )}
            {repoLink ? (
              <span className="ports-card__repo" title={t("ports.card.repoTooltip")}>
                <RepoMark kind={repoLink.kind} width={10} height={10} />
                <span className="ports-card__repo-text">{t("ports.card.repo")}</span>
              </span>
            ) : null}
            {updatedLabel ? (
              <span className="ports-card__updated" title={updatedDate ?? updatedLabel}>
                <Clock size={10} aria-hidden /> {updatedLabel}
              </span>
            ) : null}
          </span>
          {cardPlatforms.length > 0 ? (
            <span className="ports-card__platforms">
              {cardPlatforms.map((platform) => (
                <span key={platform} className="ports-card__os">
                  {shortPlatform(platform)}
                </span>
              ))}
            </span>
          ) : null}
          <span className="ports-card__meta">
            <span className={`ports-chip ports-card__origin is-${originKey}`}>{origin}</span>
            <span className="ports-card__facts">
              {languageLabel ? (
                <span className="ports-card__lang" title={languages.join(", ")}>
                  {languageLabel}
                </span>
              ) : null}
              {sourceCount > 0 ? (
                <span className="ports-card__sources" title={sourceLabel}>
                  <Layers size={10} aria-hidden />
                  <span className="ports-card__sources-text">{sourceLabel}</span>
                </span>
              ) : null}
            </span>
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

export default memo(PortCard);
