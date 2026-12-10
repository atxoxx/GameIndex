/**
 * In-app updates for the Electron build.
 *
 * Two update channels exist because the app ships two shapes with different
 * capabilities:
 *
 *  • NSIS installers and Linux AppImages are handled by `electron-updater`,
 *    which reads the `app-update.yml` embedded by electron-builder and consumes
 *    the `latest*.yml` feed served from the rolling `electron-latest` release.
 *  • The Windows portable `.exe` cannot be replaced by an installer, so it
 *    uses the same "download the new portable binary, swap it, relaunch"
 *    contract the Tauri build had. GitHub exposes a sha256 digest for every
 *    release asset, which is verified before the staged file is applied.
 *
 * The renderer never talks to `electron-updater` directly: it calls the
 * `updater_*` commands and listens for `updater-progress` events.
 */
import { app } from "electron";
import type { AppUpdater, UpdateInfo as ElectronUpdateInfo } from "electron-updater";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { emit } from "../../ipc";
import { httpText } from "../../lib/http";
import { loadAutoUpdater } from "../../lib/lazyDeps";
import crypto from "node:crypto";
import { recordBreadcrumb, redactErrorText } from "../diagnostics/crashLog";
import { downloadPortableUpdate } from "../backup/portableUpdate";
import {
  digestToSha256,
  isNewerVersion,
  portableVersionFromName,
} from "./version";

export type UpdaterMode =
  | "nsis"
  | "portable"
  | "appimage"
  | "deb"
  | "macos"
  | "dev"
  | "unsupported";

export interface UpdaterInstallInfo {
  mode: UpdaterMode;
  /** `latest.json` platform key the renderer should request (null = none). */
  target: string | null;
  currentVersion: string;
  /** Whether this build can install an update in place. */
  supported: boolean;
  /** Honest limitation note (e.g. manual package-manager hand-off). */
  reason?: string;
}

export interface PortableArtifact {
  url: string;
  sha256: string | null;
  sizeBytes: number | null;
  fileName: string | null;
}

export interface UpdaterCheckResult {
  available: boolean;
  version?: string;
  body?: string;
  date?: string;
  /** Set for the portable channel; electron-updater handles the rest. */
  portable?: PortableArtifact;
  target?: string | null;
  /** Why no downloadable update exists for this build (honest unsupported). */
  reason?: string;
}

/** Emit an updater failure on the existing event channel + a dedicated one. */
export function emitUpdaterError(error: unknown): void {
  const message = redactErrorText(error instanceof Error ? error.message : String(error));
  console.error("[updater] error:", message);
  try {
    recordBreadcrumb("updater", message);
  } catch {
    /* best effort */
  }
  try {
    emit("updater:error", { message });
  } catch {
    /* renderer may not be up yet */
  }
  try {
    emit("updater-progress", { event: "Error", data: { message } });
  } catch {
    /* renderer may not be up yet */
  }
}

const WINDOWS_PORTABLE_TARGET = "windows-x86_64";
const WINDOWS_NSIS_TARGET = "windows-x86_64-nsis";
const LINUX_APPIMAGE_TARGET = "linux-x86_64";
const LINUX_DEB_TARGET = "linux-x86_64-deb";

const GITHUB_CHANNEL_RELEASE_URL =
  "https://api.github.com/repos/atxoxx/GameIndex/releases/tags/electron-latest";
/** GitHub allows 60 unauthenticated requests/hour; one check per 10 min is plenty. */
const CHECK_CACHE_MS = 10 * 60_000;

/** The Windows portable wrapper sets these next to the original `.exe`. */
function portableExecutablePath(): string | null {
  if (process.platform !== "win32") return null;
  const file = process.env.PORTABLE_EXECUTABLE_FILE;
  if (file) return path.resolve(file);
  const dir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (dir) {
    const name = path.basename(process.execPath);
    return path.join(path.resolve(dir), name);
  }
  return null;
}

export function getUpdaterInstallInfo(): UpdaterInstallInfo {
  const version = app.getVersion();
  if (!app.isPackaged) {
    return { mode: "dev", target: null, currentVersion: version, supported: false };
  }
  if (portableExecutablePath()) {
    return {
      mode: "portable",
      target: WINDOWS_PORTABLE_TARGET,
      currentVersion: version,
      supported: true,
    };
  }
  if (process.platform === "win32") {
    return {
      mode: "nsis",
      target: WINDOWS_NSIS_TARGET,
      currentVersion: version,
      supported: true,
    };
  }
  if (process.platform === "linux") {
    if (process.env.APPIMAGE) {
      return {
        mode: "appimage",
        target: LINUX_APPIMAGE_TARGET,
        currentVersion: version,
        supported: true,
      };
    }
    return {
      mode: "deb",
      target: LINUX_DEB_TARGET,
      currentVersion: version,
      // Functional but manual: download the .deb asset (when the release
      // provides one) and hand it to xdg-open / the package manager — there
      // is no silent in-place install for signed-package builds. When the
      // release has no .deb asset, check/download report unsupported.
      supported: true,
      reason:
        "Downloads the .deb from the release and opens it with your package manager (no silent install).",
    };
  }
  if (process.platform === "darwin") {
    return {
      mode: "macos",
      target: "darwin",
      currentVersion: version,
      supported: true,
      reason:
        "Downloads the .dmg/.zip from the release to cache and opens it (no silent install).",
    };
  }
  return {
    mode: "unsupported",
    target: null,
    currentVersion: version,
    supported: false,
    reason: "No update channel for this platform.",
  };
}

// ── Version helpers ──────────────────────────────────────────────────────────

function releaseNotesToText(info: ElectronUpdateInfo | null | undefined): string | undefined {
  const notes = info?.releaseNotes;
  if (!notes) return undefined;
  if (typeof notes === "string") return notes;
  if (Array.isArray(notes)) {
    return notes
      .map((entry) => {
        if (typeof entry === "string") return entry;
        return entry?.note ?? "";
      })
      .filter(Boolean)
      .join("\n\n");
  }
  return undefined;
}

// ── electron-updater (NSIS / AppImage) ──────────────────────────────────────

let updaterConfigured = false;
/** electron-updater has emitted `update-downloaded` (installUpdate gate). */
let updateDownloaded = false;
/** Last release artifact found by a check (deb/macOS download+open flow). */
let lastReleaseArtifact: (PortableArtifact & { kind: "deb" | "macos" }) | null = null;
/** Staged deb/macOS artifact path after a successful download. */
let stagedReleaseArtifactPath: string | null = null;

/**
 * Load `electron-updater` on first use and wire its progress events once.
 * Deferring the import keeps the package out of the boot graph.
 */
async function configureUpdater(): Promise<AppUpdater> {
  const autoUpdater = await loadAutoUpdater();
  if (updaterConfigured) return autoUpdater;
  updaterConfigured = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = {
    info: (message?: unknown) => console.info("[updater]", message),
    warn: (message?: unknown) => console.warn("[updater]", message),
    error: (message?: unknown) => console.error("[updater]", message),
    debug: (message?: unknown) => console.debug("[updater]", message),
  } as unknown as typeof autoUpdater.logger;
  autoUpdater.on("download-progress", (progress) => {
    emit("updater-progress", {
      event: "Progress",
      data: {
        downloaded: Math.round(progress.transferred ?? 0),
        total: Math.round(progress.total ?? 0),
        percent: progress.percent ?? 0,
        bytesPerSecond: Math.round(progress.bytesPerSecond ?? 0),
      },
    });
  });
  autoUpdater.on("update-downloaded", () => {
    updateDownloaded = true;
    emit("updater-progress", { event: "Finished", data: null });
  });
  autoUpdater.on("error", (error) => {
    emitUpdaterError(error);
  });
  return autoUpdater;
}

/** True when the error means "the feed has no release yet", not a real failure. */
function isMissingFeedError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    message.includes("404") ||
    message.includes("not found") ||
    message.includes("no published") ||
    (message.includes("latest.yml") && message.includes("unable")) ||
    (message.includes("cannot find") && message.includes("app-update.yml"))
  );
}

async function checkInstalledBuild(): Promise<UpdaterCheckResult> {
  const autoUpdater = await configureUpdater();
  try {
    const result = await autoUpdater.checkForUpdates();
    if (!result?.updateInfo) return { available: false, target: getUpdaterInstallInfo().target };
    const info = result.updateInfo;
    if (!isNewerVersion(info.version, app.getVersion())) {
      return { available: false, target: getUpdaterInstallInfo().target };
    }
    return {
      available: true,
      version: info.version,
      body: releaseNotesToText(info),
      date: info.releaseDate,
      target: getUpdaterInstallInfo().target,
    };
  } catch (error) {
    if (isMissingFeedError(error)) return { available: false, target: getUpdaterInstallInfo().target };
    throw error;
  }
}

// ── Portable channel (GitHub releases) ──────────────────────────────────────

interface GithubAsset {
  name?: string;
  size?: number;
  digest?: string | null;
  browser_download_url?: string;
}

interface GithubRelease {
  tag_name?: string;
  name?: string;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  assets?: GithubAsset[];
}

let channelCache: { at: number; release: GithubRelease | null } | null = null;

/**
 * The rolling `electron-latest` prerelease is the updater feed: the release
 * workflow uploads every installer plus `latest*.yml` there, so this stays a
 * stable, public URL even while the versioned release is still a draft.
 */
async function fetchChannelRelease(): Promise<GithubRelease | null> {
  if (channelCache && Date.now() - channelCache.at < CHECK_CACHE_MS) {
    return channelCache.release;
  }
  const response = await httpText(GITHUB_CHANNEL_RELEASE_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": `GameIndex/${app.getVersion()}`,
    },
    timeoutMs: 15_000,
  });
  if (response.status === 404) {
    channelCache = { at: Date.now(), release: null };
    return null;
  }
  if (!response.ok) {
    throw new Error(`GitHub release request failed (${response.status})`);
  }
  const release = JSON.parse(response.text) as GithubRelease;
  channelCache = { at: Date.now(), release: release ?? null };
  return release ?? null;
}

async function checkPortableBuild(): Promise<UpdaterCheckResult> {
  const current = app.getVersion();
  const release = await fetchChannelRelease();
  if (!release) return { available: false, target: WINDOWS_PORTABLE_TARGET };

  // Multiple versions can linger in the rolling release during a transition;
  // pick the highest one and ignore anything not newer than this build.
  const candidates = (release.assets ?? [])
    .filter((asset) => /_portable\.exe$/i.test(asset.name ?? ""))
    .map((asset) => ({ asset, version: portableVersionFromName(asset.name) }))
    .filter(
      (entry): entry is { asset: GithubAsset; version: string } =>
        Boolean(entry.version) && isNewerVersion(entry.version as string, current),
    )
    .sort((a, b) => (isNewerVersion(a.version, b.version) ? -1 : 1));

  const newest = candidates[0];
  if (!newest?.asset.browser_download_url) {
    return { available: false, target: WINDOWS_PORTABLE_TARGET };
  }

  return {
    available: true,
    version: newest.version,
    body: release.body ?? undefined,
    date: release.published_at ?? undefined,
    target: WINDOWS_PORTABLE_TARGET,
    portable: {
      url: newest.asset.browser_download_url,
      sha256: digestToSha256(newest.asset.digest),
      sizeBytes: typeof newest.asset.size === "number" ? newest.asset.size : null,
      fileName: newest.asset.name ?? null,
    },
  };
}

function versionFromAssetName(name: string | undefined): string | null {
  const match = /(\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?)/.exec(name ?? "");
  return match ? match[1] : null;
}

/**
 * deb/macOS channel: find the matching release asset (.deb, or .dmg/.zip for
 * macOS) in the rolling release. Returns available:false with an honest
 * reason when the release provides no such asset — never fake-supported.
 */
async function checkReleaseAssetBuild(
  kind: "deb" | "macos",
): Promise<UpdaterCheckResult> {
  const target = kind === "deb" ? LINUX_DEB_TARGET : "darwin";
  const current = app.getVersion();
  const release = await fetchChannelRelease();
  if (!release) {
    return {
      available: false,
      target,
      reason: "No release is published yet, so there is no update asset to download.",
    };
  }
  const matches = (name: string): boolean =>
    kind === "deb"
      ? /\.deb$/i.test(name)
      : /\.(dmg|zip)$/i.test(name) &&
        (/darwin|mac|osx/i.test(name) || /\.dmg$/i.test(name));
  const candidates = (release.assets ?? [])
    .filter((asset) => asset.name && matches(asset.name))
    .map((asset) => ({ asset, version: versionFromAssetName(asset.name) }))
    .filter(
      (entry): entry is { asset: GithubAsset; version: string } =>
        Boolean(entry.version) && isNewerVersion(entry.version as string, current),
    )
    .sort((a, b) => (isNewerVersion(a.version, b.version) ? -1 : 1));
  const newest = candidates[0];
  if (!newest?.asset.browser_download_url) {
    return {
      available: false,
      target,
      reason:
        kind === "deb"
          ? "This release does not provide a .deb asset, so this build cannot self-update."
          : "This release does not provide a macOS .dmg/.zip asset, so this build cannot self-update.",
    };
  }
  const portable: PortableArtifact = {
    url: newest.asset.browser_download_url,
    sha256: digestToSha256(newest.asset.digest),
    sizeBytes: typeof newest.asset.size === "number" ? newest.asset.size : null,
    fileName: newest.asset.name ?? null,
  };
  lastReleaseArtifact = { ...portable, kind };
  return {
    available: true,
    version: newest.version,
    body: release.body ?? undefined,
    date: release.published_at ?? undefined,
    target,
    portable,
  };
}

async function resolveReleaseArtifact(
  kind: "deb" | "macos",
): Promise<PortableArtifact & { kind: "deb" | "macos" }> {
  if (lastReleaseArtifact?.kind === kind && lastReleaseArtifact.url) {
    return lastReleaseArtifact;
  }
  const result = await checkReleaseAssetBuild(kind);
  if (!result.available || !result.portable) {
    throw new Error(
      result.reason ?? `No ${kind} update asset is available in the current release.`,
    );
  }
  return { ...result.portable, kind };
}

function openStagedArtifact(kind: "deb" | "macos", stagedPath: string): Promise<void> {
  const command = kind === "deb" ? "xdg-open" : "open";
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    try {
      const child = spawn(command, [stagedPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        reject(
          new Error(
            `Could not hand the update to ${command}: ${redactErrorText(error.message)}. Open ${path.basename(stagedPath)} manually to install.`,
          ),
        );
      });
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve();
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

// ── Public API (commands) ───────────────────────────────────────────────────

export async function checkForUpdates(): Promise<UpdaterCheckResult> {
  const info = getUpdaterInstallInfo();
  switch (info.mode) {
    case "portable":
      return checkPortableBuild();
    case "nsis":
    case "appimage":
      return checkInstalledBuild();
    case "deb":
      return checkReleaseAssetBuild("deb");
    case "macos":
      return checkReleaseAssetBuild("macos");
    default:
      return { available: false, target: info.target, reason: info.reason };
  }
}

export async function downloadUpdate(): Promise<void> {
  const info = getUpdaterInstallInfo();
  try {
    if (info.mode === "deb" || info.mode === "macos") {
      const artifact = await resolveReleaseArtifact(info.mode);
      emit("updater-progress", {
        event: "Started",
        data: { contentLength: artifact.sizeBytes ?? 0 },
      });
      const staged = await downloadPortableUpdate(
        {
          url: artifact.url,
          sha256: artifact.sha256 ?? undefined,
          sizeBytes: artifact.sizeBytes ?? undefined,
          fileName: artifact.fileName ?? undefined,
        },
        { window: null, sender: null },
      );
      stagedReleaseArtifactPath = staged.path;
      emit("updater-progress", { event: "Finished", data: null });
      return;
    }
    if (info.mode !== "nsis" && info.mode !== "appimage") {
      throw new Error(`This build updates through a different channel (${info.mode})`);
    }
    const autoUpdater = await configureUpdater();
    emit("updater-progress", { event: "Started", data: { contentLength: 0 } });
    await autoUpdater.downloadUpdate();
  } catch (error) {
    emitUpdaterError(error);
    throw error;
  }
}

export async function installUpdate(): Promise<void> {
  const info = getUpdaterInstallInfo();
  try {
    if (info.mode === "deb" || info.mode === "macos") {
      if (!stagedReleaseArtifactPath || !fs.existsSync(stagedReleaseArtifactPath)) {
        throw new Error(
          `No downloaded ${info.mode} update is staged yet — run updater_download first (${
            info.reason ?? "manual hand-off required"
          })`,
        );
      }
      await openStagedArtifact(info.mode, stagedReleaseArtifactPath);
      return;
    }
    if (info.mode !== "nsis" && info.mode !== "appimage") {
      throw new Error(`This build updates through a different channel (${info.mode})`);
    }
    if (!updateDownloaded) {
      throw new Error(
        "No update has been downloaded yet — check for updates and download first, then install.",
      );
    }
    const autoUpdater = await loadAutoUpdater();
    // `isSilent = false` keeps the installer UI, `isForceRunAfter = true`
    // relaunches GameIndex when it finishes.
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
  } catch (error) {
    emitUpdaterError(error);
    throw error;
  }
}

function escapeCmd(value: string): string {
  // The swap script is a cmd.exe batch file: a `"` would break out of the
  // quoted `set "SRC=…"` assignment (and cannot appear in a Windows path),
  // and `%` must be doubled or it expands as a batch variable. `$` needs no
  // escaping in cmd.exe — there is no $-interpolation there (unlike
  // PowerShell) — so it is left literal; the staging-dir check in
  // applyPortableUpdate is the real injection boundary.
  return value.replace(/"/g, "").replace(/%/g, "%%");
}

async function sha256OfFile(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

/**
 * Replace the running portable executable with the staged one and relaunch it.
 *
 * The script waits for this process to exit first (Windows locks a running
 * image), retries the copy briefly, then starts the new binary. It deletes
 * itself afterwards.
 */
export async function applyPortableUpdate(
  stagedPath: string,
  relaunch = true,
  expectedSha256?: string | null,
): Promise<void> {
  const target = portableExecutablePath();
  if (!target) throw new Error("This build is not a portable executable");
  if (!stagedPath) throw new Error("No staged update file");
  if (!fs.existsSync(stagedPath)) throw new Error(`Staged update is missing: ${stagedPath}`);
  if (process.platform !== "win32") throw new Error("Portable updates are Windows-only");

  // Verify the staged file: it must live inside the update staging dir, and
  // when the release manifest supplied a sha256 it must match exactly. With
  // no manifest hash the apply proceeds but logs a loud warning (the hash
  // was optional at download time; refusing here without one would strand
  // updates whose feed predates digests).
  const stagingRoot = path.resolve(app.getPath("temp"), "gameindex-update");
  const resolvedStaged = path.resolve(stagedPath);
  const rel = path.relative(stagingRoot, resolvedStaged);
  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    throw new Error("Staged update is outside the update staging folder — refusing to apply it.");
  }
  const expected = (expectedSha256 ?? "")
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, "");
  if (expected) {
    const actual = await sha256OfFile(resolvedStaged);
    if (actual !== expected) {
      await fsp.rm(resolvedStaged, { force: true }).catch(() => undefined);
      throw new Error("Update verification failed: staged file hash mismatch — refusing to apply.");
    }
  } else {
    console.warn(
      "[updater] applying staged update without a manifest sha256 (unverified)",
    );
    try {
      recordBreadcrumb("updater", "portable apply without manifest sha256 (unverified)");
    } catch {
      /* best effort */
    }
  }

  const scriptPath = path.join(path.dirname(stagedPath), "apply-gameindex-update.cmd");
  const lines = [
    "@echo off",
    "setlocal",
    `set "SRC=${escapeCmd(stagedPath)}"`,
    `set "DST=${escapeCmd(target)}"`,
    `set "PID=${process.pid}"`,
    ":wait",
    'tasklist /FI "PID eq %PID%" 2>nul | find "%PID%" >nul',
    "if not errorlevel 1 (",
    "  timeout /t 1 /nobreak >nul",
    "  goto wait",
    ")",
    "set /a tries=0",
    ":copy",
    'copy /Y "%SRC%" "%DST%" >nul 2>&1',
    "if errorlevel 1 (",
    "  set /a tries+=1",
    "  if %tries% GEQ 10 goto failed",
    "  timeout /t 1 /nobreak >nul",
    "  goto copy",
    ")",
    relaunch ? 'start "" "%DST%"' : "rem relaunch disabled",
    'del "%~f0"',
    "exit /b 0",
    ":failed",
    'del "%~f0"',
    "exit /b 1",
  ];

  await fsp.writeFile(scriptPath, `${lines.join("\r\n")}\r\n`, "utf8");
  const child = spawn("cmd.exe", ["/c", scriptPath], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  // Give the helper a moment to start before this process releases the image.
  setTimeout(() => app.quit(), 250);
}

/** Test seam: clears the GitHub release cache. */
export function resetUpdaterCache(): void {
  channelCache = null;
}
