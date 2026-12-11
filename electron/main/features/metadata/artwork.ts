/**
 * Disk-backed artwork storage and asset URLs.
 *
 * Ported from `media.rs` / `db/artwork.rs`. Artwork lives outside the
 * library document under `<userData>/artwork/<game-id>/` and is exposed to
 * the renderer through a `file://` URL, which the renderer then converts to
 * the `giasset://` protocol itself (`toWebviewAssetUrl` → `convertFileSrc`).
 */
import { app, nativeImage } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { userDataPath } from "../../lib/paths";
import { httpBuffer } from "../../lib/http";
import { yieldToEventLoop } from "../../lib/concurrency";
import { runImageDecode } from "../media/imageDecodeQueue";
import { getGame, patchGameRecord } from "../../state/libraryStore";
import { percentDecodeArtworkUrl } from "../media/artworkScan";
import {
  artworkThumbExtension,
  artworkThumbFileName,
  artworkThumbMetaFileName,
  artworkThumbPrefix,
  isGeneratedArtworkFile,
} from "../media/artworkFiles";
import { copyFileAtomic, writeFileAtomic } from "../media/atomicFile";
import type {
  DeleteGameArtworkResult,
  GameArtworkFile,
  GameArtworkSlot,
} from "../../../../src/types/artwork";

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Slots the renderer may store a picked file into. */
const VALID_ARTWORK_SLOTS = new Set(["icon", "cover", "hero", "banner", "logo"]);

// Artwork and capture derivatives share one bounded native-image queue (see
// `features/media/imageDecodeQueue.ts`); GIF/WebP/APNG artwork is copied rather
// than decoded so it keeps animating.

export function artworkRoot(): string {
  return userDataPath("artwork");
}

export function safeArtworkComponent(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function extensionFromUrl(url: string): string {
  const clean = url.split("?")[0].toLowerCase();
  const match = clean.match(/\.(png|jpe?g|webp|gif|ico|avif)$/);
  if (!match) return "jpg";
  return match[1] === "jpeg" ? "jpg" : match[1];
}

/** `artwork_asset_url` — only resolves files that actually exist. */
export function artworkAssetUrl(relativePath: string): string {
  const relative = relativePath.replace(/^[/\\]+/, "");
  const absolute = path.join(app.getPath("userData"), relative);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
    throw new Error("Artwork file not found — re-download the artwork for this game.");
  }
  return pathToFileURL(absolute).toString();
}

interface ThumbSpec {
  width: number;
  height: number;
}

function thumbSpec(slot: string): ThumbSpec | null {
  if (slot === "cover") return { width: 300, height: 450 };
  if (slot === "banner" || slot === "hero") return { width: 720, height: 405 };
  return null;
}

function thumbDirectory(gameId: string): string {
  return path.join(app.getPath("userData"), "artwork", safeArtworkComponent(gameId));
}

interface ThumbMeta {
  sourceSize: number;
  sourceMtimeMs: number;
  file: string;
}

async function readThumbMeta(file: string): Promise<ThumbMeta | null> {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, "utf8")) as Partial<ThumbMeta>;
    if (
      typeof parsed.sourceSize !== "number" ||
      typeof parsed.sourceMtimeMs !== "number" ||
      typeof parsed.file !== "string"
    ) {
      return null;
    }
    return {
      sourceSize: parsed.sourceSize,
      sourceMtimeMs: parsed.sourceMtimeMs,
      file: parsed.file,
    };
  } catch {
    return null;
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    return (await fsp.stat(file)).isFile();
  } catch {
    return false;
  }
}

/** Remove every generated sibling of `slot` except the file just written. */
async function removeStaleThumbSiblings(
  directory: string,
  safeSlot: string,
  keepName: string,
): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  const prefix = artworkThumbPrefix(safeSlot);
  const stale = entries
    .filter(
      (entry) =>
        entry.isFile() && entry.name !== keepName && entry.name.startsWith(prefix),
    )
    .map((entry) => path.join(directory, entry.name));
  await Promise.all(
    stale.map((file) => fsp.rm(file, { force: true }).catch(() => undefined)),
  );
}

/** Read the first bytes of a file without loading the whole image. */
function readHead(file: string, length = 8192): Buffer {
  const handle = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(handle, buffer, 0, length, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(handle);
  }
}

/**
 * True when the file carries more than one frame: GIF, APNG (an `acTL` chunk)
 * or an animated WebP (`ANIM`/`ANMF` chunk).
 *
 * `nativeImage` decodes only the first frame, so running these through the
 * thumbnail downscaler silently turned a community animated cover into a
 * still image everywhere a card requested `_thumb.webp`.
 */
export function isAnimatedImageFile(file: string): boolean {
  try {
    const head = readHead(file);
    if (head.length < 12) return false;
    const ascii = head.toString("latin1");
    if (ascii.startsWith("GIF8")) return true;
    if (head.subarray(0, 8).equals(PNG_SIGNATURE)) {
      return head.includes("acTL");
    }
    if (ascii.startsWith("RIFF") && head.subarray(8, 12).toString("latin1") === "WEBP") {
      return head.includes("ANIM") || head.includes("ANMF");
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Build the derivative for one artwork file.
 *
 * The extension always describes the bytes: GIF/WebP sources are copied
 * verbatim (so they stay animated and stay real GIF/WebP), APNGs are copied
 * as `.png`, and every other static source is downscaled and encoded as PNG.
 *
 * A small sidecar records the source size/mtime the derivative was built
 * from. A source rewrite invalidates the derivative even when the file name
 * did not change; the previous sibling (including a legacy `_thumb.webp`) is
 * removed once the replacement is in place.
 */
async function generateThumbnail(
  absoluteArtwork: string,
  gameId: string,
  slot: string,
): Promise<boolean> {
  const spec = thumbSpec(slot);
  if (!spec) return false;

  const safeSlot = safeArtworkComponent(slot);
  const directory = thumbDirectory(gameId);
  const sourceExt = path.extname(absoluteArtwork);
  const derivativeExt = artworkThumbExtension(sourceExt);
  const fileName = artworkThumbFileName(safeSlot, sourceExt);
  // Unsupported formats (ICO/AVIF, …) deliberately get no derivative; the
  // renderer URL helper returns null for the same set.
  if (!derivativeExt || !fileName) return false;
  const destination = path.join(directory, fileName);
  const metaPath = path.join(directory, artworkThumbMetaFileName(safeSlot));

  let sourceStat: fs.Stats;
  try {
    sourceStat = await fsp.stat(absoluteArtwork);
  } catch {
    return false;
  }
  if (!sourceStat.isFile()) return false;
  const sourceMtimeMs = Math.trunc(sourceStat.mtimeMs);

  const meta = await readThumbMeta(metaPath);
  if (
    meta &&
    meta.file === fileName &&
    meta.sourceSize === sourceStat.size &&
    meta.sourceMtimeMs === sourceMtimeMs &&
    (await fileExists(destination))
  ) {
    return false;
  }

  const copyVerbatim =
    derivativeExt === "gif" || derivativeExt === "webp" || isAnimatedImageFile(absoluteArtwork);

  try {
    if (copyVerbatim) {
      // Real GIF/WebP/APNG bytes, under the matching extension.
      await copyFileAtomic(absoluteArtwork, destination);
    } else {
      const image = nativeImage.createFromPath(absoluteArtwork);
      if (image.isEmpty()) return false;
      const size = image.getSize();
      if (size.width <= 0 || size.height <= 0) return false;
      const scale = Math.min(1, spec.width / size.width, spec.height / size.height);
      const resized =
        scale < 1
          ? image.resize({
              width: Math.max(1, Math.round(size.width * scale)),
              height: Math.max(1, Math.round(size.height * scale)),
              quality: "good",
            })
          : image;
      const bytes = resized.toPNG();
      if (!bytes.length) return false;
      await writeFileAtomic(destination, bytes);
    }

    await removeStaleThumbSiblings(directory, safeSlot, fileName);
    await writeFileAtomic(
      metaPath,
      JSON.stringify({ sourceSize: sourceStat.size, sourceMtimeMs, file: fileName }),
    );
    return true;
  } catch (error) {
    console.warn(`[metadata] thumbnail failed for ${gameId}/${slot}:`, error);
    return false;
  }
}

/**
 * Queue thumbnail generation for one artwork file. Callers get `true` when a
 * derivative was (re)written and `false` when it was already current or could
 * not be produced; a failed derivative never rejects the artwork write.
 */
export function ensureArtworkThumbnail(
  absoluteArtwork: string,
  gameId: string,
  slot: string,
): Promise<boolean> {
  return runImageDecode(() => generateThumbnail(absoluteArtwork, gameId, slot));
}

/** Store bytes at the canonical slot path and return the relative path. */
async function storeBytes(
  gameId: string,
  slot: string,
  bytes: Buffer,
  extension: string,
): Promise<string> {
  const safeGame = safeArtworkComponent(gameId);
  const safeSlot = safeArtworkComponent(slot);
  const relative = `artwork/${safeGame}/${safeSlot}.${extension}`;
  const absolute = path.join(app.getPath("userData"), relative);
  await writeFileAtomic(absolute, bytes);
  await ensureArtworkThumbnail(absolute, gameId, slot);
  return relative;
}

/** `download_image` — data URL for a remote image, or `null` on failure. */
export async function downloadImageAsDataUrl(url: string): Promise<string | null> {
  try {
    const response = await httpBuffer(url, {
      timeoutMs: 20_000,
      retries: 1,
      headers: { Accept: "image/*,*/*;q=0.8" },
    });
    if (response.byteLength > MAX_IMAGE_BYTES) return null;
    const clean = url.split("?")[0].toLowerCase();
    const extension = extensionFromUrl(clean);
    const mime = extension === "jpg" ? "image/jpeg" : `image/${extension}`;
    return `data:${mime};base64,${response.toString("base64")}`;
  } catch {
    return null;
  }
}

/** `download_artwork` — fetch and persist a slot, returning its relative path. */
export async function downloadArtwork(
  gameId: string,
  slot: string,
  url: string,
): Promise<string | null> {
  try {
    const bytes = await httpBuffer(url, {
      timeoutMs: 20_000,
      retries: 1,
      headers: { Accept: "image/*,*/*;q=0.8" },
    });
    if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) return null;
    return storeBytes(gameId, slot, bytes, extensionFromUrl(url));
  } catch {
    return null;
  }
}

const STORED_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "ico", "jfif", "avif"]);

function storedExtensionFor(filePath: string): string {
  const extension = path.extname(filePath).replace(/^\./, "").toLowerCase();
  if (!STORED_IMAGE_EXTENSIONS.has(extension)) return "jpg";
  return extension === "jpeg" ? "jpg" : extension;
}

/**
 * `store_artwork_file` - copy a user-picked local image into the store.
 *
 * The file is read and written asynchronously inside a bounded write queue
 * (see `commands/metadata.ts`); the only synchronous step left is the
 * one-image decode in the shared derivative queue. The 32 MiB cap matches
 * `download_artwork`.
 */
export async function storeArtworkFile(
  gameId: string,
  slot: string,
  filePath: string,
): Promise<string | null> {
  if (!gameId || !slot || !filePath) return null;
  if (!VALID_ARTWORK_SLOTS.has(slot)) {
    throw new Error(
      `Unknown artwork slot "${slot}" — expected one of ${[...VALID_ARTWORK_SLOTS].join(", ")}.`,
    );
  }
  try {
    const stats = await fsp.stat(filePath);
    if (!stats.isFile() || stats.size > MAX_IMAGE_BYTES) return null;
    const bytes = await fsp.readFile(filePath);
    return await storeBytes(gameId, slot, bytes, storedExtensionFor(filePath));
  } catch {
    return null;
  }
}

const ARTWORK_IMAGE_EXT = /\.(jpe?g|png|webp|gif|ico|avif)$/i;

/** Canonical slot for a stored file stem (`banner` is written as `hero`). */
export function artworkSlotForFile(fileName: string): GameArtworkSlot | null {
  const stem = fileName.replace(/\.[^.]+$/, "").toLowerCase();
  if (stem === "banner") return "hero";
  if (stem === "cover" || stem === "hero" || stem === "logo" || stem === "icon") {
    return stem;
  }
  return null;
}

const ARTWORK_URL_FIELDS: {
  field: string;
  sourceField?: string;
  slot: GameArtworkSlot;
}[] = [
  { field: "coverArtUrl", sourceField: "coverSourceUrl", slot: "cover" },
  { field: "iconUrl", slot: "icon" },
  { field: "bannerUrl", slot: "hero" },
  { field: "logoUrl", sourceField: "logoSourceUrl", slot: "logo" },
];

/** True when a stored artwork URL points at this exact absolute file. */
function artworkUrlPointsAt(
  record: Record<string, unknown>,
  field: string,
  absoluteLower: string,
): boolean {
  const value = record[field];
  if (typeof value !== "string" || !value) return false;
  const decoded = percentDecodeArtworkUrl(value).replace(/\\/g, "/").toLowerCase();
  return decoded.includes(absoluteLower);
}

function referencedArtworkFields(
  game: ReturnType<typeof getGame>,
  absolute: string,
): { field: string; sourceField?: string; slot: GameArtworkSlot }[] {
  if (!game) return [];
  const record = game as unknown as Record<string, unknown>;
  const absoluteLower = absolute.replace(/\\/g, "/").toLowerCase();
  return ARTWORK_URL_FIELDS.filter((entry) =>
    artworkUrlPointsAt(record, entry.field, absoluteLower),
  );
}

/**
 * Decoded artwork URLs of one game, computed once for a whole directory
 * listing. `referencedArtworkFields` would otherwise percent-decode the same
 * four URLs again for every file in the folder.
 */
function referencedArtworkUrls(game: ReturnType<typeof getGame>): string[] {
  if (!game) return [];
  const record = game as unknown as Record<string, unknown>;
  const urls: string[] = [];
  for (const entry of ARTWORK_URL_FIELDS) {
    const value = record[entry.field];
    if (typeof value !== "string" || !value) continue;
    urls.push(percentDecodeArtworkUrl(value).replace(/\\/g, "/").toLowerCase());
  }
  return urls;
}

interface ArtworkRoot {
  key: string;
  dir: string;
  location: "current" | "legacy";
}

/** The current store plus the pre-Electron artwork folders that legacy game
 *  rows still reference. Keys are stable so the renderer can delete a file
 *  without ever sending an absolute path. */
async function artworkRoots(): Promise<ArtworkRoot[]> {
  const roots: ArtworkRoot[] = [
    { key: "current", dir: artworkRoot(), location: "current" },
  ];
  const appData = app.getPath("appData");
  const currentRoot = path.resolve(artworkRoot());
  const samePath = (a: string, b: string): boolean =>
    process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  const legacyNames = ["com.gameindex.app", "GameIndex"];
  const isDirectory = await Promise.all(
    legacyNames.map(async (name) => {
      const dir = path.join(appData, name, "artwork");
      // On Windows `%APPDATA%\GameIndex` and `...\gameindex` are the same folder
      // as the current store, only cased differently.
      if (samePath(path.resolve(dir), currentRoot)) return false;
      try {
        return (await fsp.stat(dir)).isDirectory();
      } catch {
        return false;
      }
    }),
  );
  legacyNames.forEach((name, index) => {
    if (isDirectory[index]) {
      roots.push({
        key: name,
        dir: path.join(appData, name, "artwork"),
        location: "legacy",
      });
    }
  });
  return roots;
}

function artworkFileKey(root: ArtworkRoot, safeGame: string, fileName: string): string {
  return root.location === "current"
    ? `artwork/${safeGame}/${fileName}`
    : `legacy/${root.key}/${safeGame}/${fileName}`;
}

function resolveArtworkFileKey(
  roots: ArtworkRoot[],
  fileKey: string,
): { root: ArtworkRoot; safeGame: string; fileName: string } | null {
  const normalized = String(fileKey ?? "").replace(/\\/g, "/");
  const parts = normalized.split("/");
  if (parts[0] === "artwork" && parts.length === 3) {
    const current = roots.find((root) => root.location === "current");
    return current ? { root: current, safeGame: parts[1], fileName: parts[2] } : null;
  }
  if (parts[0] === "legacy" && parts.length === 4) {
    const root = roots.find((entry) => entry.key === parts[1] && entry.location === "legacy");
    return root ? { root, safeGame: parts[2], fileName: parts[3] } : null;
  }
  return null;
}

/**
 * Every artwork file currently stored for one game.
 *
 * Generated derivatives (`_thumb.<ext>`) and their metadata sidecars are hidden
 * by default: they are a cache, not a user choice, and deleting the full-size
 * file removes them with it.
 */
export async function listGameArtwork(gameId: string): Promise<GameArtworkFile[]> {
  const safeGame = safeArtworkComponent(gameId);
  const game = getGame(gameId);
  const referencedUrls = referencedArtworkUrls(game);

  // Roots are independent folders; `Promise.all` keeps their order in the
  // concatenated result, and the final sort below is unchanged.
  const perRoot = await Promise.all(
    (await artworkRoots()).map(async (root): Promise<GameArtworkFile[]> => {
      const gameDir = path.join(root.dir, safeGame);
      const entries = await fsp.readdir(gameDir, { withFileTypes: true }).catch(() => []);
      const files: GameArtworkFile[] = [];
      for (const entry of entries) {
        if (!entry.isFile() || !ARTWORK_IMAGE_EXT.test(entry.name)) continue;
        if (isGeneratedArtworkFile(entry.name)) continue;
        const absolute = path.join(gameDir, entry.name);
        let stat: fs.Stats;
        try {
          stat = await fsp.stat(absolute);
          if (!stat.isFile()) continue;
        } catch {
          continue;
        }
        const absoluteLower = absolute.replace(/\\/g, "/").toLowerCase();
        files.push({
          fileKey: artworkFileKey(root, safeGame, entry.name),
          fileName: entry.name,
          slot: artworkSlotForFile(entry.name),
          thumbnail: false,
          sizeBytes: stat.size,
          modifiedAt: Math.floor(stat.mtimeMs / 1000),
          url: pathToFileURL(absolute).toString(),
          referenced: referencedUrls.some((url) => url.includes(absoluteLower)),
          location: root.location,
        });
      }
      return files;
    }),
  );
  const out = perRoot.flat();
  out.sort((a, b) => b.modifiedAt - a.modifiedAt || a.fileName.localeCompare(b.fileName));
  return out;
}

/**
 * Delete one stored artwork file and clear any game column that referenced it.
 *
 * The relative path is anchored to this game's artwork folder, so a stale
 * renderer list cannot remove another game's file. Deleting a full-size image
 * also removes every generated sibling (current `_thumb.<ext>`, its metadata
 * sidecar, and a legacy `_thumb.webp`).
 */
export async function deleteGameArtwork(
  gameId: string,
  fileKey: string,
): Promise<DeleteGameArtworkResult> {
  const safeGame = safeArtworkComponent(gameId);
  const roots = await artworkRoots();
  const resolved = resolveArtworkFileKey(roots, fileKey);
  if (!resolved || resolved.safeGame !== safeGame) {
    throw new Error("That file does not belong to this game's artwork folder.");
  }
  const { root, fileName } = resolved;
  if (
    !fileName ||
    fileName !== path.basename(fileName) ||
    fileName.includes("/") ||
    fileName.includes("\\") ||
    fileName.includes("..")
  ) {
    throw new Error("Invalid artwork file name.");
  }

  const gameDir = path.resolve(root.dir, safeGame);
  const absolute = path.resolve(gameDir, fileName);
  if (!absolute.startsWith(`${gameDir}${path.sep}`)) {
    throw new Error("Invalid artwork file path.");
  }

  const game = getGame(gameId);
  const patch: Record<string, string> = {};
  const cleared = new Set<GameArtworkSlot>();
  for (const entry of referencedArtworkFields(game, absolute)) {
    patch[entry.field] = "";
    if (entry.sourceField) patch[entry.sourceField] = "";
    cleared.add(entry.slot);
  }
  if (Object.keys(patch).length > 0) patchGameRecord(gameId, patch);

  let freedBytes = 0;
  let deleted = false;
  const remove = async (file: string): Promise<void> => {
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile()) return;
      await fsp.unlink(file);
      freedBytes += stat.size;
      deleted = true;
    } catch {
      /* already gone or locked */
    }
  };
  await remove(absolute);

  // Remove the derivative for the file's stem, including legacy naming and
  // the metadata sidecar. A generated file itself has no source, so only
  // explicit user files trigger sibling cleanup.
  if (!isGeneratedArtworkFile(fileName)) {
    const directory = path.dirname(absolute);
    const prefix = artworkThumbPrefix(fileName.replace(/\.[^.]+$/, ""));
    const entries = await fsp.readdir(directory, { withFileTypes: true }).catch(() => []);
    const siblings = entries
      .filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
      .map((entry) => path.join(directory, entry.name));
    await Promise.all(siblings.map((file) => remove(file)));
  }

  return { deleted, freedBytes, clearedSlots: [...cleared] };
}

/** `ensure_artwork_thumbnails` — backfill missing thumbnails, return the count. */
export async function ensureArtworkThumbnails(): Promise<number> {
  const root = artworkRoot();
  let written = 0;
  let games: fs.Dirent[];
  try {
    games = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const game of games) {
    if (!game.isDirectory()) continue;
    const gameDir = path.join(root, game.name);
    let files: fs.Dirent[];
    try {
      files = await fsp.readdir(gameDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.isFile()) continue;
      const match = file.name.match(/^(cover|banner|hero)\.([a-z0-9]+)$/i);
      if (!match) continue;
      if (await ensureArtworkThumbnail(path.join(gameDir, file.name), game.name, match[1].toLowerCase())) {
        written += 1;
      }
      // Thumbnail work is serialised on the shared image-decode queue; yielding
      // between files additionally lets IPC, timers and painting run.
      await yieldToEventLoop();
    }
  }
  return written;
}
