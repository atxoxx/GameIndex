// Reels — the highlight-reel builder (v1: registry + playlists).
//
// Left: the reel list (create / rename / delete). Right: the selected
// reel's clips in order, plus the registry of all clips (import from
// the capture folder, favorite, remove from reel, reorder, play in the
// OS player). No video is copied or re-encoded — a reel is an ordered
// reference list, so playing it means opening each clip in turn.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Clapperboard,
  FolderOpen,
  Heart,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useToast } from "../context/ToastContext";
import { Button, ConfirmModal, PageHeader, Panel } from "../components/ui";
import { useFocusTrap } from "../components/ui/useFocusTrap";
import { useIncrementalList } from "../components/overlay/useIncrementalList";
import { DocsHelpButton } from "../components/docs/DocsHelp";
import { useMediaFallbackSrc } from "./community/gallery/useMediaFallbackSrc";
import { isVideoPath } from "./community/gallery/mediaUtils";
import type { Clip, Reel, ReelsSnapshot } from "../types/reels";
import { formatNumber } from "../utils/localeFormat";
import "../styles/page-reels.css";

type ClipSort = "date" | "duration" | "size" | "game";

function sortClips(list: Clip[], sort: ClipSort): Clip[] {
  const copy = [...list];
  switch (sort) {
    case "duration":
      return copy.sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0));
    case "size":
      return copy.sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
    case "game":
      return copy.sort((a, b) =>
        (a.gameName ?? "").localeCompare(b.gameName ?? "") || b.createdAt - a.createdAt
      );
    default:
      return copy.sort((a, b) => b.createdAt - a.createdAt);
  }
}

/** Small clip thumbnail reusing the gallery's thumbnail/fallback loading.
 *  A load failure flags the clip as missing (no backend exists-check). */
function ClipThumb({
  clip,
  onOpen,
  onMissing,
}: {
  clip: Clip;
  onOpen: () => void;
  onMissing?: (id: string) => void;
}) {
  const { t } = useLanguage();
  const { src, failed, handleError } = useMediaFallbackSrc(clip.path, { thumbnail: true });
  useEffect(() => {
    if (failed) onMissing?.(clip.id);
  }, [failed, clip.id, onMissing]);
  const isVideo = isVideoPath(clip.path);
  return (
    <button
      type="button"
      className="reels-thumb"
      onClick={onOpen}
      title={clip.title}
      aria-label={clip.title}
    >
      {!failed && src ? (
        isVideo ? (
          <video
            src={src}
            muted
            preload="metadata"
            onError={handleError}
            onLoadedMetadata={(e) => {
              if (e.currentTarget.currentTime === 0) e.currentTarget.currentTime = 0.1;
            }}
          />
        ) : (
          <img src={src} alt="" loading="lazy" decoding="async" onError={handleError} />
        )
      ) : (
        <span className="reels-thumb__fallback">
          <Clapperboard size={14} aria-hidden="true" />
        </span>
      )}
      {isVideo && !failed && <span className="reels-thumb__badge">▶</span>}
      {failed && <span className="reels-thumb__missing">{t("reels.missingFile")}</span>}
    </button>
  );
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Duration/size formatting kept local to the page (the registry only
 *  stores raw values; clips can also come from outside native capture). */
function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return "—";
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s.toString().padStart(2, "0")}s` : `${s}s`;
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0)} ${units[unit]}`;
}

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function PlayerVideo({ clip, onEnded }: { clip: Clip; onEnded: () => void }) {
  const { t } = useLanguage();
  const { src, failed, handleError } = useMediaFallbackSrc(clip.path);
  if (failed) return <p className="reels-empty">{t("reels.clipMissingBody")}</p>;
  if (isVideoPath(clip.path)) {
    return (
      <video
        key={clip.path}
        src={src ?? undefined}
        controls
        autoPlay
        className="reels-player__video"
        onError={handleError}
        onEnded={onEnded}
      />
    );
  }
  return <img src={src ?? undefined} alt={clip.title} className="reels-player__video" onError={handleError} />;
}

export default function ReelsPage() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();

  const [snapshot, setSnapshot] = useState<ReelsSnapshot | null>(null);
  const [selectedReelId, setSelectedReelId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newReelName, setNewReelName] = useState("");
  const [renaming, setRenaming] = useState<Reel | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteReel, setConfirmDeleteReel] = useState<Reel | null>(null);
  const [confirmRemoveClip, setConfirmRemoveClip] = useState<Clip | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sort, setSort] = useState<ClipSort>("date");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [missingIds, setMissingIds] = useState<Set<string>>(new Set());
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [player, setPlayer] = useState<{ clips: Clip[]; index: number } | null>(null);
  const playerRef = useFocusTrap(player !== null, () => setPlayer(null));
  const reorderTimerRef = useRef<number | null>(null);
  const pendingReorderRef = useRef<{ reelId: string; clipIds: string[] } | null>(null);

  const markMissing = useCallback((id: string) => {
    setMissingIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await invoke<ReelsSnapshot>("reels_get_snapshot");
      setSnapshot(data);
      setLoadError(null);
      setSelectedReelId((prev) => {
        if (prev && data.reels.some((r) => r.id === prev)) return prev;
        return data.reels[0]?.id ?? null;
      });
    } catch (err) {
      setLoadError(String(err));
      showToast(String(err), "error");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Flush a debounced reorder on unmount so the final order is persisted once.
  useEffect(
    () => () => {
      if (reorderTimerRef.current !== null) window.clearTimeout(reorderTimerRef.current);
      const pending = pendingReorderRef.current;
      if (pending) {
        void invoke("reorder_reel", { reelId: pending.reelId, clipIds: pending.clipIds }).catch(
          () => undefined
        );
      }
    },
    []
  );

  const reels = snapshot?.reels ?? [];
  const clips = snapshot?.clips ?? [];
  const clipById = useMemo(() => new Map(clips.map((c) => [c.id, c])), [clips]);
  const selectedReel = reels.find((r) => r.id === selectedReelId) ?? null;

  const createReel = async () => {
    const name = newReelName.trim();
    if (!name) return;
    setBusy(true);
    try {
      const id = newId();
      await invoke("create_reel", { id, name, description: null });
      setNewReelName("");
      setCreating(false);
      setSelectedReelId(id);
      await load();
      showToast(t("reels.created", { name }), "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const renameReel = async () => {
    if (!renaming) return;
    const name = renameValue.trim();
    if (!name) return;
    setBusy(true);
    try {
      await invoke("rename_reel", {
        id: renaming.id,
        name,
        description: renaming.description ?? null,
      });
      setRenaming(null);
      await load();
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const deleteReel = async () => {
    if (!confirmDeleteReel) return;
    try {
      await invoke("delete_reel", { id: confirmDeleteReel.id });
      setConfirmDeleteReel(null);
      await load();
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  /** Import every clip the native capture folder exposes that isn't in
   *  the registry yet. Files already registered are skipped by the
   *  backend's path upsert. */
  const importCaptures = async () => {
    setBusy(true);
    setImportProgress(t("reels.scanningCaptures"));
    try {
      const paths = await invoke<string[]>("capture_get_recent_clips", { gameTitle: null });
      let added = 0;
      const total = paths.length;
      for (let i = 0; i < paths.length; i += 1) {
        const path = paths[i];
        setImportProgress(t("reels.importingProgress", { current: i + 1, total, added }));
        if (clips.some((c) => c.path === path)) continue;
        const title = fileNameOf(path).replace(/\.[^.]+$/, "");
        await invoke<Clip>("register_clip", {
          clip: { id: newId(), path, title, kind: "import", createdAt: Date.now() },
        });
        added += 1;
      }
      setImportProgress(null);
      await load();
      showToast(t("reels.imported", { count: added }), added > 0 ? "success" : "info");
    } catch (err) {
      setImportProgress(null);
      showToast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const toggleFavorite = async (clip: Clip) => {
    try {
      await invoke("update_clip", { update: { id: clip.id, favorite: !clip.favorite } });
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              clips: prev.clips.map((c) =>
                c.id === clip.id ? { ...c, favorite: !c.favorite } : c
              ),
            }
          : prev
      );
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const addToReel = async (clip: Clip) => {
    if (!selectedReel) return;
    try {
      const inserted = await invoke<boolean>("add_clip_to_reel", {
        reelId: selectedReel.id,
        clipId: clip.id,
      });
      if (!inserted) {
        showToast(t("reels.alreadyInReel"), "info");
        return;
      }
      await load();
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const removeFromReel = async () => {
    if (!selectedReel || !confirmRemoveClip) return;
    try {
      await invoke("remove_clip_from_reel", {
        reelId: selectedReel.id,
        clipId: confirmRemoveClip.id,
      });
      setConfirmRemoveClip(null);
      await load();
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const persistReorder = useCallback(
    (reelId: string, ids: string[]) => {
      pendingReorderRef.current = { reelId, clipIds: ids };
      if (reorderTimerRef.current !== null) window.clearTimeout(reorderTimerRef.current);
      reorderTimerRef.current = window.setTimeout(() => {
        reorderTimerRef.current = null;
        const pending = pendingReorderRef.current;
        pendingReorderRef.current = null;
        if (!pending) return;
        void invoke("reorder_reel", { reelId: pending.reelId, clipIds: pending.clipIds }).catch(
          (err) => {
            showToast(String(err), "error");
            void load();
          }
        );
      }, 500);
    },
    [load, showToast]
  );

  const moveClip = (index: number, delta: -1 | 1) => {
    if (!selectedReel) return;
    const ids = [...selectedReel.clipIds];
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    // Optimistic local swap; the backend write is debounced to one persist.
    setSnapshot((prev) =>
      prev
        ? {
            ...prev,
            reels: prev.reels.map((r) => (r.id === selectedReel.id ? { ...r, clipIds: ids } : r)),
          }
        : prev
    );
    persistReorder(selectedReel.id, ids);
  };

  const playClip = (clip: Clip) => {
    setPlayer({ clips: [clip], index: 0 });
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const bulkSetFavorite = async (favorite: boolean) => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setSnapshot((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) => (selectedIds.has(c.id) ? { ...c, favorite } : c)),
          }
        : prev
    );
    try {
      for (const id of ids) {
        await invoke("update_clip", { update: { id, favorite } });
      }
    } catch (err) {
      showToast(String(err), "error");
      void load();
    }
  };

  const bulkRemoveFromReel = async () => {
    if (!selectedReel || selectedIds.size === 0) return;
    const reelId = selectedReel.id;
    const ids = [...selectedIds];
    try {
      for (const id of ids) {
        await invoke("remove_clip_from_reel", { reelId, clipId: id });
      }
      setSelectedIds(new Set());
      await load();
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const bulkDeleteClips = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    try {
      for (const id of ids) {
        await invoke("delete_clip", { id });
      }
      setSelectedIds(new Set());
      await load();
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const revealFile = async (clip: Clip) => {
    const folder = clip.path.slice(0, Math.max(clip.path.lastIndexOf("\\"), clip.path.lastIndexOf("/")));
    try {
      await openPath(folder || clip.path);
    } catch (err) {
      showToast(t("reels.playFailed", { error: String(err) }), "error");
    }
  };

  const selectedClips = useMemo(
    () =>
      (selectedReel?.clipIds ?? [])
        .map((id) => clipById.get(id))
        .filter((c): c is Clip => Boolean(c)),
    [selectedReel, clipById]
  );

  const filteredClips = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = clips.filter((c) => {
      if (favoritesOnly && !c.favorite) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        (c.gameName ?? "").toLowerCase().includes(q) ||
        c.path.toLowerCase().includes(q)
      );
    });
    return sortClips(filtered, sort);
  }, [clips, search, favoritesOnly, sort]);

  const reelList = useIncrementalList(selectedClips, 40);
  const registryList = useIncrementalList(filteredClips, 60);
  const playerClip = player ? (player.clips[player.index] ?? null) : null;

  return (
    <div className="reels-page">
      <PageHeader
        eyebrow={t("reels.eyebrow")}
        title={t("reels.title")}
        description={t("reels.subtitle")}
        actions={
          <div className="reels-header-actions">
            <DocsHelpButton articleId="reels" />
            <Button
              variant="secondary"
              leftIcon={<RefreshCw size={15} />}
              onClick={() => void load()}
              disabled={busy || loading}
            >
              {t("common.refresh")}
            </Button>
            <Button
              variant="secondary"
              leftIcon={<FolderOpen size={15} />}
              onClick={() => void importCaptures()}
              disabled={busy}
            >
              {t("reels.importCaptures")}
            </Button>
            <Button
              variant="primary"
              leftIcon={<Plus size={15} />}
              onClick={() => setCreating(true)}
            >
              {t("reels.newReel")}
            </Button>
          </div>
        }
      />

      {loadError && (
        <div className="reels-error" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{t("reels.loadError", { error: loadError })}</span>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            {t("reels.retry")}
          </Button>
        </div>
      )}
      {importProgress && (
        <p className="reels-progress" aria-live="polite">
          {importProgress}
        </p>
      )}

      <div className="reels-toolbar">
        <label className="reels-search">
          <Search size={14} aria-hidden="true" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("reels.searchPlaceholder")}
            aria-label={t("reels.searchAria")}
          />
        </label>
        <label className="reels-check">
          <input
            type="checkbox"
            checked={favoritesOnly}
            onChange={(e) => setFavoritesOnly(e.target.checked)}
          />
          {t("reels.favouritesOnly")}
        </label>
        <select
          className="reels-sort"
          value={sort}
          onChange={(e) => setSort(e.target.value as ClipSort)}
          aria-label={t("reels.sortAria")}
        >
          <option value="date">{t("reels.sortNewestFirst")}</option>
          <option value="duration">{t("reels.sortDuration")}</option>
          <option value="size">{t("reels.sortSize")}</option>
          <option value="game">{t("reels.sortGame")}</option>
        </select>
        {missingIds.size > 0 && (
          <span className="reels-muted">
            {t("reels.missingFlagged", { count: missingIds.size, plural: missingIds.size === 1 ? "" : "s" })}
          </span>
        )}
      </div>

      {selectedIds.size > 0 && (
        <div className="reels-bulkbar">
          <span>{t("reels.selectedCount", { count: selectedIds.size })}</span>
          <Button variant="secondary" size="sm" onClick={() => void bulkSetFavorite(true)}>
            {t("reels.bulkFavourite")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void bulkSetFavorite(false)}>
            {t("reels.bulkUnfavourite")}
          </Button>
          {selectedReel && (
            <Button variant="ghost" size="sm" onClick={() => void bulkRemoveFromReel()}>
              {t("reels.removeFromReel")}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => void bulkDeleteClips()}>
            {t("reels.deleteFromRegistry")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
            {t("common.clear")}
          </Button>
        </div>
      )}

      <div className="reels-split">
        <Panel as="aside" className="reels-list" aria-label={t("reels.listTitle")}>
          <h2 className="reels-list__title">{t("reels.listTitle")}</h2>
          {reels.length === 0 ? (
            <p className="reels-empty">{t("reels.noReels")}</p>
          ) : (
            <ul className="reels-list__items">
              {reels.map((reel) => (
                <li key={reel.id}>
                  <button
                    type="button"
                    className={`reels-list__item${reel.id === selectedReelId ? " reels-list__item--active" : ""}`}
                    onClick={() => setSelectedReelId(reel.id)}
                    aria-current={reel.id === selectedReelId ? "true" : undefined}
                  >
                    <Clapperboard size={14} aria-hidden="true" />
                    <span className="reels-list__name">{reel.name}</span>
                    <span className="reels-list__count">{formatNumber(reel.clipIds.length, language)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel className="reels-detail">
          {creating && (
            <div className="reels-inline-form">
              <input
                className="reels-input"
                autoFocus
                value={newReelName}
                placeholder={t("reels.namePlaceholder")}
                aria-label={t("reels.namePlaceholder")}
                onChange={(e) => setNewReelName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void createReel();
                  if (e.key === "Escape") setCreating(false);
                }}
              />
              <Button variant="primary" size="sm" onClick={() => void createReel()} disabled={busy}>
                {t("reels.create")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>
                {t("common.cancel")}
              </Button>
            </div>
          )}

          {renaming && (
            <div className="reels-inline-form">
              <input
                className="reels-input"
                autoFocus
                value={renameValue}
                placeholder={t("reels.namePlaceholder")}
                aria-label={t("reels.namePlaceholder")}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void renameReel();
                  if (e.key === "Escape") setRenaming(null);
                }}
              />
              <Button variant="primary" size="sm" onClick={() => void renameReel()} disabled={busy}>
                {t("reels.rename")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setRenaming(null)}>
                {t("common.cancel")}
              </Button>
            </div>
          )}

          {!selectedReel ? (
            <p className="reels-empty">{t("reels.noSelection")}</p>
          ) : (
            <>
              <div className="reels-detail__head">
                <div>
                  <h2 className="reels-detail__title">{selectedReel.name}</h2>
                  <p className="reels-detail__meta">
                    {t("reels.clipCount", { count: formatNumber(selectedReel.clipIds.length, language) })}
                  </p>
                </div>
                <div className="reels-detail__actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<Play size={13} />}
                    disabled={selectedClips.length === 0}
                    onClick={() => setPlayer({ clips: selectedClips, index: 0 })}
                  >
                    {t("reels.playReel")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={<Pencil size={13} />}
                    onClick={() => {
                      setRenaming(selectedReel);
                      setRenameValue(selectedReel.name);
                    }}
                  >
                    {t("reels.rename")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={<Trash2 size={13} />}
                    onClick={() => setConfirmDeleteReel(selectedReel)}
                  >
                    {t("common.delete")}
                  </Button>
                </div>
              </div>

              {selectedClips.length === 0 ? (
                <p className="reels-empty">{t("reels.reelEmpty")}</p>
              ) : (
                <>
                <ol className="reels-clips">
                  {reelList.visible.map((clip) => {
                    const idx = selectedClips.indexOf(clip);
                    return (
                    <li key={clip.id} className="reels-clips__row">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(clip.id)}
                        onChange={() => toggleSelected(clip.id)}
                        aria-label={t("reels.selectClip", { title: clip.title })}
                      />
                      <ClipThumb clip={clip} onOpen={() => playClip(clip)} onMissing={markMissing} />
                      <span className="reels-clips__rank">{formatNumber(idx + 1, language)}</span>
                      <div className="reels-clips__info">
                        <span className="reels-clips__title">{clip.title}</span>
                        <span className="reels-clips__meta">
                          {formatDuration(clip.durationMs)} · {formatSize(clip.sizeBytes)}
                          {missingIds.has(clip.id) ? ` · ${t("reels.missingFile")}` : ""}
                        </span>
                      </div>
                      <div className="reels-clips__actions">
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title={t("reels.moveUp")}
                          aria-label={t("reels.moveUp")}
                          leftIcon={<ArrowUp size={13} />}
                          disabled={idx === 0}
                          onClick={() => void moveClip(idx, -1)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title={t("reels.moveDown")}
                          aria-label={t("reels.moveDown")}
                          leftIcon={<ArrowDown size={13} />}
                          disabled={idx === selectedClips.length - 1}
                          onClick={() => void moveClip(idx, 1)}
                        />
                        <Button variant="secondary" size="sm" onClick={() => void playClip(clip)}>
                          {t("reels.play")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title={t("reels.removeFromReel")}
                          aria-label={t("reels.removeFromReel")}
                          leftIcon={<X size={13} />}
                          onClick={() => setConfirmRemoveClip(clip)}
                        />
                      </div>
                    </li>
                    );
                  })}
                </ol>
                {reelList.hasMore && (
                  <Button variant="ghost" size="sm" onClick={reelList.showMore}>
                    {t("mods.discover.loadMore")}
                  </Button>
                )}
                </>
              )}
            </>
          )}

          <section className="reels-registry" aria-label={t("reels.registryTitle")}>
            <h3 className="reels-registry__title">{t("reels.registryTitle")}</h3>
            {clips.length === 0 ? (
              <p className="reels-empty">{t("reels.registryEmpty")}</p>
            ) : filteredClips.length === 0 ? (
              <p className="reels-empty">{t("reels.noClipsMatch")}</p>
            ) : (
              <>
              <ul className="reels-registry__items">
                {registryList.visible.map((clip) => {
                  const inReel = selectedReel?.clipIds.includes(clip.id) ?? false;
                  return (
                    <li key={clip.id} className="reels-registry__row">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(clip.id)}
                        onChange={() => toggleSelected(clip.id)}
                        aria-label={t("reels.selectClip", { title: clip.title })}
                      />
                      <ClipThumb clip={clip} onOpen={() => playClip(clip)} onMissing={markMissing} />
                      <div className="reels-registry__info">
                        <span className="reels-registry__name">{clip.title}</span>
                        <span className="reels-registry__meta">
                          {clip.gameName ? `${clip.gameName} · ` : ""}
                          {formatDuration(clip.durationMs)} · {formatSize(clip.sizeBytes)}
                          {missingIds.has(clip.id) ? ` · ${t("reels.missingFile")}` : ""}
                        </span>
                      </div>
                      <div className="reels-registry__actions">
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title={clip.favorite ? t("reels.unfavorite") : t("reels.favorite")}
                          aria-label={clip.favorite ? t("reels.unfavorite") : t("reels.favorite")}
                          leftIcon={<Heart size={13} fill={clip.favorite ? "currentColor" : "none"} />}
                          onClick={() => void toggleFavorite(clip)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title={t("reels.reveal")}
                          aria-label={t("reels.reveal")}
                          leftIcon={<FolderOpen size={13} />}
                          onClick={() => void revealFile(clip)}
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!selectedReel || inReel}
                          onClick={() => void addToReel(clip)}
                        >
                          {inReel ? t("reels.inReel") : t("reels.addToReel")}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {registryList.hasMore && (
                <Button variant="ghost" size="sm" onClick={registryList.showMore}>
                  {t("mods.discover.loadMore")}
                </Button>
              )}
              </>
            )}
          </section>
        </Panel>
      </div>

      {player && playerClip && (
        <div className="reels-player-backdrop" onClick={() => setPlayer(null)}>
          <div
            ref={playerRef}
            className="reels-player"
            role="dialog"
            aria-modal="true"
            aria-label={playerClip.title}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setPlayer(null);
            }}
          >
            <div className="reels-player__head">
              <span>
                {playerClip.title} · {player.index + 1} / {player.clips.length}
              </span>
              <Button variant="ghost" size="sm" iconOnly title={t("common.close")} aria-label={t("common.close")} leftIcon={<X size={15} />} onClick={() => setPlayer(null)} />
            </div>
            <PlayerVideo
              key={playerClip.id}
              clip={playerClip}
              onEnded={() => {
                if (player.index + 1 < player.clips.length) {
                  setPlayer({ ...player, index: player.index + 1 });
                } else {
                  setPlayer(null);
                }
              }}
            />
            {player.clips.length > 1 && (
              <div className="reels-player__nav">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={player.index === 0}
                  onClick={() => setPlayer({ ...player, index: player.index - 1 })}
                >
                  {t("mods.discover.previous")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={player.index >= player.clips.length - 1}
                  onClick={() => setPlayer({ ...player, index: player.index + 1 })}
                >
                  {t("common.next")}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmDeleteReel !== null}
        title={t("reels.deleteTitle", { name: confirmDeleteReel?.name ?? "" })}
        message={t("reels.deleteBody")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void deleteReel()}
        onCancel={() => setConfirmDeleteReel(null)}
      />
      <ConfirmModal
        open={confirmRemoveClip !== null}
        title={t("reels.removeTitle", { name: confirmRemoveClip?.title ?? "" })}
        message={t("reels.removeBody")}
        confirmLabel={t("reels.removeFromReel")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void removeFromReel()}
        onCancel={() => setConfirmRemoveClip(null)}
      />
    </div>
  );
}
