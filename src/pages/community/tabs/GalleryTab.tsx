import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  FolderOpen,
  RefreshCw,
  Search,
  Star,
  X,
} from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import { invoke } from "@tauri-apps/api/core";
import { LayoutGrid } from "lucide-react";
import { useGallery } from "../gallery/useGallery";
import { MediaWall } from "../gallery/MediaWall";
import { CaptureLightbox } from "../gallery/CaptureLightbox";
import { AddFolderModal } from "../gallery/AddFolderModal";
import { AlbumCover } from "../gallery/AlbumCover";
import { fileName, formatCaptureDate, SOURCE_IDS, sourceLabel } from "../gallery/mediaUtils";
import { Button, ConfirmModal } from "../../../components/ui";
import type { Game, MediaFile, TimeframePreset } from "../statsTypes";

interface GalleryTabProps {
  games: Game[];
  range: TimeframePreset;
  onCountChange: (count: number) => void;
}

/**
 * Gallery — captures as albums rather than one long list.
 *
 * Albums are sorted by their newest capture, so the most recent session is
 * always the first thing on screen. Opening an album shows its wall and the
 * shared lightbox; the toolbar filters both levels at once.
 */
export function GalleryTab({ games, range, onCountChange }: GalleryTabProps) {
  const { t, language } = useLanguage();
  const gallery = useGallery(games, range, onCountChange);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MediaFile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { showToast } = useToast();
  const [density, setDensity] = useState<"s" | "m" | "l">(() => {
    try {
      const saved = localStorage.getItem("gamelib.gallery.density_v1");
      return saved === "s" || saved === "l" ? saved : "m";
    } catch {
      return "m";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("gamelib.gallery.density_v1", density);
    } catch {
      /* ignore */
    }
  }, [density]);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  const togglePathSelected = useCallback((path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const addToReels = async (media: MediaFile) => {
    try {
      const title = fileName(media.path).replace(/\.[^.]+$/, "");
      await invoke("register_clip", {
        clip: {
          id:
            typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          path: media.path,
          title,
          kind: "import",
          createdAt: Date.now(),
        },
      });
      showToast(t("gallery.addedToReels"), "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    const deleted = await gallery.deleteMedia(pendingDelete);
    setDeleting(false);
    if (deleted) {
      setPendingDelete(null);
      setLightboxIndex(null);
    }
  };

  const pathIndex = useMemo(() => {
    const map = new Map<string, number>();
    gallery.visibleMedia.forEach((item, index) => map.set(item.media.path, index));
    return map;
  }, [gallery.visibleMedia]);

  // Filters can shrink the wall under an open lightbox; close rather than
  // showing a stale frame.
  useEffect(() => {
    if (lightboxIndex === null) return;
    if (lightboxIndex >= gallery.visibleMedia.length) setLightboxIndex(null);
  }, [gallery.visibleMedia.length, lightboxIndex]);

  // Bulk selection is scoped to the open album (the bulk bar only renders
  // there): entering or leaving an album must not carry invisible picks
  // from another album into favourite/delete/export actions.
  const selectedAlbumKey = gallery.selectedAlbum?.group.key ?? null;
  useEffect(() => {
    setSelectMode(false);
    setSelectedPaths(new Set());
  }, [selectedAlbumKey]);

  const openMedia = useCallback(
    (path: string) => {
      if (selectMode) {
        togglePathSelected(path);
        return;
      }
      const index = pathIndex.get(path);
      if (index !== undefined) setLightboxIndex(index);
    },
    [selectMode, togglePathSelected, pathIndex],
  );

  const shownCaptures = useMemo(
    () => gallery.albums.reduce((sum, album) => sum + album.media.length, 0),
    [gallery.albums],
  );
  const selected = gallery.selectedAlbum;
  const isRefreshing = gallery.isDetecting || gallery.isScanning;

  return (
    <div className="profile-gallery">
      <div className="profile-toolbar">
        <div className="profile-toolbar__left">
          <Button
            variant="primary"
            onClick={() => void gallery.detect()}
            disabled={gallery.isDetecting}
            leftIcon={<RefreshCw size={14} className={gallery.isDetecting ? "is-spinning" : undefined} />}
          >
            {gallery.isDetecting ? t("community.detecting") : t("profile.scanCaptures")}
          </Button>
          <Button
            variant="secondary"
            onClick={gallery.openAddFolder}
            disabled={gallery.isDetecting}
            leftIcon={<FolderOpen size={14} />}
          >
            {t("community.addCustomFolder")}
          </Button>
        </div>

        <div className="profile-toolbar__right">
          <span className="profile-toolbar__count" title={t("profile.tab.gallery")}>
            <Camera size={13} aria-hidden="true" />
            {range === "all"
              ? t("profile.captureCount", { count: gallery.totalCaptures })
              : t("profile.galleryInRange", { shown: shownCaptures, total: gallery.totalCaptures })}
          </span>
        </div>
      </div>

      <div className="profile-toolbar profile-toolbar--filters">
        <label className="profile-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={gallery.search}
            placeholder={t("community.searchGamesPlaceholder")}
            onChange={(event) => gallery.setSearch(event.target.value)}
          />
        </label>

        <button
          type="button"
          className={`profile-chip${gallery.favoritesOnly ? " is-active" : ""}`}
          aria-pressed={gallery.favoritesOnly}
          onClick={() => gallery.setFavoritesOnly(!gallery.favoritesOnly)}
        >
          <Star size={13} fill={gallery.favoritesOnly ? "currentColor" : "none"} aria-hidden="true" />
          {t("common.favorites")}
          {gallery.favorites.size > 0 && <span className="profile-chip__count">{gallery.favorites.size}</span>}
        </button>

        <select
          className="profile-select"
          value={gallery.mediaKind}
          onChange={(event) => gallery.setMediaKind(event.target.value as typeof gallery.mediaKind)}
          aria-label={t("game.tab.media")}
        >
          <option value="all">{t("common.all")} ({t("game.tab.media")})</option>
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
          <option value="all">{t("common.all")} ({t("library.filter.source")})</option>
          {SOURCE_IDS.map((source) => (
            <option key={source} value={source}>
              {sourceLabel(source)}
            </option>
          ))}
        </select>

        <select
          className="profile-select"
          value={gallery.mediaSort}
          onChange={(event) => gallery.setMediaSort(event.target.value as typeof gallery.mediaSort)}
          aria-label={t("gallery.sortCaptures")}
        >
          <option value="newest">{t("gallery.sortNewestFirst")}</option>
          <option value="oldest">{t("gallery.sortOldestFirst")}</option>
          <option value="name">{t("gallery.sortName")}</option>
        </select>

        <div className="gallery-density-toggle" role="group" aria-label={t("gallery.tileSizeAria")}>
          <LayoutGrid size={13} aria-hidden="true" />
          {(["s", "m", "l"] as const).map((d) => (
            <button
              key={d}
              type="button"
              className={density === d ? "is-active" : ""}
              aria-pressed={density === d}
              onClick={() => setDensity(d)}
              title={t("gallery.tileSize", { size: d.toUpperCase() })}
            >
              {d.toUpperCase()}
            </button>
          ))}
        </div>

        {gallery.filtersActive && (
          <button type="button" className="profile-chip" onClick={gallery.clearFilters}>
            <X size={13} aria-hidden="true" /> {t("common.clear")}
          </button>
        )}
      </div>

      {isRefreshing && (
        <div
          className="profile-gallery__refresh"
          role="status"
          aria-label={gallery.isDetecting ? t("community.detecting") : t("community.scanning")}
        >
          <RefreshCw size={13} className="is-spinning" aria-hidden="true" />
          <span>
            {gallery.isDetecting
              ? t("community.detecting")
              : `${t("community.scanning")}…${gallery.lastScanCount != null ? t("gallery.lastScanFound", { count: gallery.lastScanCount }) : ""}`}
          </span>
        </div>
      )}

      {gallery.scanError && (
        <div className="gallery-scan-error" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{t("gallery.scanFailed", { error: gallery.scanError })}</span>
          <Button variant="secondary" size="sm" onClick={() => void gallery.detect()}>
            {t("gallery.retryScan")}
          </Button>
          <button
            type="button"
            aria-label={t("toast.dismiss")}
            onClick={() => gallery.setScanError(null)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {!isRefreshing && gallery.albums.length === 0 && (
        <div className="profile-empty profile-empty--page" role="status">
          {gallery.totalCaptures === 0 ? <Camera size={24} aria-hidden="true" /> : <AlertTriangle size={24} aria-hidden="true" />}
          <h3>{t("community.browseScreenshots")}</h3>
          <p>
            {gallery.totalCaptures === 0
              ? t("community.screenshotsHint")
              : t("profile.noCapturesInRange")}
          </p>
          {gallery.filtersActive ? (
            <button type="button" className="profile-link" onClick={gallery.clearFilters}>
              {t("common.clear")}
            </button>
          ) : (
            <Button
              variant="secondary"
              onClick={() => void gallery.detect()}
              leftIcon={<RefreshCw size={14} />}
            >
              {t("profile.scanCaptures")}
            </Button>
          )}
        </div>
      )}

      {selected && (
        <section className="profile-album" aria-label={selected.group.gameName}>
          <div className="profile-album__head">
            <button type="button" className="profile-back" onClick={() => gallery.selectAlbum(null)}>
              <ArrowLeft size={15} aria-hidden="true" /> {t("profile.allAlbums")}
            </button>

            <div className="profile-album__identity">
              <span className="profile-album__cover">
                <AlbumCover
                  game={selected.game}
                  cachedCoverUrl={selected.group.coverArtUrl}
                  media={selected.media}
                  isCustom={selected.isCustom}
                />
              </span>
              <div>
                <h2>{selected.group.gameName}</h2>
                <span className="profile-album__meta">
                  {t("community.screenshotCount", {
                    count: selected.media.length,
                    plural: selected.media.length !== 1 ? "s" : "",
                  })}
                  {selected.latest > 0 && <> · {formatCaptureDate(selected.latest, language)}</>}
                  {selected.group.source && <span className="profile-source">{sourceLabel(selected.group.source)}</span>}
                </span>
              </div>
            </div>

            {selected.isCustom && selected.group.customFolderId && (
              <button
                type="button"
                className="profile-link profile-link--danger"
                onClick={() => gallery.removeFolder(selected.group.customFolderId!)}
              >
                <X size={13} aria-hidden="true" /> {t("community.removeFolder")}
              </button>
            )}
          </div>

          <div className="gallery-bulkbar">
            <button
              type="button"
              className={selectMode ? "is-active" : ""}
              aria-pressed={selectMode}
              onClick={() => {
                setSelectMode((v) => !v);
                setSelectedPaths(new Set());
              }}
            >
              {selectMode ? t("gallery.exitSelectMode") : t("gallery.selectCaptures")}
            </button>
            {selectMode && (
              <>
                <span>{t("gallery.selectedHint", { count: selectedPaths.size })}</span>
                <button
                  type="button"
                  disabled={selectedPaths.size === 0}
                  onClick={() => {
                    selectedPaths.forEach((path) => {
                      if (!gallery.favorites.has(path)) gallery.toggleFavorite(path);
                    });
                  }}
                >
                  {t("gallery.favouriteSelected")}
                </button>
                <button
                  type="button"
                  disabled={selectedPaths.size === 0}
                  onClick={() => {
                    const paths = [...selectedPaths].join("\n");
                    void navigator.clipboard
                      .writeText(paths)
                      .then(() => showToast(t("gallery.copiedPaths", { count: selectedPaths.size }), "success"))
                      .catch(() => showToast(t("gallery.copyFailedShort"), "error"));
                  }}
                >
                  {t("gallery.exportPaths")}
                </button>
                <button
                  type="button"
                  disabled={selectedPaths.size === 0}
                  onClick={() => setConfirmBulkDelete(true)}
                >
                  {t("gallery.deleteSelected")}
                </button>
              </>
            )}
          </div>

          <div className={`gallery-density gallery-density--${density}`}>
            <MediaWall
              key={selected.group.key}
              media={selected.media}
              albumLabel={selected.group.gameName}
              favorites={gallery.favorites}
              onOpen={openMedia}
              onToggleFavorite={gallery.toggleFavorite}
              onDelete={setPendingDelete}
            />
          </div>
        </section>
      )}

      {!selected && gallery.albums.length > 0 && (
        <section aria-label={t("profile.allAlbums")}>
          <div className="profile-section__head">
            <h2>{t("profile.albums")}</h2>
            <span className="profile-section__meta">
              {t("profile.albumCount", { count: gallery.albums.length })}
            </span>
          </div>

          <div className="profile-album-grid">
            {gallery.albums.map((album) => (
              <div
                key={album.group.key}
                className="profile-album-card"
                role="button"
                tabIndex={0}
                onClick={() => gallery.selectAlbum(album.group.key)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    gallery.selectAlbum(album.group.key);
                  }
                }}
              >
                <span className="profile-album-card__cover">
                  <AlbumCover
                    game={album.game}
                    cachedCoverUrl={album.group.coverArtUrl}
                    media={album.media}
                    isCustom={album.isCustom}
                  />
                  <span className="profile-album-card__count">
                    {album.media.length}
                  </span>
                </span>
                <span className="profile-album-card__body">
                  <span className="profile-album-card__name" title={album.group.gameName}>
                    {album.group.gameName}
                  </span>
                  <span className="profile-album-card__meta">
                    <span className="profile-album-card__meta-text">
                      {album.latest > 0 ? formatCaptureDate(album.latest, language) : t("profile.noDate")}
                    </span>
                    {album.group.source && <span className="profile-source">{sourceLabel(album.group.source)}</span>}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {gallery.isAddFolderOpen && (
        <AddFolderModal
          isAdding={gallery.isScanning}
          onCancel={gallery.closeAddFolder}
          onConfirm={(name, path) => void gallery.addFolder(name, path)}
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
          onAddToReels={(media) => void addToReels(media)}
        />
      )}

      <ConfirmModal
        open={pendingDelete !== null}
        title={t("profile.deleteCaptureTitle")}
        message={t("profile.deleteCaptureBody", {
          name: pendingDelete ? fileName(pendingDelete.path) : "",
        })}
        confirmLabel={t("common.delete")}
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />

      <ConfirmModal
        open={confirmBulkDelete}
        title={t("gallery.deleteCapturesTitle", { count: selectedPaths.size })}
        message={t("gallery.deleteCapturesBody")}
        confirmLabel={t("common.delete")}
        busy={bulkDeleting}
        onConfirm={() => {
          void (async () => {
            setBulkDeleting(true);
            let ok = 0;
            for (const path of selectedPaths) {
              if (await gallery.deleteMedia({ path, modifiedAt: 0 })) ok += 1;
            }
            setBulkDeleting(false);
            setConfirmBulkDelete(false);
            setSelectedPaths(new Set());
            showToast(t("gallery.deletedCaptures", { count: ok, plural: ok === 1 ? "" : "s" }), ok > 0 ? "success" : "error");
          })();
        }}
        onCancel={() => {
          if (!bulkDeleting) setConfirmBulkDelete(false);
        }}
      />
    </div>
  );
}
