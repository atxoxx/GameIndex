/**
 * Best-effort scanners for the remaining stores.
 *
 * Every one of these is local-only (no account): EA/Origin from the registry
 * (plus the Origin `LocalContent` XML folder when present), Battle.net from
 * the Blizzard registry hives with the Agent database as a fallback, itch.io
 * from `butler.db`, Xbox/Game Pass from the visible install folders, and the
 * Humble App from its `config.json`.
 *
 * All of them are deliberately conservative: an unknown schema or a denied
 * folder yields "no installs" rather than a guessed library.
 */
import fs from "node:fs";
import path from "node:path";
import {
  cleanRegistryPath,
  mapBoundedOrder,
  regEnumSubkeys,
  regQueryValues,
} from "./proc";
import { resolveExecutable } from "./exe";
import { describeTable, quoteIdentifier } from "../../state/db/sqlite";
import type { DetectedInstall, StoreScanResult } from "./types";

// ── EA / Origin ────────────────────────────────────────────────────────

const EA_GAME_KEYS = [
  "HKLM\\SOFTWARE\\WOW6432Node\\Electronic Arts\\EA Games",
  "HKLM\\SOFTWARE\\Electronic Arts\\EA Games",
  "HKCU\\SOFTWARE\\Electronic Arts\\EA Games",
] as const;

export async function scanEa(): Promise<StoreScanResult> {
  const installs: DetectedInstall[] = [];
  const probed: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const key of EA_GAME_KEYS) {
    const subkeys = await regEnumSubkeys(key);
    if (subkeys.length > 0) probed.push(key);
    // Registry queries (`reg.exe` spawns) and exe hunts are independent per
    // subkey: precompute them bounded-parallel, then merge in subkey order
    // so the seen/install checks below behave exactly as before.
    const valuesList = await mapBoundedOrder(subkeys, 6, (subkey) =>
      regQueryValues(`${key}\\${subkey}`),
    );
    const facts = await mapBoundedOrder(subkeys, 4, async (subkey, index) => {
      const values = valuesList[index];
      const rawDir =
        cleanRegistryPath(values["Install Dir"]) ||
        cleanRegistryPath(values.InstallLocation) ||
        cleanRegistryPath(values.InstallDir);
      if (!rawDir) return null;
      const installDir = rawDir.replace(/\//g, path.sep);
      let installed = false;
      try {
        installed = (await fs.promises.stat(installDir)).isDirectory();
      } catch {
        installed = false;
      }
      if (!installed) return null;
      const name = cleanRegistryPath(values.DisplayName) || subkey;
      return {
        subkey,
        name,
        installDir,
        exePath: await resolveExecutable(installDir, name),
      };
    });
    for (const fact of facts) {
      if (!fact) continue;
      const id = fact.subkey.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      installs.push({
        store: "ea",
        storeId: fact.subkey,
        name: fact.name,
        installDir: fact.installDir,
        exePath: fact.exePath,
        installed: true,
        extra: { eaKey: fact.subkey },
      });
    }
  }

  // Origin also writes per-game XML under `%ProgramData%\Origin\LocalContent`.
  const localContent = path.join(
    process.env.ProgramData ?? process.env.PROGRAMDATA ?? "C:\\ProgramData",
    "Origin",
    "LocalContent",
  );
  if (fs.existsSync(localContent)) {
    probed.push(localContent);
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(localContent, { withFileTypes: true });
    } catch (error) {
      errors.push(
        `ea: cannot read ${localContent} (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
    const dirEntries = entries.filter(
      (entry) => entry.isDirectory() && !seen.has(entry.name.toLowerCase()),
    );
    const exes = await mapBoundedOrder(dirEntries, 4, (entry) =>
      resolveExecutable(path.join(localContent, entry.name), entry.name),
    );
    dirEntries.forEach((entry, index) => {
      const exe = exes[index];
      if (!exe || seen.has(entry.name.toLowerCase())) return;
      seen.add(entry.name.toLowerCase());
      installs.push({
        store: "ea",
        storeId: entry.name,
        name: entry.name.replace(/[_-]+/g, " "),
        installDir: path.join(localContent, entry.name),
        exePath: exe,
        installed: true,
      });
    });
  }

  return {
    store: "ea",
    available: probed.length > 0,
    installs,
    probed,
    errors,
  };
}

// ── Battle.net ─────────────────────────────────────────────────────────

const BLIZZARD_KEYS = [
  "HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment",
  "HKLM\\SOFTWARE\\Blizzard Entertainment",
] as const;

/** Product codes the Blizzard registry uses, for a readable fallback name. */
const BLIZZARD_PRODUCT_NAMES: Record<string, string> = {
  wow: "World of Warcraft",
  wow_classic: "World of Warcraft Classic",
  wow_classic_era: "World of Warcraft Classic Era",
  d3: "Diablo III",
  d4: "Diablo IV",
  hero: "Heroes of the Storm",
  heroes: "Heroes of the Storm",
  s1: "StarCraft",
  s2: "StarCraft II",
  w3: "Warcraft III",
  hs: "Hearthstone",
  destiny2: "Destiny 2",
  cod: "Call of Duty",
  codmw: "Call of Duty: Modern Warfare",
  rtro: "Blizzard Arcade Collection",
  odin: "Call of Duty: Modern Warfare 2",
};

interface BnetRow {
  product: string;
  installPath: string;
  name?: string;
}

async function readBnetAgentDb(
  dbPath: string,
  errors: string[],
): Promise<BnetRow[]> {
  const out: BnetRow[] = [];
  let Database: typeof import("better-sqlite3");
  try {
    Database = (await import("better-sqlite3")).default;
  } catch {
    return out;
  }
  let db: import("better-sqlite3").Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    for (const table of tables) {
      let names: string[];
      try {
        names = describeTable(db, { table: table.name });
      } catch {
        continue;
      }
      const pathColumn = names.find((name) => /^(install_?path|install_?dir|path)$/i.test(name));
      const productColumn = names.find((name) => /^(product_?code|productCode|uid|product)$/i.test(name));
      const nameColumn = names.find((name) => /^(name|display_?name|title)$/i.test(name));
      if (!pathColumn || !productColumn) continue;
      const nameSelect = nameColumn ? quoteIdentifier(nameColumn) : "NULL";
      try {
        const rows = db
          .prepare(
            `SELECT ${quoteIdentifier(productColumn)} AS product, ${nameSelect} AS name, ${quoteIdentifier(pathColumn)} AS install_path FROM ${quoteIdentifier(table.name)}`,
          )
          .all() as Array<{ product: unknown; name: unknown; install_path: unknown }>;
        for (const row of rows) {
          const product = String(row.product ?? "").trim();
          const installPath = String(row.install_path ?? "").trim();
          if (!product || !installPath) continue;
          out.push({
            product,
            installPath,
            name: typeof row.name === "string" ? row.name : undefined,
          });
        }
      } catch {
        /* schema drift: skip this table */
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      errors.push(
        `battlenet: could not read ${path.basename(dbPath)} (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
  return out;
}

export async function scanBattlenet(): Promise<StoreScanResult> {
  const installs: DetectedInstall[] = [];
  const probed: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const key of BLIZZARD_KEYS) {
    const subkeys = await regEnumSubkeys(key);
    if (subkeys.length > 0) probed.push(key);
    const valuesList = await mapBoundedOrder(subkeys, 6, (subkey) =>
      regQueryValues(`${key}\\${subkey}`),
    );
    const facts = await mapBoundedOrder(subkeys, 4, async (subkey, index) => {
      const values = valuesList[index];
      const installDir = cleanRegistryPath(values.InstallPath);
      if (!installDir) return null;
      let installed = false;
      try {
        installed = (await fs.promises.stat(installDir)).isDirectory();
      } catch {
        installed = false;
      }
      if (!installed) return null;
      const product = (values.Product ?? subkey).toLowerCase();
      const name = BLIZZARD_PRODUCT_NAMES[product] ?? subkey;
      return {
        product,
        name,
        installDir,
        exePath: await resolveExecutable(installDir, name),
      };
    });
    for (const fact of facts) {
      if (!fact || seen.has(fact.product)) continue;
      seen.add(fact.product);
      installs.push({
        store: "battlenet",
        storeId: fact.product,
        name: fact.name,
        installDir: fact.installDir,
        exePath: fact.exePath,
        installed: true,
        extra: { battlenetProduct: fact.product },
      });
    }
  }

  if (installs.length === 0) {
    const candidates = [
      path.join(
        process.env.ProgramData ?? process.env.PROGRAMDATA ?? "C:\\ProgramData",
        "Battle.net",
        "Agent",
        "Agent.db",
      ),
      path.join(
        process.env.APPDATA ?? process.env.AppData ?? "",
        "Battle.net",
        "Agent",
        "product.db",
      ),
    ];
    for (const dbPath of candidates) {
      if (!dbPath) continue;
      probed.push(dbPath);
      if (!fs.existsSync(dbPath)) continue;
      const rows = await readBnetAgentDb(dbPath, errors);
      const facts = await mapBoundedOrder(rows, 4, async (row) => {
        const installDir = row.installPath.replace(/\//g, path.sep);
        try {
          if (!(await fs.promises.stat(installDir)).isDirectory()) return null;
        } catch {
          return null;
        }
        const product = row.product.toLowerCase();
        const name = row.name || BLIZZARD_PRODUCT_NAMES[product] || row.product;
        return {
          product,
          name,
          installDir,
          exePath: await resolveExecutable(installDir, name),
        };
      });
      for (const fact of facts) {
        if (!fact || seen.has(fact.product)) continue;
        seen.add(fact.product);
        installs.push({
          store: "battlenet",
          storeId: fact.product,
          name: fact.name,
          installDir: fact.installDir,
          exePath: fact.exePath,
          installed: true,
        });
      }
    }
  }

  return {
    store: "battlenet",
    available: probed.length > 0,
    installs,
    probed,
    errors,
  };
}

// ── itch.io ────────────────────────────────────────────────────────────

function itchDbPath(): string {
  return path.join(
    process.env.APPDATA ?? process.env.AppData ?? "",
    "itch",
    "db",
    "butler.db",
  );
}

export async function scanItch(): Promise<StoreScanResult> {
  const dbPath = itchDbPath();
  const probed = [dbPath];
  const errors: string[] = [];
  const installs: DetectedInstall[] = [];
  if (!fs.existsSync(dbPath)) {
    return { store: "itch", available: false, installs, probed, errors };
  }

  let Database: typeof import("better-sqlite3");
  try {
    Database = (await import("better-sqlite3")).default;
  } catch (error) {
    errors.push(
      `itch: better-sqlite3 is unavailable (${error instanceof Error ? error.message : String(error)})`,
    );
    return { store: "itch", available: true, installs, probed, errors };
  }

  let db: import("better-sqlite3").Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    // `caves` holds one installed copy: (id, game_id, path, ...). Join the
    // title from `games` when the schema allows it.
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
        name: string;
      }>
    ).map((row) => row.name);
    if (!tables.includes("caves")) {
      errors.push("itch: butler.db has no `caves` table (unsupported schema)");
      return { store: "itch", available: true, installs, probed, errors };
    }

    const hasGames = tables.includes("games");
    const sql = hasGames
      ? `SELECT caves.path AS path, caves.game_id AS game_id, games.title AS title
           FROM caves LEFT JOIN games ON games.id = caves.game_id`
      : `SELECT path, game_id, NULL AS title FROM caves`;
    const rows = db.prepare(sql).all() as Array<{
      path: unknown;
      game_id: unknown;
      title: unknown;
    }>;
    const facts = await mapBoundedOrder(rows, 4, async (row) => {
      const installDir = String(row.path ?? "").trim();
      if (!installDir) return null;
      let installed = false;
      try {
        installed = (await fs.promises.stat(installDir)).isDirectory();
      } catch {
        installed = false;
      }
      if (!installed) return null;
      const name =
        (typeof row.title === "string" && row.title.trim()) ||
        path.basename(installDir);
      return {
        storeId: String(row.game_id ?? path.basename(installDir)),
        name,
        installDir,
        exePath: await resolveExecutable(installDir, name),
      };
    });
    for (const fact of facts) {
      if (!fact) continue;
      installs.push({
        store: "itch",
        storeId: fact.storeId,
        name: fact.name,
        installDir: fact.installDir,
        exePath: fact.exePath,
        installed: true,
      });
    }
  } catch (error) {
    errors.push(
      `itch: could not read butler.db (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }

  return { store: "itch", available: true, installs, probed, errors };
}

// ── Xbox / Game Pass ───────────────────────────────────────────────────

/**
 * Xbox installs live in ACL-protected WindowsApps, but the Xbox app also
 * creates visible folders (`<drive>:\XboxGames`, `%ProgramFiles%\ModifiableWindowsApps`)
 * that carry a `MicrosoftGame.config`. Only those are read; guessing from
 * `%LOCALAPPDATA%\Packages` would surface app containers, not games.
 */
export async function scanXbox(): Promise<StoreScanResult> {
  const probed: string[] = [];
  const errors: string[] = [];
  const installs: DetectedInstall[] = [];
  const seen = new Set<string>();

  const roots: string[] = [];
  // Async twin of `proc.driveRoots()` (kept for compatibility): probing up
  // to 26 drive letters with `existsSync` blocked the main thread per scan.
  const letters: string[] = [];
  for (let code = 65; code <= 90; code += 1) letters.push(String.fromCharCode(code));
  const letterExists = await mapBoundedOrder(letters, 8, async (letter) => {
    try {
      await fs.promises.stat(`${letter}:\\`);
      return true;
    } catch {
      return false;
    }
  });
  letters.forEach((letter, index) => {
    if (letterExists[index]) roots.push(path.join(`${letter}:\\`, "XboxGames"));
  });
  const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
  roots.push(path.join(programFiles, "ModifiableWindowsApps"));

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    probed.push(root);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(root, { withFileTypes: true });
    } catch (error) {
      errors.push(
        `xbox: cannot read ${root} (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
      continue;
    }
    const dirEntries = entries.filter((entry) => entry.isDirectory());
    const facts = await mapBoundedOrder(dirEntries, 4, async (entry) => {
      const packageDir = path.join(root, entry.name);
      const candidates = [
        path.join(packageDir, "MicrosoftGame.config"),
        path.join(packageDir, "Content", "MicrosoftGame.config"),
      ];
      const exists = await Promise.all(
        candidates.map(async (candidate) => {
          try {
            await fs.promises.stat(candidate);
            return true;
          } catch {
            return false;
          }
        }),
      );
      const configIndex = exists.indexOf(true);
      if (configIndex < 0) return null;
      const configPath = candidates[configIndex];

      let name = entry.name.replace(/_[0-9.]+_.*$/, "").replace(/[._]+/g, " ");
      let executable = "";
      try {
        const raw = await fs.promises.readFile(configPath, "utf8");
        const nameMatch = raw.match(/\bName\s*=\s*"([^"]+)"/i);
        if (nameMatch) name = nameMatch[1];
        const exeMatch = raw.match(/\bExecutable\s*=\s*"([^"]+)"/i);
        if (exeMatch) executable = exeMatch[1];
      } catch {
        /* keep the folder-derived name */
      }
      const installDir = path.dirname(configPath);
      return {
        entryName: entry.name,
        key: entry.name.toLowerCase(),
        name,
        installDir,
        packageDir,
        exePath: await resolveExecutable(installDir, name, executable || null),
      };
    });
    for (const fact of facts) {
      if (!fact || seen.has(fact.key)) continue;
      seen.add(fact.key);
      installs.push({
        store: "xbox",
        storeId: fact.entryName,
        name: fact.name,
        installDir: fact.installDir,
        exePath: fact.exePath,
        installed: true,
        extra: { packageDir: fact.packageDir },
      });
    }
  }

  return { store: "xbox", available: probed.length > 0, installs, probed, errors };
}

// ── Humble App ─────────────────────────────────────────────────────────

interface HumbleEntry {
  machineName?: string;
  gameName?: string;
  status?: string;
  filePath?: string;
  executablePath?: string;
  downloadFilePath?: string;
}

export async function scanHumble(): Promise<StoreScanResult> {
  const configPath = path.join(
    process.env.APPDATA ?? process.env.AppData ?? "",
    "Humble App",
    "config.json",
  );
  const probed = [configPath];
  const errors: string[] = [];
  const installs: DetectedInstall[] = [];
  if (!configPath || !fs.existsSync(configPath)) {
    return { store: "humble", available: false, installs, probed, errors };
  }

  let config: { gameCollection4?: HumbleEntry[] };
  try {
    config = JSON.parse(await fs.promises.readFile(configPath, "utf8")) as {
      gameCollection4?: HumbleEntry[];
    };
  } catch (error) {
    errors.push(
      `humble: unparseable config.json (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
    return { store: "humble", available: true, installs, probed, errors };
  }

  const entries = config.gameCollection4 ?? [];
  const facts = await mapBoundedOrder(entries, 8, async (entry) => {
    if (entry.status !== "downloaded" && entry.status !== "installed") return null;
    const executablePath = entry.executablePath ?? "";
    const candidates = [
      entry.filePath ? path.join(entry.filePath, executablePath) : "",
      entry.downloadFilePath && entry.machineName
        ? path.join(entry.downloadFilePath, entry.machineName, executablePath)
        : "",
    ].filter(Boolean);
    const isFile = await Promise.all(
      candidates.map(async (candidate) => {
        try {
          return (await fs.promises.stat(candidate)).isFile();
        } catch {
          return false;
        }
      }),
    );
    const exeIndex = isFile.indexOf(true);
    if (exeIndex < 0) return null;
    const exe = candidates[exeIndex];
    const installDir = path.dirname(exe);
    const machineName = entry.machineName ?? path.basename(installDir);
    return {
      storeId: machineName,
      name: entry.gameName?.trim() || machineName,
      installDir,
      exePath: exe,
    };
  });
  for (const fact of facts) {
    if (!fact) continue;
    installs.push({
      store: "humble",
      storeId: fact.storeId,
      name: fact.name,
      installDir: fact.installDir,
      exePath: fact.exePath,
      installed: true,
      extra: { humbleGameId: fact.storeId },
    });
  }

  return { store: "humble", available: true, installs, probed, errors };
}
