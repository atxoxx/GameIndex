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
  ExternalLink,
  FileText,
  Languages,
  Layers,
  RefreshCw,
  Star,
  X,
} from "lucide-react";

import Markdown from "../../../components/game/notes/markdown";
import { ArtworkImage } from "../../../components/ui/ArtworkImage";
import { Button } from "../../../components/ui/Button";
import { SubTabs } from "../../../components/ui/SubTabs";
import { useLanguage } from "../../../context/LanguageContext";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import type {
  VrModEntry,
  VrModGameGroup,
  VrModLink,
  VrReadme,
  VrRepoMeta,
} from "../../../types/vrMod";
import "../../../styles/game-notes.css";
import { formatCount, formatDate, platformAccent } from "../portFormat";
import { RepoMark } from "../portIcons";
import PortLinkPreview from "../PortLinkPreview";
import { loadVrModDetails } from "./vrModAssets";
import { dedupeLinks } from "./vrModData";
import { formatVrDate, vrKindLabelKey, vrKindTone } from "./vrModFormat";
import "./VrMods.css";
import "./VrModDetailModal.css";

type VrTab = "overview" | "readme";

interface VrModDetailModalProps {
  group: VrModGameGroup;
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
 * Session caches for the optional network responses, keyed by repository URL
 * (for the README and repository facts) and by details key.
 *
 * All are bounded LRU maps: reading an entry touches it (moves it to the newest
 * slot) and writing evicts the oldest entry past the cap. README markdown and
 * the structured details strings are large, so those keep far fewer entries
 * than the cheap repository facts.
 */
const repoMetaCache = new Map<string, VrRepoMeta | null>();
const readmeCache = new Map<string, VrReadme>();
const detailsCache = new Map<string, string[]>();
const REPO_META_CACHE_LIMIT = 64;
const README_CACHE_LIMIT = 24;
const DETAILS_CACHE_LIMIT = 64;

/**
 * Last mod picked per game group, so reopening a game lands on the mod the
 * user was reading. Bounded like the response caches; a game dropped from the
 * catalog simply falls out of the oldest slot eventually.
 */
const lastModByGroup = new Map<string, string>();
const LAST_MOD_LIMIT = 100;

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

function rememberMod(groupKey: string, entryId: string): void {
  lastModByGroup.delete(groupKey);
  lastModByGroup.set(groupKey, entryId);
  while (lastModByGroup.size > LAST_MOD_LIMIT) {
    const oldest = lastModByGroup.keys().next();
    if (oldest.done) break;
    lastModByGroup.delete(oldest.value);
  }
}

/** Remembered index for this group, or -1 when absent/stale. */
function rememberedModIndex(groupKey: string, entries: VrModEntry[]): number {
  const rememberedId = lastModByGroup.get(groupKey);
  if (!rememberedId) return -1;
  const index = entries.findIndex((entry) => entry.id === rememberedId);
  if (index === -1) return -1;
  // Touch so a frequently reopened game is not evicted by other games.
  rememberMod(groupKey, rememberedId);
  return index;
}

/** Test seam: drop the module caches between test cases. */
export function resetVrModDetailModalCaches(): void {
  repoMetaCache.clear();
  readmeCache.clear();
  detailsCache.clear();
  lastModByGroup.clear();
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

function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function iconKind(kind: string): "github" | "gitlab" | "website" {
  if (kind === "github" || kind === "gitlab") return kind;
  return "website";
}

/** Distinguish two repos on the same host with `owner/repo` in the dropdown. */
function repoLabel(url: string, repoKey: string | null): string {
  if (repoKey) return repoKey.replace(/^[^:]+:/, "");
  return linkHost(url);
}

/** The repository that backs an entry: its first GitHub/GitLab link. */
function entryRepoLink(entry: VrModEntry | null | undefined): VrModLink | null {
  if (!entry) return null;
  return entry.links.find((link) => link.kind === "github" || link.kind === "gitlab") ?? null;
}

/**
 * Dropdown label for one mod of the game. The mod name comes first because the
 * options select an *item*; the tail says where it lives (its repository, or
 * the source page when it has none).
 */
function itemLabel(entry: VrModEntry): string {
  const repo = entryRepoLink(entry);
  if (repo) return `${entry.modName} · ${repoLabel(repo.url, repo.repoKey)}`;
  const source = entry.sources[0]?.name ?? "";
  return source ? `${entry.modName} · ${source}` : entry.modName;
}

/**
 * Default item for a freshly opened modal: the entry with the most to show, so
 * a game never opens on a stub entry (many catalog entries are just a link with
 * no description while a sibling entry documents the same mod fully).
 */
function defaultItemIndex(entries: VrModEntry[]): number {
  let best = 0;
  let bestScore = -1;
  entries.forEach((entry, index) => {
    const score =
      (entry.description ? 2 : 0) + (entry.details ? 1 : 0) + (entryRepoLink(entry) ? 1 : 0);
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  return best;
}

/** Detail view for one VR mod game, mirroring the Ports project modal. */
function VrModDetailModal({
  group,
  onClose,
  onNavigate,
  canNavigate,
}: VrModDetailModalProps) {
  const { t, language } = useLanguage();
  const copyText = useCopyToClipboard();
  const [tab, setTab] = useState<VrTab>("overview");
  const [itemIndex, setItemIndex] = useState(() => defaultItemIndex(group.entries));
  const [readmeState, setReadmeState] = useState<{ url: string; data: VrReadme } | null>(null);
  const [readmeLoading, setReadmeLoading] = useState(false);
  const [readmeErrorRaw, setReadmeErrorRaw] = useState<{ url: string; raw: string } | null>(null);
  const [readmeNonce, setReadmeNonce] = useState(0);
  const [repoMetaState, setRepoMetaState] = useState<{ url: string; meta: VrRepoMeta | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<{ label: string; url: string } | null>(null);
  const [detailState, setDetailState] = useState<{ key: string; lines: string[] } | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // The dropdown picks one mod of this game, and everything below the header
  // follows it: description, details, facts, links and the repository/README.
  const activeIndex = Math.min(itemIndex, Math.max(0, group.entries.length - 1));
  const activeEntry = group.entries[activeIndex] ?? null;
  const repoLink = entryRepoLink(activeEntry);
  const repoUrl = repoLink?.url ?? null;
  // The header action and the copy button still need *something* to point at
  // when the mod is only published on a non-repository host (Patreon, a site).
  const primaryLink = repoLink ?? activeEntry?.links[0] ?? null;
  const allLinks = useMemo(() => dedupeLinks(activeEntry?.links ?? []), [activeEntry]);
  // A handful of mods fit as compact tabs; above that the grouped select takes
  // over (CSS also swaps to it on narrow screens).
  const useModTabs = group.entries.length >= 2 && group.entries.length <= 6;
  const modOptions = useMemo(() => {
    const buckets = new Map<
      string,
      { entry: VrModEntry; index: number; itemLabel: string }[]
    >();
    group.entries.forEach((entry, index) => {
      const label = t(vrKindLabelKey(entry.kind));
      const bucket = buckets.get(label) ?? [];
      // Precompute the dropdown label (repo find + URL parse) once per entry
      // shape instead of on every modal render.
      bucket.push({ entry, index, itemLabel: itemLabel(entry) });
      buckets.set(label, bucket);
    });
    return [...buckets.entries()];
  }, [group.entries, t]);
  const primaryKind = activeEntry?.kind ?? group.kinds[0] ?? "unknown";
  const platforms =
    activeEntry && activeEntry.platforms.length > 0 ? activeEntry.platforms : group.platforms;
  const description = activeEntry?.description ?? "";
  const sources = activeEntry?.sources.length ? activeEntry.sources : group.sources;
  const { inlineDetails, detailKey } = useMemo(() => {
    const value = activeEntry?.details ?? "";
    if (!value) return { inlineDetails: [] as string[], detailKey: "" };
    if (value.startsWith("d:")) return { inlineDetails: [] as string[], detailKey: value };
    return {
      inlineDetails: value.split("\n").map((line) => line.trim()).filter(Boolean),
      detailKey: "",
    };
  }, [activeEntry]);
  const details = useMemo(
    () => [
      ...new Set([
        ...inlineDetails,
        ...(detailState?.key === detailKey ? detailState.lines : []),
      ]),
    ],
    [inlineDetails, detailState, detailKey],
  );
  const readme = readmeState?.url === repoUrl ? readmeState.data : null;
  const readmeDiagnostics = readmeErrorRaw?.url === repoUrl ? readmeErrorRaw.raw : null;
  const readmeFailed = readmeDiagnostics !== null;
  const repo = (repoMetaState?.url === repoUrl ? repoMetaState.meta : null) ?? readme?.repo ?? null;
  const showReadmeLoading = tab === "readme" && !!repoUrl && (readmeLoading || readme === null);

  // Opening another game (same mounted modal) starts on the mod the user read
  // last for that game, when it is still part of the catalog.
  //
  // Keyed on the group key only: a background sync rebuilds `group.entries` on
  // every catalog event, and depending on that identity would reset the tab,
  // preview and selection while the user is reading. `activeIndex` is clamped
  // against the current list, so an entry disappearing is safe.
  useEffect(() => {
    const remembered = rememberedModIndex(group.key, group.entries);
    setItemIndex(remembered >= 0 ? remembered : defaultItemIndex(group.entries));
    setTab("overview");
    setPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.key]);

  // Structured details are a separate JSON asset, fetched once on first
  // Overview open (`loadVrModDetails` memoises the request), instead of
  // shipping 1.1 MB in the tab bundle.
  useEffect(() => {
    if (tab !== "overview") return;
    if (!detailKey) {
      // Switching to an item without a details key must not leave the previous
      // item's skeleton on screen.
      setDetailsLoading(false);
      return;
    }
    const cached = cacheRead(detailsCache, detailKey);
    if (cached) {
      setDetailState({ key: detailKey, lines: cached });
      setDetailsLoading(false);
      return;
    }
    let mounted = true;
    setDetailsLoading(true);
    loadVrModDetails()
      .then((payload) => {
        const lines = [
          ...new Set(
            detailKey
              .split(",")
              .flatMap((key) => (payload.lines[key] ?? "").split("\n"))
              .map((line) => line.trim())
              .filter(Boolean),
          ),
        ];
        cacheWrite(detailsCache, detailKey, lines, DETAILS_CACHE_LIMIT);
        if (mounted) setDetailState({ key: detailKey, lines });
      })
      .catch(() => {
        if (mounted) setDetailState({ key: detailKey, lines: [] });
      })
      .finally(() => {
        if (mounted) setDetailsLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [tab, detailKey]);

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

  // A preview belongs to the tab and mod that opened it; switching either must
  // not leave the previous repository framed over the new content.
  useEffect(() => {
    setPreview(null);
  }, [tab, activeEntry?.id]);

  useEffect(() => {
    if (!repoUrl) return;
    const cached = cacheRead(repoMetaCache, repoUrl);
    if (cached !== undefined) {
      setRepoMetaState({ url: repoUrl, meta: cached });
      return;
    }
    let mounted = true;
    invoke<VrRepoMeta | null>("get_vr_mod_repo", { url: repoUrl })
      .then((result) => {
        cacheWrite(repoMetaCache, repoUrl, result ?? null, REPO_META_CACHE_LIMIT);
        if (mounted) setRepoMetaState({ url: repoUrl, meta: result ?? null });
      })
      .catch(() => {
        cacheWrite(repoMetaCache, repoUrl, null, REPO_META_CACHE_LIMIT);
        if (mounted) setRepoMetaState({ url: repoUrl, meta: null });
      });
    return () => {
      mounted = false;
    };
  }, [repoUrl]);

  useEffect(() => {
    if (tab !== "readme") return;
    if (!repoUrl) {
      setReadmeState({
        url: repoUrl ?? "",
        data: { markdown: "", sourceUrl: "", repo: null, error: t("ports.vrMods.readme.noRepo") },
      });
      setReadmeErrorRaw(null);
      setReadmeLoading(false);
      return;
    }
    const cached = cacheRead(readmeCache, repoUrl);
    if (cached) {
      setReadmeState({ url: repoUrl, data: cached });
      setReadmeErrorRaw(null);
      setReadmeLoading(false);
      return;
    }
    let mounted = true;
    setReadmeLoading(true);
    invoke<VrReadme>("get_vr_mod_readme", { url: repoUrl })
      .then((result) => {
        cacheWrite(readmeCache, repoUrl, result, README_CACHE_LIMIT);
        if (mounted) {
          setReadmeState({ url: repoUrl, data: result });
          setReadmeErrorRaw(null);
        }
      })
      .catch((error) => {
        if (mounted) {
          // The raw rejection is only kept for the "Copy diagnostics" button;
          // the panel itself never shows engine strings to the user.
          setReadmeState({
            url: repoUrl,
            data: {
              markdown: "",
              sourceUrl: repoUrl,
              repo: null,
              error: t("ports.readme.errorHint"),
            },
          });
          setReadmeErrorRaw({ url: repoUrl, raw: describeError(error) });
        }
      })
      .finally(() => {
        if (mounted) setReadmeLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [tab, repoUrl, t, readmeNonce]);

  const open = (url: string) => {
    void openUrl(url);
  };

  const openPreview = (label: string, url: string) => {
    setPreview({ label, url });
  };

  const selectMod = (index: number) => {
    const next = Math.max(0, Math.min(index, group.entries.length - 1));
    setItemIndex(next);
    const picked = group.entries[next];
    if (picked) rememberMod(group.key, picked.id);
  };

  const retryReadme = () => {
    if (repoUrl) readmeCache.delete(repoUrl);
    setReadmeState(null);
    setReadmeErrorRaw(null);
    setReadmeNonce((value) => value + 1);
  };

  const copyDiagnostics = () => {
    if (readmeDiagnostics) void copyText(readmeDiagnostics);
  };

  const copy = async () => {
    const url = primaryLink?.url;
    if (!url) return;
    const ok = await copyText(url);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  const facts: { label: string; value: string }[] = useMemo(
    () => [
      { label: t("ports.vrMods.facts.type"), value: t(vrKindLabelKey(primaryKind)) },
      { label: t("ports.vrMods.filter.vrPlatform"), value: platforms.join(", ") },
      ...(activeEntry?.author ? [{ label: t("ports.vrMods.facts.author"), value: activeEntry.author }] : []),
      ...(activeEntry?.compatibility
        ? [{ label: t("ports.vrMods.facts.compatibility"), value: activeEntry.compatibility }]
        : []),
      ...(activeEntry?.date
        ? [{ label: t("ports.vrMods.facts.date"), value: formatVrDate(activeEntry.date, language) ?? activeEntry.date }]
        : []),
      {
        label: t("ports.vrMods.facts.source"),
        value: sources.map((source) => source.name).join(", "),
      },
    ],
    [t, primaryKind, platforms, activeEntry, language, sources],
  );
  // Reuse the rendered README across unrelated modal state changes.
  const readmeMarkdown = useMemo(
    () => (readme?.markdown ? <Markdown text={readme.markdown} /> : null),
    [readme?.markdown],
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
        aria-labelledby="vrmod-modal-title"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="ports-modal__head">
          <span
            className="ports-modal__art"
            style={{ "--port-accent": platformAccent(platforms[0] ?? "PCVR") } as CSSProperties}
          >
            {group.image ? (
              <ArtworkImage className="ports-modal__art-img" src={group.image} alt="" keepLoaded />
            ) : (
              <span className="ports-modal__art-empty" aria-hidden>
                <RepoMark kind={iconKind(primaryLink?.kind ?? "website")} width={26} height={26} />
              </span>
            )}
          </span>

          <div className="ports-modal__headings">
            <span className="ports-modal__eyebrow">
              {t("ports.vrMods.modCount", { count: group.entries.length })}
            </span>
            <h2 className="ports-modal__title" id="vrmod-modal-title">
              {group.title}
            </h2>
            <p className="ports-modal__subtitle" title={activeEntry?.modName ?? undefined}>
              {activeEntry?.modName ?? group.entries[0]?.modName ?? ""}
            </p>
            <div className="ports-modal__badges">
              <span className={`ports-chip is-${vrKindTone(primaryKind)}`}>
                {t(vrKindLabelKey(primaryKind))}
              </span>
              {platforms.slice(0, 3).map((platform) => (
                <span key={platform} className="ports-chip is-default">
                  {platform}
                </span>
              ))}
              {group.githubLinks.length > 0 ? (
                <span className="ports-chip is-accent" title={t("ports.vrMods.githubLinks")}>
                  <Star size={12} aria-hidden /> {group.githubLinks.length}
                </span>
              ) : null}
            </div>
            {group.entries.length > 1 ? (
              <div className="ports-modal__switcher vrmod-switcher">
                <div className="ports-modal__switcher-head">
                  <span className="ports-modal__switcher-label">
                    {t("ports.vrMods.itemSelect")}
                  </span>
                  <div className="ports-modal__project-nav">
                    <button
                      type="button"
                      className="ports-modal__nav-btn"
                      onClick={() => selectMod(activeIndex - 1)}
                      disabled={activeIndex <= 0}
                      aria-label={t("ports.vrMods.prevMod")}
                      title={t("ports.vrMods.prevMod")}
                    >
                      <ChevronLeft size={14} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="ports-modal__nav-btn"
                      onClick={() => selectMod(activeIndex + 1)}
                      disabled={activeIndex >= group.entries.length - 1}
                      aria-label={t("ports.vrMods.nextMod")}
                      title={t("ports.vrMods.nextMod")}
                    >
                      <ChevronRight size={14} aria-hidden />
                    </button>
                  </div>
                </div>

                {useModTabs ? (
                  <div
                    className="ports-modal__project-tabs"
                    role="group"
                    aria-label={t("ports.vrMods.itemSelect")}
                  >
                    {group.entries.map((entry, index) => {
                      const isActive = index === activeIndex;
                      const kindLabel = t(vrKindLabelKey(entry.kind));
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          className="ports-modal__project-tab"
                          aria-pressed={isActive}
                          aria-label={`${entry.modName} · ${kindLabel}`}
                          title={`${entry.modName} · ${kindLabel}`}
                          onClick={() => selectMod(index)}
                        >
                          <span className="ports-modal__project-tab-name">
                            {entry.modName}
                          </span>
                          <span
                            className={`ports-modal__project-tab-status is-${vrKindTone(entry.kind)}`}
                          >
                            {kindLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/*
                  The select stays in the tree as the compact fallback: it is
                  the primary control for large groups, and CSS swaps the tabs
                  for it on narrow screens where the strip would overflow.
                */}
                <label
                  className={`ports-modal__project-select vrmod-item-select${
                    useModTabs ? " is-compact-fallback" : ""
                  }`}
                >
                  <span>{t("ports.vrMods.itemSelect")}</span>
                  <select
                    value={String(activeIndex)}
                    onChange={(event) => selectMod(Number(event.target.value))}
                  >
                    {modOptions.length > 1
                      ? modOptions.map(([kindLabel, items]) => (
                          <optgroup key={kindLabel} label={kindLabel}>
                            {items.map(({ entry, index, itemLabel: label }) => (
                              <option key={entry.id} value={index} title={entry.modName}>
                                {label}
                              </option>
                            ))}
                          </optgroup>
                        ))
                      : (modOptions[0]?.[1] ?? []).map(({ entry, index, itemLabel: label }) => (
                          <option key={entry.id} value={index} title={entry.modName}>
                            {label}
                          </option>
                        ))}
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
            {primaryLink ? (
              <Button
                variant="primary"
                size="sm"
                leftIcon={<RepoMark kind={iconKind(primaryLink.kind)} width={14} height={14} />}
                rightIcon={<ArrowUpRight size={14} />}
                onClick={() => open(primaryLink.url)}
              >
                {t("ports.vrMods.openProject")}
              </Button>
            ) : null}
            <button
              type="button"
              className="ports-modal__icon-btn"
              onClick={onClose}
              aria-label={t("ports.vrMods.close")}
              title={t("ports.vrMods.close")}
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <SubTabs
          className="ports-modal__subtabs"
          ariaLabel={t("ports.vrMods.modalTabs")}
          value={tab}
          onChange={(next) => setTab(next as VrTab)}
          items={[
            { id: "overview", label: t("ports.vrMods.tab.overview"), icon: BookOpen },
            { id: "readme", label: t("ports.vrMods.tab.readme"), icon: FileText },
          ]}
        />

        <div className="ports-modal__body">
          <div className="ports-modal__main">
            {tab === "overview" ? (
              <>
                {description ? (
                  <section className="ports-modal__section">
                    <h3>{t("ports.vrMods.about.title")}</h3>
                    <p className="ports-modal__description">{description}</p>
                  </section>
                ) : null}

                {details.length > 0 || detailsLoading ? (
                  <section className="ports-modal__section">
                    <h3>{t("ports.vrMods.details.title")}</h3>
                    {detailsLoading ? (
                      <div className="vrmod-details-skeleton" aria-hidden>
                        <span /><span /><span /><span />
                      </div>
                    ) : (
                    <dl className="vrmod-details">
                      {details.map((line) => {
                        const split = line.indexOf(":");
                        if (split < 0) {
                          return (
                            <dd key={line} className="vrmod-details__note">
                              {line}
                            </dd>
                          );
                        }
                        return (
                          <div key={line}>
                            <dt>{line.slice(0, split)}</dt>
                            <dd>{line.slice(split + 1).trim()}</dd>
                          </div>
                        );
                      })}
                    </dl>
                    )}
                  </section>
                ) : null}

                {repo ? (
                  <section className="ports-modal__section">
                    <h3>{t("ports.vrMods.repo.title")}</h3>
                    <div className="ports-modal__repo">
                      <span className="ports-modal__repo-name">
                        <RepoMark kind={repo.host === "gitlab" ? "gitlab" : "github"} width={15} height={15} />
                        {repo.owner}/{repo.repo}
                      </span>
                      {repo.description ? (
                        <span className="ports-modal__repo-desc">{repo.description}</span>
                      ) : null}
                      <span className="ports-modal__repo-stats">
                        {repo.stars != null ? (
                          <span><Star size={13} aria-hidden /> {formatCount(repo.stars)}</span>
                        ) : null}
                        {repo.updatedAt ? (
                          <span><Clock size={13} aria-hidden /> {formatDate(repo.updatedAt, language)}</span>
                        ) : null}
                        {repo.language ? (
                          <span><Languages size={13} aria-hidden /> {repo.language}</span>
                        ) : null}
                        {repo.license ? <span>{repo.license}</span> : null}
                      </span>
                      {(repo.topics ?? []).length > 0 ? (
                        <span className="ports-modal__topics">
                          {(repo.topics ?? []).map((topic) => (
                            <span key={topic} className="ports-chip is-default">{topic}</span>
                          ))}
                        </span>
                      ) : null}
                    </div>
                  </section>
                ) : null}

                {!description && details.length === 0 && allLinks.length === 0 ? (
                  <section className="ports-modal__section">
                    <p className="ports-modal__muted">{t("ports.vrMods.noDetails")}</p>
                  </section>
                ) : null}
              </>
            ) : (
              <section className="ports-modal__readme">
                {showReadmeLoading ? (
                  <div className="ports-readme-skeleton" aria-hidden>
                    <span /><span /><span /><span />
                  </div>
                ) : readme?.markdown ? (
                  <>
                    <div className="ports-modal__readme-bar">
                      <span>
                        <RepoMark kind={iconKind(repoLink?.kind ?? "website")} width={14} height={14} />
                        {repoLink ? `${repoLink.label} · README` : "README"}
                      </span>
                      {readme.sourceUrl ? (
                        <button type="button" className="ports-link-btn" onClick={() => open(readme.sourceUrl)}>
                          <ArrowUpRight size={13} /> {t("ports.vrMods.readme.openRaw")}
                        </button>
                      ) : null}
                    </div>
                    {readmeMarkdown}
                  </>
                ) : (
                  <div className="ports-modal__readme-empty">
                    <AlertTriangle size={18} aria-hidden />
                    <div>
                      <strong>{t("ports.vrMods.readme.unavailable")}</strong>
                      <p>{readme?.error ?? t("ports.vrMods.readme.noRepo")}</p>
                      <div className="ports-modal__readme-actions">
                        {repoLink ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            leftIcon={<RepoMark kind={iconKind(repoLink.kind)} width={13} height={13} />}
                            onClick={() => open(repoLink.url)}
                          >
                            {t("ports.vrMods.readme.openOnRepo")}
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
              <h3>{t("ports.vrMods.facts.title")}</h3>
              <dl className="ports-modal__facts">
                {facts.map((fact) => (
                  <div key={fact.label}>
                    <dt>{fact.label}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
              </dl>
            </section>

            {allLinks.length > 0 ? (
              <section className="ports-modal__section">
                <h3>{t("ports.vrMods.links.title")}</h3>
                <div className="ports-modal__links">
                  {allLinks.map((link) => (
                    <div key={link.url} className="ports-link-item">
                      <button
                        type="button"
                        className="ports-link-row"
                        onClick={() => openPreview(link.label, link.url)}
                        title={t("ports.openInApp")}
                      >
                        <span className="ports-link-row__icon">
                          <RepoMark kind={iconKind(link.kind)} width={15} height={15} />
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
              <h3>{t("ports.vrMods.sources.title")}</h3>
              <div className="ports-modal__links">
                {sources.map((source) => (
                  <div key={source.id} className="ports-link-item">
                    <button
                      type="button"
                      className="ports-link-row"
                      onClick={() => openPreview(source.name, source.url)}
                      title={t("ports.openInApp")}
                    >
                      <span className="ports-link-row__icon"><Layers size={15} /></span>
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
                disabled={allLinks.length === 0}
              >
                {copied ? t("ports.vrMods.copied") : t("ports.vrMods.copyLink")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onClose();
                  window.dispatchEvent(new CustomEvent("gi:show-ports-tab"));
                }}
              >
                See ports for this game
              </Button>
            </div>
          </aside>

          {preview ? (
            <div className="ports-modal__preview">
              <PortLinkPreview
                url={preview.url}
                label={preview.label}
                onClose={() => setPreview(null)}
              />
            </div>
          ) : null}
        </div>

        <footer className="ports-modal__foot">
          <span>
            {t("ports.vrMods.source")}{" "}
            <button
              type="button"
              className="ports-link-btn"
              onClick={() => open(sources[0]?.url ?? "https://vrportnews.com")}
            >
              {sources[0]?.name ?? "VR Port News"}
            </button>
          </span>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("ports.vrMods.close")}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** Memoised: the tab re-renders behind the modal (search debounce, reload
 *  ticks); with stable callbacks from the tab, only a new group or navigation
 *  state should repaint the dialog. */
export default memo(VrModDetailModal);
