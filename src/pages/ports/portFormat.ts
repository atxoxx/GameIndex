import type { PortProject } from "../../types/port";
import { formatDate as formatLocaleDate } from "../../utils/localeFormat";

export type PortTone = "success" | "warning" | "info" | "accent" | "default";

/** Colour bucket for a wiki status value. */
export function statusTone(status: string): PortTone {
  const value = status.toLowerCase();
  if (
    value.includes("playable") ||
    value.includes("released") ||
    value.includes("complete")
  ) {
    return "success";
  }
  if (value.includes("develop") || value.includes("progress") || value.includes("%"))
    return "warning";
  if (value.includes("planned") || value.includes("announce")) return "info";
  if (value.includes("cancel") || value.includes("abandon")) return "default";
  return "default";
}

/** Colour bucket for the port's origin. */
export function originTone(origin: string): PortTone {
  const value = origin.toLowerCase();
  if (value.includes("recomp")) return "accent";
  if (value.includes("decomp") || value.includes("disassem")) return "info";
  if (value.includes("recreat") || value.includes("re-build") || value.includes("rebuild"))
    return "warning";
  return "default";
}

/** Sort rank for status: playable/finished first, then work in progress, then planned. */
export function statusRank(status: string): number {
  const value = status.toLowerCase();
  if (
    value.includes("playable") ||
    value.includes("complete") ||
    value.includes("released")
  ) {
    return 0;
  }
  if (value.includes("progress")) return 1;
  if (value.includes("develop")) return 2;
  if (value.includes("pre-release")) return 3;
  if (value.includes("planned")) return 4;
  if (!value) return 6;
  return 5;
}

const PLATFORM_SHORT: Record<string, string> = {
  Windows: "Win",
  macOS: "Mac",
  Linux: "Linux",
  "Steam Deck": "Deck",
  "Nintendo Switch": "Switch",
  Android: "Android",
  iOS: "iOS",
};

/** Compact label for the card's target-platform badges. */
export function shortPlatform(platform: string): string {
  return PLATFORM_SHORT[platform] ?? platform;
}

export function initials(value: string): string {
  const words = value
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

const ACCENTS = [
  "var(--color-accent)",
  "var(--color-info)",
  "var(--color-warning)",
  "var(--color-success)",
  "var(--color-danger)",
  "var(--color-ingame)",
];

/** Deterministic accent token per platform, so sections feel colour-coded. */
export function platformAccent(platform: string): string {
  let hash = 0;
  for (let i = 0; i < platform.length; i += 1) {
    hash = (hash * 31 + platform.charCodeAt(i)) >>> 0;
  }
  return ACCENTS[hash % ACCENTS.length];
}

export function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

/** Catalog/repository date, formatted in the app's display language. */
export function formatDate(
  value: string | null | undefined,
  locale?: string,
): string | null {
  if (!value) return null;
  return formatLocaleDate(value, locale) || null;
}

export function firstRepoProject(project: PortProject) {
  return project.links.find((link) => link.kind !== "website") ?? project.links[0] ?? null;
}

/**
 * Extended catalog fields the backend worker is adding to `PortProject`
 * (optional, so older catalogs simply have none). Read through this local
 * view instead of touching `src/types/port.ts` from the ports page.
 */
export interface PortProjectExtended {
  updatedAt?: string | null;
  createdAt?: string | null;
  activityLabel?: string | null;
  readiness?: number | null;
  license?: string | null;
  forks?: number | null;
  screenshots?: string[] | null;
}

export function extendedProject(project: PortProject): PortProjectExtended {
  return project as PortProject & PortProjectExtended;
}

/** Newest catalog activity date for a project, when the backend provides one. */
export function projectUpdatedAt(project: PortProject): string | null {
  const ext = extendedProject(project);
  return ext.updatedAt || ext.createdAt || null;
}

export function projectCreatedAt(project: PortProject): string | null {
  return extendedProject(project).createdAt || null;
}

/** Parse a comma/semicolon separated language string into trimmed parts. */
export function parseLanguages(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Link kinds that mean "there is something to download here". */
const DOWNLOAD_KINDS = new Set(["releases", "release", "download", "magnet", "itch"]);

function linkKind(link: { kind: string; url?: string }): string {
  return String(link.kind ?? "").toLowerCase();
}

/** Strict downloadable check: a releases/download/magnet-style link exists. */
export function hasDownloadLink(project: PortProject): boolean {
  if ((project as { downloadsKnown?: boolean }).downloadsKnown) return true;
  return (project.links ?? []).some((link) => {
    const kind = linkKind(link);
    if (DOWNLOAD_KINDS.has(kind)) return true;
    return /^magnet:/i.test(link.url ?? "");
  });
}

/** Loose "has download" check for the quick filter: any link beyond a website. */
export function hasAnyRepoLink(project: PortProject): boolean {
  if (hasDownloadLink(project)) return true;
  return (project.links ?? []).some((link) => linkKind(link) !== "website");
}

/** Compact relative date: `today`, `5d ago`, `3mo ago`, `2y ago`. */
export function relativeUpdatedLabel(
  value: string | null | undefined,
  now: number = Date.now(),
): string | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return null;
  const diffMs = Math.max(0, now - time);
  const days = Math.floor(diffMs / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "1d ago";
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.max(1, Math.round(days / 30))}mo ago`;
  return `${Math.max(1, Math.round(days / 365))}y ago`;
}

/** Human-readable byte size for release assets / repo sizes. */
export function formatBytes(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value < 0) return null;
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && size >= 1024; i += 1) {
    size /= 1024;
    unit = units[i];
  }
  return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${unit}`;
}

/** `host/owner/repo` identity for a project's repo link, or its stable id. */
export function projectRepoKey(project: PortProject): string {
  const repo = (project.links ?? []).find((link) => {
    const kind = linkKind(link);
    return kind === "github" || kind === "gitlab";
  });
  if (repo?.url) {
    try {
      const url = new URL(repo.url);
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts.length >= 2) return `${url.hostname}/${parts[0]}/${parts[1]}`;
      return `${url.hostname}${url.pathname}`;
    } catch {
      /* fall through to the project id */
    }
  }
  return project.id;
}

/** ``owner/repo`` plus host kind, for building clone URLs. */
export function repoCoordinates(
  project: PortProject,
): { host: "github" | "gitlab"; owner: string; repo: string } | null {
  const repo = (project.links ?? []).find((link) => {
    const kind = linkKind(link);
    return kind === "github" || kind === "gitlab";
  });
  if (!repo?.url) return null;
  try {
    const url = new URL(repo.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return {
      host: url.hostname.endsWith("gitlab.com") || linkKind(repo) === "gitlab" ? "gitlab" : "github",
      owner: parts[0],
      repo: parts[1].replace(/\.git$/, ""),
    };
  } catch {
    return null;
  }
}
