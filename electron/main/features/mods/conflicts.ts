/**
 * File-conflict computation for installed mods.
 *
 * A conflict is one deployed path supplied by more than one mod. Folder mods
 * contribute their relative file tree; single-file providers (plugins, DLLs,
 * PAKs) contribute their file name. Deployment wrappers (`Data/`,
 * `BepInEx/plugins/`, `Content/Paks/`) are stripped so archives packaged with
 * or without them still line up.
 */
import fsp from "node:fs/promises";
import path from "node:path";
import type { ModConflict } from "./types";
import { walkRelative } from "./util";

export interface ConflictCandidate {
  id: string;
  path: string;
  kind: string;
  enabled: boolean;
  loadOrder: number;
}

const MAX_CONFLICTS = 500;

/** Per-mod metadata that every mod ships and that never means a real clash. */
const IGNORED_NAMES = new Set([
  "publishedfileid.txt",
  "preview.png",
  "preview.jpg",
  "icon.png",
  "poster.png",
  "thumbnail.png",
  "modinfo.json",
  "mod.info",
  "info.json",
  "manifest.json",
  "mod.json",
  "descriptor.mod",
  ".gitkeep",
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
]);

/** Longest prefixes first so `bepinex/plugins/` wins over `bepinex/`. */
const DEPLOYMENT_PREFIXES = [
  "bepinex/plugins/",
  "bepinex/patchers/",
  "bepinex/",
  "content/paks/",
  "content/",
  "data/",
];

export function normalizeConflictPath(relative: string): string {
  let key = relative.replace(/\\/g, "/").normalize("NFC").toLowerCase();
  while (key.startsWith("./")) key = key.slice(2);
  for (const prefix of DEPLOYMENT_PREFIXES) {
    if (key.startsWith(prefix)) {
      key = key.slice(prefix.length);
      break;
    }
  }
  // Project Zomboid Workshop items wrap every mod in `mods/<Name>/`; the game
  // merges those mods into one virtual media tree, so the wrapper is not part
  // of the deployed path. `common/` inside a mod is layered under that tree.
  if (key.startsWith("mods/")) {
    const rest = key.slice("mods/".length);
    const slash = rest.indexOf("/");
    if (slash > 0) {
      key = rest.slice(slash + 1);
      if (key.startsWith("common/")) key = key.slice("common/".length);
    }
  }
  return key;
}

function isIgnoredConflictPath(key: string): boolean {
  if (!key) return true;
  if (IGNORED_NAMES.has(key)) return true;
  if (key.startsWith("about/")) return true;
  const name = key.slice(key.lastIndexOf("/") + 1);
  if (IGNORED_NAMES.has(name)) return true;
  return (
    name.startsWith("readme") ||
    name.startsWith("license") ||
    name.startsWith("changelog")
  );
}

export async function computeConflicts(
  mods: ConflictCandidate[],
): Promise<ModConflict[]> {
  const byPath = new Map<string, Set<string>>();

  const add = (key: string, id: string) => {
    if (!key || isIgnoredConflictPath(key)) return;
    const providers = byPath.get(key);
    if (providers) providers.add(id);
    else byPath.set(key, new Set([id]));
  };

  const isDirAsync = async (candidate: string): Promise<boolean> => {
    try {
      return (await fsp.stat(candidate)).isDirectory();
    } catch {
      return false;
    }
  };
  const isFileAsync = async (candidate: string): Promise<boolean> => {
    try {
      return (await fsp.stat(candidate)).isFile();
    } catch {
      return false;
    }
  };

  // Walk every mod in parallel, then add paths in the original mod order so
  // provider insertion order (and therefore tie-breaking below) is unchanged.
  const perModFiles = await Promise.all(
    mods.map(async (mod): Promise<string[]> => {
      if (mod.kind === "folder") {
        if (!(await isDirAsync(mod.path))) return [];
        // Sorted so the 5k cap keeps the same subset between runs.
        return walkRelative(mod.path, 5_000, true);
      }
      // A single-file provider replaces one deployed file: two mods shipping
      // the same DLL/plugin/PAK name collide regardless of their roots.
      return (await isFileAsync(mod.path)) ? [path.basename(mod.path)] : [];
    }),
  );
  perModFiles.forEach((files, index) => {
    const mod = mods[index];
    if (!mod) return;
    for (const file of files) add(normalizeConflictPath(file), mod.id);
  });

  const byId = new Map(mods.map((row) => [row.id, row]));
  const conflicts: ModConflict[] = [];
  for (const [relativePath, ids] of byPath) {
    if (ids.size <= 1) continue;
    const providers = [...ids]
      .map((id) => byId.get(id))
      .filter((row): row is ConflictCandidate => row !== undefined)
      .sort((a, b) => a.loadOrder - b.loadOrder);
    if (providers.length <= 1) continue;

    const winner = [...providers].reverse().find((row) => row.enabled);
    conflicts.push({
      relativePath,
      modIds: providers.map((row) => row.id),
      ...(winner ? { winnerModId: winner.id } : {}),
      disabledModIds: providers
        .filter((row) => !row.enabled)
        .map((row) => row.id),
    });
  }

  conflicts.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return conflicts.slice(0, MAX_CONFLICTS);
}
