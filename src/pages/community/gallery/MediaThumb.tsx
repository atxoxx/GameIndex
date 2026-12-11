import { memo, useEffect, useRef, useState } from "react";
import { Camera, Star, Trash2 } from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import { fileName, isVideoPath } from "./mediaUtils";
import { useMediaFallbackSrc } from "./useMediaFallbackSrc";
import type { MediaFile } from "../statsTypes";

interface MediaThumbProps {
  media: MediaFile;
  /** Accessible name for the tile. */
  label: string;
  /** Receives the tile's path; path-based so callers can pass one stable
   *  handler for the whole wall instead of a fresh closure per tile. */
  onOpen: (path: string) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (path: string) => void;
  /** Permanent delete, offered on hover with a confirmation upstream. */
  onDelete?: (media: MediaFile) => void;
  /** Draw the game name over the bottom of the tile. */
  gameName?: string;
}

/**
 * One capture tile: image or muted video preview, clip badge, optional
 * favorite toggle. Shared by the album wall and the Overview digest.
 */
export const MediaThumb = memo(function MediaThumb({
  media,
  label,
  onOpen,
  isFavorite = false,
  onToggleFavorite,
  onDelete,
  gameName,
}: MediaThumbProps) {
  const { t } = useLanguage();
  // Walls and the Overview strip are small tiles: ask for the bounded cached
  // derivative, falling back to the capture itself if one cannot be built.
  const { src, failed, handleError } = useMediaFallbackSrc(media.path, {
    thumbnail: true,
  });
  const isVideo = isVideoPath(media.path);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    if (!isVideo) return undefined;
    const node = thumbRef.current;
    if (!node) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNearViewport(true);
      },
      { rootMargin: "400px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isVideo]);

  return (
    <div ref={thumbRef} className="gallery-thumb">
      <button
        type="button"
        className="gallery-thumb__open"
        aria-label={label}
        onClick={() => onOpen(media.path)}
      >
      {!failed ? (
        isVideo ? (
          <video
            src={nearViewport ? (src ?? undefined) : undefined}
            muted
            preload={nearViewport ? "metadata" : "none"}
            onError={handleError}
            onMouseEnter={(event) => {
              event.currentTarget.load();
            }}
            onLoadedMetadata={(event) => {
              // Nudge off the first frame so the tile isn't black.
              if (event.currentTarget.currentTime === 0) {
                event.currentTarget.currentTime = 0.1;
              }
            }}
          />
        ) : (
          <img
            src={src ?? undefined}
            alt=""
            loading="lazy"
            decoding="async"
            onError={handleError}
          />
        )
      ) : (
        <span className="gallery-thumb__fallback">
          <Camera size={16} aria-hidden="true" />
          <span>{fileName(media.path)}</span>
        </span>
      )}
      </button>

      {isVideo && <span className="gallery-thumb__clip">▶ {t("community.thumbTypeClip")}</span>}

      {gameName && (
        <span className="gallery-thumb__game" aria-hidden="true">
          {gameName}
        </span>
      )}

      {onToggleFavorite && (
        <button
          type="button"
          className={`gallery-thumb__fav${isFavorite ? " is-active" : ""}`}
          onClick={(event) => {
            event.stopPropagation();
            onToggleFavorite(media.path);
          }}
          aria-label={isFavorite ? t("community.removeFavorite") : t("community.addFavorite")}
          title={isFavorite ? t("community.removeFavorite") : t("community.addFavorite")}
        >
          <Star size={13} fill={isFavorite ? "currentColor" : "none"} aria-hidden="true" />
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          className="gallery-thumb__delete"
          onClick={(event) => {
            event.stopPropagation();
            onDelete(media);
          }}
          aria-label={t("profile.deleteCapture")}
          title={t("profile.deleteCapture")}
        >
          <Trash2 size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
});
