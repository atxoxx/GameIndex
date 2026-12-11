import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  FileText,
  GitFork,
  Globe,
  Languages,
  Layers,
  RefreshCw,
  Star,
  X,
} from "lucide-react";

import Markdown from "../../components/game/notes/markdown";
import { ArtworkImage } from "../../components/ui/ArtworkImage";
import { Button } from "../../components/ui/Button";
import { SubTabs } from "../../components/ui/SubTabs";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useSettings, type HostPlatform } from "../../context/SettingsContext";
import { useGameActions, useLibraryTitleIndex } from "../../context/GameContext";
import {
  useDownloadActions,
  useDownloadSettings,
} from "../../context/DownloadContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { downloadFolderFor, joinPath, sanitizeFileName } from "../../components/download-modal/pathUtils";
import { normalizeTitle, titleToSlug } from "../../utils/gameTitle";
import type { Game } from "../../types/game";
import type {
  PortLink,
  PortProject,
  PortReadme,
  PortRelease,
  PortReleaseAsset,
  PortRepoMeta,
} from "../../types/port";
import { PORT_SOURCES } from "../../types/port";
import "../../styles/game-notes.css";
import "./PortDetailModal.css";
import {
  extendedProject,
  formatBytes,
  formatCount,
  formatDate,
  originTone,
  platformAccent,
  projectRepoKey,
  relativeUpdatedLabel,
  repoCoordinates,
  statusRank,
  statusTone,
} from "./portFormat";
import { RepoMark } from "./portIcons";
import PortLinkPreview from "./PortLinkPreview";
import type { PortGameGroup } from "./portGroups";
import { usePortCover } from "./usePortCover";
import {
  hidePort,
  unhidePort,
  useHiddenPorts,
  usePortProjectFavourite,
} from "./portPrefs";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function hostTargetName(platform: HostPlatform): string | null {
  if (platform === "windows") return "Windows";
  if (platform === "linux") return "Linux";
  if (platform === "macos") return "macOS";
  return null;
}

function useSafeHostTarget(): string | null {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return hostTargetName(useSettings().hostPlatform);
  } catch {
    return null;
  }
}

function useSafeToast(): ((message: string, tone?: "success" | "error" | "warning") => void) | null {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const toast = useToast();
    return (message, tone) => toast.showToast(message, tone ?? "info");
  } catch {
    return null;
  }
}

function useSafeGameActions() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useGameActions();
  } catch {
    return null;
  }
}

function useSafeLibraryTitleIndex() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useLibraryTitleIndex();
  } catch {
    return null;
  }
}

function useSafeDownloadActions() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useDownloadActions();
  } catch {
    return null;
  }
}

function useSafeDownloadSettings() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useDownloadSettings();
  } catch {
    return null;
  }
}

type PortTab = "overview" | "readme";

interface PortDetailModalProps {
  group: PortGameGroup;
  onClose: () => void;
  /**
   * Step to the previous/next game in the page's current order. Optional so
   * older call sites (and tests) keep compiling; the chevrons only render when
   * the page can actually navigate.
   */
  onNavigate?: (direction: -1 | 1) => void;
  canNavigate?: { prev: boolean; next: boolean };
  /** A library game with the same normalized title exists (page-computed). */
  inLibrary?: boolean;
}

/**
 * Session caches for the two optional network responses, keyed by merged
 * project id. Reopening the modal (or flipping back to a project) then paints
 * instantly instead of showing the README skeleton again.
 *
 * Both are bounded LRU maps: repository facts are cheap, but README markdown is
 * large, so it keeps far fewer entries. Reading an entry touches it (moves it
 * to the newest slot), writing evicts the oldest entry past the cap.
 */
const repoMetaCache = new Map<string, PortRepoMeta | null>();
const readmeCache = new Map<string, PortReadme>();
const releasesCache = new Map<string, PortRelease[]>();
const RELEASES_CACHE_LIMIT = 32;
const REPO_META_CACHE_LIMIT = 64;
const README_CACHE_LIMIT = 24;

/**
 * Last project picked per game group, so reopening a game lands on the port
 * the user was reading. Bounded like the response caches; a game dropped from
 * the catalog simply falls out of the oldest slot eventually.
 */
const lastProjectByGroup = new Map<string, string>();
const LAST_PROJECT_LIMIT = 100;

function cacheRead<K, V>(map: Map<K, V>, key: K): V | undefined {
  if (!map.has(key)) return undefined;
  const value = map.get(key) as V;
  map.delete(key);
  map.set(key, value);
  return value;
}

function cacheWrite<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

function rememberProject(groupKey: string, projectId: string): void {
  lastProjectByGroup.delete(groupKey);
  lastProjectByGroup.set(groupKey, projectId);
  while (lastProjectByGroup.size > LAST_PROJECT_LIMIT) {
    const oldest = lastProjectByGroup.keys().next();
    if (oldest.done) break;
    lastProjectByGroup.delete(oldest.value);
  }
}

/** Remembered index for this group, or -1 when absent/stale. */
function rememberedProjectIndex(
  groupKey: string,
  projects: PortProject[],
): number {
  const rememberedId = lastProjectByGroup.get(groupKey);
  if (!rememberedId) return -1;
  const index = projects.findIndex((item) => item.id === rememberedId);
  if (index === -1) return -1;
  // Touch so a frequently reopened game is not evicted by other games.
  rememberProject(groupKey, rememberedId);
  return index;
}

function slugifyFallback(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "game"
  );
}

function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function primaryRepo(project: PortProject): PortLink | null {
  return project.links.find((link) => link.kind !== "website") ?? null;
}

/** Stable text for the diagnostics clipboard, whatever the rejection carries. */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * Detail view for one catalog row.
 *
 * Everything on the overview - about text, rating, platforms, origin, status,
 * links and sources - comes from the merged catalog row, so the modal paints
 * with no network round trip. On open it only asks the main process for the
 * repository facts card (`get_port_repo`, disk-cached for hours); the README
 * itself is fetched lazily when its tab is selected and then cached per
 * project. The README is rendered with the app's dependency-free Markdown
 * renderer, so no remote HTML is ever injected.
 *
 * Repository/website/catalog links open in an in-app native preview by default
 * (`PortLinkPreview`); the small external icon next to each row keeps the old
 * "hand it to the OS browser" action one click away.
 */
function PortDetailModal({
  group,
  onClose,
  onNavigate,
  canNavigate,
  inLibrary: inLibraryProp,
}: PortDetailModalProps) {
  const { t, language } = useLanguage();
  const copyText = useCopyToClipboard();
  const showToast = useSafeToast();
  const gameActions = useSafeGameActions();
  const libraryIndex = useSafeLibraryTitleIndex();
  const downloadActions = useSafeDownloadActions();
  const downloadSettings = useSafeDownloadSettings();
  const hostTarget = useSafeHostTarget();
  const hiddenPorts = useHiddenPorts();
  const isHidden = hiddenPorts.has(group.key);
  const [tab, setTab] = useState<PortTab>("overview");
  const [activeIndex, setActiveIndex] = useState(0);
  const [readmeState, setReadmeState] = useState<{
    id: string;
    data: PortReadme;
  } | null>(null);
  const [readmeLoadingId, setReadmeLoadingId] = useState<string | null>(null);
  const [readmeErrorRaw, setReadmeErrorRaw] = useState<{
    id: string;
    raw: string;
  } | null>(null);
  const [readmeNonce, setReadmeNonce] = useState(0);
  const [repoMetaState, setRepoMetaState] = useState<{
    id: string;
    meta: PortRepoMeta | null;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<{ label: string; url: string } | null>(
    null,
  );
  const [screenshotIndex, setScreenshotIndex] = useState(0);
  const [releasesState, setReleasesState] = useState<{
    id: string;
    releases: PortRelease[];
  } | null>(null);
  const [releasesLoading, setReleasesLoading] = useState(false);
  const [releasesRequestedId, setReleasesRequestedId] = useState<string | null>(null);
  const [downloadedProjectIds, setDownloadedProjectIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [addedToLibrary, setAddedToLibrary] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const activeProjectIndex = Math.min(activeIndex, group.projects.length - 1);
  const project: PortProject =
    group.projects[activeProjectIndex] ?? group.primary;
  const projectOptions = useMemo(() => {
    const buckets = new Map<string, { project: PortProject; index: number }[]>();
    group.projects.forEach((item, index) => {
      const platform = item.platform || t("ports.unknownPlatform");
      const bucket = buckets.get(platform) ?? [];
      bucket.push({ project: item, index });
      buckets.set(platform, bucket);
    });
    return [...buckets.entries()];
  }, [group.projects, t]);
  // A handful of projects fit as compact tabs; more than that (or more than
  // three original platforms) would overflow the header, so the grouped select
  // takes over.
  const useProjectTabs =
    group.projects.length <= 6 && projectOptions.length <= 3;
  const renderProjectOption = (item: PortProject, index: number) => (
    <option key={item.id} value={index}>
      {item.portName}
      {item.status ? ` · ${item.status}` : ""}
    </option>
  );
  const rememberIndex = (index: number) => {
    const picked = group.projects[index];
    if (picked) rememberProject(group.key, picked.id);
  };
  const selectProject = (index: number) => {
    const next = Math.max(0, Math.min(index, group.projects.length - 1));
    setActiveIndex(next);
    rememberIndex(next);
  };
  const cover = usePortCover(group.game, {
    initialUrl: project.imageUrl ?? group.primary.imageUrl ?? null,
  });
  const repoLink = primaryRepo(project);
  const repoUrl = repoLink?.url ?? null;
  const readme = readmeState?.id === project.id ? readmeState.data : null;
  const repo =
    (repoMetaState?.id === project.id ? repoMetaState.meta : null) ??
    readme?.repo ??
    null;
  const repoStars = repo?.stars ?? project.stars;
  const aboutText = project.notes || repo?.description || "";
  const readmeDiagnostics =
    readmeErrorRaw?.id === project.id ? readmeErrorRaw.raw : null;
  const readmeFailed = readmeDiagnostics !== null;
  // The README tab owns its own skeleton/error state; nothing README-shaped is
  // requested until the tab is opened.
  const readmeLoading =
    tab === "readme" &&
    !!repoUrl &&
    (readmeLoadingId === project.id || readme === null);
  // Reuse the rendered Markdown element across unrelated modal state changes
  // (preview open, copied tick, repo facts arriving) instead of re-rendering
  // every block. `Markdown` itself only depends on its text.
  const aboutMarkdown = useMemo(
    () => (aboutText ? <Markdown text={aboutText} /> : null),
    [aboutText],
  );
  const readmeMarkdown = useMemo(
    () => (readme?.markdown ? <Markdown text={readme.markdown} /> : null),
    [readme?.markdown],
  );

  const projectFavKey = projectRepoKey(project);
  const { isFavourite: isProjectFavourite, toggle: toggleProjectFavourite } =
    usePortProjectFavourite(projectFavKey);
  const extended = extendedProject(project);
  const screenshots = useMemo(() => extended.screenshots ?? [], [extended]);
  const activityRelative = relativeUpdatedLabel(extended.updatedAt ?? null);
  const activeScreenshot = screenshots[Math.min(screenshotIndex, Math.max(0, screenshots.length - 1))] ?? null;
  const releases =
    releasesState?.id === project.id ? releasesState.releases : null;
  const runsOnThisPc =
    hostTarget !== null && (project.platforms ?? []).includes(hostTarget);
  const playable = statusRank(project.status) === 0;
  const inLibrary =
    !!inLibraryProp ||
    addedToLibrary ||
    (libraryIndex
      ? libraryIndex.byTitle.has(normalizeTitle(group.game)) ||
        libraryIndex.byTitle.has(normalizeTitle(project.game))
      : false);
  const extendedRepo = repo as
    | (PortRepoMeta & {
        forks?: number | null;
        sizeBytes?: number | null;
        createdAt?: string | null;
        archived?: boolean | null;
      })
    | null;
  const cloneUrl = useMemo(() => {
    const coords = repoCoordinates(project);
    if (!coords) return null;
    const base = repo?.url ?? repoLink?.url ?? null;
    if (base) {
      try {
        const origin = new URL(base).origin;
        return `${origin}/${coords.owner}/${coords.repo}.git`;
      } catch {
        /* fall through */
      }
    }
    return coords.host === "gitlab"
      ? `https://gitlab.com/${coords.owner}/${coords.repo}.git`
      : `https://github.com/${coords.owner}/${coords.repo}.git`;
  }, [project, repo?.url, repoLink?.url]);

  // Opening another group (same mounted modal) starts on the project the user
  // read last for that game, when it is still part of the catalog.
  //
  // Keyed on the group only: a background sync rebuilds `group.projects` on
  // every catalog event, and depending on that identity would reset the tab,
  // preview and selection while the user is reading. `activeProjectIndex` is
  // clamped against the current list, so a project disappearing is safe.
  useEffect(() => {
    const remembered = rememberedProjectIndex(group.key, group.projects);
    setActiveIndex(remembered >= 0 ? remembered : 0);
    setTab("overview");
    setPreview(null);
    // "Added to library" is per game: without this it would stick to the next
    // game when navigating with the chevrons/arrow keys in the same modal.
    setAddedToLibrary(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.key]);

  // Scroll lock + focus restore. The modal is portaled and only locks body
  // overflow; closing restores focus without scrolling the page underneath.
  useEffect(() => {
    const restoreFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => dialogRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      restoreFocus?.focus?.({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        // The preview is a layer inside the modal: Escape closes that layer
        // first, then a second Escape closes the modal.
        if (preview) setPreview(null);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, preview]);

  // A preview belongs to the project whose link opened it; switching ports must
  // not leave the previous repository framed over the new one.
  useEffect(() => {
    setPreview(null);
    setScreenshotIndex(0);
    setReleasesRequestedId(null);
  }, [project.id]);

  // Focus trap (mirrors DetailDrawer): keep Tab inside the dialog, restore
  // focus to the opener on close.
  useEffect(() => {
    const restoreFocus = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const panel = dialogRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (node) => node.offsetParent !== null || node === document.activeElement,
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      restoreFocus?.focus?.({ preventScroll: true });
    };
  }, []);

  // Arrow keys: Left/Right step between games, Up/Down between projects.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      if (event.key === "ArrowLeft" && onNavigate) {
        event.preventDefault();
        onNavigate(-1);
      } else if (event.key === "ArrowRight" && onNavigate) {
        event.preventDefault();
        onNavigate(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        selectProject(activeProjectIndex - 1);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        selectProject(activeProjectIndex + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // selectProject/activeProjectIndex are derived from current render state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onNavigate, activeProjectIndex, group.projects.length]);

  // Repository facts for the overview card. Cheap (the main process caches it
  // on disk for hours) and never required for the first paint.
  useEffect(() => {
    if (!repoUrl) return;
    const cached = cacheRead(repoMetaCache, project.id);
    if (cached !== undefined) {
      setRepoMetaState({ id: project.id, meta: cached });
      return;
    }
    let mounted = true;
    invoke<PortRepoMeta | null>("get_port_repo", { url: repoUrl })
      .then((result) => {
        const meta = result ?? null;
        cacheWrite(repoMetaCache, project.id, meta, REPO_META_CACHE_LIMIT);
        if (mounted) setRepoMetaState({ id: project.id, meta });
      })
      .catch(() => {
        cacheWrite(repoMetaCache, project.id, null, REPO_META_CACHE_LIMIT);
        if (mounted) setRepoMetaState({ id: project.id, meta: null });
      });
    return () => {
      mounted = false;
    };
  }, [project.id, repoUrl]);

  // The README is fetched only once its tab is opened, then cached per project.
  // `readmeNonce` is the explicit retry switch.
  useEffect(() => {
    if (tab !== "readme") return;
    if (!repoUrl) {
      setReadmeState({
        id: project.id,
        data: {
          markdown: "",
          sourceUrl: "",
          repo: null,
          error: t("ports.readme.noRepo"),
        },
      });
      setReadmeErrorRaw(null);
      setReadmeLoadingId(null);
      return;
    }
    const cached = cacheRead(readmeCache, project.id);
    if (cached) {
      setReadmeState({ id: project.id, data: cached });
      setReadmeErrorRaw(null);
      setReadmeLoadingId(null);
      return;
    }
    let mounted = true;
    setReadmeLoadingId(project.id);
    invoke<PortReadme>("get_port_readme", { url: repoUrl })
      .then((result) => {
        cacheWrite(readmeCache, project.id, result, README_CACHE_LIMIT);
        if (mounted) {
          setReadmeState({ id: project.id, data: result });
          setReadmeErrorRaw(null);
        }
      })
      .catch((error) => {
        if (mounted) {
          // The raw rejection is only kept for the "Copy diagnostics" button;
          // the panel itself never shows engine strings to the user.
          setReadmeState({
            id: project.id,
            data: {
              markdown: "",
              sourceUrl: repoUrl,
              repo: null,
              error: t("ports.readme.errorHint"),
            },
          });
          setReadmeErrorRaw({ id: project.id, raw: describeError(error) });
        }
      })
      .finally(() => {
        if (mounted) setReadmeLoadingId(null);
      });
    return () => {
      mounted = false;
    };
  }, [tab, project.id, repoUrl, t, readmeNonce]);

  const open = (url: string) => {
    void openUrl(url);
  };

  const openPreview = (label: string, url: string) => {
    setPreview({ label, url });
  };

  const retryReadme = () => {
    readmeCache.delete(project.id);
    setReadmeState(null);
    setReadmeErrorRaw(null);
    setReadmeNonce((value) => value + 1);
  };

  const copyDiagnostics = () => {
    if (readmeDiagnostics) void copyText(readmeDiagnostics);
  };

  const copy = async () => {
    const url = repoLink?.url ?? project.links[0]?.url;
    if (!url) return;
    const copied = await copyText(url);
    if (copied) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  const fetchReleases = async () => {
    if (!repoUrl || releasesLoading) return;
    setReleasesRequestedId(project.id);
    const cached = cacheRead(releasesCache, project.id);
    if (cached) {
      setReleasesState({ id: project.id, releases: cached });
      return;
    }
    setReleasesLoading(true);
    try {
      const result = await invoke<PortRelease[]>("get_port_releases", { url: repoUrl });
      const list = Array.isArray(result) ? result : [];
      cacheWrite(releasesCache, project.id, list, RELEASES_CACHE_LIMIT);
      setReleasesState({ id: project.id, releases: list });
    } catch {
      setReleasesState({ id: project.id, releases: [] });
    } finally {
      setReleasesLoading(false);
    }
  };

  const downloadAsset = async (asset: PortReleaseAsset) => {
    if (!downloadActions) {
      showToast?.(t("ports.modal.downloadsUnavailable"), "error");
      return;
    }
    let basePath = "";
    try {
      basePath = localStorage.getItem("gamelib-last-download-path") || "";
    } catch {
      basePath = "";
    }
    basePath = basePath || downloadSettings?.defaultDownloadPath || "";
    if (!basePath) {
      showToast?.(t("ports.modal.chooseDownloadFolder"), "error");
      return;
    }
    const folder = downloadFolderFor(basePath, group.game, true);
    const savePath = joinPath(folder, sanitizeFileName(asset.name));
    try {
      await downloadActions.addDirectDownload(
        asset.url,
        savePath,
        null,
        "GitHub",
        /\.(zip|rar|7z|tar|gz|bz2|xz)$/i.test(asset.name),
      );
      setDownloadedProjectIds((current) => new Set(current).add(project.id));
      showToast?.(t("ports.modal.downloadQueued", { name: asset.name }), "success");
    } catch (error) {
      showToast?.(error instanceof Error ? error.message : t("ports.modal.downloadFailed"), "error");
    }
  };

  const addToLibrary = () => {
    if (!gameActions || inLibrary) return;
    const downloaded = downloadedProjectIds.has(project.id);
    const slug = titleToSlug(group.game) || slugifyFallback(project.id);
    const coverUrl = project.imageUrl ?? cover?.url ?? undefined;
    const websites = [repoUrl, project.sourceUrl, project.wikiUrl].filter(Boolean) as string[];
    const game: Game = {
      id: `port-${slug}`,
      name: group.game,
      path: "",
      platform: "PC",
      installed: downloaded,
      playTime: "0h",
      addedAt: Date.now(),
      ...(coverUrl ? { coverArtUrl: coverUrl, coverSourceUrl: coverUrl } : {}),
      ...(websites.length > 0 ? { websites } : {}),
      ...(downloaded && downloadSettings?.defaultDownloadPath
        ? { path: downloadFolderFor(downloadSettings.defaultDownloadPath, group.game, true) }
        : {}),
    } as Game;
    gameActions.addGames([game]);
    setAddedToLibrary(true);
    showToast?.(t("ports.modal.addedToLibrary", { game: group.game }), "success");
  };

  const copyCloneUrl = async () => {
    if (cloneUrl) await copyText(cloneUrl);
  };

  const facts: { label: string; value: string }[] = useMemo(
    () => [
      { label: t("ports.facts.platform"), value: project.platform },
      ...(project.group && project.group !== project.platform
        ? [{ label: t("ports.facts.family"), value: project.group }]
        : []),
      ...(project.origin ? [{ label: t("ports.facts.origin"), value: project.origin }] : []),
      { label: t("ports.facts.status"), value: project.status || t("ports.status.unknown") },
      ...(project.languages
        ? [{ label: t("ports.facts.language"), value: project.languages }]
        : []),
      ...(project.platforms.length
        ? [{ label: t("ports.facts.platforms"), value: project.platforms.join(", ") }]
        : []),
    ],
    [project, t],
  );

  return createPortal(
    <div
      className="modal-backdrop ports-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal ports-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ports-modal-title"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="ports-modal__head">
          <span
            className="ports-modal__art"
            style={{ "--port-accent": platformAccent(project.platform) } as CSSProperties}
          >
            {cover?.url ? (
              <ArtworkImage
                className="ports-modal__art-img"
                src={cover.url}
                alt=""
                keepLoaded
                onError={(event) => {
                  if (cover.fallbackUrl) event.currentTarget.src = cover.fallbackUrl;
                }}
              />
            ) : (
              <span className="ports-modal__art-empty" aria-hidden>
                <RepoMark kind={repoLink?.kind ?? "website"} width={26} height={26} />
              </span>
            )}
          </span>

          <div className="ports-modal__headings">
            <span className="ports-modal__eyebrow">{group.platform}</span>
            <h2 className="ports-modal__title" id="ports-modal-title">
              {group.game}
            </h2>
            <p className="ports-modal__subtitle">{project.portName}</p>
            <div className="ports-modal__badges">
              <span className={`ports-chip is-${originTone(project.origin)}`}>
                {project.origin || t("ports.origin.unknown")}
              </span>
              <span className={`ports-chip is-${statusTone(project.status)}`}>
                {project.status || t("ports.status.unknown")}
              </span>
              {project.languages ? (
                <span className="ports-chip is-default">
                  <Languages size={12} aria-hidden /> {project.languages}
                </span>
              ) : null}
              {project.stars != null ? (
                <span className="ports-chip is-default" title={t("ports.stars")}>
                  <Star size={12} aria-hidden /> GitHub stars {formatCount(project.stars)}
                </span>
              ) : null}
              {project.communityRating != null ? (
                <span className="ports-chip is-accent" title={t("ports.rating")}>
                  Community {project.communityRating.toFixed(1)}/5
                </span>
              ) : null}
              {project.realRating != null ? (
                <span
                  className="ports-chip is-default"
                  title={`PCGamingWiki REAL — ${t("ports.facts.realRatingHint")}`}
                >
                  <Star size={12} aria-hidden /> PCGamingWiki REAL {project.realRating}/5
                </span>
              ) : null}
              {group.projects.length > 1 ? (
                <span className="ports-chip is-accent">
                  <Layers size={12} aria-hidden />{" "}
                  {t("ports.projectCount", { count: group.projects.length })}
                </span>
              ) : null}
            </div>

            {hostTarget ? (
              <p
                className={`ports-modal__verdict${runsOnThisPc ? " is-yes" : " is-no"}`}
                title={project.platforms.join(", ")}
              >
                {runsOnThisPc
                  ? playable
                    ? t("ports.modal.runsOnThisPc", { platform: hostTarget })
                    : t("ports.modal.runsOnNotPlayable", { platform: hostTarget })
                  : project.platforms.length > 0
                    ? t("ports.modal.doesNotRunOnThisPc", { platform: hostTarget })
                    : t("ports.modal.runsOnUnknown")}
              </p>
            ) : null}
            {extended.activityLabel ? (
              <p className="ports-modal__verdict is-muted">
                {extended.activityLabel}
                {activityRelative ? ` · ${activityRelative}` : ""}
              </p>
            ) : null}

            {group.projects.length > 1 ? (
              <div className="ports-modal__switcher">
                <div className="ports-modal__switcher-head">
                  <span className="ports-modal__switcher-label">
                    {t("ports.projectTabs")}
                  </span>
                  <div className="ports-modal__project-nav">
                    <button
                      type="button"
                      className="ports-modal__nav-btn"
                      onClick={() => selectProject(activeProjectIndex - 1)}
                      disabled={activeProjectIndex <= 0}
                      aria-label={t("ports.prevProject")}
                      title={t("ports.prevProject")}
                    >
                      <ChevronLeft size={14} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="ports-modal__nav-btn"
                      onClick={() => selectProject(activeProjectIndex + 1)}
                      disabled={activeProjectIndex >= group.projects.length - 1}
                      aria-label={t("ports.nextProject")}
                      title={t("ports.nextProject")}
                    >
                      <ChevronRight size={14} aria-hidden />
                    </button>
                  </div>
                </div>

                {useProjectTabs ? (
                  <div
                    className="ports-modal__project-tabs"
                    role="group"
                    aria-label={t("ports.projectTabs")}
                  >
                    {projectOptions.map(([platform, items]) => (
                      <div key={platform} className="ports-modal__project-cluster">
                        {projectOptions.length > 1 ? (
                          <span className="ports-modal__project-platform">
                            {platform}
                            <span className="ports-modal__project-platform-count">
                              {items.length}
                            </span>
                          </span>
                        ) : null}
                        <div className="ports-modal__project-tablist">
                          {items.map(({ project: item, index }) => {
                            const isActive = index === activeProjectIndex;
                            const status =
                              item.status || t("ports.status.unknown");
                            return (
                              <button
                                key={item.id}
                                type="button"
                                className="ports-modal__project-tab"
                                aria-pressed={isActive}
                                title={`${item.portName} · ${status}`}
                                onClick={() => selectProject(index)}
                              >
                                <span className="ports-modal__project-tab-name">
                                  {item.portName}
                                </span>
                                <span
                                  className={`ports-modal__project-tab-status is-${statusTone(
                                    item.status,
                                  )}`}
                                >
                                  {status}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {/*
                  The select stays in the tree as the compact fallback: it is
                  the primary control for large groups, and CSS swaps the tabs
                  for it on narrow screens where the strip would overflow.
                */}
                <label
                  className={`ports-modal__project-select${
                    useProjectTabs ? " is-compact-fallback" : ""
                  }`}
                >
                  <span>{t("ports.projectTabs")}</span>
                  <select
                    value={String(activeProjectIndex)}
                    onChange={(event) => selectProject(Number(event.target.value))}
                  >
                    {group.originalPlatforms.length > 1
                      ? projectOptions.map(([platform, items]) => (
                          <optgroup key={platform} label={platform}>
                            {items.map(({ project: item, index }) =>
                              renderProjectOption(item, index),
                            )}
                          </optgroup>
                        ))
                      : group.projects.map((item, index) =>
                          renderProjectOption(item, index),
                        )}
                  </select>
                </label>
              </div>
            ) : null}
          </div>

          <div className="ports-modal__head-actions">
            {onNavigate ? (
              <div className="ports-modal__game-nav">
                <button
                  type="button"
                  className="ports-modal__icon-btn"
                  onClick={() => onNavigate(-1)}
                  disabled={canNavigate ? !canNavigate.prev : false}
                  aria-label={t("ports.prevGame")}
                  title={t("ports.prevGame")}
                >
                  <ChevronLeft size={18} aria-hidden />
                </button>
                <button
                  type="button"
                  className="ports-modal__icon-btn"
                  onClick={() => onNavigate(1)}
                  disabled={canNavigate ? !canNavigate.next : false}
                  aria-label={t("ports.nextGame")}
                  title={t("ports.nextGame")}
                >
                  <ChevronRight size={18} aria-hidden />
                </button>
              </div>
            ) : null}
            <button
              type="button"
              className={`ports-modal__icon-btn${isProjectFavourite ? " is-favourite" : ""}`}
              onClick={toggleProjectFavourite}
              aria-pressed={isProjectFavourite}
              aria-label={t(
                isProjectFavourite
                  ? "ports.modal.removeProjectFavourite"
                  : "ports.modal.favouriteProject",
              )}
              title={t(
                isProjectFavourite
                  ? "ports.modal.removeProjectFavourite"
                  : "ports.modal.favouriteProject",
              )}
            >
              <Star size={16} aria-hidden fill={isProjectFavourite ? "currentColor" : "none"} />
            </button>
            {repoLink ? (
              <Button
                variant="primary"
                size="sm"
                leftIcon={<RepoMark kind={repoLink.kind} width={14} height={14} />}
                rightIcon={<ArrowUpRight size={14} />}
                onClick={() => open(repoLink.url)}
              >
                {t("ports.openProject")}
              </Button>
            ) : null}
            <button
              type="button"
              className="ports-modal__icon-btn"
              onClick={onClose}
              aria-label={t("ports.close")}
              title={t("ports.close")}
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <SubTabs
          className="ports-modal__subtabs"
          ariaLabel={t("ports.modalTabs")}
          value={tab}
          onChange={(next) => setTab(next as PortTab)}
          items={[
            { id: "overview", label: t("ports.tab.overview"), icon: BookOpen },
            { id: "readme", label: t("ports.tab.readme"), icon: FileText },
          ]}
        />

        <div className="ports-modal__body">
          <div className="ports-modal__main">
            {tab === "overview" ? (
              <>
                {screenshots.length > 0 ? (
                  <section className="ports-modal__section">
                    <h3>{t("ports.modal.screenshots")}</h3>
                    <div className="ports-modal__screenshots">
                      {activeScreenshot ? (
                        <ArtworkImage
                          className="ports-modal__screenshot-main"
                          src={activeScreenshot}
                          alt={t("ports.modal.screenshotAlt", { game: group.game })}
                          keepLoaded
                        />
                      ) : null}
                      {screenshots.length > 1 ? (
                        <div className="ports-modal__screenshot-thumbs">
                          {screenshots.map((shot, index) => (
                            <button
                              key={`${shot}-${index}`}
                              type="button"
                              className={`ports-modal__screenshot-thumb${
                                index === Math.min(screenshotIndex, screenshots.length - 1)
                                  ? " is-active"
                                  : ""
                              }`}
                              onClick={() => setScreenshotIndex(index)}
                              aria-pressed={
                                index === Math.min(screenshotIndex, screenshots.length - 1)
                              }
                              aria-label={t("ports.modal.screenshotN", { index: index + 1 })}
                            >
                              <img src={shot} alt="" loading="lazy" />
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </section>
                ) : null}

                {aboutText ? (
                  <section className="ports-modal__section">
                    <h3>{t("ports.about.title")}</h3>
                    <div className="ports-modal__description">
                      {aboutMarkdown}
                    </div>
                  </section>
                ) : null}

                {repo ? (
                  <section className="ports-modal__section">
                    <h3>{t("ports.repo.title")}</h3>
                    <div className="ports-modal__repo">
                      <span className="ports-modal__repo-name">
                        <RepoMark kind={repo.host === "gitlab" ? "gitlab" : "github"} width={15} height={15} />
                        {repo.owner}/{repo.repo}
                      </span>
                      {project.notes && repo.description ? (
                        <span className="ports-modal__repo-desc">
                          {repo.description}
                        </span>
                      ) : null}
                      <span className="ports-modal__repo-stats">
                        {repoStars != null ? (
                          <span>
                            <Star size={13} aria-hidden /> {formatCount(repoStars)}
                          </span>
                        ) : null}
                        {repo.updatedAt ? (
                          <span>
                            <Clock size={13} aria-hidden /> {formatDate(repo.updatedAt, language)}
                          </span>
                        ) : null}
                        {repo.language ? (
                          <span>
                            <Languages size={13} aria-hidden /> {repo.language}
                          </span>
                        ) : null}
                        {repo.license ? <span>{repo.license}</span> : null}
                        {extendedRepo?.forks != null ? (
                          <span title={t("ports.modal.forks")}>
                            <GitFork size={13} aria-hidden /> {formatCount(extendedRepo.forks)}
                          </span>
                        ) : null}
                        {extendedRepo?.sizeBytes != null ? (
                          <span title={t("ports.modal.repoSize")}>
                            {formatBytes(extendedRepo.sizeBytes)}
                          </span>
                        ) : null}
                        {repo.openIssues != null ? (
                          <span title={t("ports.modal.openIssuesTitle")}>{t("ports.modal.openIssuesCount", { count: repo.openIssues })}</span>
                        ) : null}
                      </span>
                      {repo.homepage ? (
                        <span className="ports-modal__repo-homepage">
                          <Globe size={12} aria-hidden />{" "}
                          <button
                            type="button"
                            className="ports-link-btn"
                            onClick={() => open(repo.homepage as string)}
                          >
                            {linkHost(repo.homepage)}
                          </button>
                        </span>
                      ) : null}
                      {cloneUrl ? (
                        <span>
                          <button
                            type="button"
                            className="ports-link-btn"
                            onClick={() => void copyCloneUrl()}
                            title={cloneUrl}
                          >
                            <Copy size={12} aria-hidden /> {t("ports.modal.copyCloneUrl")}
                          </button>
                        </span>
                      ) : null}
                      {repo.topics.length > 0 ? (
                        <span className="ports-modal__topics">
                          {repo.topics.map((topic) => (
                            <span key={topic} className="ports-chip is-default">
                              {topic}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </div>
                  </section>
                ) : null}

                {project.links.length === 0 && !aboutText ? (
                  <section className="ports-modal__section">
                    <p className="ports-modal__muted">{t("ports.noDetails")}</p>
                  </section>
                ) : null}
              </>
            ) : (
              <section className="ports-modal__readme">
                {readmeLoading ? (
                  <div className="ports-readme-skeleton" aria-hidden>
                    <span />
                    <span />
                    <span />
                    <span />
                  </div>
                ) : readme?.markdown ? (
                  <>
                    <div className="ports-modal__readme-bar">
                      <span>
                        <RepoMark kind={repoLink?.kind ?? "website"} width={14} height={14} />
                        {repoLink ? `${repoLink.label} · README` : "README"}
                      </span>
                      {readme.sourceUrl ? (
                        <button
                          type="button"
                          className="ports-link-btn"
                          onClick={() => open(readme.sourceUrl)}
                        >
                          <ArrowUpRight size={13} /> {t("ports.readme.openRaw")}
                        </button>
                      ) : null}
                    </div>
                    {readmeMarkdown}
                  </>
                ) : (
                  <div className="ports-modal__readme-empty">
                    <AlertTriangle size={18} aria-hidden />
                    <div>
                      <strong>{t("ports.readme.unavailable")}</strong>
                      <p>{readme?.error ?? t("ports.readme.noRepo")}</p>
                      <div className="ports-modal__readme-actions">
                        {repoLink ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            leftIcon={<RepoMark kind={repoLink.kind} width={13} height={13} />}
                            onClick={() => open(repoLink.url)}
                          >
                            {t("ports.readme.openOnRepo")}
                          </Button>
                        ) : null}
                        {readmeFailed ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            leftIcon={<RefreshCw size={13} />}
                            onClick={retryReadme}
                          >
                            {t("ports.retry")}
                          </Button>
                        ) : null}
                        {readmeFailed ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            leftIcon={<Copy size={13} />}
                            onClick={copyDiagnostics}
                          >
                            {t("ports.error.copyDetails")}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>

          <aside className="ports-modal__side">
            <section className="ports-modal__section">
              <h3>{t("ports.facts.title")}</h3>
              <dl className="ports-modal__facts">
                {facts.map((fact) => (
                  <div key={fact.label}>
                    <dt>{fact.label}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
                {repoStars != null ? (
                  <div>
                    <dt>{t("ports.stars")}</dt>
                    <dd>{formatCount(repoStars)}</dd>
                  </div>
                ) : null}
                {project.communityRating != null ? (
                  <div>
                    <dt>{t("ports.modal.communityRating")}</dt>
                    <dd>{project.communityRating.toFixed(1)}/5</dd>
                  </div>
                ) : null}
                {project.realRating != null ? (
                  <div>
                    <dt>{t("ports.modal.pcGamingWikiReal")}</dt>
                    <dd>
                      {project.realRating}/5
                      <span className="ports-modal__fact-hint">
                        {t("ports.facts.realRatingHint")}
                      </span>
                    </dd>
                  </div>
                ) : null}
              </dl>
            </section>

            {project.links.length > 0 ? (
              <section className="ports-modal__section">
                <h3>{t("ports.links.title")}</h3>
                <div className="ports-modal__links">
                  {project.links.map((link) => (
                    <div key={`${link.url}-${link.label}`} className="ports-link-item">
                      <button
                        type="button"
                        className="ports-link-row"
                        onClick={() => openPreview(link.label, link.url)}
                        title={t("ports.openInApp")}
                      >
                        <span className="ports-link-row__icon">
                          <RepoMark kind={link.kind} width={15} height={15} />
                        </span>
                        <span className="ports-link-row__text">
                          <span className="ports-link-row__label">{link.label}</span>
                          <span className="ports-link-row__host">{linkHost(link.url)}</span>
                        </span>
                        <ArrowUpRight size={14} className="ports-link-row__arrow" aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="ports-link-item__external"
                        onClick={(event) => {
                          event.stopPropagation();
                          open(link.url);
                        }}
                        aria-label={t("ports.openInBrowser")}
                        title={t("ports.openInBrowser")}
                      >
                        <ExternalLink size={13} aria-hidden />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {repoLink && (repoLink.kind === "github" || repoLink.kind === "gitlab") ? (
              <section className="ports-modal__section">
                <h3>{t("ports.modal.releases")}</h3>
                {releasesRequestedId !== project.id ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<Download size={13} />}
                    isLoading={releasesLoading}
                    onClick={() => void fetchReleases()}
                  >
                    {t("ports.modal.releases")}
                  </Button>
                ) : releasesLoading ? (
                  <p className="ports-modal__muted">{t("ports.modal.loadingReleases")}</p>
                ) : releases && releases.length > 0 ? (
                  <div className="ports-modal__releases">
                    {releases.map((release) => (
                      <div key={`${release.version}-${release.htmlUrl}`} className="ports-modal__release">
                        <div className="ports-modal__release-head">
                          <span className="ports-modal__release-name">
                            {release.name || release.version}
                          </span>
                          {release.publishedAt ? (
                            <span className="ports-modal__release-date">
                              {formatDate(
                                new Date(release.publishedAt * 1000).toISOString(),
                                language,
                              )}
                            </span>
                          ) : null}
                        </div>
                        {release.assets.length > 0 ? (
                          <div className="ports-modal__release-assets">
                            {release.assets.map((asset) => (
                              <div key={`${asset.url}-${asset.name}`} className="ports-modal__release-asset">
                                <span className="ports-modal__release-asset-name" title={asset.name}>
                                  {asset.name}
                                </span>
                                <span className="ports-modal__release-asset-meta">
                                  {formatBytes(asset.sizeBytes) ?? ""}
                                  {asset.downloads != null ? ` · ${t("ports.modal.assetDownloads", { count: formatCount(asset.downloads) })}` : ""}
                                </span>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  leftIcon={<Download size={12} />}
                                  onClick={() => void downloadAsset(asset)}
                                >
                                  {t("ports.modal.downloadAsset")}
                                </Button>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="ports-modal__muted">{t("ports.modal.noAssets")}</p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ports-modal__release-empty">
                    <p className="ports-modal__muted">{t("ports.modal.noReleases")}</p>
                    <Button variant="secondary" size="sm" onClick={() => open(repoLink.url)}>
                      {t("ports.modal.openProjectPage")}
                    </Button>
                  </div>
                )}
              </section>
            ) : null}

            <section className="ports-modal__section">
              <h3>{t("ports.sources.title")}</h3>
              <div className="ports-modal__links">
                {(project.sources.length > 0
                  ? project.sources
                  : [
                      {
                        id: project.source,
                        name: PORT_SOURCES[project.source].name,
                        url: project.sourceUrl || PORT_SOURCES[project.source].url,
                      },
                    ]
                ).map((source) => (
                  <div key={`${source.id}-${source.url}`} className="ports-link-item">
                    <button
                      type="button"
                      className="ports-link-row"
                      onClick={() => openPreview(source.name, source.url)}
                      title={t("ports.openInApp")}
                    >
                      <span className="ports-link-row__icon">
                        <Layers size={15} />
                      </span>
                      <span className="ports-link-row__text">
                        <span className="ports-link-row__label">{source.name}</span>
                        <span className="ports-link-row__host">{linkHost(source.url)}</span>
                      </span>
                      <ArrowUpRight size={14} className="ports-link-row__arrow" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="ports-link-item__external"
                      onClick={(event) => {
                        event.stopPropagation();
                        open(source.url);
                      }}
                      aria-label={t("ports.openInBrowser")}
                      title={t("ports.openInBrowser")}
                    >
                      <ExternalLink size={13} aria-hidden />
                    </button>
                  </div>
                ))}
              </div>
            </section>

            <div className="ports-modal__side-actions">
              <Button
                variant="primary"
                size="sm"
                leftIcon={<CheckCircle2 size={14} />}
                onClick={addToLibrary}
                disabled={inLibrary || !gameActions}
                title={t(inLibrary ? "ports.modal.inLibrary" : "ports.modal.addToLibrary")}
              >
                {t(inLibrary ? "ports.modal.inLibrary" : "ports.modal.addToLibrary")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                leftIcon={copied ? <CheckCircle2 size={14} /> : <Copy size={14} />}
                onClick={() => void copy()}
                disabled={!repoLink && project.links.length === 0}
              >
                {copied ? t("ports.copied") : t("ports.copyLink")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<EyeOff size={13} />}
                onClick={() => (isHidden ? unhidePort(group.key) : hidePort(group.key))}
                aria-pressed={isHidden}
              >
                {t(isHidden ? "webgames.unhideThisGame" : "webgames.hideThisGame")}
              </Button>
              {project.wikiUrl ? (
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<Globe size={14} />}
                  onClick={() =>
                    openPreview(t("ports.openWiki"), project.wikiUrl as string)
                  }
                >
                  {t("ports.openWiki")}
                </Button>
              ) : null}
            </div>
          </aside>

          {preview ? (
            <div
              className={`ports-modal__preview${
                tab === "overview" ? "" : " is-hidden"
              }`}
            >
              <PortLinkPreview
                url={preview.url}
                label={preview.label}
                visible={tab === "overview"}
                onClose={() => setPreview(null)}
              />
            </div>
          ) : null}
        </div>

        <footer className="ports-modal__foot">
          <span>
            {t("ports.source")}{" "}
            <button
              type="button"
              className="ports-link-btn"
              onClick={() =>
                open(project.sourceUrl || PORT_SOURCES[project.source].url)
              }
            >
              {PORT_SOURCES[project.source].name}
            </button>
          </span>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("ports.close")}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** Memoised: the page re-renders behind the modal (search debounce, sync
 *  progress); with stable callbacks from the page, only a new group or
 *  navigation state should repaint the (Markdown-heavy) dialog. */
export default memo(PortDetailModal);
