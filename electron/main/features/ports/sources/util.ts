/** Small helpers shared by the site adapters. */
import type { PortLink, PortLinkKind } from "../../../../../src/types/port";

/** Run `fn` over `items` with at most `limit` promises in flight. */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: size }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** `19.4K` -> 19400, `1,234` -> 1234, `—` -> null. */
export function parseStarText(text: string | undefined | null): number | null {
  if (!text) return null;
  const match = text
    .replace(/\u00a0/g, " ")
    .replace(/,/g, "")
    .match(/([\d.]+)\s*([kKmM])?/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = (match[2] ?? "").toLowerCase();
  if (unit === "k") return Math.round(value * 1_000);
  if (unit === "m") return Math.round(value * 1_000_000);
  return Math.round(value);
}

/** Resolve an href against a site base URL. */
export function absoluteUrl(base: string, href: string | undefined | null): string {
  if (!href) return base;
  try {
    return new URL(href, base).toString();
  } catch {
    return base;
  }
}

/** Collapse whitespace. */
export function cleanText(value: string | undefined | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Classify a project link by host/path so the UI can pick an icon (and tell a
 * repository apart from a direct release/download page). Release paths win
 * over the repository host: `github.com/owner/repo/releases/...` is a release
 * page, not the repository itself.
 */
export function linkKindForUrl(url: string): PortLinkKind {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "website";
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (path.includes("/releases")) return "releases";
  if (host === "itch.io" || host.endsWith(".itch.io")) return "itch";
  if (host === "github.com" || host.endsWith(".github.com")) return "github";
  if (host === "gitlab.com" || host.endsWith(".gitlab.com")) return "gitlab";
  if (host.includes("moddb.com") || host.includes("indiedb.com")) return "download";
  if (
    (host === "sourceforge.net" || host.endsWith(".sourceforge.net")) &&
    (path.includes("download") || host.startsWith("download."))
  ) {
    return "download";
  }
  return "website";
}

/** True when any link points at a release/download page (incl. itch.io). */
export function hasDownloadLink(links: readonly PortLink[]): boolean {
  return links.some(
    (link) => link.kind === "releases" || link.kind === "download" || link.kind === "itch",
  );
}
