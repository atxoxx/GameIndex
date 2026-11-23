import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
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
  ExternalLink,
  FileText,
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
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import type {
  PortLink,
  PortProject,
  PortReadme,
  PortRepoMeta,
} from "../../types/port";
import { PORT_SOURCES } from "../../types/port";
import "../../styles/game-notes.css";
import "./PortDetailModal.css";
import {
  formatCount,
  formatDate,
  originTone,
  platformAccent,
  statusTone,
} from "./portFormat";
import { RepoMark } from "./portIcons";
import PortLinkPreview from "./PortLinkPreview";
import type { PortGameGroup } from "./portGroups";
import { usePortCover } from "./usePortCover";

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
export default function PortDetailModal({
  group,
  onClose,
  onNavigate,
  canNavigate,
}: PortDetailModalProps) {
  const { t, language } = useLanguage();
  const copyText = useCopyToClipboard();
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
  }, [project.id]);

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

  const facts: { label: string; value: string }[] = [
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
  ];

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
                  <Star size={12} aria-hidden /> {formatCount(project.stars)}
                </span>
              ) : null}
              {project.communityRating != null ? (
                <span className="ports-chip is-accent" title={t("ports.rating")}>
                  {project.communityRating.toFixed(1)}/5
                </span>
              ) : null}
              {project.realRating != null ? (
                <span
                  className="ports-chip is-default"
                  title={t("ports.facts.realRatingHint")}
                >
                  <Star size={12} aria-hidden /> REAL {project.realRating}/5
                </span>
              ) : null}
              {group.projects.length > 1 ? (
                <span className="ports-chip is-accent">
                  <Layers size={12} aria-hidden />{" "}
                  {t("ports.projectCount", { count: group.projects.length })}
                </span>
              ) : null}
            </div>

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
                {aboutText ? (
                  <section className="ports-modal__section">
                    <h3>{t("ports.about.title")}</h3>
                    <p className="ports-modal__description">{aboutText}</p>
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
                      </span>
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
                    <Markdown text={readme.markdown} />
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
                {project.realRating != null ? (
                  <div>
                    <dt>{t("ports.facts.realRating")}</dt>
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
                variant="secondary"
                size="sm"
                leftIcon={copied ? <CheckCircle2 size={14} /> : <Copy size={14} />}
                onClick={() => void copy()}
                disabled={!repoLink && project.links.length === 0}
              >
                {copied ? t("ports.copied") : t("ports.copyLink")}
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
