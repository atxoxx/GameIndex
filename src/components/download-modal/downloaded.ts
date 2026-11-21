// "Already downloaded" detection for the download modal.
//
// The modal used to compare a release's title with the saved download's name
// character-by-character. Those are rarely identical ("Elden Ring [FitGirl
// Repack]" vs "Elden Ring (2022) [FitGirl Repack]"), so the badge almost never
// appeared. This module identifies the same content by stable signals first:
//
//   1. the library game id stamped on the download,
//   2. the torrent info hash carried by the magnet link,
//   3. the game name the download belongs to,
//   4. an exact normalised title match as the last resort.
import type { TorrentDownload } from "../../types/download";
import type { DisplayMatch } from "./types";

/** Words that turn "Game" into "Game 2" - a different game, not an edition.
 *  Years (1998, 2024) and version tags (v1) are deliberately not sequel marks. */
const SEQUEL_TOKEN = /^(?:[2-9]|10|ii|iii|iv|v|vi|vii|viii|ix|x)$/i;

const BTIH = /urn:btih:([a-z0-9]+)/i;

/** Lowercase alphanumeric words, used for tolerant comparisons. */
export function nameTokens(value: string | null | undefined): string[] {
  return (value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Flattened form used for exact title comparisons. */
export function normalizeName(value: string | null | undefined): string {
  return nameTokens(value).join(" ");
}

/** Extract a torrent info hash from a magnet (or infohash-looking) URI. */
export function infoHashFromUri(uri: string | null | undefined): string | null {
  if (!uri) return null;
  const match = uri.match(BTIH);
  return match ? match[1].toLowerCase() : null;
}

/**
 * True when a saved download name refers to the same game.
 *
 * The game's words must appear in order. "Elden Ring" matches "Elden Ring
 * (2022) [FitGirl Repack]" but not "Elden Ring 2", because the word after the
 * match is a sequel marker rather than edition/version noise.
 */
export function matchesGameName(
  downloadName: string | null | undefined,
  gameName: string | null | undefined,
): boolean {
  const game = nameTokens(gameName);
  const download = nameTokens(downloadName);
  if (game.length === 0 || download.length < game.length) return false;

  for (let start = 0; start <= download.length - game.length; start += 1) {
    let same = true;
    for (let i = 0; i < game.length; i += 1) {
      if (download[start + i] !== game[i]) {
        same = false;
        break;
      }
    }
    if (!same) continue;
    const next = download[start + game.length];
    if (next && SEQUEL_TOKEN.test(next)) continue;
    return true;
  }
  return false;
}

export interface DownloadedLookup {
  /** Is this release (or another release of the same game) already saved? */
  has(match: Pick<DisplayMatch, "title" | "matchTitle" | "infohash">): boolean;
}

/**
 * Index the finished downloads once per render pass. Only completed downloads
 * should be passed in: an in-flight release is not "already downloaded".
 */
export function buildDownloadedIndex(
  downloads: TorrentDownload[],
  identity: { gameId?: string | null; gameName?: string | null } = {},
): DownloadedLookup {
  const hashes = new Set<string>();
  const names = new Set<string>();
  const targetGameId = identity.gameId?.trim() || null;
  let gameDownloaded = false;

  for (const download of downloads) {
    if (targetGameId && download.gameId === targetGameId) {
      gameDownloaded = true;
    }
    if (download.name && matchesGameName(download.name, identity.gameName)) {
      gameDownloaded = true;
    }

    const hash =
      infoHashFromUri(download.magnetUri) ?? infoHashFromUri(download.sourceUri);
    if (hash) hashes.add(hash);

    const name = normalizeName(download.name);
    if (name) names.add(name);
  }

  return {
    has(match) {
      if (gameDownloaded) return true;

      const hash = match.infohash?.trim().toLowerCase();
      if (hash && hashes.has(hash)) return true;

      for (const title of [match.title, match.matchTitle]) {
        const normalized = normalizeName(title);
        if (normalized && names.has(normalized)) return true;
      }
      return false;
    },
  };
}
