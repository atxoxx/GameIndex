/**
 * Lazy loaders for heavy main-process dependencies.
 *
 * electron-vite bundles the main process to CJS and externalises the runtime
 * dependencies, so a static `import` becomes a top-level `require()` that runs
 * before `app.whenReady()` and before the first window. These helpers move the
 * load to the first use instead and cache it, so later calls are free.
 *
 * Most of the HTML/archive helpers below are pure synchronous parsers whose
 * callers cannot await (and whose fixtures call them directly), so they use a
 * cached `require` captured with the bundle's own resolver. That keeps their
 * public signatures unchanged while still keeping the package out of the boot
 * graph. Async-only dependencies use a cached `import()`.
 */
import { createRequire } from "node:module";
import type AdmZip from "adm-zip";
import type { AppUpdater } from "electron-updater";

type CheerioModule = typeof import("cheerio");
type AdmZipConstructor = typeof AdmZip;
type QuickJsModule = typeof import("quickjs-emscripten");

let nodeRequire: NodeRequire | null = null;

/**
 * Resolve an external dependency at call time.
 *
 * The main bundle is CJS (`electron.vite.config.ts`) and externalises the
 * runtime dependencies, so this reads the same module a static import used to,
 * just later.
 */
function requireFromBundle<T>(specifier: string): T {
  nodeRequire ??= createRequire(import.meta.url);
  return nodeRequire(specifier) as T;
}

let cheerioModule: CheerioModule | null = null;

/** Cheerio for synchronous parsers, loaded on the first HTML parse. */
export function cheerioSync(): CheerioModule {
  return (cheerioModule ??= requireFromBundle<CheerioModule>("cheerio"));
}

let cheerioPromise: Promise<CheerioModule> | null = null;

/** Async form of {@link cheerioSync} for callers that can await. */
export function loadCheerio(): Promise<CheerioModule> {
  return (cheerioPromise ??= import("cheerio"));
}

let admZipConstructor: AdmZipConstructor | null = null;

/** `adm-zip`'s constructor, loaded on the first archive read/write. */
export function admZipSync(): AdmZipConstructor {
  return (admZipConstructor ??= requireFromBundle<AdmZipConstructor>("adm-zip"));
}

/** `new AdmZip(...)`, loaded on the first archive read/write. */
export function createZip(
  fileNameOrRawData?: string | Buffer,
  options?: Partial<AdmZip.InitOptions>,
): AdmZip {
  const AdmZip = admZipSync();
  return new AdmZip(fileNameOrRawData, options);
}

let quickJsPromise: Promise<QuickJsModule> | null = null;

/** `quickjs-emscripten`, loaded when the first plugin sandbox opens. */
export function loadQuickJs(): Promise<QuickJsModule> {
  return (quickJsPromise ??= import("quickjs-emscripten"));
}

let autoUpdaterPromise: Promise<AppUpdater> | null = null;

/**
 * `electron-updater`'s singleton, loaded by the first update check/download/
 * install. The package defines `autoUpdater` as a getter on its CJS exports,
 * which Node's named-export detection does not see, so fall back to the
 * namespace's `default` (the whole `module.exports`).
 */
export function loadAutoUpdater(): Promise<AppUpdater> {
  return (autoUpdaterPromise ??= import("electron-updater").then((module) => {
    const fallback = (module as unknown as { default?: { autoUpdater?: AppUpdater } }).default;
    const autoUpdater = module.autoUpdater ?? fallback?.autoUpdater;
    if (!autoUpdater) throw new Error("electron-updater did not export autoUpdater");
    return autoUpdater;
  }));
}
