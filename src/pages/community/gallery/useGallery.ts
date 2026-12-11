import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import {
  loadCustomFolders,
  loadFavorites,
  loadManualFolder,
  loadScreenshotCache,
  loadScreenshotCacheChunked,
  saveCaptureCounts,
  saveCustomFolders,
  saveFavorites,
  saveManualFolder,
  saveRecentCaptures,
  saveScreenshotCache,
} from "../statsStorage";
import { deferAfterDelayToIdle } from "../../../utils/idle";
import { rangeCutoffMs } from "../statsCalculations";
import { fileName, isVideoPath } from "./mediaUtils";
import { normalizeName } from "../../../hooks/useLibraryIndex";
import { gameDisplayName } from "../../../types/game";
import type { Clip, ReelsSnapshot } from "../../../types/reels";
import type { Game, CustomFolder, MediaFile, ScreenshotGroup, TimeframePreset } from "../statsTypes";
import {
  captureGroupMatchesScope,
  clipMatchesScope,
  clipToMedia,
  type GameCaptureScope,
} from "./gameGalleryScope";

export type MediaKindFilter = "all" | "images" | "videos";

export interface GalleryOptions {
  /** Game page mode: only this game's folders and recordings. */
  scope?: GameCaptureScope;
  /** Skip the background rescan of every saved custom folder. */
  refreshCustomFolders?: boolean;
  /** Let the game page paint before probing clips/folders. */
  probeDelayMs?: number;
  /** Leave the global Profile gallery cache untouched in game scope. */
  persistDetection?: boolean;
  /**
   * Run the full folder detector automatically after mount. Game pages turn
   * this off: their controller is scoped to one game, and scanning every
   * screenshot folder on each game open is what made the page stutter.
   */
  autoDetect?: boolean;
}

interface SteamFolderDto {
  appId: number;
  gameName: string;
  folderPath: string;
  screenshots: MediaFile[];
}

interface SystemFolderDto {
  source: string;
  gameName: string;
  folderPath: string;
  screenshots: MediaFile[];
}

export interface GalleryAlbum {
  group: ScreenshotGroup;
  media: MediaFile[];
  /** Newest capture in the album (unix seconds). */
  latest: number;
  isCustom: boolean;
  /** Library game matched by Steam appId or normalized name, when known. */
  game?: Game;
}

function sanitize(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, "-");
}

// Detected folders are cached; avoid re-walking the filesystem every time
// the user returns to the Gallery within the same session.
const DETECT_COOLDOWN_MS = 2 * 60 * 1000;
let lastDetectAt = 0;

/**
 * Capture scanning, caching and filtering for the Gallery tab.
 *
 * Keeps every filesystem action in one place so the tab only decides what to
 * draw. Groups are built from the detected folders plus named custom folders,
 * and the page-wide range is applied to each capture's timestamp.
 */
export function useGallery(
  games: Game[],
  range: TimeframePreset,
  onCountChange: (count: number) => void,
  options: GalleryOptions = {},
) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const scope = options.scope;
  const scopeGameId = scope?.gameId;
  const scopeGameName = scope?.gameName;
  const scopeSteamAppId = scope?.steamAppId;
  const refreshCustomFolders = options.refreshCustomFolders !== false;
  const probeDelayMs = Math.max(0, options.probeDelayMs ?? 0);
  const persistDetection = options.persistDetection !== false;
  const autoDetect = options.autoDetect !== false;
  const scoped = Boolean(scope);

  const gamesRef = useRef(games);
  useEffect(() => {
    gamesRef.current = games;
  }, [games]);

  // The Profile gallery hydrates synchronously so cached albums are present on
  // its very first paint. Game pages must not: parsing the library-wide cache
  // blocked the game hero, so a scoped controller starts empty and loads the
  // cache in the first idle slice instead.
  const [groups, setGroups] = useState<ScreenshotGroup[]>(() =>
    scoped
      ? []
      : loadScreenshotCache().filter((group) => !group.key.startsWith("manual-"))
  );
  const [customFolders, setCustomFolders] = useState<CustomFolder[]>(() =>
    scoped ? [] : loadCustomFolders()
  );
  const [favorites, setFavorites] = useState<Set<string>>(() => loadFavorites());
  const [isDetecting, setIsDetecting] = useState(
    () => Date.now() - lastDetectAt >= DETECT_COOLDOWN_MS
  );
  const [isScanning, setIsScanning] = useState(false);
  const [isAddFolderOpen, setIsAddFolderOpen] = useState(false);
  const [scopedClips, setScopedClips] = useState<Clip[]>([]);

  const [search, setSearch] = useState("");
  const [mediaSort, setMediaSort] = useState<"newest" | "oldest" | "name">("newest");
  const [scanError, setScanError] = useState<string | null>(null);
  const [lastScanCount, setLastScanCount] = useState<number | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [mediaKind, setMediaKind] = useState<MediaKindFilter>("all");
  const [selectedAlbumKey, setSelectedAlbumKey] = useState<string | null>(null);

  // Recordings live in the clip registry, not in a screenshot folder. Query
  // it only in game-page mode; the Profile gallery keeps its folder scope.
  useEffect(() => {
    if (!scopeGameId) {
      setScopedClips([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<ReelsSnapshot>("reels_get_snapshot")
        .then((snapshot) => {
          if (!cancelled) setScopedClips(snapshot?.clips ?? []);
        })
        .catch(() => {
          if (!cancelled) setScopedClips([]);
        });
    }, probeDelayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [probeDelayMs, scopeGameId, scopeGameName, scopeSteamAppId]);

  const toggleFavorite = useCallback((path: string) => {
    setFavorites((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      saveFavorites(next);
      return next;
    });
  }, []);

  const detect = useCallback(
    async (silent = false) => {
      setIsDetecting(true);
      lastDetectAt = Date.now();
      try {
        const [steamFolders, systemFolders] = await Promise.all([
          invoke<SteamFolderDto[]>("detect_steam_screenshot_folders"),
          invoke<SystemFolderDto[]>("detect_system_screenshot_folders"),
        ]);

        const enriched: ScreenshotGroup[] = (steamFolders ?? []).map((folder) => {
          const game = gamesRef.current.find((entry) => entry.steamAppId === folder.appId);
          return {
            key: `steam-${folder.appId}`,
            appId: folder.appId,
            gameName: game?.name ?? folder.gameName,
            gameId: game?.id,
            coverArtUrl: game?.coverArtUrl,
            platform: game?.platform || "Steam",
            folderPath: folder.folderPath,
            screenshots: folder.screenshots,
            source: "steam",
          };
        });

        for (const folder of systemFolders ?? []) {
          enriched.push({
            key: `${folder.source}-${sanitize(folder.folderPath)}`,
            gameName: folder.gameName,
            folderPath: folder.folderPath,
            screenshots: folder.screenshots,
            source: folder.source,
          });
        }

        const relevant = scope
          ? enriched.filter((group) => captureGroupMatchesScope(group, scope))
          : enriched;
        if (relevant.length === 0) {
          if (!silent) showToast(t("community.noScreenshots"), "info");
          return;
        }

        setGroups(enriched);
        if (persistDetection) saveScreenshotCache(enriched);
        setScanError(null);
        setLastScanCount(relevant.reduce((sum, group) => sum + group.screenshots.length, 0));

        if (!silent) {
          const total = relevant.reduce((sum, group) => sum + group.screenshots.length, 0);
          showToast(
            t("community.groupsFound", { groups: relevant.length, total, sources: "" }),
            "success"
          );
        }
      } catch (error) {
        console.error("[Gallery] Detection failed:", error);
        setScanError(error instanceof Error ? error.message : String(error));
        if (!silent) showToast(t("community.detectFailed"), "error");
      } finally {
        setIsDetecting(false);
      }
    },
    [persistDetection, scope, showToast, t]
  );

  // Game scope: parse the shared cache after the page has painted instead of
  // in the render pass, and normalize it in macrotask slices — one
  // synchronous parse of the whole cache was a renderer long task landing
  // right behind the first game-page paint.
  useEffect(() => {
    if (!scoped) return;
    // Start after a real interaction window, not just the first idle frame:
    // the cache's single JSON.parse (multi-MB on large profiles) is still one
    // long task, and landing it behind first paint froze the freshly opened
    // game page. The overview only needs the resulting count/badge; groups
    // filling in a couple of seconds later is invisible there.
    let cancelLoad: (() => void) | undefined;
    const cancelDefer = deferAfterDelayToIdle(() => {
      cancelLoad = loadScreenshotCacheChunked(({ groups: loaded, customFolders: folders }) => {
        setGroups(loaded.filter((group) => !group.key.startsWith("manual-")));
        setCustomFolders(folders);
      });
    }, 2_000, 5_000);
    return () => {
      cancelDefer();
      cancelLoad?.();
    };
    // One-shot per mounted controller; the cache only changes through save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Migrate the legacy single folder, persist lightweight counts for the
  // profile badge, then refresh saved folders without blocking first paint.
  // Scoped controllers skip all of it: they never own the global caches.
  useEffect(() => {
    if (scoped) return;
    let cancelled = false;
    saveCaptureCounts({
      screenshots: groups.reduce((sum, group) => sum + group.screenshots.length, 0),
      customFolders: customFolders.reduce((sum, folder) => sum + folder.media.length, 0),
    });
    saveRecentCaptures([
      ...groups.flatMap((group) => group.screenshots),
      ...customFolders.flatMap((folder) => folder.media),
    ]);

    const savedCustom = customFolders;
    const legacyFolder = loadManualFolder();
    if (savedCustom.length === 0 && legacyFolder) {
      const migrated: CustomFolder = {
        id: `custom-${Date.now().toString(36)}`,
        name: legacyFolder.split(/[\\/]/).pop() || "Custom Folder",
        folderPath: legacyFolder,
        media: [],
      };
      setCustomFolders([migrated]);
      saveCustomFolders([migrated]);
      saveManualFolder(null);
      invoke<MediaFile[]>("list_media_files", { folderPath: legacyFolder })
        .then((media) => {
          if (cancelled) return;
          setCustomFolders((previous) => {
            const next = previous.map((folder) =>
              folder.id === migrated.id ? { ...folder, media } : folder
            );
            saveCustomFolders(next);
            return next;
          });
        })
        .catch(() => {});
    } else if (savedCustom.length > 0 && refreshCustomFolders) {
      // Refresh saved folders in the background: captures may be new and
      // older cache entries carry no timestamp until rescanned.
      void Promise.all(
        savedCustom.map((folder) =>
          invoke<MediaFile[]>("list_media_files", { folderPath: folder.folderPath }).catch(
            () => null
          )
        )
      ).then((results) => {
        if (cancelled || results.every((media) => media === null)) return;
        setCustomFolders((previous) => {
          const next = previous.map((folder) => {
            const index = savedCustom.findIndex((entry) => entry.id === folder.id);
            const media = index >= 0 ? results[index] : null;
            return media ? { ...folder, media } : folder;
          });
          saveCustomFolders(next);
          return next;
        });
      });
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!autoDetect) return;
    if (Date.now() - lastDetectAt < DETECT_COOLDOWN_MS) return;
    const timer = window.setTimeout(() => {
      void detect(true);
    }, probeDelayMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ensureDetected = useCallback(
    (silent = true) => {
      if (Date.now() - lastDetectAt < DETECT_COOLDOWN_MS) return;
      void detect(silent);
    },
    [detect],
  );

  const addFolder = useCallback(
    async (name: string, folderPath: string) => {
      const trimmed = name.trim();
      if (customFolders.some((folder) => folder.name.toLowerCase() === trimmed.toLowerCase())) {
        showToast(t("community.folderExists"), "error");
        return;
      }

      setIsScanning(true);
      try {
        const media = await invoke<MediaFile[]>("list_media_files", { folderPath });
        const folder: CustomFolder = {
          id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          name: trimmed,
          folderPath,
          media,
        };
        setCustomFolders((previous) => {
          const next = [...previous, folder];
          saveCustomFolders(next);
          return next;
        });
        setIsAddFolderOpen(false);
        setScanError(null);
        setLastScanCount(media.length);
        showToast(t("community.folderAdded"), "success");
      } catch (error) {
        console.error("[Gallery] Folder scan failed:", error);
        setScanError(error instanceof Error ? error.message : String(error));
        showToast(t("community.scanFailed"), "error");
      } finally {
        setIsScanning(false);
      }
    },
    [customFolders, showToast, t]
  );

  const removeFolder = useCallback(
    (id: string) => {
      setCustomFolders((previous) => {
        const next = previous.filter((folder) => folder.id !== id);
        saveCustomFolders(next);
        return next;
      });
      if (selectedAlbumKey === `custom-${id}`) setSelectedAlbumKey(null);
      showToast(t("community.folderRemoved"), "info");
    },
    [selectedAlbumKey, showToast, t]
  );

  const deleteMedia = useCallback(
    async (media: MediaFile): Promise<boolean> => {
      const isClip =
        Boolean(scope) &&
        scopedClips.some(
          (clip) => clip.path === media.path && clipMatchesScope(clip, scope!),
        );
      try {
        // Recorded clips live in their own registry and use the capture
        // command; screenshot folders use the media-root guarded delete.
        if (isClip) await invoke("capture_delete_clip", { path: media.path });
        else await invoke("delete_media_file", { path: media.path });
      } catch (error) {
        console.error("[Gallery] Delete failed:", error);
        showToast(t("profile.deleteCaptureFailed"), "error");
        return false;
      }

      if (isClip) {
        setScopedClips((previous) =>
          previous.filter((clip) => clip.path !== media.path),
        );
      } else {
        setGroups((previous) => {
          const next = previous
            .map((group) => ({
              ...group,
              screenshots: group.screenshots.filter((file) => file.path !== media.path),
            }))
            .filter((group) => group.screenshots.length > 0);
          saveScreenshotCache(next);
          return next;
        });
        setCustomFolders((previous) => {
          const next = previous
            .map((folder) => ({
              ...folder,
              media: folder.media.filter((file) => file.path !== media.path),
            }))
            .filter((folder) => folder.media.length > 0);
          saveCustomFolders(next);
          return next;
        });
      }
      setFavorites((previous) => {
        if (!previous.has(media.path)) return previous;
        const next = new Set(previous);
        next.delete(media.path);
        saveFavorites(next);
        return next;
      });

      showToast(t("profile.deleteCaptureDone"), "success");
      return true;
    },
    [scope, scopedClips, showToast, t]
  );

  const customGroups = useMemo<ScreenshotGroup[]>(
    () =>
      customFolders.map((folder) => ({
        key: `custom-${folder.id}`,
        gameName: folder.name,
        folderPath: folder.folderPath,
        screenshots: folder.media,
        source: "custom",
        customFolderId: folder.id,
      })),
    [customFolders]
  );

  const clipGroup = useMemo<ScreenshotGroup | null>(() => {
    if (!scope) return null;
    const media = scopedClips
      .filter((clip) => clipMatchesScope(clip, scope))
      .map(clipToMedia);
    if (media.length === 0) return null;
    return {
      key: "gameindex-clips",
      gameName: scope.gameName,
      folderPath: "",
      screenshots: media,
      source: "gameindex",
    };
  }, [scopedClips, scope]);

  const allGroups = useMemo(() => {
    const merged = [...groups, ...customGroups].filter(
      (group) => !scope || captureGroupMatchesScope(group, scope),
    );
    if (clipGroup) merged.push(clipGroup);
    merged.sort((a, b) => a.gameName.localeCompare(b.gameName));
    return merged;
  }, [groups, customGroups, clipGroup, scope]);

  // Badge count is range-independent so the tab never claims a gallery shrank
  // just because the range moved.
  const totalCaptures = useMemo(
    () => allGroups.reduce((sum, group) => sum + group.screenshots.length, 0),
    [allGroups]
  );
  useEffect(() => {
    onCountChange(totalCaptures);
  }, [totalCaptures, onCountChange]);

  const cutoff = rangeCutoffMs(range);
  const query = search.trim().toLowerCase();

  // Album `game` links are only rendered by the Profile gallery. A game-scoped
  // controller already knows its one game, so walking the whole library (two
  // normalized maps, rebuilt on every render) was pure work on the frame the
  // game page opened. Keep the maps empty in that scope.
  const libraryByAppId = useMemo(() => {
    const map = new Map<number, Game>();
    if (scoped) return map;
    for (const game of games) {
      if (game.steamAppId) map.set(game.steamAppId, game);
    }
    return map;
  }, [games, scoped]);

  const libraryByName = useMemo(() => {
    const map = new Map<string, Game>();
    if (scoped) return map;
    for (const game of games) {
      map.set(normalizeName(gameDisplayName(game)), game);
      map.set(normalizeName(game.name), game);
    }
    return map;
  }, [games, scoped]);

  const albums = useMemo<GalleryAlbum[]>(() => {
    const list = allGroups
      .filter((group) => {
        if (sourceFilter && group.source !== sourceFilter) return false;
        // In a game view every group already belongs to that game, so search
        // moves to file names; the Profile gallery still searches albums.
        if (query && !scope && !group.gameName.toLowerCase().includes(query)) return false;
        return true;
      })
      .map((group) => {
        const media = group.screenshots.filter((file) => {
          if (query && scope && !fileName(file.path).toLowerCase().includes(query)) return false;
          if (favoritesOnly && !favorites.has(file.path)) return false;
          if (mediaKind === "images" && isVideoPath(file.path)) return false;
          if (mediaKind === "videos" && !isVideoPath(file.path)) return false;
          if (cutoff !== null && (file.modifiedAt === 0 || file.modifiedAt * 1000 < cutoff)) return false;
          return true;
        });
        if (mediaSort === "name") media.sort((a, b) => fileName(a.path).localeCompare(fileName(b.path)));
        else if (mediaSort === "oldest") media.sort((a, b) => a.modifiedAt - b.modifiedAt);
        else media.sort((a, b) => b.modifiedAt - a.modifiedAt);
        const latest = media.reduce((max, file) => Math.max(max, file.modifiedAt), 0);
        // Custom folders are user-named, so only auto-detected groups are
        // matched to the library by name.
        const game = group.customFolderId
          ? undefined
          : group.appId !== undefined
            ? libraryByAppId.get(group.appId)
            : libraryByName.get(normalizeName(group.gameName));
        return { group, media, latest, isCustom: Boolean(group.customFolderId), game };
      })
      .filter((album) => album.media.length > 0);

    if (mediaSort === "name") {
      list.sort((a, b) => a.group.gameName.localeCompare(b.group.gameName));
    } else if (mediaSort === "oldest") {
      list.sort((a, b) => a.latest - b.latest || a.group.gameName.localeCompare(b.group.gameName));
    } else {
      list.sort((a, b) => b.latest - a.latest || a.group.gameName.localeCompare(b.group.gameName));
    }
    return list;
  }, [
    allGroups,
    sourceFilter,
    query,
    favoritesOnly,
    favorites,
    mediaKind,
    cutoff,
    libraryByAppId,
    libraryByName,
    scope,
    mediaSort,
  ]);

  const selectedAlbum = useMemo(
    () => albums.find((album) => album.group.key === selectedAlbumKey) ?? null,
    [albums, selectedAlbumKey]
  );

  // Falling out of a filtered album (e.g. new source filter) returns to the
  // album grid instead of leaving an empty detail view.
  useEffect(() => {
    if (selectedAlbumKey && !selectedAlbum) setSelectedAlbumKey(null);
  }, [selectedAlbum, selectedAlbumKey]);

  const visibleMedia = useMemo<{ media: MediaFile; label: string }[]>(() => {
    if (selectedAlbum) {
      return selectedAlbum.media.map((media) => ({ media, label: selectedAlbum.group.gameName }));
    }
    return albums.flatMap((album) =>
      album.media.map((media) => ({ media, label: album.group.gameName }))
    );
  }, [albums, selectedAlbum]);

  const filtersActive =
    Boolean(search) || Boolean(sourceFilter) || favoritesOnly || mediaKind !== "all";

  const clearFilters = useCallback(() => {
    setSearch("");
    setSourceFilter(null);
    setFavoritesOnly(false);
    setMediaKind("all");
  }, []);

  const openAddFolder = useCallback(() => setIsAddFolderOpen(true), []);
  const closeAddFolder = useCallback(() => setIsAddFolderOpen(false), []);

  return {
    albums,
    selectedAlbum,
    selectAlbum: setSelectedAlbumKey,
    allGroups,
    totalCaptures,
    visibleMedia,
    favorites,
    toggleFavorite,
    isDetecting,
    isScanning,
    isAddFolderOpen,
    openAddFolder,
    closeAddFolder,
    addFolder,
    removeFolder,
    deleteMedia,
    detect,
    ensureDetected,
    mediaSort,
    setMediaSort,
    scanError,
    setScanError,
    lastScanCount,
    search,
    setSearch,
    sourceFilter,
    setSourceFilter,
    favoritesOnly,
    setFavoritesOnly,
    mediaKind,
    setMediaKind,
    filtersActive,
    clearFilters,
  };
}

export type GalleryController = ReturnType<typeof useGallery>;
