import { useEffect, useState, type RefObject } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

import { toWebviewAssetUrl } from "../../utils/artworkUrl";
import type { WebGameSummary } from "../../types/webgames";
import { useReveal } from "../../pages/ports/usePortCover";

/**
 * Disk-backed cover cache for the web-game grid.
 *
 * Portal covers are hot-linked remote images. Painting them straight from the
 * network is fine for the first paint, but a grid of scrolling cards re-requests
 * the same handful of art URLs on every mount. The main process can mirror one
 * cover to disk (`cache_webgame_cover`), so each card paints its remote URL
 * immediately and swaps to the local asset once that command answers.
 *
 * Work is lazy: the queue only starts once `useReveal` reports the card is near
 * the viewport, and at most four commands run at a time so a fast scroll cannot
 * flood IPC. Results live in a module LRU (~400 URLs) for the session; the main
 * process additionally caches the files across restarts.
 */

/** `string` = local asset URL, `null` = asked, portal art cannot be cached. */
type CoverEntry = string | null;

const COVERS_MAX = 400;
const MAX_CONCURRENT = 4;

const covers = new Map<string, CoverEntry>();
const inflight = new Map<string, Promise<CoverEntry>>();

interface Job {
  url: string;
  resolve: (entry: CoverEntry) => void;
}

const queue: Job[] = [];
let active = 0;

/** Insert or refresh an entry as the most recently used one. */
function touchCover(url: string, entry: CoverEntry): void {
  covers.delete(url);
  covers.set(url, entry);
  while (covers.size > COVERS_MAX) {
    const oldest = covers.keys().next();
    if (oldest.done) break;
    covers.delete(oldest.value);
  }
}

/** Cached entry marked as recently used; `undefined` when never asked. */
function readCover(url: string): CoverEntry | undefined {
  if (!covers.has(url)) return undefined;
  const entry = covers.get(url);
  covers.delete(url);
  covers.set(url, entry ?? null);
  return entry;
}

/**
 * Turn the absolute path returned by the main process into a URL the webview
 * can load. Values that already are webview URLs are kept as-is.
 */
function toLocalCoverUrl(path: string): string {
  const trimmed = path.trim();
  if (
    trimmed.startsWith("data:") ||
    trimmed.startsWith("giasset:") ||
    trimmed.startsWith("asset:") ||
    trimmed.startsWith("asset.localhost/") ||
    /^https?:\/\//i.test(trimmed)
  ) {
    return trimmed;
  }
  return trimmed.startsWith("file://") ? toWebviewAssetUrl(trimmed) : convertFileSrc(trimmed);
}

function pump(): void {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const job = queue.shift();
    if (!job) return;
    active += 1;
    invoke<string | null>("cache_webgame_cover", { url: job.url })
      .then((path) => {
        const entry = path && path.trim() ? toLocalCoverUrl(path) : null;
        // Remember a hit and a definitive "nothing to cache" alike.
        touchCover(job.url, entry);
        inflight.delete(job.url);
        job.resolve(entry);
      })
      .catch(() => {
        // A rejected command (not shipped yet, IPC busy, disk error) is not a
        // result: keep the remote cover and leave the URL out of the LRU so a
        // later reveal retries it instead of pinning the failure for a session.
        inflight.delete(job.url);
        job.resolve(null);
      })
      .finally(() => {
        active -= 1;
        pump();
      });
  }
}

/**
 * Ask for a locally cached copy of one cover. Resolves with the asset URL, or
 * `null` when the main process could not cache it (the caller keeps the remote
 * URL). Concurrent requests for the same URL share one queue entry.
 */
export function requestWebGameCover(url: string): Promise<CoverEntry> {
  const key = url.trim();
  if (!key) return Promise.resolve(null);
  const cached = readCover(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inflight.get(key);
  if (pending) return pending;
  const promise = new Promise<CoverEntry>((resolve) => {
    queue.push({ url: key, resolve });
    pump();
  });
  inflight.set(key, promise);
  return promise;
}

/** Cached cover for a URL, for a card that remounts inside the session. */
export function peekWebGameCover(url: string): CoverEntry | undefined {
  return readCover(url.trim());
}

export interface WebGameCover {
  /** Attach to the card wrapper so the queue waits for viewport proximity. */
  ref: RefObject<HTMLDivElement | null>;
  /** Local asset URL when cached, otherwise the remote `coverUrl`. */
  coverUrl: string | null;
}

/**
 * Cover source for one web-game card: remote art immediately, local art as
 * soon as the disk cache answers. Cards below the fold never queue anything
 * until they are scrolled near the viewport.
 */
export function useWebGameCover(
  game: Pick<WebGameSummary, "coverUrl"> | null | undefined,
): WebGameCover {
  const remote = game?.coverUrl?.trim() || null;
  const { ref, revealed } = useReveal<HTMLDivElement>();

  const [local, setLocal] = useState<string | null>(() =>
    remote ? peekWebGameCover(remote) ?? null : null,
  );

  useEffect(() => {
    if (!remote) {
      setLocal(null);
      return;
    }
    const cached = peekWebGameCover(remote);
    if (cached !== undefined) {
      setLocal(cached);
      return;
    }
    // A different game's cover: fall back to its remote art right away.
    setLocal(null);
    if (!revealed) return;
    let mounted = true;
    void requestWebGameCover(remote).then((entry) => {
      if (!mounted) return;
      // Keep the remote URL when the disk cache failed.
      setLocal(entry);
    });
    return () => {
      mounted = false;
    };
  }, [remote, revealed]);

  return { ref, coverUrl: local ?? remote };
}
