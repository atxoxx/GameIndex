/**
 * Steam local-install detection.
 *
 * Port of `src-tauri/src/steam_game_watcher.rs` (install-root discovery +
 * VDF parsing), `src-tauri/src/steam/sync.rs` (manifest scan) and
 * `src-tauri/src/steam/dlc.rs` (installed DLC ids on a manifest).
 *
 * Detection priority, exactly like Rust:
 *   1. registry `HKCU\Software\Valve\Steam\SteamPath`
 *   2. registry `HKLM\…\Valve\Steam\InstallPath`
 *   3. the two classic default folders, verified by `steam.exe`
 *
 * Library folders come from `steamapps/libraryfolders.vdf` (modern nested and
 * legacy flat shapes). When a library has no manifests at all — Steam's
 * "registered elsewhere" case, or a library restored from a backup — the
 * scanner falls back to `steamapps/common/<dir>` plus a sibling
 * `steam_appid.txt`, which is the only manifest-less identity Steam leaves
 * behind.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isWindows, mapBoundedOrder, programFilesX86, regQueryValues } from "./proc";
import {
  parseAppManifest,
  parseLibraryFolders,
  parseVdf,
  vdfNumber,
  vdfObject,
  vdfString,
  type SteamAppManifest,
  type VdfObject,
  type VdfValue,
} from "./vdf";
import { resolveExecutable } from "./exe";
import type { SteamFamilyGroup, SteamFamilyMember } from "../../../../src/types/steam";
import type { DetectedInstall, StoreScanResult } from "./types";

export interface SteamLibrary {
  /** Library root (`…\SteamLibrary`), not the `steamapps` child. */
  root: string;
  steamApps: string;
}

interface SteamRoots {
  root: string | null;
  probed: string[];
}

/** Locate the primary Steam install root. */
export async function findSteamRoot(): Promise<SteamRoots> {
  const probed: string[] = [];

  if (isWindows) {
    const hkcu = "HKCU\\Software\\Valve\\Steam";
    probed.push(`${hkcu}\\SteamPath`);
    const hkcuValues = await regQueryValues(hkcu);
    const fromHkcu = hkcuValues.SteamPath?.replace(/\//g, "\\");
    if (fromHkcu && (await hasSteamApps(fromHkcu))) {
      return { root: path.normalize(fromHkcu), probed };
    }

    for (const key of [
      "HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam",
      "HKLM\\SOFTWARE\\Valve\\Steam",
    ]) {
      probed.push(`${key}\\InstallPath`);
      const values = await regQueryValues(key);
      const value = values.InstallPath ?? values.InstallPath32;
      if (value && (await hasSteamApps(value))) {
        return { root: path.normalize(value), probed };
      }
    }
  }

  const defaults = [
    path.join(programFilesX86(), "Steam"),
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Steam"),
    "C:\\Steam",
  ];

  // Linux/macOS keep Steam under the home directory: the native package, the
  // Steam Deck / Flatpak layout and the snap sandbox each use a different path.
  // There is no registry, so probing `steamapps` is the only check that works.
  if (!isWindows) {
    const home = process.env.HOME || os.homedir();
    const posixCandidates = [
      path.join(home, ".steam", "steam"),
      path.join(home, ".steam", "root"),
      path.join(home, ".local", "share", "Steam"),
      path.join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"),
      "/snap/steam/common/.steam/steam",
    ];
    for (const candidate of posixCandidates) {
      probed.push(candidate);
      if (await hasSteamApps(candidate)) return { root: candidate, probed };
    }
    return { root: null, probed };
  }

  for (const candidate of defaults) {
    probed.push(candidate);
    if (fs.existsSync(path.join(candidate, "steam.exe"))) {
      return { root: candidate, probed };
    }
  }
  // A Steam install without steam.exe (half-installed, or a Wine layout) is
  // still useful when it carries steamapps data.
  for (const candidate of defaults) {
    if (await hasSteamApps(candidate)) return { root: candidate, probed };
  }

  return { root: null, probed };
}

async function hasSteamApps(root: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(path.join(root, "steamapps"))).isDirectory();
  } catch {
    return false;
  }
}

/** Every library root, primary install first, de-duplicated. */
export async function steamLibraries(root: string): Promise<SteamLibrary[]> {
  const key = (value: string): string =>
    isWindows ? path.resolve(value).toLowerCase() : path.resolve(value);
  const libraries: SteamLibrary[] = [{ root, steamApps: path.join(root, "steamapps") }];
  const seen = new Set([key(root)]);

  const vdfPath = path.join(root, "steamapps", "libraryfolders.vdf");
  let raw = "";
  try {
    raw = await fs.promises.readFile(vdfPath, "utf8");
  } catch {
    raw = "";
  }

  for (const folder of parseLibraryFolders(raw)) {
    const resolved = path.resolve(folder.path);
    if (seen.has(key(resolved))) continue;
    seen.add(key(resolved));
    libraries.push({ root: resolved, steamApps: path.join(resolved, "steamapps") });
  }

  return libraries;
}

export interface SteamManifestInfo extends SteamAppManifest {
  manifestPath: string;
  libraryRoot: string;
  installPath: string;
}

function appIdFromManifestName(name: string): number | null {
  const match = name.match(/^appmanifest_(\d+)\.acf$/i);
  return match ? Number(match[1]) : null;
}

/**
 * Presence-only manifest map (`appid → path`), the primitive the transfer
 * watcher and uninstall detection use. Returns `null` when no Steam install
 * exists so callers can tell "not installed" from "zero games".
 */
export async function steamManifestPaths(
  rootOverride?: string,
): Promise<Map<number, string> | null> {
  const root = rootOverride ?? (await findSteamRoot()).root;
  if (!root) return null;

  const libraries = await steamLibraries(root);
  const perLibrary = await Promise.all(
    libraries.map(async (library) => {
      try {
        return await fs.promises.readdir(library.steamApps, { withFileTypes: true });
      } catch {
        return null;
      }
    }),
  );
  const paths = new Map<number, string>();
  libraries.forEach((library, libraryIndex) => {
    const entries = perLibrary[libraryIndex];
    if (!entries) return;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const appId = appIdFromManifestName(entry.name);
      if (appId === null) continue;
      paths.set(appId, path.join(library.steamApps, entry.name));
    }
  });
  return paths;
}

/** Read and parse every manifest. Unreadable manifests are skipped. */
export async function scanSteamManifests(): Promise<{
  manifests: SteamManifestInfo[];
  probed: string[];
  errors: string[];
  /** Resolved by this scan so callers need not probe the registry again. */
  root: string | null;
  libraries: SteamLibrary[];
}> {
  const manifests: SteamManifestInfo[] = [];
  const errors: string[] = [];
  const roots = await findSteamRoot();
  const probed = [...roots.probed];

  if (!roots.root) {
    return { manifests, probed, errors, root: null, libraries: [] };
  }

  const libraries = await steamLibraries(roots.root);
  for (const library of libraries) {
    probed.push(library.steamApps);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(library.steamApps, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        errors.push(`steam: cannot read ${library.steamApps} (${code ?? "error"})`);
      }
      continue;
    }

    // Manifest reads within one library are independent; collect outcomes
    // by index so manifest/error order matches the directory listing.
    const candidates: Array<{ entry: fs.Dirent; appId: number; manifestPath: string }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const appId = appIdFromManifestName(entry.name);
      if (appId === null) continue;
      candidates.push({
        entry,
        appId,
        manifestPath: path.join(library.steamApps, entry.name),
      });
    }
    const outcomes = await mapBoundedOrder(candidates, 8, async (candidate): Promise<{ manifest: SteamManifestInfo } | { error: string }> => {
      try {
        const raw = await fs.promises.readFile(candidate.manifestPath, "utf8");
        const parsed = parseAppManifest(raw, candidate.appId);
        if (!parsed) {
          return { error: `steam: unparseable manifest ${candidate.entry.name}` };
        }
        return {
          manifest: {
            ...parsed,
            appId: parsed.appId || candidate.appId,
            manifestPath: candidate.manifestPath,
            libraryRoot: library.root,
            installPath: path.join(library.steamApps, "common", parsed.installDir),
          } satisfies SteamManifestInfo,
        };
      } catch (error) {
        return {
          error: `steam: cannot read ${candidate.entry.name} (${
            error instanceof Error ? error.message : String(error)
          })`,
        };
      }
    });
    for (const outcome of outcomes) {
      if ("manifest" in outcome) manifests.push(outcome.manifest);
      else errors.push(outcome.error);
    }
  }

  return { manifests, probed, errors, root: roots.root, libraries };
}

/**
 * Manifest-less fallback: `steamapps/common/<dir>` folders. Identity comes
 * from a `steam_appid.txt` inside the folder (or one level down), which is
 * what Steam itself and most shipped builds use. Folders with no appid are
 * still reported with a synthesised id so a game is not silently lost.
 */
async function scanCommonFolders(
  libraries: SteamLibrary[],
  probed: string[],
  known: Set<number>,
): Promise<Array<{ appId: string; name: string; installPath: string; fromManifest: boolean }>> {
  const out: Array<{
    appId: string;
    name: string;
    installPath: string;
    fromManifest: boolean;
  }> = [];

  for (const library of libraries) {
    const commonDir = path.join(library.steamApps, "common");
    probed.push(commonDir);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(commonDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const dirEntries = entries.filter((entry) => entry.isDirectory());
    const appIds = await mapBoundedOrder(dirEntries, 8, (entry) =>
      readSteamAppIdFile(path.join(commonDir, entry.name)),
    );
    dirEntries.forEach((entry, index) => {
      const appId = appIds[index];
      if (appId !== null && known.has(appId)) return;
      out.push({
        appId: appId !== null ? String(appId) : `dir:${entry.name.toLowerCase()}`,
        name: entry.name,
        installPath: path.join(commonDir, entry.name),
        fromManifest: false,
      });
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return out;
}

async function readSteamAppIdFile(dir: string): Promise<number | null> {
  const candidates = [
    path.join(dir, "steam_appid.txt"),
    path.join(dir, "Steam_appid.txt"),
  ];
  for (const candidate of candidates) {
    try {
      const raw = await fs.promises.readFile(candidate, "utf8");
      const id = Number(raw.trim().split(/\s+/)[0]);
      if (Number.isFinite(id) && id > 0) return id;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/**
 * Steam ships tools alongside games: the redistributable depot, SteamVR, the
 * Linux runtimes and Proton all have manifests under `steamapps/common` and
 * are "fully installed". They are not games and must not enter the library.
 */
export function isSteamTool(name: string, installDir: string): boolean {
  const haystack = `${name} ${installDir}`.toLowerCase();
  return (
    haystack.includes("proton") ||
    haystack.includes("steamworks") ||
    haystack.includes("steamvr") ||
    haystack.includes("steam linux runtime") ||
    haystack.includes("steamlinuxruntime") ||
    haystack.includes("steam controller") ||
    haystack.includes("steam link")
  );
}

/** Full Steam scan: manifests first, `common/` fallback when none are usable. */
export async function scanSteam(): Promise<StoreScanResult> {
  // Reuse the root/libraries the manifest scan already resolved instead of
  // probing the registry (several `reg.exe` spawns) a second time per scan.
  const { manifests, probed, errors, root, libraries } = await scanSteamManifests();
  const installs: DetectedInstall[] = [];

  const known = new Set(manifests.map((manifest) => manifest.appId));

  const installDirExists = await mapBoundedOrder(manifests, 8, async (manifest) => {
    try {
      return (await fs.promises.stat(manifest.installPath)).isDirectory();
    } catch {
      return false;
    }
  });
  const accepted: Array<{ manifest: (typeof manifests)[number]; installDir: string }> = [];
  manifests.forEach((manifest, index) => {
    const exists = installDirExists[index];
    // Rust accepts a manifest that claims "fully installed" OR whose composed
    // install directory exists (StateFlags can lag reality).
    if (!manifest.fullyInstalled && !exists) return;
    const name = manifest.name || path.basename(manifest.installPath);
    if (isSteamTool(name, manifest.installDir)) return;
    accepted.push({
      manifest,
      installDir: exists ? manifest.installPath : "",
    });
  });

  // Exe resolution is the only expensive part of a Steam scan (it stats a
  // bounded slice of each install), so fan it out over four workers instead of
  // charging the whole scan serially.
  const resolved = new Array<string | null>(accepted.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= accepted.length) return;
      const entry = accepted[index];
      const name = entry.manifest.name || path.basename(entry.manifest.installPath);
      resolved[index] = entry.installDir
        ? await resolveExecutable(entry.installDir, name)
        : null;
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(4, Math.max(1, accepted.length)) }, () => worker()),
  );

  for (let index = 0; index < accepted.length; index += 1) {
    const { manifest, installDir } = accepted[index];
    const name = manifest.name || path.basename(manifest.installPath);
    installs.push({
      store: "steam",
      storeId: String(manifest.appId),
      name,
      installDir: installDir || null,
      exePath: resolved[index],
      sizeBytes: manifest.sizeOnDisk ?? undefined,
      installed: true,
      extra: { appId: manifest.appId },
    });
  }

  // The classic Rust path only ever looks at manifests. A library that has
  // none but does have `common/` folders is the "Steam is not managing this
  // install" case; recovering those is the documented fallback.
  if (installs.length === 0 && libraries.length > 0) {
    const folders = await scanCommonFolders(libraries, probed, known);
    const exes = await mapBoundedOrder(folders, 4, (folder) =>
      resolveExecutable(folder.installPath, folder.name),
    );
    folders.forEach((folder, index) => {
      installs.push({
        store: "steam",
        storeId: folder.appId,
        name: folder.name,
        installDir: folder.installPath,
        exePath: exes[index],
        installed: true,
        extra: folder.appId.startsWith("dir:") ? { unregistered: true } : undefined,
      });
    });
  }

  return {
    store: "steam",
    available: root !== null,
    installs,
    probed,
    errors,
  };
}

export async function steamManifestFor(appId: number): Promise<SteamManifestInfo | null> {
  const { manifests } = await scanSteamManifests();
  return manifests.find((entry) => entry.appId === appId) ?? null;
}

// ── Family group (localconfig.vdf) ─────────────────────────────────────

/** SteamID64 base for accountid32: `steamId64 = 76561197960265728 + accountId`. */
const STEAMID64_BASE = 76561197960265728n;

function accountIdFromSteamId(steamId: string): number {
  try {
    const value = BigInt(steamId);
    const accountId = value - STEAMID64_BASE;
    return accountId >= 0n && accountId <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(accountId)
      : 0;
  } catch {
    return 0;
  }
}

function isObjectNode(value: VdfValue | undefined): value is VdfObject {
  return Boolean(value) && typeof value === "object";
}

/** The members container of a group node, across the key spellings Steam has used. */
function membersNode(group: VdfObject): VdfObject | null {
  for (const key of ["members", "Members", "users", "Users", "family_members", "FamilyMembers"]) {
    const node = vdfObject(group, key);
    if (node) return node;
  }
  return null;
}

function parseFamilyMembers(
  members: VdfObject,
  currentAccountId: number | null,
): SteamFamilyMember[] {
  const out: SteamFamilyMember[] = [];
  const seen = new Set<string>();

  const push = (steamIdRaw: string, value: VdfValue | undefined): void => {
    const steamId = steamIdRaw.trim();
    if (!/^\d{17}$/.test(steamId) || seen.has(steamId)) return;
    seen.add(steamId);

    const obj = isObjectNode(value) ? value : null;
    let role = obj ? (vdfNumber(obj, "role") ?? 0) : 0;
    if (!obj || role === 0) {
      if (typeof value === "string") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) role = parsed;
      }
    }
    const accountId = accountIdFromSteamId(steamId);
    const currentFlag = obj
      ? (vdfString(obj, "iscurrentuser") ?? vdfString(obj, "currentuser") ?? "")
          .trim()
          .toLowerCase()
      : "";
    out.push({
      steamId,
      accountId,
      role: Math.trunc(role) || 0,
      personaName:
        (obj
          ? (vdfString(obj, "personaname") ??
            vdfString(obj, "persona_name") ??
            vdfString(obj, "displayname") ??
            vdfString(obj, "name"))
          : null) || undefined,
      avatarUrl:
        (obj
          ? (vdfString(obj, "avatarurl") ??
            vdfString(obj, "avatarfull") ??
            vdfString(obj, "avatar"))
          : null) || undefined,
      profileUrl:
        (obj ? (vdfString(obj, "profileurl") ?? vdfString(obj, "profile_url")) : null) ||
        undefined,
      isCurrentUser:
        currentFlag === "1" ||
        currentFlag === "true" ||
        (currentAccountId !== null && accountId !== 0 && accountId === currentAccountId),
    });
  };

  for (const [key, value] of Object.entries(members)) {
    if (/^\d{17}$/.test(key)) {
      push(key, value);
      continue;
    }
    // Entry keyed by account id or index, with the SteamID64 inside the value.
    if (isObjectNode(value)) {
      const steamId =
        vdfString(value, "steamid") ??
        vdfString(value, "steamId") ??
        vdfString(value, "steam_id") ??
        vdfString(value, "id");
      if (steamId) push(steamId, value);
    }
  }
  return out;
}

/**
 * Depth-first search for a family-group node: an object holding a members
 * container whose entries are keyed by (or carry) SteamID64s. `parentKey` is
 * the VDF key the node was stored under (often the numeric group id).
 */
function findFamilyGroupNode(
  node: VdfObject,
  parentKey: string,
  currentAccountId: number | null,
  depth: number,
): SteamFamilyGroup | null {
  if (depth > 12) return null;

  const members = membersNode(node);
  if (members) {
    const parsed = parseFamilyMembers(members, currentAccountId);
    if (parsed.length > 0) {
      const role = vdfNumber(node, "role") ?? vdfNumber(node, "myrole") ?? 0;
      const groupId =
        vdfString(node, "groupid") ??
        vdfString(node, "group_id") ??
        vdfString(node, "id") ??
        (/^[\w-]+$/.test(parentKey) ? parentKey : "");
      const name =
        vdfString(node, "groupname") ??
        vdfString(node, "group_name") ??
        vdfString(node, "name") ??
        vdfString(node, "title") ??
        "";
      return {
        groupId,
        name: name || "Steam Family",
        role: Math.trunc(role) || 0,
        members: parsed,
      };
    }
  }

  for (const [key, value] of Object.entries(node)) {
    if (!isObjectNode(value)) continue;
    const found = findFamilyGroupNode(value, key, currentAccountId, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * The current user's Steam Family group, parsed from
 * `userdata/<accountid>/config/localconfig.vdf` across every library folder.
 * `localconfig.vdf` does not reliably carry persona names or avatar URLs, so
 * those stay `undefined` (the tile falls back to the account id) until a
 * summaries enrichment pass exists. Returns `null` when Steam is not
 * installed, no localconfig exists, or no family group is recorded there.
 * Never throws.
 */
export async function getSteamFamilyGroup(): Promise<SteamFamilyGroup | null> {
  try {
    const { root } = await findSteamRoot();
    if (!root) return null;
    const libraries = await steamLibraries(root);

    for (const library of libraries) {
      const userdataDir = path.join(library.root, "userdata");
      let accountDirs: fs.Dirent[];
      try {
        accountDirs = await fs.promises.readdir(userdataDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of accountDirs) {
        if (!entry.isDirectory()) continue;
        const accountId = Number(entry.name);
        const currentAccountId = Number.isFinite(accountId) ? Math.trunc(accountId) : null;
        const localconfigPath = path.join(userdataDir, entry.name, "config", "localconfig.vdf");
        let raw = "";
        try {
          raw = await fs.promises.readFile(localconfigPath, "utf8");
        } catch {
          continue;
        }
        if (!raw) continue;
        const group = findFamilyGroupNode(parseVdf(raw), "", currentAccountId, 0);
        if (group) return group;
      }
    }
    return null;
  } catch (error) {
    console.warn(
      "[steam] could not read the family group:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}
