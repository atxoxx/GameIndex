// Steam Workshop detail block for the installed-mods inspector: hero image,
// stats, description, gallery, tags and author-declared required items.

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ChevronDown,
  Clock,
  ExternalLink,
  HardDrive,
  Heart,
  Package,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Button, Skeleton } from "../ui";
import { useLanguage } from "../../context/LanguageContext";
import type { GameMod } from "../../types/mods";
import { useModSourceDetail } from "../../hooks/useModSourceDetail";
import type { ModDetailTarget } from "./modDetailTarget";
import { modDisplayName, workshopItemId } from "./modNames";
import {
  formatBytes,
  formatCount,
  relativeTime,
  sourceLabel,
} from "./discover/format";
import {
  buildMediaItem,
  parseDescription,
  type MediaItem,
} from "./discover/description";
import ModMediaLightbox from "./discover/ModMediaLightbox";
import "./discover/mods-discover.css";
import "../../styles/page-mods.css";

interface ModSourceDetailProps {
  mod: GameMod;
  mods: GameMod[];
  target: ModDetailTarget;
  workshopTitles?: Record<string, string>;
}

interface Stat {
  key: string;
  icon: LucideIcon;
  label: string;
  value: string;
  title?: string;
}

const EMPTY_INSTALLED = new Map<string, GameMod>();

function ModSourceDetail({
  mod,
  mods,
  target,
  workshopTitles = {},
}: ModSourceDetailProps) {
  const { t, language } = useLanguage();
  const { detail, loading, error, retry } = useModSourceDetail(target);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [heroFailed, setHeroFailed] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [descOverflow, setDescOverflow] = useState(false);
  const descBodyRef = useRef<HTMLDivElement | null>(null);
  const isNexus = target.source === "nexus";

  const legacyPreview = useMemo(() => {
    const match = mod.notes?.match(/preview:(https?:\/\/[^\s|]+)/);
    return match ? match[1] : null;
  }, [mod.notes]);

  const descriptionText =
    detail?.description?.trim() || detail?.summary.summary?.trim() || "";
  const parsed = useMemo(
    () =>
      descriptionText
        ? parseDescription(
            descriptionText,
            setLightboxIndex,
            t("mods.discover.spoiler"),
            (url) => void openUrl(url),
          )
        : null,
    [descriptionText, t],
  );

  const galleryMedia: MediaItem[] = useMemo(() => {
    // The hero already shows the preview, so don't repeat it as a tile.
    const preview = detail?.summary.thumbnailUrl;
    return (detail?.gallery ?? [])
      .filter((url) => url !== preview)
      .map(buildMediaItem);
  }, [detail]);
  const descMedia = useMemo(() => parsed?.media ?? [], [parsed]);
  const allMedia = useMemo(
    () => [...descMedia, ...galleryMedia],
    [descMedia, galleryMedia]
  );

  // The installed-by-id index is only read for Workshop dependency rows;
  // skip the O(n) build for Nexus details entirely.
  const installedByWorkshop = useMemo(() => {
    if (target.source !== "workshop") return EMPTY_INSTALLED;
    const map = new Map<string, GameMod>();
    for (const installed of mods) {
      const id = workshopItemId(installed);
      if (id) map.set(id, installed);
    }
    return map;
  }, [mods, target.source]);

  useEffect(() => {
    const body = descBodyRef.current;
    if (!body) return;
    const measure = () => {
      // Once expanded the body is unclamped; keep the known state.
      if (!descExpanded) {
        setDescOverflow(body.scrollHeight > body.clientHeight + 1);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [descriptionText, descExpanded]);

  const primaryFile = detail?.files.find((file) => file.isPrimary) ?? detail?.files[0];
  const author = detail?.summary.author?.trim();
  const updated = relativeTime(detail?.summary.updatedAt, language);
  const heroUrl = heroFailed
    ? null
    : detail?.summary.thumbnailUrl ?? detail?.gallery[0] ?? legacyPreview;

  const stats: Stat[] = [];
  if (author) {
    stats.push({
      key: "author",
      icon: User,
      label: t("mods.author"),
      value: author,
      title: author,
    });
  }
  if (detail?.summary.downloads != null) {
    stats.push({
      key: isNexus ? "downloads" : "subscribers",
      icon: Users,
      label: isNexus
        ? t("mods.discover.downloads")
        : t("mods.workshop.subscribers"),
      value: formatCount(detail.summary.downloads),
    });
  }
  if (detail?.summary.endorsements != null) {
    stats.push({
      key: isNexus ? "endorsements" : "favourites",
      icon: Heart,
      label: isNexus
        ? t("mods.discover.endorsements")
        : t("mods.workshop.favourites"),
      value: formatCount(detail.summary.endorsements),
    });
  }
  if (updated) {
    stats.push({
      key: "updated",
      icon: Clock,
      label: t("mods.discover.updatedLabel"),
      value: updated,
      title: detail?.summary.updatedAt,
    });
  }
  if (primaryFile?.sizeBytes != null && primaryFile.sizeBytes > 0) {
    stats.push({
      key: "size",
      icon: HardDrive,
      label: t("mods.size"),
      value: formatBytes(primaryFile.sizeBytes),
    });
  }

  const tags = detail?.tags ?? [];
  const dependencies = target.source === "workshop" ? detail?.dependencies ?? [] : [];
  const missingNexusKey = isNexus && Boolean(error && /api key/i.test(error));
  // The clamp only shortens a genuinely long overview; the length check keeps
  // the toggle available when layout measurement is unavailable.
  const canCollapse = descriptionText.length > 1200 || descOverflow;

  return (
    <div
      className={`mods-workshop-detail${isNexus ? " is-nexus" : ""}`}
      role="group"
      aria-label={t(isNexus ? "mods.nexus.section" : "mods.workshop.section")}
    >
      {heroUrl ? (
        <div className="mods-workshop-hero">
          <img
            src={heroUrl}
            alt=""
            loading="lazy"
            onError={() => setHeroFailed(true)}
          />
          <span className="mods-workshop-hero-chip">{sourceLabel(target.source)}</span>
        </div>
      ) : loading ? (
        <Skeleton width="100%" height="150px" />
      ) : null}

      {loading && !detail ? (
        <div className="mods-workshop-loading">
          <Skeleton width="70%" height="14px" />
          <Skeleton width="92%" height="14px" />
          <Skeleton width="80%" height="14px" />
        </div>
      ) : error && !detail ? (
        <div className="mods-workshop-error">
          <p>
            {isNexus
              ? missingNexusKey
                ? t("mods.nexus.noKey")
                : t("mods.nexus.loadError")
              : t("mods.workshop.loadError")}
          </p>
          <Button variant="secondary" size="sm" onClick={retry}>
            {t("mods.discover.retry")}
          </Button>
        </div>
      ) : detail ? (
        <>
          {stats.length > 0 && (
            <div className="mods-workshop-stats">
              {stats.map((stat) => {
                const Icon = stat.icon;
                return (
                  <div className="mods-workshop-stat" key={stat.key}>
                    <span className="mods-workshop-stat-label">
                      <Icon size={12} />
                      {stat.label}
                    </span>
                    <span className="mods-workshop-stat-value" title={stat.title}>
                      {stat.value}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {tags.length > 0 && (
            <div className="mods-workshop-tags">
              {tags.map((tag) => (
                <span className="mods-workshop-tag" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
          )}

          {parsed?.node ? (
            <div
              className={`mods-workshop-description${descExpanded ? " is-expanded" : ""}`}
            >
              <div className="mods-workshop-description-body" ref={descBodyRef}>
                {parsed.node}
                {canCollapse && !descExpanded && (
                  <span className="mods-workshop-description-fade" aria-hidden="true" />
                )}
              </div>
              {canCollapse && (
                <button
                  type="button"
                  className="mods-workshop-description-toggle"
                  aria-expanded={descExpanded}
                  onClick={() => setDescExpanded((value) => !value)}
                >
                  {descExpanded
                    ? t("mods.workshop.showLess")
                    : t("mods.workshop.showMore")}
                  <ChevronDown size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          ) : (
            <p className="mods-nexus-hint">{t("about.empty")}</p>
          )}

          {galleryMedia.length > 0 && (
            <div className="mods-workshop-gallery">
              <div className="mods-workshop-gallery-grid">
                {galleryMedia.map((media, index) => (
                  <button
                    key={`${media.url}-${index}`}
                    type="button"
                    className="mods-discover-gallery-item"
                    onClick={() => setLightboxIndex(descMedia.length + index)}
                  >
                    {media.type === "video" && media.poster ? (
                      <img src={media.poster} alt="" loading="lazy" />
                    ) : (
                      <img src={media.url} alt="" loading="lazy" />
                    )}
                    {media.type === "video" && (
                      <span className="mods-discover-video-badge">▶</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          {dependencies.length > 0 && (
            <div className="mods-workshop-deps-block">
              <div className="mods-detail-section-title">
                <Package size={13} /> {t("mods.workshop.requiredItems")}
              </div>
              <ul className="mods-workshop-deps">
                {dependencies.map((dependency) => {
                  const installed = installedByWorkshop.get(dependency.id);
                  const state = installed
                    ? installed.enabled
                      ? "enabled"
                      : "disabled"
                    : "missing";
                  const title =
                    dependency.title?.trim() ||
                    (installed
                      ? modDisplayName(installed, workshopTitles)
                      : t("mods.workshopItem", { id: dependency.id }));
                  return (
                    <li className="mods-workshop-dep" key={dependency.id}>
                      <span className="mods-workshop-dep-title" title={title}>
                        {title}
                      </span>
                      <span className={`mods-workshop-dep-state ${state}`}>
                        {state === "enabled"
                          ? t("mods.workshop.installedEnabled")
                          : state === "disabled"
                            ? t("mods.workshop.installedDisabled")
                            : t("mods.workshop.missing")}
                      </span>
                      <button
                        type="button"
                        className="mods-workshop-dep-open"
                        title={t("mods.viewOnWorkshop")}
                        aria-label={t("mods.viewOnWorkshop")}
                        onClick={() => void openUrl(dependency.url)}
                      >
                        <ExternalLink size={12} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      ) : null}

      {lightboxIndex != null && allMedia.length > 0 && (
        <ModMediaLightbox
          items={allMedia}
          index={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onIndexChange={setLightboxIndex}
        />
      )}
    </div>
  );
}

export default memo(ModSourceDetail);
