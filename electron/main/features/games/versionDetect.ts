/**
 * Installed game-version detection.
 *
 * Order (every step is best-effort and detection never throws):
 *   GOG manifest → Steam / Epic / Xbox / itch store manifests → direct exe
 *   (PE version resource) → folder manifests (+ `resources/app.asar`) →
 *   macOS `.app` plist → scored candidate exes → ELF GNU build-id.
 *
 * PE reads are async (offset reads on a `FileHandle`) and cached per path,
 * validated by `stat` (size + mtimeMs) on every call so a patched binary is
 * re-read instead of serving a stale version.
 */
import fs from "node:fs";
import path from "node:path";
import { readEpicManifests } from "../stores/epic";
import { steamManifestPaths } from "../stores/steam";
import { parseAppManifest } from "../stores/vdf";

export interface DetectedVersion {
  version: string;
  source: string;
  kind: "marketing" | "build";
  confidence: "high" | "medium" | "low";
  fingerprint?: string;
}

export type DetectVersionQuery = {
  [key: string]: unknown;
  installDir?: string | undefined;
  install_dir?: string | undefined;
  sizeRootPath?: string | undefined;
  detectedExe?: string | undefined;
  detected_exe?: string | undefined;
  path?: string | undefined;
  exePath?: string | undefined;
  exe_path?: string | undefined;
  gamePath?: string | undefined;
  gameName?: string | undefined;
  game_name?: string | undefined;
  name?: string | undefined;
  steamAppId?: string | number | undefined;
  steam_app_id?: string | number | undefined;
  epicAppName?: string | undefined;
};

type FileHandle = Awaited<ReturnType<typeof fs.promises.open>>;

// ── Small helpers ──────────────────────────────────────────────────────

function stringArg(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function addUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(target)).isFile();
  } catch {
    return false;
  }
}

async function statSafe(target: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(target);
  } catch {
    return null;
  }
}

function fingerprintFor(filePath: string, stats: fs.Stats): string {
  return `${filePath}:${stats.size}:${stats.mtimeMs}`;
}

async function fingerprintOf(filePath: string): Promise<string | undefined> {
  const stats = await statSafe(filePath);
  return stats ? fingerprintFor(filePath, stats) : undefined;
}

function detectedVersion(
  version: string,
  source: string,
  kind: DetectedVersion["kind"],
  confidence: DetectedVersion["confidence"],
  fingerprint?: string,
): DetectedVersion {
  const out: DetectedVersion = { version, source, kind, confidence };
  if (fingerprint) out.fingerprint = fingerprint;
  return out;
}

async function safely<T>(run: () => Promise<T | null>): Promise<T | null> {
  try {
    return await run();
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseJsonSafe(text: string): unknown | null {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Case-insensitive JSON property lookup (exact key wins). */
function jsonProp(obj: Record<string, unknown>, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  const lower = key.toLowerCase();
  for (const candidate of Object.keys(obj)) {
    if (candidate.toLowerCase() === lower) return obj[candidate];
  }
  return undefined;
}

// ── Version normalisation ──────────────────────────────────────────────

export function normalizeVersion(raw: string): string | null {
  let trimmed = raw.trim();
  // The PE version resource is UTF-16 text; control characters mean the block
  // is not a version string. Matching them intentionally needs the control range.
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) return null;

  const lower = trimmed.toLowerCase();
  for (const prefix of ["release", "version", "ver.", "ver", "build", "v."]) {
    if (lower.startsWith(prefix)) {
      const rest = trimmed.slice(prefix.length).trimStart();
      if (rest && /^[0-9v]/i.test(rest)) {
        trimmed = rest;
        break;
      }
    }
  }

  if (/^[vV]/.test(trimmed) && trimmed.length > 1) {
    const after = trimmed.slice(1).trimStart();
    if (/^[0-9]/.test(after)) trimmed = after;
  }

  const commaCleaned = trimmed.includes(",")
    ? trimmed
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .join(".")
    : trimmed;

  let cut = commaCleaned.trim();
  const stop = cut.search(/[\s([\]]/);
  if (stop >= 0) cut = cut.slice(0, stop).trim();

  const plus = cut.indexOf("+");
  if (plus > 0) {
    const hash = cut.slice(plus + 1);
    if (hash.length >= 6 && /^[0-9a-f]+$/i.test(hash)) cut = cut.slice(0, plus).trim();
  }

  return cut.length > 0 ? cut : null;
}

/** A normalised version we are willing to present (drops all-zero placeholders). */
function usableVersion(value: string | null): value is string {
  return !!value && !/^0+(?:\.0+)*$/.test(value);
}

function versionFromJsonValue(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const normalized = normalizeVersion(String(value));
  return usableVersion(normalized) ? normalized : null;
}

async function readRangeAsync(
  handle: FileHandle,
  position: number,
  length: number,
): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return offset === length ? buffer : buffer.subarray(0, offset);
}

async function readTextHead(filePath: string, maxBytes: number): Promise<string | null> {
  let handle: FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const stats = await handle.stat();
    if (!stats.isFile()) return null;
    const buf = await readRangeAsync(handle, 0, Math.min(stats.size, maxBytes));
    return buf.toString("utf8");
  } catch {
    return null;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
  }
}

async function readSmallTextFile(filePath: string, maxBytes = 2 * 1024 * 1024): Promise<string | null> {
  try {
    const stats = await fs.promises.stat(filePath);
    if (!stats.isFile() || stats.size > maxBytes) return null;
    return await fs.promises.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

// ── PE version resource (async, cached) ────────────────────────────────

interface PeStrings {
  version: string | null;
  productName: string | null;
  fileDescription: string | null;
}

interface PeCacheEntry extends PeStrings {
  size: number;
  mtimeMs: number;
}

interface PeInfo extends PeCacheEntry {
  path: string;
  fingerprint: string;
}

const PE_CACHE_LIMIT = 512;
const peCache = new Map<string, PeCacheEntry>();

function readVersionStringRaw(block: Buffer, key: string): string | null {
  const pattern = Buffer.from(`${key}\u0000`, "utf16le");
  const keyIndex = block.indexOf(pattern);
  if (keyIndex < 6) return null;

  const structStart = keyIndex - 6;
  const declaredWords = block.readUInt16LE(structStart + 2);
  let valueStart = keyIndex + (key.length + 1) * 2;
  while (valueStart % 4 !== 0) valueStart += 1;
  if (valueStart >= block.length) return null;

  const words = declaredWords > 0 && declaredWords <= 512 ? declaredWords : 256;
  let end = Math.min(block.length, valueStart + words * 2);
  let cursor = valueStart;
  while (cursor + 1 < end) {
    if (block.readUInt16LE(cursor) === 0) {
      end = cursor;
      break;
    }
    cursor += 2;
  }
  if (end <= valueStart) return null;

  const raw = block.toString("utf16le", valueStart, end).trim();
  // eslint-disable-next-line no-control-regex
  if (!raw || /[\u0000-\u001f]/.test(raw)) return null;
  return raw;
}

function readVersionString(block: Buffer, key: string): string | null {
  const raw = readVersionStringRaw(block, key);
  return raw ? normalizeVersion(raw) : null;
}

function peStringsFromBlock(block: Buffer): PeStrings {
  let version = readVersionString(block, "ProductVersion") ?? readVersionString(block, "FileVersion");
  if (!version) {
    const scanLimit = Math.min(block.length - 16, 160);
    for (let offset = 0; offset <= scanLimit; offset += 4) {
      if (block.readUInt32LE(offset) !== 0xfeef04bd) continue;
      const ms = block.readUInt32LE(offset + 8);
      const ls = block.readUInt32LE(offset + 12);
      const major = (ms >>> 16) & 0xffff;
      const minor = ms & 0xffff;
      const build = (ls >>> 16) & 0xffff;
      const revision = ls & 0xffff;
      if (major === 0 && minor === 0 && build === 0 && revision === 0) break;
      if (revision !== 0) version = `${major}.${minor}.${build}.${revision}`;
      else if (build !== 0) version = `${major}.${minor}.${build}`;
      else version = `${major}.${minor}`;
      break;
    }
  }
  return {
    version,
    productName: readVersionStringRaw(block, "ProductName"),
    fileDescription: readVersionStringRaw(block, "FileDescription"),
  };
}

async function parsePeStrings(handle: FileHandle): Promise<PeStrings | null> {
  const empty: PeStrings = { version: null, productName: null, fileDescription: null };
  const dos = await readRangeAsync(handle, 0, 64);
  if (dos.length < 64 || dos.readUInt16LE(0) !== 0x5a4d) return empty;
  const peOffset = dos.readUInt32LE(0x3c);
  if (peOffset < 0x40 || peOffset > 0x10000000) return empty;

  const coff = await readRangeAsync(handle, peOffset, 24);
  if (coff.length < 24 || coff.readUInt32LE(0) !== 0x00004550) return empty;
  const sectionCount = coff.readUInt16LE(6);
  const optionalSize = coff.readUInt16LE(20);
  if (sectionCount === 0 || sectionCount > 512) return empty;

  const optional = await readRangeAsync(handle, peOffset + 24, optionalSize);
  if (optional.length < 96) return empty;
  const magic = optional.readUInt16LE(0);

  let dataDirOffset: number;
  let rvaCountOffset: number;
  if (magic === 0x20b) {
    dataDirOffset = 112;
    rvaCountOffset = 108;
  } else if (magic === 0x10b) {
    dataDirOffset = 96;
    rvaCountOffset = 92;
  } else {
    return empty;
  }
  if (optional.length < dataDirOffset + 24) return empty;
  const rvaCount = optional.readUInt32LE(rvaCountOffset);
  if (rvaCount < 3) return empty;
  const resourceRva = optional.readUInt32LE(dataDirOffset + 2 * 8);
  if (resourceRva === 0) return empty;

  const sectionTable = await readRangeAsync(handle, peOffset + 24 + optionalSize, sectionCount * 40);
  const sections: { va: number; size: number; rawPtr: number; rawSize: number }[] = [];
  for (let i = 0; i < sectionCount; i += 1) {
    const base = i * 40;
    if (base + 40 > sectionTable.length) break;
    sections.push({
      va: sectionTable.readUInt32LE(base + 12),
      size: sectionTable.readUInt32LE(base + 8),
      rawPtr: sectionTable.readUInt32LE(base + 20),
      rawSize: sectionTable.readUInt32LE(base + 16),
    });
  }

  const rvaToOffset = (rva: number): number | null => {
    for (const section of sections) {
      const span = Math.max(section.size, section.rawSize);
      if (rva >= section.va && rva < section.va + span) {
        return section.rawPtr + (rva - section.va);
      }
    }
    return null;
  };

  const resourceRoot = rvaToOffset(resourceRva);
  if (resourceRoot === null) return empty;

  interface ResourceEntry {
    id: number;
    isNamed: boolean;
    isDirectory: boolean;
    target: number;
  }

  const readResourceDirectory = async (offset: number): Promise<ResourceEntry[] | null> => {
    const header = await readRangeAsync(handle, offset, 16);
    if (header.length < 16) return null;
    const named = header.readUInt16LE(12);
    const ids = header.readUInt16LE(14);
    const count = named + ids;
    if (count === 0 || count > 4096) return null;
    const body = await readRangeAsync(handle, offset + 16, count * 8);
    const out: ResourceEntry[] = [];
    for (let i = 0; i < count; i += 1) {
      const base = i * 8;
      if (base + 8 > body.length) break;
      const nameField = body.readUInt32LE(base);
      const targetField = body.readUInt32LE(base + 4);
      const isNamed = (nameField & 0x80000000) !== 0;
      const isDirectoryEntry = (targetField & 0x80000000) !== 0;
      out.push({
        id: isNamed ? -1 : nameField,
        isNamed,
        isDirectory: isDirectoryEntry,
        target: resourceRoot + (targetField & 0x7fffffff),
      });
    }
    return out;
  };

  // RT_VERSION is resource type 16. Named entries precede id entries, so
  // match on the id bit rather than assuming the first slot.
  const rootEntries = await readResourceDirectory(resourceRoot);
  if (!rootEntries) return empty;
  const versionType = rootEntries.find((entry) => !entry.isNamed && entry.id === 16);
  if (!versionType) return empty;

  let directory = versionType.isDirectory ? versionType.target : null;
  let dataEntryOffset: number | null = versionType.isDirectory ? null : versionType.target;
  for (let depth = 0; depth < 3 && directory !== null; depth += 1) {
    const entries = await readResourceDirectory(directory);
    if (!entries || entries.length === 0) break;
    const first = entries[0];
    if (first.isDirectory) {
      directory = first.target;
    } else {
      dataEntryOffset = first.target;
      directory = null;
    }
  }
  if (dataEntryOffset === null) return empty;

  const dataEntry = await readRangeAsync(handle, dataEntryOffset, 16);
  if (dataEntry.length < 16) return empty;
  const dataRva = dataEntry.readUInt32LE(0);
  const dataSize = dataEntry.readUInt32LE(4);
  if (dataRva === 0 || dataSize === 0) return empty;

  const versionOffset = rvaToOffset(dataRva);
  if (versionOffset === null) return empty;
  const block = await readRangeAsync(handle, versionOffset, Math.min(dataSize, 256 * 1024));
  return peStringsFromBlock(block);
}

async function readPeInfo(exePath: string): Promise<PeInfo | null> {
  let handle: FileHandle | null = null;
  try {
    const stats = await fs.promises.stat(exePath);
    if (!stats.isFile()) return null;
    const fingerprint = fingerprintFor(exePath, stats);

    const cached = peCache.get(exePath);
    if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) {
      peCache.delete(exePath);
      peCache.set(exePath, cached);
      return { ...cached, path: exePath, fingerprint };
    }

    let strings: PeStrings = { version: null, productName: null, fileDescription: null };
    handle = await fs.promises.open(exePath, "r");
    try {
      strings = (await parsePeStrings(handle)) ?? strings;
    } finally {
      await handle.close();
      handle = null;
    }

    const entry: PeCacheEntry = {
      version: strings.version,
      productName: strings.productName,
      fileDescription: strings.fileDescription,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
    };
    peCache.set(exePath, entry);
    while (peCache.size > PE_CACHE_LIMIT) {
      const oldest = peCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      peCache.delete(oldest);
    }
    return { ...entry, path: exePath, fingerprint };
  } catch {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
    return null;
  }
}

/** Read the Windows file/ProductVersion resource of a PE executable. */
export async function readExeVersion(exePath: string): Promise<string | null> {
  if (!exePath) return null;
  const info = await readPeInfo(exePath);
  return info?.version ?? null;
}

// ── Candidate scoring ──────────────────────────────────────────────────

const SCORE_STOPWORDS = new Set(["the", "a", "an", "of", "and", "for", "to", "in", "on"]);

function scoreTokens(value: string | null | undefined, stripExtension = false): string[] {
  if (!value) return [];
  let text = value;
  if (stripExtension) {
    const base = text.split(/[\\/]/).pop() ?? text;
    const dot = base.lastIndexOf(".");
    text = dot > 0 ? base.slice(0, dot) : base;
  }
  text = text
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const tokens = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const meaningful = tokens.filter((token) => !SCORE_STOPWORDS.has(token));
  return meaningful.length > 0 ? meaningful : tokens;
}

export function scoreExeCandidate(input: {
  fileName: string;
  productName?: string | null;
  gameName?: string;
  size: number;
}): number {
  if (!input || typeof input !== "object") return 0;
  const size = Number.isFinite(input.size) ? Math.max(0, input.size) : 0;
  let score = size > 0 ? Math.log10(size + 1) * 2 : 0;

  const gameTokens = scoreTokens(input.gameName ?? null);
  if (gameTokens.length === 0) return score;
  const gameSet = new Set(gameTokens);
  const squashedGame = gameTokens.join("");

  const addOverlap = (
    tokens: string[],
    perToken: number,
    ratioWeight: number,
    equalBonus: number,
    containsBonus: number,
  ): void => {
    if (tokens.length === 0) return;
    const tokenSet = new Set(tokens);
    let overlap = 0;
    for (const token of gameSet) {
      if (tokenSet.has(token)) overlap += 1;
    }
    if (overlap > 0) {
      score += overlap * perToken + (overlap / gameSet.size) * ratioWeight;
    }
    const squashed = tokens.join("");
    if (squashed && squashedGame) {
      if (squashed === squashedGame) {
        score += equalBonus;
      } else if (
        Math.min(squashed.length, squashedGame.length) >= 4 &&
        (squashed.includes(squashedGame) || squashedGame.includes(squashed))
      ) {
        score += containsBonus;
      }
    }
  };

  addOverlap(scoreTokens(input.fileName ?? "", true), 12, 20, 40, 25);
  addOverlap(scoreTokens(input.productName ?? null), 10, 15, 35, 20);
  return score;
}

export function isLauncherOrHelper(name: string): boolean {
  if (!name) return false;
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? name.toLowerCase();
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return (
    base.includes("launcher") ||
    base.includes("crashreportclient") ||
    base.includes("crashreport") ||
    base.includes("unitycrashhandler") ||
    base.includes("crashhandler") ||
    base.includes("crashpad") ||
    base.includes("vc_redist") ||
    base.includes("vcredist") ||
    base.includes("ueprereqsetup") ||
    base.includes("eosoverlay") ||
    base.includes("discordoverlay") ||
    base.includes("dxwebsetup") ||
    base.includes("directxsetup") ||
    base.includes("directx_setup") ||
    base.includes("directx-installer") ||
    base.includes("directx_installer") ||
    stem === "directx" ||
    base.includes("battlenet") ||
    base.includes("battle.net") ||
    base.includes("battle_net") ||
    base.startsWith("unins") ||
    base.startsWith("uninstall") ||
    base.includes("easyanticheat") ||
    base.includes("beservice") ||
    base.includes("start_protected_game") ||
    base.includes("installer") ||
    base.includes("downloader") ||
    base.includes("setup") ||
    base.endsWith("prelauncher.exe")
  );
}

// ── macOS plist ────────────────────────────────────────────────────────

export function parsePlistVersion(content: string | Buffer): string | null {
  try {
    if (!content) return null;
    const text = Buffer.isBuffer(content) ? content.toString("latin1") : String(content);
    if (!text.includes("CFBundleShortVersionString")) return null;

    const xml = text.match(
      /CFBundleShortVersionString\s*<\/key>\s*<string>([^<]+)<\/string>/i,
    );
    if (xml) {
      const version = normalizeVersion(xml[1]);
      if (version) return version;
    }

    const looseXml = text.match(
      /CFBundleShortVersionString[\s\S]{0,96}?<string>([^<]+)<\/string>/i,
    );
    if (looseXml) {
      const version = normalizeVersion(looseXml[1]);
      if (version) return version;
    }

    // Binary plists: the key string is followed (after a short object marker)
    // by the value string, so take the first version-shaped number after the key.
    const binary = text.match(
      /CFBundleShortVersionString[\s\S]{0,96}?(\d+(?:\.\d+)+(?:[-+._][0-9A-Za-z.\-]+)?|\d+)/,
    );
    if (binary) return normalizeVersion(binary[1]);
    return null;
  } catch {
    return null;
  }
}

// ── ELF GNU build-id ───────────────────────────────────────────────────

function align4(value: number): number {
  return Math.ceil(value / 4) * 4;
}

function readU16(buf: Buffer, offset: number, bigEndian: boolean): number | null {
  if (offset < 0 || offset + 2 > buf.length) return null;
  return bigEndian ? buf.readUInt16BE(offset) : buf.readUInt16LE(offset);
}

function readU32(buf: Buffer, offset: number, bigEndian: boolean): number | null {
  if (offset < 0 || offset + 4 > buf.length) return null;
  return bigEndian ? buf.readUInt32BE(offset) : buf.readUInt32LE(offset);
}

function readU64Number(buf: Buffer, offset: number, bigEndian: boolean): number | null {
  if (offset < 0 || offset + 8 > buf.length) return null;
  const value = bigEndian ? buf.readBigUInt64BE(offset) : buf.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(value);
}

function buildIdFromNoteSegment(segment: Buffer, bigEndian: boolean): string | null {
  let cursor = 0;
  while (cursor + 12 <= segment.length) {
    const nameSize = readU32(segment, cursor, bigEndian);
    const descSize = readU32(segment, cursor + 4, bigEndian);
    const type = readU32(segment, cursor + 8, bigEndian);
    if (nameSize === null || descSize === null || type === null) return null;
    if (nameSize === 0 || nameSize > 8192 || descSize > 1024 * 1024) break;

    const nameStart = cursor + 12;
    const descStart = cursor + 12 + align4(nameSize);
    const descEnd = descStart + descSize;
    const next = cursor + align4(12 + align4(nameSize) + descSize);
    if (descEnd > segment.length) break;

    if (type === 3 && descSize > 0) {
      const name = segment.toString("latin1", nameStart, nameStart + nameSize).replace(/\0.*$/, "");
      if (name === "GNU") {
        return segment.subarray(descStart, descEnd).toString("hex");
      }
    }
    if (next <= cursor) break;
    cursor = next;
  }
  return null;
}

function toBuffer(input: Buffer | Uint8Array): Buffer | null {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

export function parseElfBuildId(buf: Buffer): string | null {
  try {
    const buffer = toBuffer(buf);
    if (!buffer || buffer.length < 16) return null;
    if (buffer[0] !== 0x7f || buffer[1] !== 0x45 || buffer[2] !== 0x4c || buffer[3] !== 0x46) {
      return null;
    }
    const eiClass = buffer[4];
    const eiData = buffer[5];
    if ((eiClass !== 1 && eiClass !== 2) || (eiData !== 1 && eiData !== 2)) return null;
    const is64 = eiClass === 2;
    const bigEndian = eiData === 2;
    if (buffer.length < (is64 ? 64 : 52)) return null;

    const phoff = is64
      ? readU64Number(buffer, 32, bigEndian)
      : readU32(buffer, 28, bigEndian);
    const phentsize = readU16(buffer, is64 ? 54 : 42, bigEndian);
    const phnum = readU16(buffer, is64 ? 56 : 44, bigEndian);
    if (phoff === null || phentsize === null || phnum === null) return null;
    if (phnum === 0 || phnum > 4096) return null;

    const entryNeeded = is64 ? 56 : 32;
    const stride = phentsize === 0 ? entryNeeded : phentsize;
    if (stride < entryNeeded) return null;

    for (let i = 0; i < phnum; i += 1) {
      const entryOff = phoff + i * stride;
      if (entryOff + entryNeeded > buffer.length) break;
      const type = readU32(buffer, entryOff, bigEndian);
      if (type !== 4) continue; // PT_NOTE
      const pOffset = is64
        ? readU64Number(buffer, entryOff + 8, bigEndian)
        : readU32(buffer, entryOff + 4, bigEndian);
      const pFilesz = is64
        ? readU64Number(buffer, entryOff + 32, bigEndian)
        : readU32(buffer, entryOff + 16, bigEndian);
      if (pOffset === null || pFilesz === null || pFilesz === 0 || pOffset >= buffer.length) {
        continue;
      }
      const segment = buffer.subarray(pOffset, Math.min(buffer.length, pOffset + pFilesz));
      const found = buildIdFromNoteSegment(segment, bigEndian);
      if (found) return found;
    }
    return null;
  } catch {
    return null;
  }
}

async function readElfBuildIdFromFile(filePath: string): Promise<string | null> {
  let handle: FileHandle | null = null;
  try {
    const stats = await statSafe(filePath);
    if (!stats?.isFile()) return null;
    handle = await fs.promises.open(filePath, "r");
    const header = await readRangeAsync(handle, 0, 64);
    if (header.length < 16) return null;
    if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
      return null;
    }
    const eiClass = header[4];
    const eiData = header[5];
    if ((eiClass !== 1 && eiClass !== 2) || (eiData !== 1 && eiData !== 2)) return null;
    const is64 = eiClass === 2;
    const bigEndian = eiData === 2;
    if (header.length < (is64 ? 64 : 52)) return null;

    const phoff = is64 ? readU64Number(header, 32, bigEndian) : readU32(header, 28, bigEndian);
    const phentsize = readU16(header, is64 ? 54 : 42, bigEndian);
    const phnum = readU16(header, is64 ? 56 : 44, bigEndian);
    if (phoff === null || phentsize === null || phnum === null) return null;
    if (phnum === 0 || phnum > 4096) return null;

    const entryNeeded = is64 ? 56 : 32;
    const stride = phentsize === 0 ? entryNeeded : phentsize;
    if (stride < entryNeeded) return null;
    const tableSize = phnum * stride;
    if (tableSize > 1024 * 1024) return null;

    const phdrs = await readRangeAsync(handle, phoff, tableSize);
    for (let i = 0; i < phnum; i += 1) {
      const entryOff = i * stride;
      if (entryOff + entryNeeded > phdrs.length) break;
      if (readU32(phdrs, entryOff, bigEndian) !== 4) continue;
      const pOffset = is64
        ? readU64Number(phdrs, entryOff + 8, bigEndian)
        : readU32(phdrs, entryOff + 4, bigEndian);
      const pFilesz = is64
        ? readU64Number(phdrs, entryOff + 32, bigEndian)
        : readU32(phdrs, entryOff + 16, bigEndian);
      if (pOffset === null || pFilesz === null || pFilesz === 0) continue;
      const segment = await readRangeAsync(handle, pOffset, Math.min(pFilesz, 1024 * 1024));
      const found = buildIdFromNoteSegment(segment, bigEndian);
      if (found) return found;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
  }
}

// ── asar package.json ──────────────────────────────────────────────────

interface AsarHeaderCandidate {
  header: unknown;
  dataOffsets: number[];
}

interface AsarEntry {
  offset: number;
  size: number;
}

function readU32LEsafe(buf: Buffer, offset: number): number | null {
  if (offset < 0 || offset + 4 > buf.length) return null;
  return buf.readUInt32LE(offset);
}

function uniqueOffsets(offsets: number[]): number[] {
  const out: number[] = [];
  for (const offset of offsets) {
    if (Number.isFinite(offset) && offset >= 0 && !out.includes(offset)) out.push(offset);
  }
  return out;
}

function asarHeaderCandidates(buffer: Buffer): AsarHeaderCandidate[] {
  const candidates: AsarHeaderCandidate[] = [];
  const push = (header: unknown, dataOffsets: number[]): void => {
    if (header && typeof header === "object") {
      candidates.push({ header, dataOffsets: uniqueOffsets(dataOffsets) });
    }
  };

  // Real asar: a size pickle (payload 4 + header-pickle length) wrapping a
  // header pickle (payload size + string length + JSON string).
  if (buffer.length >= 16) {
    const headerPickleSize = readU32LEsafe(buffer, 4);
    const stringSize = readU32LEsafe(buffer, 12);
    if (
      headerPickleSize !== null &&
      stringSize !== null &&
      stringSize > 0 &&
      stringSize <= 16 * 1024 * 1024 &&
      16 + stringSize <= buffer.length
    ) {
      const header = parseJsonSafe(buffer.toString("utf8", 16, 16 + stringSize));
      push(header, [
        8 + headerPickleSize,
        align4(8 + headerPickleSize),
        16 + align4(stringSize),
        16 + stringSize,
      ]);
    }
  }

  // Single header pickle: payload size, string length, JSON string.
  if (buffer.length >= 8) {
    const payloadSize = readU32LEsafe(buffer, 0);
    const stringSize = readU32LEsafe(buffer, 4);
    if (
      payloadSize !== null &&
      stringSize !== null &&
      stringSize > 0 &&
      stringSize <= 16 * 1024 * 1024 &&
      8 + stringSize <= buffer.length
    ) {
      const header = parseJsonSafe(buffer.toString("utf8", 8, 8 + stringSize));
      push(header, [
        4 + payloadSize,
        align4(4 + payloadSize),
        8 + align4(stringSize),
        8 + stringSize,
        payloadSize,
        align4(payloadSize),
      ]);
    }
  }

  // Single size pickle: size, then the JSON string directly.
  if (buffer.length >= 4) {
    const size = readU32LEsafe(buffer, 0);
    if (size !== null && size > 0 && size <= 16 * 1024 * 1024 && 4 + size <= buffer.length) {
      const header = parseJsonSafe(buffer.toString("utf8", 4, 4 + size));
      push(header, [4 + size, align4(4 + size)]);
    }
  }

  return candidates;
}

function asarNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
  }
  return null;
}

function findAsarPackageEntry(header: unknown): AsarEntry | null {
  const queue: Array<{ node: unknown; depth: number }> = [{ node: header, depth: 0 }];
  const seen = new Set<object>();
  let iterations = 0;
  while (queue.length > 0 && iterations < 10000) {
    iterations += 1;
    const current = queue.shift();
    if (!current) break;
    const { node, depth } = current;
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    if (seen.has(node)) continue;
    seen.add(node);
    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key.toLowerCase() !== "package.json") continue;
      const entry = asRecord(record[key]);
      if (!entry) continue;
      const offset = asarNumber(entry.offset);
      const size = asarNumber(entry.size);
      if (offset !== null && size !== null) return { offset, size };
    }
    if (depth >= 8) continue;
    for (const key of Object.keys(record)) {
      const child = record[key];
      if (child && typeof child === "object") queue.push({ node: child, depth: depth + 1 });
    }
  }
  return null;
}

function versionFromPackageJsonText(text: string): string | null {
  const parsed = asRecord(parseJsonSafe(text));
  if (!parsed) return null;
  const raw = parsed.version;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  return normalizeVersion(String(raw));
}

export function parseAsarPackageVersion(buf: Buffer): string | null {
  try {
    const buffer = toBuffer(buf);
    if (!buffer || buffer.length === 0) return null;
    for (const candidate of asarHeaderCandidates(buffer)) {
      const entry = findAsarPackageEntry(candidate.header);
      if (!entry || entry.size === 0 || entry.size > 16 * 1024 * 1024) continue;
      for (const dataOffset of candidate.dataOffsets) {
        const start = dataOffset + entry.offset;
        const end = start + entry.size;
        if (start < 0 || end > buffer.length) continue;
        const version = versionFromPackageJsonText(buffer.toString("utf8", start, end));
        if (version) return version;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function readAsarPackageVersion(
  filePath: string,
): Promise<{ version: string; fingerprint?: string } | null> {
  let handle: FileHandle | null = null;
  try {
    const stats = await statSafe(filePath);
    if (!stats?.isFile() || stats.size < 16) return null;
    const fingerprint = fingerprintFor(filePath, stats);
    handle = await fs.promises.open(filePath, "r");

    let header: unknown = null;
    let dataOffsets: number[] = [];
    const head = await readRangeAsync(handle, 0, 16);
    if (head.length >= 16) {
      const headerPickleSize = readU32LEsafe(head, 4);
      const stringSize = readU32LEsafe(head, 12);
      if (
        headerPickleSize !== null &&
        stringSize !== null &&
        stringSize > 0 &&
        stringSize <= 16 * 1024 * 1024 &&
        stringSize <= stats.size
      ) {
        const headerBuf = await readRangeAsync(handle, 16, stringSize);
        if (headerBuf.length === stringSize) {
          header = parseJsonSafe(headerBuf.toString("utf8"));
          dataOffsets = uniqueOffsets([
            8 + headerPickleSize,
            align4(8 + headerPickleSize),
            16 + align4(stringSize),
            16 + stringSize,
          ]);
        }
      }
    }
    if (!header && head.length >= 8) {
      const payloadSize = readU32LEsafe(head, 0);
      const stringSize = readU32LEsafe(head, 4);
      if (
        payloadSize !== null &&
        stringSize !== null &&
        stringSize > 0 &&
        stringSize <= 16 * 1024 * 1024 &&
        stringSize <= stats.size
      ) {
        const headerBuf = await readRangeAsync(handle, 8, stringSize);
        if (headerBuf.length === stringSize) {
          header = parseJsonSafe(headerBuf.toString("utf8"));
          dataOffsets = uniqueOffsets([
            4 + payloadSize,
            align4(4 + payloadSize),
            8 + align4(stringSize),
            8 + stringSize,
            payloadSize,
            align4(payloadSize),
          ]);
        }
      }
    }
    if (!header) return null;

    const entry = findAsarPackageEntry(header);
    if (!entry || entry.size === 0 || entry.size > 8 * 1024 * 1024) return null;
    for (const dataOffset of dataOffsets) {
      const start = dataOffset + entry.offset;
      if (start < 0 || start + entry.size > stats.size) continue;
      const slice = await readRangeAsync(handle, start, entry.size);
      if (slice.length !== entry.size) continue;
      const version = versionFromPackageJsonText(slice.toString("utf8"));
      if (version) return { version, fingerprint };
    }
    return null;
  } catch {
    return null;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
  }
}

// ── Store manifests ────────────────────────────────────────────────────

async function checkGogManifest(dirs: string[]): Promise<DetectedVersion | null> {
  for (const dir of dirs) {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      if (!entry.isFile() || !lower.startsWith("goggame-") || !lower.endsWith(".info")) {
        continue;
      }
      const filePath = path.join(dir, entry.name);
      const text = await readSmallTextFile(filePath);
      if (!text) continue;
      const parsed = asRecord(parseJsonSafe(text));
      const version = parsed ? versionFromJsonValue(parsed.version) : null;
      if (version) {
        return detectedVersion(
          version,
          "gog_manifest",
          "marketing",
          "high",
          await fingerprintOf(filePath),
        );
      }
    }
  }
  return null;
}

function parseSteamAppId(query: Record<string, unknown>): number | null {
  const store = stringArg(query, "store").toLowerCase();
  const keys = ["steamAppId", "steam_app_id", "steamId", "steam_id"];
  if (store === "steam") keys.push("appId", "storeId");
  for (const key of keys) {
    const value = query[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return Math.trunc(value);
    }
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value.trim());
      if (Number.isFinite(n) && n > 0) return Math.trunc(n);
    }
  }
  return null;
}

async function checkSteamManifest(
  query: Record<string, unknown>,
): Promise<DetectedVersion | null> {
  const appId = parseSteamAppId(query);
  if (appId === null) return null;
  // Presence-only path map (one readdir per library, no per-file reads),
  // then read only this game's ACF. The previous steamManifestFor() path
  // re-read and re-parsed every manifest in every library per detect,
  // which made each game-page open pay a full Steam library scan.
  const paths = await steamManifestPaths();
  const manifestPath = paths?.get(appId);
  if (!manifestPath) return null;
  const raw = await readSmallTextFile(manifestPath);
  if (!raw) return null;
  const parsed = parseAppManifest(raw, appId);
  const buildId = parsed?.buildId?.trim();
  if (!buildId) return null;
  const version = normalizeVersion(buildId) ?? buildId;
  if (!version || /^0+(?:\.0+)*$/.test(version)) return null;
  const fingerprint = await fingerprintOf(manifestPath);
  return detectedVersion(version, "steam_manifest", "build", "high", fingerprint);
}

function normalizePathKey(value: string): string {
  let out = path.resolve(value).replace(/\\/g, "/");
  while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
  return process.platform === "win32" ? out.toLowerCase() : out;
}

function pathsRelated(a: string, b: string): boolean {
  const na = normalizePathKey(a);
  const nb = normalizePathKey(b);
  return na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

const EPIC_VERSION_KEYS = [
  "displayversion",
  "version",
  "buildversion",
  "appversion",
  "marketingversion",
  "build_version",
  "gameversion",
  "app_version",
];

function extractEpicVersion(parsed: unknown): string | null {
  const queue: Array<{ node: unknown; depth: number }> = [{ node: parsed, depth: 0 }];
  const seen = new Set<object>();
  let iterations = 0;
  while (queue.length > 0 && iterations < 10000) {
    iterations += 1;
    const current = queue.shift();
    if (!current) break;
    const { node, depth } = current;
    const record = asRecord(node);
    if (!record || seen.has(record)) continue;
    seen.add(record);
    for (const key of EPIC_VERSION_KEYS) {
      const version = versionFromJsonValue(jsonProp(record, key));
      if (version) return version;
    }
    if (depth >= 3) continue;
    for (const key of Object.keys(record)) {
      const child = record[key];
      if (child && typeof child === "object") queue.push({ node: child, depth: depth + 1 });
    }
  }
  return null;
}

// readEpicManifests() reads and parses every .item file; cache the result
// briefly so back-to-back detects (page opens) don't re-read the whole dir.
let epicManifestCache: {
  at: number;
  promise: Promise<Awaited<ReturnType<typeof readEpicManifests>>>;
} | null = null;

async function cachedEpicManifests(): Promise<Awaited<ReturnType<typeof readEpicManifests>>> {
  const now = Date.now();
  if (epicManifestCache && now - epicManifestCache.at < 60_000) {
    return epicManifestCache.promise;
  }
  const promise = readEpicManifests();
  epicManifestCache = { at: now, promise };
  promise.catch(() => {
    if (epicManifestCache?.promise === promise) epicManifestCache = null;
  });
  return promise;
}

async function checkEpicManifest(
  query: Record<string, unknown>,
  candidateDirs: string[],
  gameName: string,
): Promise<DetectedVersion | null> {
  const epicId =
    stringArg(query, "epicAppName", "epic_app_name", "appName", "app_name") ||
    (stringArg(query, "store").toLowerCase() === "epic"
      ? stringArg(query, "storeId", "epicId")
      : "");
  if (!epicId && !gameName && candidateDirs.length === 0) return null;

  const { manifests } = await cachedEpicManifests();
  if (manifests.length === 0) return null;

  const squashedGame = scoreTokens(gameName).join("");
  const matches: Array<{ manifest: (typeof manifests)[number]; rank: number }> = [];
  for (const manifest of manifests) {
    let rank: number | null = null;
    if (
      epicId &&
      (manifest.appName.toLowerCase() === epicId.toLowerCase() ||
        manifest.catalogItemId?.toLowerCase() === epicId.toLowerCase())
    ) {
      rank = 0;
    } else if (
      manifest.installLocation &&
      candidateDirs.some((dir) => pathsRelated(dir, manifest.installLocation as string))
    ) {
      rank = 1;
    } else if (squashedGame) {
      const display = scoreTokens(manifest.displayName).join("");
      const app = scoreTokens(manifest.appName).join("");
      if (display === squashedGame || app === squashedGame) rank = 2;
    }
    if (rank !== null) matches.push({ manifest, rank });
  }
  matches.sort((a, b) => a.rank - b.rank);

  for (const { manifest } of matches) {
    const text = await readSmallTextFile(manifest.file);
    if (!text) continue;
    const version = extractEpicVersion(parseJsonSafe(text.replace(/^\uFEFF/, "")));
    if (!version) continue;
    const stats = await statSafe(manifest.file);
    const fingerprint = stats
      ? fingerprintFor(manifest.file, stats)
      : manifest.size > 0 && manifest.modifiedMs > 0
        ? `${manifest.file}:${manifest.size}:${manifest.modifiedMs}`
        : undefined;
    return detectedVersion(version, "epic_manifest", "marketing", "high", fingerprint);
  }
  return null;
}

async function checkXboxManifest(dirs: string[]): Promise<DetectedVersion | null> {
  for (const dir of dirs) {
    const candidates = [
      path.join(dir, "MicrosoftGame.config"),
      path.join(dir, "Content", "MicrosoftGame.config"),
    ];
    for (const filePath of candidates) {
      const text = await readSmallTextFile(filePath, 1024 * 1024);
      if (!text) continue;
      const match =
        text.match(/<Identity\b[^>]*?\bVersion\s*=\s*["']([^"']+)["']/i) ??
        text.match(/\bAppVersion\s*=\s*["']([^"']+)["']/i) ??
        text.match(/<AppVersion>\s*([^<]+?)\s*<\/AppVersion>/i);
      if (!match) continue;
      const normalized = normalizeVersion(match[1]);
      if (usableVersion(normalized)) {
        return detectedVersion(
          normalized,
          "xbox_manifest",
          "marketing",
          "high",
          await fingerprintOf(filePath),
        );
      }
    }
  }
  return null;
}

const ITCH_VERSION_KEYS = [
  "version",
  "build_version",
  "app_version",
  "buildversion",
  "appversion",
  "displayversion",
];

function extractItchVersion(parsed: unknown): string | null {
  const queue: Array<{ node: unknown; depth: number }> = [{ node: parsed, depth: 0 }];
  const seen = new Set<object>();
  let iterations = 0;
  while (queue.length > 0 && iterations < 10000) {
    iterations += 1;
    const current = queue.shift();
    if (!current) break;
    const { node, depth } = current;
    const record = asRecord(node);
    if (!record || seen.has(record)) continue;
    seen.add(record);
    for (const key of ITCH_VERSION_KEYS) {
      const version = versionFromJsonValue(jsonProp(record, key));
      if (version) return version;
    }
    if (depth >= 4) continue;
    for (const key of Object.keys(record)) {
      const child = record[key];
      if (child && typeof child === "object") queue.push({ node: child, depth: depth + 1 });
    }
  }
  return null;
}

async function checkItchReceipt(dirs: string[]): Promise<DetectedVersion | null> {
  for (const dir of dirs) {
    const filePath = path.join(dir, ".itch", "receipt.json");
    const text = await readSmallTextFile(filePath);
    if (!text) continue;
    const version = extractItchVersion(parseJsonSafe(text));
    if (version) {
      return detectedVersion(
        version,
        "itch_receipt",
        "marketing",
        "high",
        await fingerprintOf(filePath),
      );
    }
  }
  return null;
}

// ── Folder manifests ───────────────────────────────────────────────────

const FOLDER_TEXT_FILES: Array<{ name: string; kind: DetectedVersion["kind"] }> = [
  { name: "version.txt", kind: "marketing" },
  { name: "build.txt", kind: "build" },
  { name: "build.info", kind: "build" },
  { name: "version", kind: "marketing" },
  { name: "gameversion.txt", kind: "marketing" },
];
const FOLDER_JSON_FILES = ["version.json", "build.json", "package.json"];
const MARKETING_JSON_KEYS = [
  "version",
  "build_version",
  "app_version",
  "gameVersion",
  "displayVersion",
];
const BUILD_JSON_KEYS = ["buildId", "build_id"];

function versionFromJsonKeys(
  obj: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const version = versionFromJsonValue(jsonProp(obj, key));
    if (version) return version;
  }
  return null;
}

async function checkFolderManifests(dirs: string[]): Promise<DetectedVersion | null> {
  for (const dir of dirs) {
    const fileByLower = new Map<string, string>();
    try {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) fileByLower.set(entry.name.toLowerCase(), entry.name);
      }
    } catch {
      // Fall through to the direct resources/ probes below.
    }

    for (const textFile of FOLDER_TEXT_FILES) {
      const actual = fileByLower.get(textFile.name);
      if (!actual) continue;
      const filePath = path.join(dir, actual);
      const content = await readTextHead(filePath, 8192);
      if (!content) continue;
      const normalized = normalizeVersion(content.split(/\r?\n/, 1)[0] ?? "");
      if (usableVersion(normalized)) {
        return detectedVersion(
          normalized,
          "folder_manifest",
          textFile.kind,
          "low",
          await fingerprintOf(filePath),
        );
      }
    }

    for (const jsonFile of FOLDER_JSON_FILES) {
      const actual = fileByLower.get(jsonFile);
      if (!actual) continue;
      const filePath = path.join(dir, actual);
      const text = await readSmallTextFile(filePath);
      if (!text) continue;
      const parsed = asRecord(parseJsonSafe(text));
      if (!parsed) continue;
      const marketing = versionFromJsonKeys(parsed, MARKETING_JSON_KEYS);
      if (marketing) {
        return detectedVersion(
          marketing,
          "folder_manifest",
          "marketing",
          "low",
          await fingerprintOf(filePath),
        );
      }
      const build = versionFromJsonKeys(parsed, BUILD_JSON_KEYS);
      if (build) {
        return detectedVersion(
          build,
          "folder_manifest",
          "build",
          "low",
          await fingerprintOf(filePath),
        );
      }
    }

    const resourcesPackage = path.join(dir, "resources", "app", "package.json");
    const resourcesText = await readSmallTextFile(resourcesPackage);
    if (resourcesText) {
      const parsed = asRecord(parseJsonSafe(resourcesText));
      const version = parsed ? versionFromJsonKeys(parsed, MARKETING_JSON_KEYS) : null;
      if (version) {
        return detectedVersion(
          version,
          "folder_manifest",
          "marketing",
          "low",
          await fingerprintOf(resourcesPackage),
        );
      }
    }

    const asar = await readAsarPackageVersion(path.join(dir, "resources", "app.asar"));
    if (asar && usableVersion(asar.version)) {
      return detectedVersion(asar.version, "asar_package", "marketing", "low", asar.fingerprint);
    }
  }
  return null;
}

// ── macOS .app plist step ───────────────────────────────────────────────

async function checkPlistManifests(
  directPaths: string[],
  candidateDirs: string[],
): Promise<DetectedVersion | null> {
  const ordered: Array<{ plistPath: string; explicit: boolean }> = [];
  const seen = new Set<string>();
  const add = (plistPath: string, explicit: boolean): void => {
    const key = plistPath.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push({ plistPath, explicit });
  };

  for (const direct of directPaths) {
    let current = direct;
    for (let hop = 0; hop <= 8; hop += 1) {
      if (path.basename(current).toLowerCase().endsWith(".app")) {
        add(path.join(current, "Contents", "Info.plist"), true);
        break;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  for (const dir of candidateDirs) {
    if (path.basename(dir).toLowerCase().endsWith(".app")) {
      add(path.join(dir, "Contents", "Info.plist"), false);
      continue;
    }
    if (path.basename(dir).toLowerCase() === "contents") {
      const parent = path.dirname(dir);
      if (path.basename(parent).toLowerCase().endsWith(".app")) {
        add(path.join(parent, "Contents", "Info.plist"), false);
      }
    }
    try {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.toLowerCase().endsWith(".app")) {
          add(path.join(dir, entry.name, "Contents", "Info.plist"), false);
        }
      }
    } catch {
      // not a readable directory
    }
  }

  for (const { plistPath, explicit } of ordered) {
    const stats = await statSafe(plistPath);
    if (!stats?.isFile() || stats.size > 5 * 1024 * 1024) continue;
    let buffer: Buffer;
    try {
      buffer = await fs.promises.readFile(plistPath);
    } catch {
      continue;
    }
    const version = parsePlistVersion(buffer);
    if (usableVersion(version)) {
      return detectedVersion(
        version,
        "plist",
        "marketing",
        explicit ? "high" : "medium",
        fingerprintFor(plistPath, stats),
      );
    }
  }
  return null;
}

// ── Direct / candidate exes ────────────────────────────────────────────

async function checkDirectExes(directExes: string[]): Promise<DetectedVersion | null> {
  for (const exe of directExes) {
    if (isLauncherOrHelper(path.basename(exe))) continue;
    const info = await readPeInfo(exe);
    if (info?.version && usableVersion(info.version)) {
      return detectedVersion(info.version, "exe", "marketing", "high", info.fingerprint);
    }
  }
  return null;
}

const CANDIDATE_SUBDIRS = [
  "bin",
  "binaries",
  "bin/x64",
  "bin/win64",
  "x64",
  "x86_64",
  "bin/x86_64",
  "game",
  "Binaries",
  "Binaries/Win64",
  "Binaries/Win32",
];

interface CandidateExe {
  path: string;
  size: number;
}

async function collectCandidateExes(candidateDirs: string[]): Promise<CandidateExe[]> {
  const byPath = new Map<string, CandidateExe>();
  const keyFor = (value: string): string =>
    process.platform === "win32" ? value.toLowerCase() : value;

  for (const root of candidateDirs) {
    const dirs = [root];
    for (const sub of CANDIDATE_SUBDIRS) {
      const dir = path.join(root, sub);
      if (await isDirectory(dir)) dirs.push(dir);
    }
    for (const dir of dirs) {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".exe")) continue;
        if (isLauncherOrHelper(entry.name)) continue;
        const target = path.join(dir, entry.name);
        const stats = await statSafe(target);
        if (stats?.isFile()) byPath.set(keyFor(target), { path: target, size: stats.size });
      }
    }
  }
  return [...byPath.values()];
}

async function checkCandidateExes(
  candidateDirs: string[],
  gameName: string,
): Promise<DetectedVersion | null> {
  const collected = await collectCandidateExes(candidateDirs);
  if (collected.length === 0) return null;

  const preliminary = collected
    .map((candidate) => ({
      ...candidate,
      score: scoreExeCandidate({
        fileName: path.basename(candidate.path),
        gameName: gameName || undefined,
        size: candidate.size,
      }),
    }))
    .sort((a, b) => b.score - a.score || b.size - a.size)
    // Read a slightly wider preliminary pool: ProductName (only available
    // after the PE read) can rescore a candidate into the final top 12.
    // Kept small (and read in parallel below): 24 sequential PE parses on
    // first detect was a visible stall on game-page open.
    .slice(0, 10);

  interface ScoredVersion {
    version: string;
    score: number;
    fingerprint: string;
  }
  const scored: ScoredVersion[] = [];
  const infos = await Promise.all(
    preliminary.map((candidate) => readPeInfo(candidate.path).catch(() => null)),
  );
  infos.forEach((info, index) => {
    if (!info?.version || !usableVersion(info.version)) return;
    const candidate = preliminary[index];
    scored.push({
      version: info.version,
      score: scoreExeCandidate({
        fileName: path.basename(candidate.path),
        productName: info.productName ?? info.fileDescription,
        gameName: gameName || undefined,
        size: candidate.size,
      }),
      fingerprint: info.fingerprint,
    });
  });
  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  scored.splice(12);

  interface VersionGroup {
    version: string;
    count: number;
    totalScore: number;
    bestScore: number;
    fingerprint: string;
  }
  const groups = new Map<string, VersionGroup>();
  for (const entry of scored) {
    const group = groups.get(entry.version);
    if (!group) {
      groups.set(entry.version, {
        version: entry.version,
        count: 1,
        totalScore: entry.score,
        bestScore: entry.score,
        fingerprint: entry.fingerprint,
      });
    } else {
      group.count += 1;
      group.totalScore += entry.score;
      if (entry.score > group.bestScore) {
        group.bestScore = entry.score;
        group.fingerprint = entry.fingerprint;
      }
    }
  }

  const winner = [...groups.values()].sort(
    (a, b) =>
      b.totalScore - a.totalScore || b.count - a.count || b.bestScore - a.bestScore,
  )[0];
  if (!winner) return null;
  return detectedVersion(
    winner.version,
    "exe",
    "marketing",
    winner.count >= 2 ? "high" : "medium",
    winner.fingerprint,
  );
}

// ── ELF last resort ────────────────────────────────────────────────────

async function checkElfFallback(
  directPaths: string[],
  candidateDirs: string[],
): Promise<DetectedVersion | null> {
  const byPath = new Map<string, CandidateExe>();
  const keyFor = (value: string): string =>
    process.platform === "win32" ? value.toLowerCase() : value;
  const offer = async (filePath: string): Promise<void> => {
    if (isLauncherOrHelper(path.basename(filePath))) return;
    const stats = await statSafe(filePath);
    if (stats?.isFile()) byPath.set(keyFor(filePath), { path: filePath, size: stats.size });
  };

  for (const direct of directPaths) {
    if (await isFile(direct)) await offer(direct);
  }
  for (const dir of candidateDirs) {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.includes(".")) continue; // extensionless only
      await offer(path.join(dir, entry.name));
    }
  }

  const candidates = [...byPath.values()].sort((a, b) => b.size - a.size).slice(0, 12);
  for (const candidate of candidates) {
    const buildId = await readElfBuildIdFromFile(candidate.path);
    if (buildId && !/^0+$/i.test(buildId)) {
      return detectedVersion(
        buildId,
        "elf_buildid",
        "build",
        "low",
        await fingerprintOf(candidate.path),
      );
    }
  }
  return null;
}

// ── Orchestration ──────────────────────────────────────────────────────

export function detectInstalledVersion(
  query?: DetectVersionQuery,
): Promise<DetectedVersion | null>;
export function detectInstalledVersion(
  query?: Record<string, unknown>,
): Promise<DetectedVersion | null>;
export async function detectInstalledVersion(
  queryInput: unknown = {},
): Promise<DetectedVersion | null> {
  try {
    const query: Record<string, unknown> =
      queryInput && typeof queryInput === "object" && !Array.isArray(queryInput)
        ? (queryInput as Record<string, unknown>)
        : {};

    const installDir = stringArg(query, "installDir", "install_dir", "sizeRootPath", "size_root_path");
    const detectedExe = stringArg(query, "detectedExe", "detected_exe");
    const gamePath = stringArg(query, "path", "exePath", "exe_path", "gamePath");
    const gameName = stringArg(query, "gameName", "game_name", "name", "title");

    const candidateDirs: string[] = [];
    if (installDir && (await isDirectory(installDir))) addUnique(candidateDirs, installDir);
    for (const exe of [detectedExe, gamePath]) {
      if (!exe) continue;
      const parent = path.dirname(exe);
      addUnique(candidateDirs, parent);
      addUnique(candidateDirs, path.dirname(parent));
    }
    if (gamePath && (await isDirectory(gamePath))) addUnique(candidateDirs, gamePath);

    const directExes: string[] = [];
    addUnique(directExes, detectedExe);
    addUnique(directExes, gamePath);

    const directPaths: string[] = [];
    addUnique(directPaths, installDir);
    addUnique(directPaths, detectedExe);
    addUnique(directPaths, gamePath);

    const gog = await safely(() => checkGogManifest(candidateDirs));
    if (gog) return gog;

    const steam = await safely(() => checkSteamManifest(query));
    if (steam) return steam;

    const epic = await safely(() => checkEpicManifest(query, candidateDirs, gameName));
    if (epic) return epic;

    const xbox = await safely(() => checkXboxManifest(candidateDirs));
    if (xbox) return xbox;

    const itch = await safely(() => checkItchReceipt(candidateDirs));
    if (itch) return itch;

    const direct = await safely(() => checkDirectExes(directExes));
    if (direct) return direct;

    const folder = await safely(() => checkFolderManifests(candidateDirs));
    if (folder) return folder;

    const plist = await safely(() => checkPlistManifests(directPaths, candidateDirs));
    if (plist) return plist;

    const candidates = await safely(() => checkCandidateExes(candidateDirs, gameName));
    if (candidates) return candidates;

    const elf = await safely(() => checkElfFallback(directPaths, candidateDirs));
    if (elf) return elf;

    return null;
  } catch {
    return null;
  }
}
