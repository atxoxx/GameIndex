/**
 * Rockstar Games Launcher detection.
 *
 * Pure local scan (Rockstar has no cloud library API). Three sources, in
 * priority order:
 *
 *  1. The launcher's uninstall registry entries (`uninstall=<titleId>` in
 *     `UninstallString`) — the authoritative installed list. Unknown
 *     titleIds are still imported (folder basename as the name) with a
 *     warning instead of being silently dropped.
 *  2. Per-title `InstallFolder*` registry values named by the official
 *     title-metadata feed (Steam/Epic/Xbox variants included), covering
 *     installs the launcher's uninstall entries do not describe.
 *  3. `%ProgramData%\Rockstar Games\Launcher\titles.dat` (AES-256-CBC with
 *     a zero key/IV, 16-byte header, JSON `tl[].ti`/`tl[].il` — the format
 *     FiveM's launcher reads) as a fallback for missing/stale installs.
 *
 * The catalogue starts from the built-in list below (verbatim from
 * Playnite) and is overlaid with the live feed
 * (`title_metadata.json`); the last-good feed is cached in the kv store so
 * an offline sync still gets yesterday's catalogue.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { httpJson } from "../../lib/http";
import { kvGetJson, kvSetJson } from "../../state/db/sqlite";
import {
  cleanRegistryPath,
  mapBoundedOrder,
  regEnumSubkeys,
  regQueryValues,
  UNINSTALL_HIVES,
} from "./proc";
import { resolveExecutable } from "./exe";
import type { DetectedInstall, StoreScanResult } from "./types";

interface RockstarGame {
  name: string;
  executable: string;
  titleId: string;
  /** Feed `installFolderRegKey` (relative to `HKLM\SOFTWARE\`), when known. */
  regKey?: string;
  regValueName?: string;
}

const GAMES: RockstarGame[] = [
  { name: "Grand Theft Auto V", executable: "PlayGTAV.exe", titleId: "gta5" },
  { name: "Grand Theft Auto V Enhanced", executable: "GTA5_Enhanced_BE.exe", titleId: "gta5_gen9" },
  { name: "Red Dead Redemption", executable: "RDR.exe", titleId: "rdr" },
  { name: "Red Dead Redemption 2", executable: "RDR2.exe", titleId: "rdr2" },
  { name: "L.A. Noire", executable: "LANoire.exe", titleId: "lanoire" },
  { name: "Max Payne 3", executable: "MaxPayne3.exe", titleId: "mp3" },
  { name: "L.A. Noire: The VR Case Files", executable: "LANoireVR.exe", titleId: "lanoirevr" },
  { name: "Grand Theft Auto: San Andreas", executable: "gta_sa.exe", titleId: "gtasa" },
  { name: "Grand Theft Auto III", executable: "gta3.exe", titleId: "gta3" },
  { name: "Grand Theft Auto: Vice City", executable: "gta-vc.exe", titleId: "gtavc" },
  { name: "Bully: Scholarship Edition", executable: "Bully.exe", titleId: "bully" },
  { name: "Grand Theft Auto IV", executable: "GTAIV.exe", titleId: "gta4" },
  {
    name: "Grand Theft Auto III: The Definitive Edition",
    executable: "Gameface/Binaries/Win64/LibertyCity.exe",
    titleId: "gta3unreal",
  },
  {
    name: "Grand Theft Auto: Vice City – The Definitive Edition",
    executable: "Gameface/Binaries/Win64/ViceCity.exe",
    titleId: "gtavcunreal",
  },
  {
    name: "Grand Theft Auto: San Andreas – The Definitive Edition",
    executable: "Gameface/Binaries/Win64/SanAndreas.exe",
    titleId: "gtasaunreal",
  },
];

const LAUNCHER_DISPLAY_NAME = "Rockstar Games Launcher";
const FEED_URL = "https://patches.rockstargames.com/prod/launcher/title_metadata.json";
const FEED_KV_KEY = "rockstar-title-metadata";
const FEED_TTL_MS = 6 * 60 * 60 * 1000;

interface FeedTitle {
  titleId: string;
  friendlyName?: string;
  principalFileName?: string;
  installFolderRegKey?: string;
  installFolderRegValueName?: string;
}

interface FeedCache {
  titles: Map<string, FeedTitle>;
  at: number;
}

let feedCache: FeedCache | null = null;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Parse both feed shapes: `{titles: {<n>: entry}}` and a bare array/record. */
function parseFeed(raw: unknown): Map<string, FeedTitle> {
  const out = new Map<string, FeedTitle>();
  if (!raw || typeof raw !== "object") return out;
  const container = (raw as Record<string, unknown>).titles ?? raw;
  const entries: unknown[] = Array.isArray(container)
    ? container
    : Object.values(container as Record<string, unknown>);
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const titleId = text(record.titleId).toLowerCase();
    if (!titleId) continue;
    out.set(titleId, {
      titleId,
      friendlyName: text(record.friendlyName) || undefined,
      principalFileName: text(record.principalFileName) || undefined,
      installFolderRegKey: text(record.installFolderRegKey) || undefined,
      installFolderRegValueName: text(record.installFolderRegValueName) || undefined,
    });
  }
  return out;
}

/**
 * Live feed, then the kv-cached last-good copy, then the built-in catalogue.
 * The in-memory copy is reused for `FEED_TTL_MS` so launch-time scans do not
 * refetch on every call.
 */
async function loadFeed(): Promise<{
  titles: Map<string, FeedTitle>;
  source: "memory" | "network" | "kv" | "hardcoded";
  error?: string;
}> {
  if (feedCache && Date.now() - feedCache.at < FEED_TTL_MS) {
    return { titles: feedCache.titles, source: "memory" };
  }
  try {
    const raw = await httpJson<unknown>(FEED_URL, { timeoutMs: 15_000 });
    const titles = parseFeed(raw);
    if (titles.size === 0) throw new Error("feed returned no titles");
    feedCache = { titles, at: Date.now() };
    try {
      kvSetJson(FEED_KV_KEY, raw);
    } catch {
      /* kv unavailable (tests): the in-memory copy still serves this run */
    }
    return { titles, source: "network" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      const cached = kvGetJson<unknown>(FEED_KV_KEY);
      const titles = parseFeed(cached);
      if (titles.size > 0) {
        feedCache = { titles, at: Date.now() };
        return { titles, source: "kv", error: message };
      }
    } catch {
      /* fall through to the built-in catalogue */
    }
    return { titles: new Map(), source: "hardcoded", error: message };
  }
}

/** Built-in catalogue overlaid with feed names/executables/registry keys. */
function buildCatalogue(feed: Map<string, FeedTitle>): Map<string, RockstarGame> {
  const catalogue = new Map<string, RockstarGame>();
  for (const game of GAMES) catalogue.set(game.titleId.toLowerCase(), { ...game });
  for (const entry of feed.values()) {
    const id = entry.titleId.toLowerCase();
    if (id === "launcher") continue;
    const existing = catalogue.get(id);
    if (existing) {
      if (entry.friendlyName) existing.name = entry.friendlyName;
      if (entry.principalFileName) existing.executable = entry.principalFileName;
      if (entry.installFolderRegKey) existing.regKey = entry.installFolderRegKey;
      if (entry.installFolderRegValueName) existing.regValueName = entry.installFolderRegValueName;
    } else if (entry.friendlyName || entry.principalFileName) {
      catalogue.set(id, {
        name: entry.friendlyName ?? id,
        executable: entry.principalFileName ?? "",
        titleId: id,
        regKey: entry.installFolderRegKey,
        regValueName: entry.installFolderRegValueName,
      });
    }
  }
  return catalogue;
}

export interface RockstarClientInfo {
  clientInstalled: boolean;
  clientPath: string;
}

export async function detectRockstarClient(): Promise<RockstarClientInfo> {
  for (const hive of UNINSTALL_HIVES) {
    const subkeys = await regEnumSubkeys(hive);
    const valuesList = await mapBoundedOrder(subkeys, 6, (subkey) =>
      regQueryValues(`${hive}\\${subkey}`),
    );
    for (const values of valuesList) {
      if (values.DisplayName?.trim() !== LAUNCHER_DISPLAY_NAME) continue;
      const installPath = cleanRegistryPath(values.InstallLocation);
      if (!installPath) continue;
      const exe = path.join(installPath, "Launcher.exe");
      try {
        await fs.promises.stat(exe);
        return { clientInstalled: true, clientPath: installPath };
      } catch {
        continue;
      }
    }
  }
  // The launcher also records itself under `Rockstar Games\Launcher`
  // (the feed's launcher entry): native hive first, then WOW6432Node.
  for (const key of [
    "HKLM\\SOFTWARE\\Rockstar Games\\Launcher",
    "HKLM\\SOFTWARE\\WOW6432Node\\Rockstar Games\\Launcher",
  ]) {
    const values = await regQueryValues(key);
    const installPath = cleanRegistryPath(values.InstallFolder);
    if (!installPath) continue;
    try {
      await fs.promises.stat(path.join(installPath, "Launcher.exe"));
      return { clientInstalled: true, clientPath: installPath };
    } catch {
      continue;
    }
  }
  return { clientInstalled: false, clientPath: "" };
}

/** `%ProgramData%\Rockstar Games\Launcher\titles.dat` rows (`ti`/`il`). */
async function parseTitlesDat(): Promise<Array<{ ti: string; il: string }>> {
  const titlesPath = path.join(
    process.env.ProgramData ?? process.env.PROGRAMDATA ?? "C:\\ProgramData",
    "Rockstar Games",
    "Launcher",
    "titles.dat",
  );
  let encrypted: Buffer;
  try {
    encrypted = await fs.promises.readFile(titlesPath);
  } catch {
    return [];
  }
  if (encrypted.length <= 16) return [];
  try {
    // AES-256-CBC, zero key/IV; the JSON payload starts after a 16-byte header.
    const decipher = crypto.createDecipheriv(
      "aes-256-cbc",
      Buffer.alloc(32),
      Buffer.alloc(16),
    );
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const json = plain.subarray(16).toString("utf8").replace(/\0+$/, "").trim();
    const parsed = JSON.parse(json) as { tl?: unknown };
    if (!Array.isArray(parsed.tl)) return [];
    const rows: Array<{ ti: string; il: string }> = [];
    for (const row of parsed.tl) {
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      const ti = text(record.ti);
      const il = text(record.il);
      if (ti && il) rows.push({ ti, il });
    }
    return rows;
  } catch {
    return [];
  }
}

function normalizePathKey(value: string): string {
  return path.resolve(value.replace(/\//g, path.sep)).toLowerCase();
}

/** `DisplayIcon` values often carry a trailing `,<index>` resource suffix. */
function cleanDisplayIcon(value: string | undefined): string {
  const cleaned = cleanRegistryPath(value);
  return cleaned.replace(/,\d+$/, "").trim();
}

/**
 * Install scan without the client probe. `scanRockstar` adds the probe for
 * its `available` flag; the sync path probes the client itself and can run
 * both concurrently instead of enumerating the uninstall hives three times.
 */
export async function scanRockstarInstalls(): Promise<{
  installs: DetectedInstall[];
  probed: string[];
  errors: string[];
}> {
  const installs: DetectedInstall[] = [];
  const probed: string[] = [];
  const errors: string[] = [];
  const seenTitles = new Set<string>();
  const seenExes = new Set<string>();
  const unknownTitles = new Set<string>();
  const uninstallPattern = /(?:Launcher|uninstall)\.exe.+uninstall=(.+)$/i;

  const feed = await loadFeed().catch(() => ({
    titles: new Map<string, FeedTitle>(),
    source: "hardcoded" as const,
    error: "feed unavailable",
  }));
  if (feed.source === "hardcoded" && feed.error) {
    errors.push(
      `rockstar: title feed unavailable (${feed.error}) — using the built-in catalogue.`,
    );
  }
  const catalogue = buildCatalogue(feed.titles);

  const addInstall = (
    titleId: string,
    name: string,
    installDir: string,
    exePath: string | null,
    extra: Record<string, string | number | boolean | undefined>,
  ): boolean => {
    const titleKey = titleId.toLowerCase();
    const exeKey = exePath ? normalizePathKey(exePath) : "";
    if (seenTitles.has(titleKey)) return false;
    if (exeKey && seenExes.has(exeKey)) return false;
    seenTitles.add(titleKey);
    if (exeKey) seenExes.add(exeKey);
    installs.push({
      store: "rockstar",
      storeId: titleKey,
      name,
      installDir,
      exePath,
      installed: true,
      extra: { rockstarTitleId: titleKey, ...extra },
    });
    return true;
  };

  // 1. Uninstall entries: `uninstall=<titleId>` (launcher installs).
  for (const hive of UNINSTALL_HIVES) {
    const subkeys = await regEnumSubkeys(hive);
    const valuesList = await mapBoundedOrder(subkeys, 6, (subkey) =>
      regQueryValues(`${hive}\\${subkey}`),
    );
    const facts = await mapBoundedOrder(subkeys, 4, async (subkey, index) => {
      const values = valuesList[index];
      const uninstallString = values.UninstallString ?? "";
      if (!uninstallString) return null;
      const match = uninstallString.match(uninstallPattern);
      if (!match) return null;
      const titleId = match[1].trim().toLowerCase();
      if (!titleId || titleId === "launcher") return null;
      const game = catalogue.get(titleId) ?? null;

      const installDir = cleanRegistryPath(values.InstallLocation);
      let installed = false;
      if (installDir) {
        try {
          installed = (await fs.promises.stat(installDir)).isDirectory();
        } catch {
          installed = false;
        }
      }
      if (!installed) return null;

      const name = game?.name || path.basename(installDir) || titleId;
      const exePath = await resolveExecutable(installDir, name, game?.executable || null);
      let iconPath: string | undefined;
      const displayIcon = cleanDisplayIcon(values.DisplayIcon);
      if (displayIcon) {
        try {
          await fs.promises.stat(displayIcon);
          iconPath = displayIcon;
        } catch {
          iconPath = undefined;
        }
      }
      return { titleId, game, installDir, exePath, iconPath, hive, subkey, name };
    });
    for (const fact of facts) {
      if (!fact) continue;
      const added = addInstall(fact.titleId, fact.name, fact.installDir, fact.exePath, {
        ...(fact.iconPath ? { iconPath: fact.iconPath } : {}),
      });
      if (added) {
        probed.push(`${fact.hive}\\${fact.subkey}`);
        if (!fact.game) unknownTitles.add(fact.titleId);
      }
    }
  }

  // 2. Feed registry keys: `InstallFolder*` under the title's key, native
  //    hive and WOW6432Node, Steam/Epic/Xbox value-name variants included.
  interface RegProbe {
    entry: RockstarGame;
    key: string;
    valueName: string;
  }
  const probes: RegProbe[] = [];
  for (const entry of catalogue.values()) {
    if (!entry.regKey || seenTitles.has(entry.titleId.toLowerCase())) continue;
    const relative = entry.regKey.replace(/^HKLM\\SOFTWARE\\/i, "").replace(/^[\\/]+/, "");
    const valueNames = [
      ...new Set(
        [entry.regValueName, "InstallFolder", "InstallFolderSteam", "InstallFolderEpic", "InstallFolderXboxPc"].filter(
          (value): value is string => Boolean(value),
        ),
      ),
    ];
    for (const prefix of ["HKLM\\SOFTWARE\\", "HKLM\\SOFTWARE\\WOW6432Node\\"]) {
      for (const valueName of valueNames) {
        probes.push({ entry, key: `${prefix}${relative}`, valueName });
      }
    }
  }
  if (probes.length > 0) {
    const valuesList = await mapBoundedOrder(probes, 6, (probe) =>
      regQueryValues(probe.key),
    );
    const resolved = new Map<string, { entry: RockstarGame; candidates: string[] }>();
    probes.forEach((probe, index) => {
      const rawDir = cleanRegistryPath(valuesList[index]?.[probe.valueName]);
      if (!rawDir) return;
      const installDir = rawDir.replace(/\//g, path.sep);
      const titleKey = probe.entry.titleId.toLowerCase();
      let slot = resolved.get(titleKey);
      if (!slot) {
        slot = { entry: probe.entry, candidates: [] };
        resolved.set(titleKey, slot);
      }
      const pushCandidate = (candidate: string): void => {
        const key = normalizePathKey(candidate);
        if (!slot!.candidates.some((existing) => normalizePathKey(existing) === key)) {
          slot!.candidates.push(candidate);
        }
      };
      pushCandidate(installDir);
      // Some variants point at a sub-folder named after the title key
      // (e.g. Steam's `...\Grand Theft Auto V\GTAV`): try the parent too.
      const lastSegment = probe.entry.regKey?.split(/[\\/]+/).filter(Boolean).pop() ?? "";
      if (lastSegment && path.basename(installDir).toLowerCase() === lastSegment.toLowerCase()) {
        pushCandidate(path.dirname(installDir));
      }
    });
    const facts = await mapBoundedOrder([...resolved.values()], 4, async (fact) => {
      for (const candidate of fact.candidates) {
        let isDir = false;
        try {
          isDir = (await fs.promises.stat(candidate)).isDirectory();
        } catch {
          isDir = false;
        }
        if (!isDir) continue;
        const exePath = await resolveExecutable(candidate, fact.entry.name, fact.entry.executable || null);
        return { entry: fact.entry, installDir: candidate, exePath };
      }
      return null;
    });
    for (const fact of facts) {
      if (!fact) continue;
      // Steam/Epic/Xbox variants of a launcher install resolve to the same
      // exe: `addInstall` dedupes by exe path, so variants never double-import.
      if (addInstall(fact.entry.titleId, fact.entry.name, fact.installDir, fact.exePath, {})) {
        probed.push(`registry:${fact.entry.regKey}`);
      }
    }
  }

  // 3. titles.dat fallback for titles neither source above found.
  const titlesRows = await parseTitlesDat();
  if (titlesRows.length > 0) {
    probed.push(
      path.join(
        process.env.ProgramData ?? process.env.PROGRAMDATA ?? "C:\\ProgramData",
        "Rockstar Games",
        "Launcher",
        "titles.dat",
      ),
    );
  }
  const titlesFacts = await mapBoundedOrder(titlesRows, 4, async (row) => {
    const titleId = row.ti.trim().toLowerCase();
    if (!titleId || titleId === "launcher" || seenTitles.has(titleId)) return null;
    const game = catalogue.get(titleId) ?? null;
    const installDir = cleanRegistryPath(row.il).replace(/\//g, path.sep);
    let isDir = false;
    try {
      isDir = (await fs.promises.stat(installDir)).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) return null;
    const name = game?.name || path.basename(installDir) || titleId;
    const exePath = await resolveExecutable(installDir, name, game?.executable || null);
    return { titleId, game, name, installDir, exePath };
  });
  for (const fact of titlesFacts) {
    if (!fact) continue;
    if (addInstall(fact.titleId, fact.name, fact.installDir, fact.exePath, {})) {
      if (!fact.game) unknownTitles.add(fact.titleId);
    }
  }

  for (const titleId of unknownTitles) {
    errors.push(
      `rockstar: unknown titleId '${titleId}' imported by folder name — the title catalogue may be stale.`,
    );
  }

  return { installs, probed, errors };
}

export async function scanRockstar(): Promise<StoreScanResult> {
  const { installs, probed, errors } = await scanRockstarInstalls();
  return {
    store: "rockstar",
    available: installs.length > 0 || (await detectRockstarClient()).clientInstalled,
    installs,
    probed,
    errors,
  };
}

/** Launch an installed title through the launcher (DRM/social-club bootstrap). */
export async function launchRockstarTitle(
  titleId: string,
): Promise<number> {
  const { execFile } = await import("node:child_process");
  const client = await detectRockstarClient();
  if (!client.clientInstalled) {
    throw new Error(
      "Rockstar Games Launcher is not installed — install it, or launch the game from its exe.",
    );
  }
  const scan = await scanRockstar();
  const game = scan.installs.find((entry) => entry.storeId === titleId.toLowerCase());
  if (!game?.installDir) {
    throw new Error(`Rockstar title '${titleId}' is not installed on this machine.`);
  }
  const child = execFile(
    path.join(client.clientPath, "Launcher.exe"),
    ["-launchTitleInFolder", game.installDir],
    { windowsHide: false },
  );
  child.unref();
  return child.pid ?? 0;
}
