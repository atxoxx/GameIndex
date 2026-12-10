// Persistence helpers for Statistics (Community) page — backed by localStorage.

import type {
  CustomFolder,
  MediaFile,
  ScreenshotGroup,
  StatsSubtab,
  TimeframePreset,
} from "./statsTypes";
import { parseJson, readJson, writeJson } from "../../utils/persistedJson";

const LS_FAVORITES = "gamelib.community.favorites";
const LS_GOAL_MIN = "gamelib.community.monthly_goal_min";
const LS_SCREENSHOT_CACHE = "gamelib.community.screenshot_cache";
const LS_CAPTURE_COUNTS = "gamelib.community.capture_counts";
const LS_RECENT_CAPTURES = "gamelib.community.recent_captures";
const LS_MANUAL_FOLDER = "gamelib.community.manual_folder";
const LS_CUSTOM_FOLDERS = "gamelib.community.custom_folders";
const LS_ACTIVE_TAB = "gamelib.stats.active_tab";
const LS_TIMEFRAME = "gamelib.stats.timeframe";
const LS_SAVED_ARTICLES = "gamelib.community.saved_articles";

// ── Screenshot Favorites ──────────────────────────────────────────
export function loadFavorites(): Set<string> {
  return new Set(readJson<string[]>(LS_FAVORITES, []));
}

export function saveFavorites(favs: Set<string>): void {
  writeJson(LS_FAVORITES, Array.from(favs));
}

// ── Media shape migration ─────────────────────────────────────────
// Captures used to be cached as bare path strings. The gallery now needs a
// timestamp for the page-wide range, so old caches are upgraded in place;
// unknown files keep `modifiedAt: 0` and are simply excluded from filtered
// ranges rather than silently dropped from the gallery.
function normalizeMedia(raw: unknown): MediaFile[] {
  if (!Array.isArray(raw)) return [];
  const out: MediaFile[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      out.push({ path: item, modifiedAt: 0 });
    } else if (item && typeof item === "object") {
      const candidate = item as { path?: unknown; modifiedAt?: unknown };
      if (typeof candidate.path === "string" && candidate.path.length > 0) {
        const modifiedAt = Number(candidate.modifiedAt);
        out.push({
          path: candidate.path,
          modifiedAt: Number.isFinite(modifiedAt) && modifiedAt > 0 ? modifiedAt : 0,
        });
      }
    }
  }
  return out;
}

// ── Lightweight capture counts ─────────────────────────────────────
// The profile only needs the Gallery badge total. Keep that total separate
// from the media caches so opening Overview never parses every cached path.
interface CaptureCounts {
  screenshots: number;
  customFolders: number;
}

function normalizeCaptureCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}

function loadCaptureCounts(): CaptureCounts {
  const stored = readJson<unknown>(LS_CAPTURE_COUNTS, {});
  if (!stored || typeof stored !== "object") {
    return { screenshots: 0, customFolders: 0 };
  }
  const candidate = stored as Partial<CaptureCounts>;
  return {
    screenshots: normalizeCaptureCount(candidate.screenshots),
    customFolders: normalizeCaptureCount(candidate.customFolders),
  };
}

export function loadCaptureCount(): number {
  const counts = loadCaptureCounts();
  return counts.screenshots + counts.customFolders;
}

export function saveCaptureCounts(update: Partial<CaptureCounts>): void {
  const current = loadCaptureCounts();
  writeJson(LS_CAPTURE_COUNTS, {
    screenshots:
      update.screenshots === undefined
        ? current.screenshots
        : normalizeCaptureCount(update.screenshots),
    customFolders:
      update.customFolders === undefined
        ? current.customFolders
        : normalizeCaptureCount(update.customFolders),
  });
}

// ── Lightweight recent captures ────────────────────────────────────
const RECENT_CAPTURE_LIMIT = 8;

export function selectRecentCaptures(
  captures: MediaFile[],
  limit = RECENT_CAPTURE_LIMIT,
): MediaFile[] {
  return captures
    .slice()
    .sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path))
    .slice(0, Math.max(0, limit));
}

export function saveRecentCaptures(captures: MediaFile[]): void {
  writeJson(LS_RECENT_CAPTURES, selectRecentCaptures(captures));
}

/** Null means this profile predates the lightweight projection. */
export function loadRecentCaptures(): MediaFile[] | null {
  const stored = readJson<unknown>(LS_RECENT_CAPTURES, null);
  if (!Array.isArray(stored)) return null;
  return selectRecentCaptures(normalizeMedia(stored));
}

// ── Screenshot Cache ──────────────────────────────────────────────
// Parsed once per stored payload: opening several game pages or returning to
// the Profile gallery must not re-parse a multi-megabyte cache every time.
let screenshotCacheRaw: string | null | undefined;
let screenshotCacheGroups: ScreenshotGroup[] = [];

function toScreenshotGroup(entry: unknown): ScreenshotGroup | null {
  if (!entry || typeof entry !== "object") return null;
  const group = entry as ScreenshotGroup & { screenshots?: unknown };
  if (typeof group.key !== "string" || typeof group.gameName !== "string") return null;
  return { ...group, screenshots: normalizeMedia(group.screenshots) };
}

export function loadScreenshotCache(): ScreenshotGroup[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LS_SCREENSHOT_CACHE);
  } catch {
    raw = null;
  }
  if (raw === screenshotCacheRaw) return screenshotCacheGroups;
  screenshotCacheRaw = raw;

  const cached = parseJson<unknown[]>(raw, []);
  if (!Array.isArray(cached)) {
    screenshotCacheGroups = [];
    return screenshotCacheGroups;
  }
  screenshotCacheGroups = cached.flatMap((entry) => {
    const group = toScreenshotGroup(entry);
    return group ? [group] : [];
  });
  return screenshotCacheGroups;
}

export interface ScreenshotCacheLoad {
  groups: ScreenshotGroup[];
  customFolders: CustomFolder[];
}

/** Groups normalized per macrotask slice, so a multi-MB cache cannot stall the renderer thread. */
const SCREENSHOT_CACHE_SLICE = 20;

/**
 * Chunked variant of {@link loadScreenshotCache} for surfaces that mount
 * during a navigation (the game page): the JSON parse still happens once,
 * but per-group normalization runs in small macrotask slices and the result
 * is delivered once at the end, instead of one long task right after paint.
 * Returns a cancel function; a cancelled load delivers nothing.
 */
export function loadScreenshotCacheChunked(
  onDone: (load: ScreenshotCacheLoad) => void,
): () => void {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LS_SCREENSHOT_CACHE);
  } catch {
    raw = null;
  }
  if (raw === screenshotCacheRaw) {
    onDone({ groups: screenshotCacheGroups, customFolders: loadCustomFolders() });
    return () => {};
  }
  // The memo marker is only claimed on completion (below): a cancelled load
  // must not leave `screenshotCacheRaw` pointing at groups that never landed.

  const cached = parseJson<unknown[]>(raw, []);
  if (!Array.isArray(cached)) {
    screenshotCacheRaw = raw;
    screenshotCacheGroups = [];
    onDone({ groups: screenshotCacheGroups, customFolders: loadCustomFolders() });
    return () => {};
  }

  const groups: ScreenshotGroup[] = [];
  let index = 0;
  let cancelled = false;
  const step = (): void => {
    if (cancelled) return;
    const end = Math.min(index + SCREENSHOT_CACHE_SLICE, cached.length);
    for (; index < end; index += 1) {
      const group = toScreenshotGroup(cached[index]);
      if (group) groups.push(group);
    }
    if (index < cached.length) {
      window.setTimeout(step, 0);
      return;
    }
    screenshotCacheRaw = raw;
    screenshotCacheGroups = groups;
    onDone({ groups, customFolders: loadCustomFolders() });
  };
  window.setTimeout(step, 0);
  return () => {
    cancelled = true;
  };
}

export function saveScreenshotCache(groups: ScreenshotGroup[]): void {
  writeJson(LS_SCREENSHOT_CACHE, groups);
  screenshotCacheRaw = JSON.stringify(groups);
  screenshotCacheGroups = groups;
  const screenshots = groups.flatMap((group) => group.screenshots);
  saveCaptureCounts({ screenshots: screenshots.length });
  saveRecentCaptures([
    ...screenshots,
    ...loadCustomFolders().flatMap((folder) => folder.media),
  ]);
}

// ── Custom Folders ────────────────────────────────────────────────
export function loadCustomFolders(): CustomFolder[] {
  const cached = readJson<unknown[]>(LS_CUSTOM_FOLDERS, []);
  if (!Array.isArray(cached)) return [];
  return cached.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const folder = entry as CustomFolder & { media?: unknown };
    if (typeof folder.id !== "string" || typeof folder.name !== "string") return [];
    return [{ ...folder, media: normalizeMedia(folder.media) }];
  });
}

export function saveCustomFolders(folders: CustomFolder[]): void {
  writeJson(LS_CUSTOM_FOLDERS, folders);
  const media = folders.flatMap((folder) => folder.media);
  saveCaptureCounts({ customFolders: media.length });
  saveRecentCaptures([
    ...loadScreenshotCache().flatMap((group) => group.screenshots),
    ...media,
  ]);
}

// ── Manual Folder (legacy, migrated to custom folders) ─────────────
export function loadManualFolder(): string | null {
  const v = readJson<string | null>(LS_MANUAL_FOLDER, null);
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function saveManualFolder(folderPath: string | null): void {
  writeJson(LS_MANUAL_FOLDER, folderPath);
}

// ── Monthly Goal ──────────────────────────────────────────────────
export function loadMonthlyGoal(): number {
  const v = readJson<number>(LS_GOAL_MIN, 0);
  return Number.isFinite(v) ? v : 0;
}

export function saveMonthlyGoal(min: number): void {
  writeJson(LS_GOAL_MIN, min);
}

// ── Active Subtab ─────────────────────────────────────────────────
// Tabs were consolidated (trends → insights, captures → gallery,
// milestones → achievements); stored values from the old five-tab layout
// are mapped forward so a returning user lands where they left off.
const LEGACY_TABS: Record<string, StatsSubtab> = {
  overview: "overview",
  insights: "insights",
  achievements: "achievements",
  gallery: "gallery",
  trends: "insights",
  captures: "gallery",
  milestones: "achievements",
};

export function loadActiveSubtab(): StatsSubtab {
  const tab = readJson<string>(LS_ACTIVE_TAB, "overview");
  return LEGACY_TABS[tab] ?? "overview";
}

export function saveActiveSubtab(tab: StatsSubtab): void {
  writeJson(LS_ACTIVE_TAB, tab);
}

// ── Timeframe Preset ──────────────────────────────────────────────
export function loadTimeframePreset(): TimeframePreset {
  const p = readJson<string>(LS_TIMEFRAME, "all");
  if (p === "all" || p === "year" || p === "90d" || p === "30d") {
    return p;
  }
  return "all";
}

export function saveTimeframePreset(preset: TimeframePreset): void {
  writeJson(LS_TIMEFRAME, preset);
}

// ── Saved Articles (for backwards compatibility with NewsPage) ────
export interface SavedArticle {
  title: string;
  link: string;
  description: string;
  pubDate: string;
  sourceName: string;
  sourceUrl: string;
  imageUrl: string | null;
}

export function loadSavedArticles(): SavedArticle[] {
  return readJson<SavedArticle[]>(LS_SAVED_ARTICLES, []);
}

export function saveSavedArticles(articles: SavedArticle[]): void {
  writeJson(LS_SAVED_ARTICLES, articles);
}

export function isArticleSaved(link: string): boolean {
  return loadSavedArticles().some((a) => a.link === link);
}

export function toggleSavedArticle(article: SavedArticle): SavedArticle[] {
  const current = loadSavedArticles();
  const idx = current.findIndex((a) => a.link === article.link);
  let next: SavedArticle[];
  if (idx >= 0) {
    next = current.filter((a) => a.link !== article.link);
  } else {
    next = [article, ...current];
  }
  saveSavedArticles(next);
  return next;
}

export function removeSavedArticle(link: string): SavedArticle[] {
  const next = loadSavedArticles().filter((a) => a.link !== link);
  saveSavedArticles(next);
  return next;
}
