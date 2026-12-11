/**
 * Ubisoft Connect detection.
 *
 * Two local sources:
 *
 *  1. Registry installs (`HKLM\SOFTWARE\ubisoft\Launcher\Installs\<id>` with
 *     `InstallDir`) — what is installed right now.
 *  2. The client's product cache: `cache\configuration\configurations`
 *     (protobuf-net; per-game YAML with the real name, artwork, addons,
 *     `is_ulc`, `third_party_platform` and `start_game`) plus
 *     `cache\ownership\<userId>` and `cache\settings\<userId>`
 *     (favourites/hidden). The October 2026 client encrypts these as
 *     `.vdat` protobuf envelopes (AES-256-GCM; the key in
 *     `store\<keyId>.bin` is DPAPI-protected) — decrypted here in-process
 *     with `node:crypto`, the DPAPI step via a bounded PowerShell call.
 *
 * Cache metadata (real name, artwork) is merged onto registry installs by
 * uplay id; owned-but-not-installed cache entries are exposed for the sync
 * path's `importUninstalledGames` toggle.
 *
 * Windows-only (registry + DPAPI). No protobuf library is linked: the small
 * wire reader below only walks the fields these files actually use.
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  cleanRegistryPath,
  expandEnv,
  mapBoundedOrder,
  regEnumSubkeys,
  regQueryValues,
} from "./proc";
import { resolveExecutable } from "./exe";
import type { DetectedInstall, StoreScanResult } from "./types";

const UPLAY_INSTALL_KEYS = [
  "HKLM\\SOFTWARE\\ubisoft\\Launcher\\Installs",
  "HKLM\\SOFTWARE\\WOW6432Node\\ubisoft\\Launcher\\Installs",
  "HKLM\\SOFTWARE\\Ubisoft\\Launcher\\Installs",
] as const;

const LAUNCHER_REG_KEYS = [
  "HKLM\\SOFTWARE\\Ubisoft\\Launcher",
  "HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher",
] as const;

const ASSET_BASE = "https://ubistatic3-a.akamaihd.net/orbit/uplay_launcher_3_0/assets/";

export interface UplayClientInfo {
  clientInstalled: boolean;
  clientPath: string;
}

export async function detectUplayClient(): Promise<UplayClientInfo> {
  for (const hive of [
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ]) {
    const subkeys = await regEnumSubkeys(hive);
    const valuesList = await mapBoundedOrder(subkeys, 6, (subkey) =>
      regQueryValues(`${hive}\\${subkey}`),
    );
    for (const values of valuesList) {
      if (values.DisplayName?.trim() !== "Ubisoft Connect") continue;
      const installPath = cleanRegistryPath(values.InstallLocation);
      if (!installPath) continue;
      const exe = path.join(installPath, "UbisoftConnect.exe");
      try {
        await fs.promises.stat(exe);
        return { clientInstalled: true, clientPath: installPath };
      } catch {
        continue;
      }
    }
  }
  const fallback = path.join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Ubisoft",
    "Ubisoft Game Launcher",
  );
  const fallbackExe = path.join(fallback, "UbisoftConnect.exe");
  let clientInstalled = false;
  let fallbackExists = false;
  try {
    await fs.promises.stat(fallbackExe);
    clientInstalled = true;
  } catch {
    clientInstalled = false;
  }
  try {
    await fs.promises.stat(fallback);
    fallbackExists = true;
  } catch {
    fallbackExists = false;
  }
  return {
    clientInstalled,
    clientPath: fallbackExists ? fallback : "",
  };
}

// ── Minimal protobuf wire reader ───────────────────────────────────────

interface ProtoField {
  num: number;
  wire: number;
  varint: bigint;
  bytes: Buffer;
}

function readVarint(buf: Buffer, pos: number, end: number): { value: bigint; next: number } {
  let result = 0n;
  let shift = 0n;
  let cursor = pos;
  while (cursor < end) {
    const byte = buf[cursor];
    cursor += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: cursor };
    shift += 7n;
    if (shift > 70n) throw new Error("varint too long");
  }
  throw new Error("truncated varint");
}

/** Walk one message's fields between `start` and `end` (exclusive). */
function parseFields(buf: Buffer, start: number, end: number): ProtoField[] {
  const fields: ProtoField[] = [];
  let pos = start;
  while (pos < end) {
    const tag = readVarint(buf, pos, end);
    pos = tag.next;
    const num = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 0) {
      const value = readVarint(buf, pos, end);
      fields.push({ num, wire, varint: value.value, bytes: Buffer.alloc(0) });
      pos = value.next;
    } else if (wire === 2) {
      const len = readVarint(buf, pos, end);
      pos = len.next;
      const size = Number(len.value);
      if (size < 0 || pos + size > end) throw new Error("truncated length-delimited field");
      fields.push({ num, wire, varint: 0n, bytes: buf.subarray(pos, pos + size) });
      pos += size;
    } else if (wire === 1) {
      if (pos + 8 > end) throw new Error("truncated 64-bit field");
      pos += 8;
    } else if (wire === 5) {
      if (pos + 4 > end) throw new Error("truncated 32-bit field");
      pos += 4;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
  return fields;
}

function fieldsOf(buf: Buffer): ProtoField[] {
  return parseFields(buf, 0, buf.length);
}

/** Packed repeated varints (wire type 2 carrying several values). */
function packedVarints(bytes: Buffer): bigint[] {
  const out: bigint[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    const value = readVarint(bytes, pos, bytes.length);
    out.push(value.value);
    pos = value.next;
  }
  return out;
}

// ── .vdat envelope decrypt ─────────────────────────────────────────────

interface VdatEnvelope {
  keyId: string;
  nonce: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

/**
 * Envelope layout (see Playnite PR #31): root field 1 wraps a message with
 * field 1 = header (field 2 = crypto info: field 2 = 32-hex key id,
 * field 3 = 12-byte nonce, field 4 = 16-byte tag) and field 2 = ciphertext.
 * A bare root holding header/ciphertext directly is also accepted.
 */
function parseVdatEnvelope(buf: Buffer): VdatEnvelope | null {
  const walk = (slice: Buffer): VdatEnvelope | null => {
    let header: Buffer | null = null;
    let ciphertext: Buffer | null = null;
    for (const field of fieldsOf(slice)) {
      if (field.num === 1 && field.wire === 2 && !header) header = field.bytes;
      else if (field.num === 2 && field.wire === 2 && !ciphertext) ciphertext = field.bytes;
    }
    if (!header || !ciphertext) return null;
    let keyId = "";
    let nonce: Buffer | null = null;
    let tag: Buffer | null = null;
    for (const headerField of fieldsOf(header)) {
      if (headerField.num !== 2 || headerField.wire !== 2) continue;
      for (const cryptoField of fieldsOf(headerField.bytes)) {
        if (cryptoField.num === 2 && cryptoField.wire === 2) {
          keyId = cryptoField.bytes.toString("ascii").trim();
        } else if (cryptoField.num === 3 && cryptoField.wire === 2) {
          nonce = cryptoField.bytes;
        } else if (cryptoField.num === 4 && cryptoField.wire === 2) {
          tag = cryptoField.bytes;
        }
      }
    }
    if (!keyId || !nonce || !tag) return null;
    return { keyId, nonce, tag, ciphertext };
  };

  try {
    const root = fieldsOf(buf);
    const wrapped = root.find((field) => field.num === 1 && field.wire === 2);
    return (wrapped ? walk(wrapped.bytes) : null) ?? walk(buf);
  } catch {
    return null;
  }
}

/** DPAPI `CurrentUser` unprotect via PowerShell (Windows only, null on failure). */
async function dpapiUnprotectFile(keyPath: string): Promise<Buffer | null> {
  if (process.platform !== "win32") return null;
  const script =
    "Add-Type -AssemblyName System.Security; " +
    "$b=[IO.File]::ReadAllBytes($env:GI_UPLAY_KEYBLOB); " +
    "$p=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Convert]::ToBase64String($p)";
  const stdout = await new Promise<string | null>((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        windowsHide: true,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GI_UPLAY_KEYBLOB: keyPath },
        encoding: "utf8",
      },
      (error, out) => resolve(error ? null : typeof out === "string" ? out : String(out ?? "")),
    );
  });
  if (!stdout) return null;
  const base64 = stdout.trim().split(/\s+/).pop() ?? "";
  if (!base64) return null;
  try {
    return Buffer.from(base64, "base64");
  } catch {
    return null;
  }
}

/** Decrypt one `.vdat` payload, trying each key-store directory in order. */
async function decryptVdat(buf: Buffer, storeDirs: string[]): Promise<Buffer | null> {
  const envelope = parseVdatEnvelope(buf);
  if (!envelope) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(envelope.keyId)) return null;
  let key: Buffer | null = null;
  for (const storeDir of storeDirs) {
    const keyPath = path.join(storeDir, `${envelope.keyId}.bin`);
    try {
      await fs.promises.stat(keyPath);
    } catch {
      continue;
    }
    key = await dpapiUnprotectFile(keyPath);
    if (key) break;
  }
  if (!key || key.length < 32) return null;
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key.subarray(0, 32),
      envelope.nonce,
      { authTagLength: envelope.tag.length },
    );
    decipher.setAuthTag(envelope.tag);
    return Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]);
  } catch {
    return null;
  }
}

// Decrypted/plain payloads are memoized by file identity: a scan and the
// sync path both read the cache, and DPAPI costs a PowerShell spawn each time.
const payloadMemo = new Map<string, { mtimeMs: number; size: number; payload: Buffer }>();

async function loadCachePayload(
  plaintextPath: string,
  vdatPath: string,
  storeDirs: string[],
): Promise<Buffer | null> {
  const tryRead = async (file: string): Promise<{ payload: Buffer; memoKey: string; mtimeMs: number; size: number } | null> => {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;
    const memo = payloadMemo.get(file);
    if (memo && memo.mtimeMs === stat.mtimeMs && memo.size === stat.size) {
      return { payload: memo.payload, memoKey: file, mtimeMs: stat.mtimeMs, size: stat.size };
    }
    const raw = await fs.promises.readFile(file).catch(() => null);
    if (!raw) return null;
    if (file.toLowerCase().endsWith(".vdat")) {
      const decrypted = await decryptVdat(raw, storeDirs);
      if (!decrypted) return null;
      payloadMemo.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, payload: decrypted });
      return { payload: decrypted, memoKey: file, mtimeMs: stat.mtimeMs, size: stat.size };
    }
    payloadMemo.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, payload: raw });
    return { payload: raw, memoKey: file, mtimeMs: stat.mtimeMs, size: stat.size };
  };
  // Encrypted cache first (October 2026 client), legacy plaintext fallback.
  return (await tryRead(vdatPath))?.payload ?? (await tryRead(plaintextPath))?.payload ?? null;
}

// ── Minimal YAML reader (block mappings/sequences of scalars) ──────────

type YamlScalar = string;
type YamlNode = YamlScalar | null | YamlNode[] | { [key: string]: YamlNode };

interface YamlLine {
  indent: number;
  content: string;
}

function yamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function isSeqLine(line: YamlLine | undefined): boolean {
  return Boolean(line && (line.content.startsWith("- ") || line.content === "-"));
}

function parseYamlBlock(lines: YamlLine[], start: number, indent: number): { node: YamlNode; next: number } {
  let i = start;
  const first = lines[i];
  if (!first || first.indent < indent) return { node: null, next: i };
  if (isSeqLine(first)) {
    const items: YamlNode[] = [];
    while (i < lines.length && lines[i].indent === indent && isSeqLine(lines[i])) {
      const rest = lines[i].content === "-" ? "" : lines[i].content.slice(2).trim();
      if (!rest) {
        const nextLine = lines[i + 1];
        if (!nextLine || nextLine.indent <= indent) {
          items.push(null);
          i += 1;
          continue;
        }
        const nested = parseYamlBlock(lines, i + 1, nextLine.indent);
        items.push(nested.node);
        i = nested.next;
        continue;
      }
      if (!/^([A-Za-z0-9_@.\-]+):(?:\s|$)/.test(rest)) {
        items.push(yamlScalar(rest));
        i += 1;
        continue;
      }
      // `- key: value` opens a mapping whose keys sit two columns deeper:
      // rewrite the dash line in place and parse the mapping from here.
      lines[i] = { indent: indent + 2, content: rest };
      const parsed = parseYamlBlock(lines, i, indent + 2);
      items.push(parsed.node);
      i = parsed.next;
    }
    return { node: items, next: i };
  }
  const map: Record<string, YamlNode> = {};
  while (i < lines.length && lines[i].indent === indent) {
    const match = /^([A-Za-z0-9_@.\-]+):(?:\s+(.*))?$/.exec(lines[i].content);
    if (!match) break;
    const key = match[1];
    const inline = match[2];
    if (inline !== undefined && inline.trim() !== "") {
      map[key] = yamlScalar(inline);
      i += 1;
      continue;
    }
    const nextLine = lines[i + 1];
    if (
      !nextLine ||
      nextLine.indent < indent ||
      (nextLine.indent === indent && !isSeqLine(nextLine))
    ) {
      map[key] = null;
      i += 1;
      continue;
    }
    const nested = parseYamlBlock(lines, i + 1, nextLine.indent);
    map[key] = nested.node;
    i = nested.next;
  }
  return { node: map, next: i };
}

function parseSimpleYaml(text: string): Record<string, YamlNode> {
  const lines: YamlLine[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    lines.push({ indent, content: rawLine.trim() });
  }
  if (lines.length === 0) return {};
  const { node } = parseYamlBlock(lines, 0, lines[0].indent);
  return node && typeof node === "object" && !Array.isArray(node) ? node : {};
}

function yamlString(node: YamlNode | undefined): string {
  return typeof node === "string" ? node : "";
}

function yamlRecord(node: YamlNode | undefined): Record<string, YamlNode> | null {
  return node && typeof node === "object" && !Array.isArray(node) ? node : null;
}

// ── Cache model ─────────────────────────────────────────────────────────

export interface UplayCacheProduct {
  /** Registry subkey id (protobuf field 1) — the id installs merge on. */
  id: string;
  /** Protobuf field 2 (`install_id` in Playnite's model). */
  installId: string;
  name: string;
  backgroundImage?: string;
  coverImage?: string;
  iconImage?: string;
  logoImage?: string;
  favourite: boolean;
  hidden: boolean;
}

export interface UplayCacheData {
  products: UplayCacheProduct[];
  /** Owned ids (both id spaces), or null when no ownership cache was readable. */
  ownedIds: Set<string> | null;
  /** Cache entries dropped as DLC / third-party / no `start_game`. */
  filteredCount: number;
  probed: string[];
  errors: string[];
  cacheDir: string | null;
}

function stripTrademarks(value: string): string {
  return value.replace(/[™®]/g, "").trim();
}

interface RawCacheEntry {
  f1: number;
  f2: number;
  yaml: string;
}

function parseConfigurations(buf: Buffer): RawCacheEntry[] {
  const entries: RawCacheEntry[] = [];
  for (const field of fieldsOf(buf)) {
    if (field.num !== 1 || field.wire !== 2) continue;
    let f1 = 0;
    let f2 = 0;
    let yaml = "";
    for (const sub of fieldsOf(field.bytes)) {
      if (sub.num === 1 && sub.wire === 0) f1 = Number(sub.varint);
      else if (sub.num === 2 && sub.wire === 0) f2 = Number(sub.varint);
      else if (sub.num === 3 && sub.wire === 2) yaml = sub.bytes.toString("utf8");
    }
    if (yaml) entries.push({ f1, f2, yaml });
  }
  return entries;
}

function collectIdsFromField(field: ProtoField, into: Set<string>): void {
  if (field.wire === 0) {
    into.add(String(field.varint));
  } else if (field.wire === 2) {
    for (const value of packedVarints(field.bytes)) into.add(String(value));
  }
}

/** `OwnershipCache`: owned games (field 2 ids) + `product_ids` (field 2). */
function parseOwnership(buf: Buffer): Set<string> {
  const ids = new Set<string>();
  for (const field of fieldsOf(buf)) {
    if (field.num === 1 && field.wire === 2) {
      for (const sub of fieldsOf(field.bytes)) {
        if ((sub.num === 1 || sub.num === 2) && sub.wire === 0) ids.add(String(sub.varint));
      }
    } else if (field.num === 2) {
      collectIdsFromField(field, ids);
    }
  }
  return ids;
}

/** `UserSettings`: favourites (field 1) and hidden (field 2) product ids. */
function parseUserSettings(buf: Buffer): { favourites: Set<string>; hidden: Set<string> } {
  const favourites = new Set<string>();
  const hidden = new Set<string>();
  const collect = (field: ProtoField, into: Set<string>): void => {
    if (field.wire !== 2) return;
    for (const sub of fieldsOf(field.bytes)) {
      if (sub.num === 1 && sub.wire === 2) {
        for (const game of fieldsOf(sub.bytes)) {
          if (game.num === 1 && game.wire === 0) into.add(String(game.varint));
        }
      }
    }
  };
  for (const field of fieldsOf(buf)) {
    if (field.num === 1) collect(field, favourites);
    else if (field.num === 2) collect(field, hidden);
  }
  return { favourites, hidden };
}

function artworkUrl(value: string, localizations: Record<string, string>): string | undefined {
  const resolved = (value && (localizations[value] ?? value)) || "";
  if (!resolved) return undefined;
  if (/^https?:\/\//i.test(resolved)) return resolved;
  return ASSET_BASE + resolved.replace(/^\/+/, "");
}

async function resolveCacheDir(probed: string[]): Promise<{ cacheDir: string | null; storeDirs: string[] }> {
  const localAppData = process.env.LOCALAPPDATA ?? process.env.LocalAppData ?? "";
  const launcherRoot = localAppData ? path.join(localAppData, "Ubisoft Game Launcher") : "";
  const installDirs: string[] = [];
  for (const key of LAUNCHER_REG_KEYS) {
    const values = await regQueryValues(key);
    const dir = cleanRegistryPath(values.InstallDir) || cleanRegistryPath(values.InstallLocation);
    if (dir) installDirs.push(expandEnv(dir).replace(/\//g, path.sep));
  }
  const candidates: string[] = [
    ...installDirs.map((dir) => path.join(dir, "cache")),
    ...(launcherRoot ? [path.join(launcherRoot, "cache")] : []),
  ];
  let cacheDir: string | null = null;
  for (const candidate of candidates) {
    probed.push(candidate);
    if (cacheDir) continue;
    try {
      if ((await fs.promises.stat(candidate)).isDirectory()) cacheDir = candidate;
    } catch {
      /* try the next candidate */
    }
  }
  const storeDirs = [
    ...(launcherRoot ? [path.join(launcherRoot, "store")] : []),
    ...installDirs.map((dir) => path.join(dir, "store")),
  ];
  return { cacheDir, storeDirs };
}

async function listCacheUserFiles(dir: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

/**
 * Parse the product/ownership/settings caches. DLC (`addons` targets and
 * `is_ulc`), third-party-platform entries and entries without `start_game`
 * are filtered out (Playnite parity); the count is reported as
 * `filteredCount`. Ownership is returned separately so the sync path can
 * decide which owned-but-not-installed entries to import.
 */
export async function loadUplayCache(): Promise<UplayCacheData> {
  const probed: string[] = [];
  const errors: string[] = [];
  const { cacheDir, storeDirs } = await resolveCacheDir(probed);
  const empty: UplayCacheData = {
    products: [],
    ownedIds: null,
    filteredCount: 0,
    probed,
    errors,
    cacheDir,
  };
  if (!cacheDir) return empty;

  const configDir = path.join(cacheDir, "configuration");
  probed.push(configDir);
  const configurationsPath = path.join(configDir, "configurations");
  const configurationsVdatPath = `${configurationsPath}.vdat`;
  const payload = await loadCachePayload(configurationsPath, configurationsVdatPath, storeDirs).catch(() => null);
  if (!payload) {
    errors.push("Ubisoft Connect product cache could not be read (missing or undecryptable) — showing installed games only.");
    return empty;
  }

  let entries: RawCacheEntry[];
  try {
    entries = parseConfigurations(payload);
  } catch (error) {
    errors.push(
      `Ubisoft Connect product cache could not be parsed (${error instanceof Error ? error.message : String(error)}) — showing installed games only.`,
    );
    return empty;
  }

  // First pass: every product's `addons` ids are DLC of that product.
  const parsed = entries.map((entry) => ({ entry, doc: parseSimpleYaml(entry.yaml) }));
  const addonIds = new Set<string>();
  for (const { doc } of parsed) {
    const root = yamlRecord(doc.root);
    const addons = root?.addons;
    if (Array.isArray(addons)) {
      for (const addon of addons) {
        const record = yamlRecord(addon);
        const id = record ? yamlString(record.id) : "";
        if (id) addonIds.add(String(Number(id) || id));
      }
    }
  }

  // Ownership + per-user settings (favourites/hidden), plaintext or .vdat.
  let ownedIds: Set<string> | null = null;
  const ownershipDir = path.join(cacheDir, "ownership");
  probed.push(ownershipDir);
  for (const file of await listCacheUserFiles(ownershipDir)) {
    const isVdat = file.toLowerCase().endsWith(".vdat");
    const base = isVdat ? file.slice(0, -".vdat".length) : file;
    const buf = await loadCachePayload(base, `${base}.vdat`, storeDirs).catch(() => null);
    if (!buf) continue;
    try {
      const ids = parseOwnership(buf);
      if (ids.size > 0) {
        ownedIds = ownedIds ?? new Set<string>();
        for (const id of ids) ownedIds.add(id);
      }
    } catch {
      /* unrecognized ownership schema: keep the unfiltered library */
    }
  }

  const favouriteIds = new Set<string>();
  const hiddenIds = new Set<string>();
  const settingsDir = path.join(cacheDir, "settings");
  probed.push(settingsDir);
  for (const file of await listCacheUserFiles(settingsDir)) {
    const isVdat = file.toLowerCase().endsWith(".vdat");
    const base = isVdat ? file.slice(0, -".vdat".length) : file;
    const buf = await loadCachePayload(base, `${base}.vdat`, storeDirs).catch(() => null);
    if (!buf) continue;
    try {
      const parsedSettings = parseUserSettings(buf);
      for (const id of parsedSettings.favourites) favouriteIds.add(id);
      for (const id of parsedSettings.hidden) hiddenIds.add(id);
    } catch {
      /* unrecognized settings schema: favourites/hidden stay unset */
    }
  }

  let filteredCount = 0;
  const products: UplayCacheProduct[] = [];
  for (const { entry, doc } of parsed) {
    const root = yamlRecord(doc.root);
    const localizationsRecord = yamlRecord(doc.localizations);
    const defaultRecord = localizationsRecord ? yamlRecord(localizationsRecord.default) : null;
    const localizations: Record<string, string> = {};
    if (defaultRecord) {
      for (const [key, value] of Object.entries(defaultRecord)) {
        if (typeof value === "string") localizations[key] = value;
      }
    }
    const id = String(entry.f1);
    const thirdParty = root?.third_party_platform != null && root.third_party_platform !== "";
    const isUlc = yamlString(root?.is_ulc).toLowerCase() === "true";
    const hasStartGame = root?.start_game != null && root.start_game !== "";
    if (thirdParty || isUlc || addonIds.has(id) || !hasStartGame) {
      filteredCount += 1;
      continue;
    }
    const resolveText = (value: YamlNode | undefined): string => {
      const raw = yamlString(value);
      return raw ? (localizations[raw] ?? raw) : "";
    };
    const name = stripTrademarks(resolveText(root?.name)) || id;
    products.push({
      id,
      installId: String(entry.f2),
      name,
      backgroundImage: artworkUrl(yamlString(root?.background_image), localizations),
      coverImage: artworkUrl(yamlString(root?.thumb_image), localizations),
      iconImage: artworkUrl(yamlString(root?.icon_image), localizations),
      logoImage: artworkUrl(yamlString(root?.logo_image), localizations),
      favourite: favouriteIds.has(id) || favouriteIds.has(String(entry.f2)),
      hidden: hiddenIds.has(id) || hiddenIds.has(String(entry.f2)),
    });
  }

  return { products, ownedIds, filteredCount, probed, errors, cacheDir };
}

export async function scanUplay(): Promise<StoreScanResult> {
  const probed: string[] = [];
  const errors: string[] = [];
  const installs: DetectedInstall[] = [];
  const seen = new Set<string>();

  for (const key of UPLAY_INSTALL_KEYS) {
    const subkeys = await regEnumSubkeys(key);
    if (subkeys.length > 0) probed.push(key);
    const candidates = subkeys.filter((subkey) => !seen.has(subkey));
    const valuesList = await mapBoundedOrder(candidates, 6, (subkey) =>
      regQueryValues(`${key}\\${subkey}`),
    );
    const facts = await mapBoundedOrder(candidates, 4, async (subkey, index) => {
      const values = valuesList[index];
      const rawDir = cleanRegistryPath(values.InstallDir);
      if (!rawDir) return null;
      const installDir = rawDir.replace(/\//g, path.sep);
      let installed = false;
      try {
        installed = (await fs.promises.stat(installDir)).isDirectory();
      } catch {
        installed = false;
      }
      if (!installed) return null;
      const name = path.basename(installDir) || `Ubisoft Game ${subkey}`;
      return {
        subkey,
        name,
        installDir,
        exePath: await resolveExecutable(installDir, name),
      };
    });
    for (const fact of facts) {
      if (!fact || seen.has(fact.subkey)) continue;
      seen.add(fact.subkey);
      installs.push({
        store: "uplay",
        storeId: fact.subkey,
        name: fact.name,
        installDir: fact.installDir,
        exePath: fact.exePath,
        installed: true,
        extra: { uplayGameId: fact.subkey },
      });
    }
  }

  // Merge cache metadata (real name, artwork, favourites/hidden) by uplay id.
  const cache = await loadUplayCache().catch(() => null);
  if (cache) {
    probed.push(...cache.probed);
    errors.push(...cache.errors);
    const byId = new Map(cache.products.map((product) => [product.id, product] as const));
    for (const install of installs) {
      const product = byId.get(install.storeId);
      if (!product) continue;
      install.name = product.name;
      install.extra = {
        ...install.extra,
        ...(product.backgroundImage ? { backgroundImage: product.backgroundImage } : {}),
        ...(product.coverImage ? { coverImage: product.coverImage } : {}),
        ...(product.iconImage ? { iconImage: product.iconImage } : {}),
        favourite: product.favourite,
        hidden: product.hidden,
      };
    }
  }

  return {
    store: "uplay",
    available: probed.length > 0,
    installs,
    probed,
    errors,
  };
}
