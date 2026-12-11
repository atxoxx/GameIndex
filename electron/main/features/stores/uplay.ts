/**
 * Ubisoft Connect detection.
 *
 * Port of `src-tauri/src/uplay/cache.rs::scan_installed_uplay_games` and the
 * client probe in `src-tauri/src/uplay/mod.rs`.
 *
 * Windows-only: Ubisoft Connect stores each install as
 * `HKLM\SOFTWARE\ubisoft\Launcher\Installs\<uplayId>` with `InstallDir`.
 * The game's display name is the install folder's name (Playnite parity);
 * there is no local name catalogue.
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
import type { DetectedInstall, StoreScanResult } from "./types";

const UPLAY_INSTALL_KEYS = [
  "HKLM\\SOFTWARE\\ubisoft\\Launcher\\Installs",
  "HKLM\\SOFTWARE\\WOW6432Node\\ubisoft\\Launcher\\Installs",
  "HKLM\\SOFTWARE\\Ubisoft\\Launcher\\Installs",
] as const;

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
      let name = path.basename(installDir);
      if (!name) name = `Ubisoft Game ${subkey}`;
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

  // Local product cache is a protobuf-net blob; it carries owned-but-not-
  // installed titles, which are deliberately not imported here (the renderer
  // owns the owned-library import). Availability still depends on it existing.
  const cachePath = path.join(
    process.env.LOCALAPPDATA ?? process.env.LocalAppData ?? "",
    "Ubisoft Game Launcher",
    "cache",
    "configuration",
    "configurations",
  );
  if (cachePath) {
    try {
      await fs.promises.stat(cachePath);
      probed.push(cachePath);
    } catch {
      /* no local product cache */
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
