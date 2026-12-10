import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Camera,
  RefreshCw,
  Search,
  Star,
  X,
} from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import { Button, ConfirmModal } from "../../ui";
import { useToast } from "../../../context/ToastContext";
import { IconImage } from "../icons";
import GameTabShell from "../tabs/GameTabShell";
import { GameTabEmpty } from "../tabs/GameTabState";
import { MediaWall } from "../../../pages/community/gallery/MediaWall";
import { CaptureLightbox } from "../../../pages/community/gallery/CaptureLightbox";
import {
  fileName,
  SOURCE_IDS,
  sourceLabel,
} from "../../../pages/community/gallery/mediaUtils";
import type { GalleryController } from "../../../pages/community/gallery/useGallery";
import type { MediaFile } from "../../../pages/community/statsTypes";
import type { Game } from "../../../types/game";
import "../../../pages/community/profile.css";
import "../../../pages/community/gallery.css";

interface GameGalleryTabProps {
  game: Game;
  gallery: GalleryController;
}

/**
 * A game-scoped view of the Profile capture gallery. The controller has
 * already merged the game's screenshot folders and GameIndex clips; this tab
 * only presents the shared media wall, filters and lightbox.
 */
export function GameGalleryTab({ game, gallery }: GameGalleryTabProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MediaFile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const totalCapturesRef = useRef(gallery.totalCaptures);
  totalCapturesRef.current = gallery.totalCaptures;

  const media = useMemo(
    () => gallery.visibleMedia.map((item) => item.media),
    [gallery.visibleMedia],
  );

  const pathIndex = useMemo(() => {
    const map = new Map<string, number>();
    media.forEach((item, index) => map.set(item.path, index));
    return map;
  }, [media]);

  useEffect(() => {
    // The page intentionally skips the global folder scan on mount; scanning
    // once when the user actually opens the gallery keeps that work here.
    gallery.ensureDetected(true);
  }, [gallery.ensureDetected]);

  useEffect(() => {
    if (lightboxIndex === null) return;
    if (lightboxIndex >= media.length) setLightboxIndex(null);
  }, [lightboxIndex, media.length]);

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    const deleted = await gallery.deleteMedia(pendingDelete);
    setDeleting(false);
    if (deleted) {
      setPendingDelete(null);
      setLightboxIndex(null);
    } else {
      // Keep the dialog open with the failure inline instead of closing
      // into a toast the user may have missed.
      setDeleteError(t("profile.deleteCaptureFailed"));
    }
  };

  // Capture, then re-scan up to ~3 times (500ms apart) until the new file
  // shows up in the count; the overlay writer can lag the scan.
  const handleCapture = async () => {
    const before = totalCapturesRef.current;
    try {
      await invoke("overlay_capture_screenshot", {
        gameTitle: game.name ?? null,
      });
    } catch (err) {
      showToast(
        t("profile.captureFailed") + (err ? `: ${String(err)}` : ""),
        "error",
      );
      return;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      await gallery.detect(true);
      if (totalCapturesRef.current > before) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    showToast(t("profile.captureNotFoundYet"), "info");
  };

  const sources = useMemo(() => {
    const present = new Set(
      gallery.allGroups
        .map((group) => group.source)
        .filter((source): source is string => Boolean(source)),
    );
    return Array.from(new Set([...SOURCE_IDS, ...present]));
  }, [gallery.allGroups]);

  const isRefreshing = gallery.isDetecting || gallery.isScanning;
  const filtersActive = gallery.filtersActive;

  return (
    <GameTabShell
      eyebrow={game.name}
      title={t("game.tab.gallery")}
      description={t("profile.captureCount", { count: gallery.totalCaptures })}
      icon={<IconImage size={18} />}
      toolbar={
        <>
          <div className="profile-toolbar profile-toolbar--filters">
            <label className="profile-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={gallery.search}
                placeholder={t("game.gallery.searchPlaceholder")}
                aria-label={t("game.gallery.searchPlaceholder")}
                onChange={(event) => gallery.setSearch(event.target.value)}
              />
            </label>

            <button
              type="button"
              className={`profile-chip${gallery.favoritesOnly ? " is-active" : ""}`}
              aria-pressed={gallery.favoritesOnly}
              onClick={() => gallery.setFavoritesOnly(!gallery.favoritesOnly)}
            >
              <Star
                size={13}
                fill={gallery.favoritesOnly ? "currentColor" : "none"}
                aria-hidden="true"
              />
              {t("common.favorites")}
              {gallery.favorites.size > 0 && (
                <span className="profile-chip__count">{gallery.favorites.size}</span>
              )}
            </button>

            <select
              className="profile-select"
              value={gallery.mediaKind}
              onChange={(event) =>
                gallery.setMediaKind(event.target.value as typeof gallery.mediaKind)
              }
              aria-label={t("game.tab.media")}
            >
              <option value="all">
                {t("common.all")} ({t("game.tab.media")})
              </option>
              <option value="images">{t("stats.captures.screenshotsOnly")}</option>
              <option value="videos">{t("stats.captures.clipsOnly")}</option>
            </select>

            <select
              className="profile-select"
              value={gallery.sourceFilter ?? "all"}
              onChange={(event) =>
                gallery.setSourceFilter(event.target.value === "all" ? null : event.target.value)
              }
              aria-label={t("library.filter.source")}
            >
              <option value="all">
                {t("common.all")} ({t("library.filter.source")})
              </option>
              {sources.map((source) => (
                <option key={source} value={source}>
                  {sourceLabel(source)}
                </option>
              ))}
            </select>

            {filtersActive && (
              <button type="button" className="profile-chip" onClick={gallery.clearFilters}>
                <X size={13} aria-hidden="true" /> {t("common.clear")}
              </button>
            )}

            <Button
              variant="secondary"
              onClick={() => void gallery.detect()}
              disabled={gallery.isDetecting}
              leftIcon={
                <RefreshCw
                  size={14}
                  className={gallery.isDetecting ? "is-spinning" : undefined}
                />
              }
            >
              {gallery.isDetecting
                ? t("community.detecting")
                : t("profile.scanCaptures")}
            </Button>
          </div>

          {isRefreshing && (
            <div
              className="profile-gallery__refresh"
              role="status"
              aria-label={t("community.detecting")}
            >
              <RefreshCw size={13} className="is-spinning" aria-hidden="true" />
              <span>{t("community.detecting")}</span>
            </div>
          )}
        </>
      }
    >
      {!isRefreshing && media.length === 0 ? (
        <GameTabEmpty
          icon={<Camera size={24} />}
          title={
            filtersActive
              ? t("profile.noCapturesInRange")
              : t("game.gallery.emptyTitle")
          }
          description={filtersActive ? undefined : t("game.gallery.emptyDesc")}
          variant={filtersActive ? "filtered" : "empty"}
          actions={
            filtersActive ? (
              <button type="button" className="profile-link" onClick={gallery.clearFilters}>
                {t("common.clear")}
              </button>
            ) : (
              <div>
                <p>{t("game.gallery.captureHint")}</p>
                <button
                  type="button"
                  className="profile-link"
                  onClick={() => void handleCapture()}
                >
                  {t("overlay.session.takeScreenshot")}
                </button>
              </div>
            )
          }
        />
      ) : (
        <MediaWall
          media={media}
          albumLabel={game.name}
          favorites={gallery.favorites}
          onOpen={(path) => {
            const index = pathIndex.get(path);
            if (index !== undefined) setLightboxIndex(index);
          }}
          onToggleFavorite={gallery.toggleFavorite}
          onDelete={setPendingDelete}
        />
      )}

      {lightboxIndex !== null && (
        <CaptureLightbox
          items={gallery.visibleMedia}
          index={lightboxIndex}
          onIndexChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
          favorites={gallery.favorites}
          onToggleFavorite={gallery.toggleFavorite}
          onDelete={setPendingDelete}
        />
      )}

      <ConfirmModal
        open={pendingDelete !== null}
        title={t("profile.deleteCaptureTitle")}
        message={
          <>
            {t("profile.deleteCaptureBody", {
              name: pendingDelete ? fileName(pendingDelete.path) : "",
            })}
            {deleteError && (
              <p className="gallery-delete-error" role="alert">
                {deleteError}
              </p>
            )}
          </>
        }
        confirmLabel={t("common.delete")}
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          setPendingDelete(null);
          setDeleteError(null);
        }}
      />
    </GameTabShell>
  );
}
