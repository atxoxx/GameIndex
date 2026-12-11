/**
 * Per-game Wine/Proton logs.
 *
 * The launcher this wave writes `<userData>/wine_logs/<gameId>.log`; Steam
 * launches drop `steam-<appid>.log` under `<userData>/wine_logs/<gameId>/`.
 * The reader shows whichever file was touched most recently, exactly like
 * `src-tauri/src/compatibility/wine.rs`.
 */
import fs from "node:fs";
import path from "node:path";
import { userDataPath } from "../../lib/paths";
import { getGame } from "../../state/libraryStore";
import type { WineLogResult } from "./types";

export function wineLogsRoot(): string {
  const dir = userDataPath("wine_logs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function wineLogPathForGame(gameId: string): string {
  return path.join(wineLogsRoot(), `${gameId}.log`);
}

export function steamWineLogDirForGame(gameId: string): string {
  const dir = path.join(wineLogsRoot(), gameId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function newestLogFile(dir: string): string | null {
  let best: { file: string; mtime: number } | null = null;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".log")) continue;
      const file = path.join(dir, entry.name);
      try {
        const mtime = fs.statSync(file).mtimeMs;
        if (!best || mtime > best.mtime) best = { file, mtime };
      } catch {
        /* vanished log */
      }
    }
  } catch {
    return null;
  }
  return best?.file ?? null;
}

export function getGameWineLogs(gameId: string): WineLogResult {
  const direct = wineLogPathForGame(gameId);
  const steamDir = steamWineLogDirForGame(gameId);
  const candidates = [direct, newestLogFile(steamDir)].filter(
    (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
  );

  let chosen: string | null = null;
  let chosenMtime = -1;
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      const mtime = fs.statSync(candidate).mtimeMs;
      if (mtime > chosenMtime) {
        chosen = candidate;
        chosenMtime = mtime;
      }
    } catch {
      /* missing candidate */
    }
  }

  if (!chosen) {
    // Point at where the next launch would write a log.
    const appId = getGame(gameId)?.steamAppId;
    const fallback =
      typeof appId === "number" && Number.isFinite(appId)
        ? path.join(steamDir, `steam-${appId}.log`)
        : direct;
    return {
      gameId,
      logContent: "",
      exists: false,
      lastModified: null,
      sizeBytes: 0,
      logPath: fallback,
    };
  }

  try {
    const stat = fs.statSync(chosen);
    // Cap the IPC payload; a runaway Proton log must not stall the renderer.
    const MAX = 8 * 1024 * 1024;
    const length = Math.min(stat.size, MAX);
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(chosen, "r");
    try {
      fs.readSync(fd, buffer, 0, length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const content = buffer.toString("utf8");
    return {
      gameId,
      logContent:
        stat.size > MAX
          ? `${content}\n\n[GameIndex] Log truncated at 8 MiB (file is ${stat.size} bytes).`
          : content,
      exists: true,
      lastModified: Math.floor(stat.mtimeMs),
      sizeBytes: stat.size,
      logPath: chosen,
    };
  } catch (error) {
    throw new Error(
      `Could not read the Wine log: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Where a scanned log file lives: the per-game direct file, or a Steam/Proton log inside the per-game folder. */
export type WineLogSource = "direct" | "steam";

/** One row of the cross-game launch-log browser (metadata only, no content). */
export interface WineLogSummary {
  /** Library game id derived from the path, when recognisable. */
  gameId: string | null;
  /** Library title for `gameId`, or null for orphaned logs whose game is gone. */
  gameTitle: string | null;
  fileName: string;
  /** Absolute path — the handle `readWineLog` validates before opening. */
  logPath: string;
  sizeBytes: number;
  /** Epoch milliseconds (file mtime). */
  lastModified: number;
  source: WineLogSource;
}

/** Capped preview of one log file, returned by `readWineLog`. */
export interface WineLogPreview {
  gameId: string | null;
  gameTitle: string | null;
  logContent: string;
  exists: boolean;
  /** True when the file is larger than the preview cap and `logContent` was cut. */
  truncated: boolean;
  lastModified: number | null;
  sizeBytes: number;
  logPath: string;
  source: WineLogSource;
}

/** Preview cap for the settings log browser: enough to diagnose, small enough to render in a plain pane. */
export const MAX_WINE_LOG_PREVIEW_BYTES = 1024 * 1024;

const DEFAULT_WINE_LOG_LIST_LIMIT = 100;
const MAX_WINE_LOG_LIST_LIMIT = 200;

function clampListLimit(limit?: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_WINE_LOG_LIST_LIMIT;
  return Math.min(MAX_WINE_LOG_LIST_LIMIT, Math.max(1, Math.floor(limit)));
}

function resolveGameTitle(gameId: string, cache: Map<string, string | null>): string | null {
  if (cache.has(gameId)) return cache.get(gameId) ?? null;
  let title: string | null = null;
  try {
    const game = getGame(gameId);
    const name = game?.displayName?.trim() || game?.name?.trim();
    title = name ? name : null;
  } catch {
    title = null;
  }
  cache.set(gameId, title);
  return title;
}

interface WineLogCandidate {
  file: string;
  gameId: string;
  source: WineLogSource;
}

/**
 * List recent Wine/Proton logs across every game, newest first.
 *
 * Scans the same locations the per-game reader uses — direct
 * `<wine_logs>/<gameId>.log` files and `<wine_logs>/<gameId>/*.log` Steam
 * folders — stat-ing each candidate asynchronously and returning at most
 * `limit` entries (default 100, hard-capped at 200). Vanished files are
 * skipped silently; a missing logs root yields an empty list.
 */
export async function listAllWineLogs(limit?: number): Promise<WineLogSummary[]> {
  const root = wineLogsRoot();
  const entries = await fs.promises
    .readdir(root, { withFileTypes: true })
    .catch(() => null);
  if (!entries) return [];

  const candidates: WineLogCandidate[] = [];
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".log")) {
      candidates.push({
        file: path.join(root, entry.name),
        gameId: entry.name.slice(0, -".log".length),
        source: "direct",
      });
    } else if (entry.isDirectory()) {
      const children = await fs.promises
        .readdir(path.join(root, entry.name), { withFileTypes: true })
        .catch(() => null);
      if (!children) continue;
      for (const child of children) {
        if (!child.isFile() || !child.name.toLowerCase().endsWith(".log")) continue;
        candidates.push({
          file: path.join(root, entry.name, child.name),
          gameId: entry.name,
          source: "steam",
        });
      }
    }
  }

  const statted = await Promise.all(
    candidates.map(async (candidate) => {
      try {
        const stat = await fs.promises.stat(candidate.file);
        if (!stat.isFile()) return null;
        return { ...candidate, sizeBytes: stat.size, lastModified: Math.floor(stat.mtimeMs) };
      } catch {
        return null;
      }
    }),
  );
  const found = statted
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => b.lastModified - a.lastModified || a.file.localeCompare(b.file));

  const titleCache = new Map<string, string | null>();
  return found.slice(0, clampListLimit(limit)).map((entry) => ({
    gameId: entry.gameId || null,
    gameTitle: entry.gameId ? resolveGameTitle(entry.gameId, titleCache) : null,
    fileName: path.basename(entry.file),
    logPath: entry.file,
    sizeBytes: entry.sizeBytes,
    lastModified: entry.lastModified,
    source: entry.source,
  }));
}

/**
 * Read a capped preview of one log previously returned by `listAllWineLogs`.
 *
 * The requested path must resolve inside the Wine logs root and end in
 * `.log`, so the settings browser can never be pointed at arbitrary files.
 * Missing files come back as an empty, `exists: false` preview (the file may
 * have been cleared between listing and reading); oversized files are cut at
 * `MAX_WINE_LOG_PREVIEW_BYTES` with a truncation note appended.
 */
export async function readWineLog(requestedPath: string): Promise<WineLogPreview> {
  const root = path.resolve(wineLogsRoot());
  const resolved = path.resolve(requestedPath);
  const relative = path.relative(root, resolved);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Refusing to read a log outside the Wine logs folder: ${requestedPath}`);
  }
  if (!resolved.toLowerCase().endsWith(".log")) {
    throw new Error(`Refusing to read a non-log file: ${requestedPath}`);
  }

  const parent = path.dirname(relative);
  const source: WineLogSource = parent === "." ? "direct" : "steam";
  const gameId =
    parent === "."
      ? path.basename(relative).slice(0, -".log".length)
      : parent.split(path.sep)[0];
  const titleCache = new Map<string, string | null>();
  const identity = {
    gameId: gameId || null,
    gameTitle: gameId ? resolveGameTitle(gameId, titleCache) : null,
    logPath: resolved,
    source,
  };

  const stat = await fs.promises.stat(resolved).catch(() => null);
  if (!stat) {
    return {
      ...identity,
      logContent: "",
      exists: false,
      truncated: false,
      lastModified: null,
      sizeBytes: 0,
    };
  }
  if (!stat.isFile()) {
    throw new Error(`Not a log file: ${requestedPath}`);
  }

  const length = Math.min(stat.size, MAX_WINE_LOG_PREVIEW_BYTES);
  const buffer = Buffer.alloc(length);
  const handle = await fs.promises.open(resolved, "r");
  let bytesRead = 0;
  try {
    ({ bytesRead } = await handle.read({ buffer, offset: 0, length, position: 0 }));
  } finally {
    await handle.close();
  }
  const truncated = stat.size > MAX_WINE_LOG_PREVIEW_BYTES;
  const content = buffer.subarray(0, bytesRead).toString("utf8");
  return {
    ...identity,
    logContent: truncated
      ? `${content}\n\n[GameIndex] Log preview truncated at ${MAX_WINE_LOG_PREVIEW_BYTES} bytes (file is ${stat.size} bytes). Open the full file for the complete log.`
      : content,
    exists: true,
    truncated,
    lastModified: Math.floor(stat.mtimeMs),
    sizeBytes: stat.size,
  };
}

export function clearGameWineLogs(gameId: string): void {
  const direct = wineLogPathForGame(gameId);
  try {
    fs.rmSync(direct, { force: true });
  } catch (error) {
    throw new Error(
      `Could not clear the Wine log: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const steamDir = path.join(wineLogsRoot(), gameId);
  try {
    fs.rmSync(steamDir, { recursive: true, force: true });
  } catch (error) {
    throw new Error(
      `Could not clear the Steam Proton log folder: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
