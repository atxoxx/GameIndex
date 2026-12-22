/**
 * Plugin manager: install/toggle/config/search/availability.
 *
 * Ported from `src-tauri/src/plugins/mod.rs` (`PluginManager` + the
 * `plugins_*` Tauri commands). Behavioural notes:
 *
 * - `plugins_import_file` only reads, hashes and validates; nothing is
 *   persisted until `plugins_install` re-verifies the hash and re-evaluates.
 * - Every search evaluates the source in a brand-new sandbox and is cached per
 *   `(plugin, query)` for `cacheTtlSecs` (default 15 min, capped at 1 h).
 * - One failing plugin never fails the whole search: the error is recorded in
 *   `lastError`, the other plugins continue.
 * - `plugins_check_availability` reports one row per enabled plugin, including
 *   plugins that found nothing or errored.
 */
import fs from "node:fs";

import { httpBuffer, httpText } from "../../lib/http";
import { redactErrorText, recordBreadcrumb } from "../diagnostics/crashLog";
import {
  PLUGIN_DETAIL_UNAVAILABLE,
  evaluatePluginSource,
  normalizeRawResult,
  runPluginDetail,
  runPluginSearch,
  type FetchBytesFn,
  type FetchTorrentFn,
  type HttpRequestOptions,
  type HttpTextFn,
  type SandboxLimits,
} from "./sandbox";
import {
  MAX_PLUGIN_SOURCE_BYTES,
  assertValidPluginId,
  normalizePlatformCategory,
  toStoredManifest,
  type PluginManifest,
} from "./manifest";
import {
  PluginRegistry,
  sha256Hex,
  type PluginConfigStore,
  type PluginDocumentStore,
  type SecretCipher,
} from "./registry";
import {
  applyReleaseYearAdjustment,
  bestTitleSimilarity,
  cleanSearchQuery,
  normalizeTitle,
} from "./scoring";
import type {
  MetadataBasis,
  PluginAvailabilityHit,
  PluginBulkToggleResult,
  PluginCandidate,
  PluginDetailResponse,
  PluginDownloadResult,
  PluginInfo,
  PluginRawResult,
  PluginRecord,
  PluginSearchOptions,
  PluginSearchSource,
} from "./types";

/** Same match floor the cached-source search applies. */
export const MIN_MATCH_SCORE = 0.2;
const PLUGIN_CACHE_TTL_MS = 15 * 60 * 1000;
const PLUGIN_CACHE_MAX_ENTRIES = 64;
/**
 * Empty answers are cached for a minute at most: a challenge page, a rate limit
 * or an upstream hiccup that the plugin parses as "no results" must not pin the
 * plugin to zero hits for the whole 15-minute TTL.
 */
const EMPTY_RESULT_TTL_MS = 60 * 1000;
const MAX_ALIASES = 8;
const MAX_RECENT_RAW_RESULTS = 1_000;
const MAX_DETAIL_CACHE_ENTRIES = 500;

function rawResultKeyOf(raw: PluginRawResult): string {
  const id = raw.id?.trim();
  if (id) return id;
  const url = raw.url?.trim();
  if (url) return url;
  return `${raw.title ?? ""}\u0000${raw.version ?? ""}`;
}

function basisRank(kind: MetadataBasis | undefined): number {
  if (kind === "exact") return 4;
  if (kind === "stated") return 3;
  if (kind === "inferred") return 2;
  return 1;
}
/** A `.torrent` bigger than this is not a real release. */
const MAX_TORRENT_BYTES = 8 * 1024 * 1024;
const MAX_TORRENT_FILE_ENTRIES = 2_000;

export interface InstallPluginArgs {
  /** Candidate returned by `plugins_import_file`. */
  candidate?: Partial<PluginCandidate> | null;
  /** Inline source, for renderer flows that keep the file contents. */
  source?: string;
  /** Alias for `source`. */
  script?: string;
}

export interface PluginRuntimeOptions {
  /** `userData/plugins`. */
  baseDir: string;
  document: PluginDocumentStore;
  cipher?: SecretCipher | null;
  /** Where secret config values live (SQLite in the app, file in tests). */
  configStore?: PluginConfigStore;
  httpText?: HttpTextFn;
  /**
   * Underlying fetch used by the default HTTP transport. The Electron host
   * passes `net.fetch` (Chromium's stack + session cookies) so plugin requests
   * look like a browser's to Cloudflare-style edge rules.
   */
  fetchImpl?: typeof fetch;
  /** Overrides for the torrent/binary transports (tests, harnesses). */
  fetchTorrent?: FetchTorrentFn;
  fetchBytes?: FetchBytesFn;
  limits?: SandboxLimits;
  logger?: (...args: unknown[]) => void;
  now?: () => number;
}

interface CachedResults {
  at: number;
  results: PluginRawResult[];
}

function messageOf(error: unknown): string {
  return redactErrorText(error instanceof Error ? error.message : String(error));
}

let pluginErrorRecords = 0;

/** Number of plugin errors recorded this process lifetime (diagnostics). */
export function getPluginErrorCount(): number {
  return pluginErrorRecords;
}

function pluginIdOf(source: string | PluginSearchSource | null | undefined): string | null {
  if (typeof source === "string") return source.trim() || null;
  if (!source || typeof source !== "object") return null;
  if (typeof source.pluginId === "string" && source.pluginId.trim()) {
    return source.pluginId.trim();
  }
  if (typeof source.id === "string" && source.id.trim()) return source.id.trim();
  if (typeof source.url === "string" && source.url.startsWith("plugin:")) {
    return source.url.slice("plugin:".length).trim() || null;
  }
  return null;
}

function normalizeAliases(aliases: readonly string[] | undefined, query: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of aliases ?? []) {
    const alias = typeof raw === "string" ? raw.trim() : "";
    if (!alias || alias === query || seen.has(alias)) continue;
    seen.add(alias);
    out.push(alias);
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}

function formatUploadDate(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return new Date(0).toISOString();
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Human-readable size for a byte count ("71.8 GB").
 *
 * Several plugins know the exact byte count (from a torrent or an API) without
 * having a display string for it; the modal only renders `fileSize`, so without
 * this they showed "unknown size" even though the size was known.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rounded = index === 0 ? Math.round(value) : value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[index]}`;
}

export class PluginRuntime {
  private readonly registry: PluginRegistry;
  private readonly httpText: HttpTextFn;
  private readonly fetchTorrent: FetchTorrentFn;
  private readonly fetchBytes: FetchBytesFn;
  private readonly fetchImpl?: typeof fetch;
  private readonly limits: SandboxLimits;
  private readonly logger: (...args: unknown[]) => void;
  private readonly cache = new Map<string, CachedResults>();
  /**
   * Requests currently evaluating a (plugin, query) pair. Closing/reopening
   * the palette used to start a duplicate sandbox request for the same query
   * while the first was still in flight, which doubled the upstream traffic and
   * made slow plugins time out. Followers now await the same promise.
   */
  private readonly inFlight = new Map<string, Promise<PluginRawResult[]>>();
  /**
   * Last source text + its sha256 per plugin. `manifestFor` runs per search,
   * and the registry cache returns the identical string for an unchanged
   * file, so re-hashing it every time was pure repeat CPU.
   */
  private readonly sourceHashCache = new Map<string, { source: string; hash: string }>();
  /** Raw rows remembered from searches so `detail()` receives the original row. */
  private readonly recentRawResults = new Map<string, { at: number; raw: PluginRawResult }>();
  /** Enriched raw rows from successful detail() calls. */
  private readonly detailRawCache = new Map<string, { at: number; raw: PluginRawResult }>();
  /** Plugins seen without a detail() hook; avoids re-evaluating them per select. */
  private readonly detailUnsupported = new Set<string>();

  constructor(options: PluginRuntimeOptions) {
    this.logger = options.logger ?? ((...args) => console.warn(...args));
    this.registry = new PluginRegistry({
      baseDir: options.baseDir,
      document: options.document,
      cipher: options.cipher ?? null,
      configStore: options.configStore,
      now: options.now,
      logger: this.logger,
    });
    this.httpText =
      options.httpText ??
      ((url, requestOptions) =>
        httpText(url, { ...requestOptions, fetchImpl: options.fetchImpl }));
    this.fetchTorrent =
      options.fetchTorrent ?? ((url, requestOptions) => this.parseTorrent(url, requestOptions));
    this.fetchBytes =
      options.fetchBytes ?? ((url, requestOptions) => this.readBytes(url, requestOptions));
    this.fetchImpl = options.fetchImpl;
    this.limits = options.limits ?? {};
  }

  // ── Inventory ─────────────────────────────────────────────────────────

  list(): PluginInfo[] {
    const records = this.registry.list();
    for (const record of records) {
      if (record.lastError !== null) continue;
      // A file deleted/renamed on disk is the one failure the index cannot see
      // on its own. Flag it here (the Rust build did this at startup) so the
      // Settings row explains why the plugin stopped working.
      try {
        if (!fs.existsSync(this.registry.sourcePath(record.id))) {
          record.lastError = "Plugin file is missing";
          this.registry.patch(record.id, { lastError: record.lastError });
        }
      } catch (error) {
        this.logger(`[plugins] could not check ${record.id}:`, error);
      }
    }
    return records.map(toInfo);
  }

  get(id: string): PluginInfo | null {
    const record = this.registry.get(id);
    return record ? toInfo(record) : null;
  }

  // ── Import / install / remove ─────────────────────────────────────────

  /**
   * Validate a plugin file without installing it. The returned candidate keeps
   * the source path so `plugins_install` can re-read and re-hash the file the
   * user actually confirmed.
   */
  async importFile(filePath: string): Promise<PluginCandidate> {
    const file = typeof filePath === "string" ? filePath.trim() : "";
    if (!file) {
      throw new Error("plugins_import_file expects a non-empty file path");
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch (error) {
      throw new Error(`read plugin file ${file}: ${messageOf(error)}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Not a plugin file: ${file}`);
    }
    if (stat.size > MAX_PLUGIN_SOURCE_BYTES) {
      throw new Error(
        `Plugin file is too large (${stat.size} bytes; max ${MAX_PLUGIN_SOURCE_BYTES})`,
      );
    }

    const source = this.readSourceFile(file);
    const manifest = await this.evaluateSource(source, "import");
    if (this.registry.get(manifest.id)) {
      throw new Error("Plugin already installed");
    }

    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description,
      sourceUrl: manifest.sourceUrl,
      fileHash: sha256Hex(source),
      filePath: file,
      manifest,
    };
  }

  /**
   * Install an imported candidate, or an inline `{ source }` payload. The file
   * is re-read and re-hashed because it may have been edited after the trust
   * gate was shown.
   */
  async install(args: InstallPluginArgs): Promise<PluginInfo> {
    const candidate =
      args.candidate && typeof args.candidate === "object" ? args.candidate : null;
    const inline =
      typeof args.source === "string"
        ? args.source
        : typeof args.script === "string"
          ? args.script
          : null;

    let source: string;
    if (inline !== null) {
      source = inline;
    } else {
      const filePath = typeof candidate?.filePath === "string" ? candidate.filePath.trim() : "";
      if (!filePath) {
        throw new Error(
          "plugins_install needs the candidate from plugins_import_file (or an inline source)",
        );
      }
      source = this.readSourceFile(filePath);
    }

    if (source.length > MAX_PLUGIN_SOURCE_BYTES) {
      throw new Error(
        `Plugin source is too large (${source.length} chars; max ${MAX_PLUGIN_SOURCE_BYTES})`,
      );
    }

    const fileHash = sha256Hex(source);
    if (
      typeof candidate?.fileHash === "string" &&
      candidate.fileHash &&
      candidate.fileHash !== fileHash
    ) {
      throw new Error("Plugin file changed since it was imported (sha256 mismatch)");
    }

    const manifest = await this.evaluateSource(source, candidate?.id ?? "install");
    assertValidPluginId(manifest.id);
    if (
      typeof candidate?.id === "string" &&
      candidate.id.trim() &&
      candidate.id !== manifest.id
    ) {
      throw new Error("Plugin id changed since it was imported");
    }
    if (this.registry.get(manifest.id)) {
      throw new Error("Plugin already installed");
    }

    const record: PluginRecord = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description,
      sourceUrl: manifest.sourceUrl,
      platformCategory: normalizePlatformCategory(manifest.platformCategory),
      fileHash,
      enabled: true,
      importedAt: this.registry.nowSeconds(),
      lastError: null,
      manifest: toStoredManifest(manifest),
    };
    const stored = this.registry.install(record, source);
    this.invalidate(stored.id);
    return toInfo(stored);
  }

  /** Idempotent, matching the Rust `plugins_remove`. */
  remove(id: string): void {
    const safeId = assertValidPluginId(id);
    this.registry.remove(safeId);
    this.invalidate(safeId);
  }

  // ── Toggles ───────────────────────────────────────────────────────────

  async toggle(id: string): Promise<void> {
    const record = this.requireRecord(id);
    this.invalidate(record.id);
    if (record.enabled) {
      this.registry.patch(record.id, { enabled: false });
      return;
    }

    try {
      const manifest = await this.reloadManifest(record);
      this.registry.writeManifest(record.id, manifest);
      this.registry.patch(record.id, {
        enabled: true,
        lastError: null,
        manifest: toStoredManifest(manifest),
        name: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description,
        sourceUrl: manifest.sourceUrl,
        platformCategory: normalizePlatformCategory(manifest.platformCategory),
      });
    } catch (error) {
      const message = messageOf(error);
      this.recordError(record.id, message);
      throw new Error(`Plugin failed validation: ${message}`);
    }
  }

  async setAllEnabled(enabled: boolean): Promise<PluginBulkToggleResult> {
    const records = this.registry.list();
    let changed = 0;
    const failed: string[] = [];

    if (enabled) {
      for (const record of records) {
        if (record.enabled) continue;
        try {
          const manifest = await this.reloadManifest(record);
          this.registry.writeManifest(record.id, manifest);
          this.registry.patch(record.id, {
            enabled: true,
            lastError: null,
            manifest: toStoredManifest(manifest),
            name: manifest.name,
            version: manifest.version,
            author: manifest.author,
            description: manifest.description,
            sourceUrl: manifest.sourceUrl,
            platformCategory: normalizePlatformCategory(manifest.platformCategory),
          });
          changed += 1;
        } catch (error) {
          const message = messageOf(error);
          this.recordError(record.id, message);
          failed.push(`${record.id}: ${message}`);
        }
        this.invalidate(record.id);
      }
    } else {
      for (const record of records) {
        if (!record.enabled) continue;
        this.registry.patch(record.id, { enabled: false });
        this.invalidate(record.id);
        changed += 1;
      }
    }

    return { changed, failed };
  }

  // ── Per-plugin config ─────────────────────────────────────────────────

  setConfig(id: string, key: string, value: string): void {
    const record = this.requireRecord(id);
    if (typeof key !== "string" || !key.trim()) {
      throw new Error("plugins_set_config expects a config key");
    }
    if (typeof value !== "string") {
      throw new Error("plugins_set_config expects a string value");
    }
    this.registry.setConfig(record.id, key.trim(), value);
    // A config change must take effect on the next search.
    this.invalidate(record.id);
  }

  clearConfig(id: string, key: string): void {
    const record = this.requireRecord(id);
    if (typeof key !== "string" || !key.trim()) {
      throw new Error("plugins_clear_config expects a config key");
    }
    this.registry.clearConfig(record.id, key.trim());
    this.invalidate(record.id);
  }

  configStatus(id: string): Record<string, boolean> {
    return this.registry.configStatus(this.requireRecord(id).id);
  }

  // ── Search ────────────────────────────────────────────────────────────

  /**
   * Fresh, uncached search for one plugin (the Settings → Plugins "Test
   * search" button). Reads and re-evaluates the file from disk so the result
   * reflects the current source even if it was edited after load.
   */
  async testSearch(id: string, query: string): Promise<PluginRawResult[]> {
    const record = this.requireRecord(id);
    if (typeof query !== "string" || !query.trim()) {
      throw new Error("plugins_test_search expects a non-empty query");
    }
    const trimmed = query.trim();

    try {
      const source = this.registry.readSource(record.id);
      let manifest: PluginManifest;
      try {
        manifest = await this.evaluateSource(source, record.id);
      } catch (error) {
        throw new Error(`evaluate ${record.id}: ${messageOf(error)}`);
      }
      const results = await this.runSandbox(record, source, manifest, trimmed);
      this.clearError(record.id);
      return results;
    } catch (error) {
      const message = messageOf(error);
      this.recordError(record.id, message);
      throw new Error(message);
    }
  }

  /**
   * Resolve lazy detail for one selected result.
   *
   * Calls the plugin's optional `detail(result, config, context)` hook in a
   * fresh sandbox, merges the returned patch over the original raw row, caches
   * the enriched row and returns the converted download result. Plugins
   * without a detail hook resolve to `{ supported: false, error: null }`.
   */
  async resolveDetail(
    pluginId: string,
    options: {
      resultId?: string | null;
      result?: Partial<PluginDownloadResult> | null;
      query?: string;
      aliases?: readonly string[];
      releaseYear?: number | null;
    } = {},
  ): Promise<PluginDetailResponse> {
    const record = this.registry.get(pluginId);
    if (!record || !record.enabled) {
      return { result: null, error: "Plugin is not available", supported: false };
    }
    if (this.detailUnsupported.has(record.id)) {
      return { result: null, error: null, supported: false };
    }

    const aliases = normalizeAliases(options.aliases, options.query ?? "");
    const releaseYear =
      typeof options.releaseYear === "number" && Number.isFinite(options.releaseYear)
        ? Math.trunc(options.releaseYear)
        : null;

    const resultId = typeof options.resultId === "string" ? options.resultId.trim() : "";
    let baseRaw: PluginRawResult | null = null;
    if (resultId) {
      const remembered = this.recentRawResults.get(`${record.id}\u0000${resultId}`);
      if (remembered) baseRaw = remembered.raw;
    }
    if (!baseRaw && options.result && typeof options.result === "object") {
      baseRaw = rawFromDisplayResult(record.id, options.result, resultId);
    }
    if (!baseRaw) {
      return { result: null, error: "Result not found for detail lookup", supported: true };
    }

    const baseKey = rawResultKeyOf(baseRaw);
    const cacheKey = `${record.id}\u0000${baseKey}`;
    const ttl = this.cacheTtlMs(record);

    let enriched: PluginRawResult | null = null;
    const cached = this.detailRawCache.get(cacheKey);
    if (cached && ttl > 0 && Date.now() - cached.at < ttl) {
      enriched = cached.raw;
    }

    if (!enriched) {
      try {
        const source = this.registry.readSource(record.id);
        const manifest = await this.manifestFor(record, source);
        enriched = await runPluginDetail({
          pluginId: record.id,
          source,
          manifest,
          result: baseRaw,
          query: options.query ?? baseRaw.title ?? "",
          aliases: [...aliases],
          releaseYear,
          config: this.registry.configValues(record.id),
          limits: this.limits,
          httpText: this.httpText,
          fetchTorrent: this.fetchTorrent,
          fetchBytes: this.fetchBytes,
          logger: (line) => this.logger(line),
        });
        this.detailRawCache.set(cacheKey, { at: Date.now(), raw: enriched });
        this.pruneMap(this.detailRawCache, MAX_DETAIL_CACHE_ENTRIES);
        this.rememberRawResult(record.id, enriched);
        this.clearError(record.id);
      } catch (error) {
        const message = messageOf(error);
        if (message.includes(PLUGIN_DETAIL_UNAVAILABLE)) {
          this.detailUnsupported.add(record.id);
          return { result: null, error: null, supported: false };
        }
        this.logger(`[plugins] detail ${record.id} failed: ${message}`);
        this.recordError(record.id, message);
        return { result: null, error: message, supported: true };
      }
    }

    if (!enriched) {
      return { result: null, error: "Detail lookup returned no result", supported: true };
    }
    const converted = toDownloadResult(
      record,
      enriched,
      options.query ?? enriched.matchTitle ?? enriched.title ?? "",
      aliases,
      releaseYear,
    );
    return { result: converted, error: null, supported: true };
  }

  /**
   * Probe every enabled plugin for one game and report per-plugin hit counts
   * for the Store's availability filter. Never rejects as a whole: a plugin
   * that errors is reported in its own row.
   */
  async checkAvailability(options: {
    query: string;
    releaseYear?: number | null;
    aliases?: readonly string[];
  }): Promise<PluginAvailabilityHit[]> {
    const query = typeof options.query === "string" ? options.query.trim() : "";
    if (!query) return [];
    const releaseYear =
      typeof options.releaseYear === "number" && Number.isFinite(options.releaseYear)
        ? Math.trunc(options.releaseYear)
        : null;
    const aliases = normalizeAliases(options.aliases, query);

    const records = this.registry.list().filter((record) => record.enabled);
    return Promise.all(
      records.map((record) => this.probeAvailability(record, query, aliases, releaseYear)),
    );
  }

  /**
   * Run every enabled plugin and merge the hits into the download-search
   * shape. This is the internal entry point the sources workstream can call
   * from `sources_search_game` / `SourceContext` without touching the runtime
   * internals.
   */
  async searchWithPlugins(
    gameName: string,
    sources: readonly (string | PluginSearchSource)[] = [],
    options: PluginSearchOptions = {},
  ): Promise<PluginDownloadResult[]> {
    const query = typeof gameName === "string" ? gameName.trim() : "";
    if (!query) return [];

    const wanted = new Set<string>();
    const overrides = new Map<string, PluginSearchSource>();
    for (const source of sources) {
      const rawId = pluginIdOf(source);
      if (!rawId) continue;
      try {
        const id = assertValidPluginId(rawId);
        wanted.add(id);
        if (typeof source === "object" && source) overrides.set(id, source);
      } catch {
        // A malformed id simply does not select anything.
      }
    }

    const records = this.registry
      .list()
      .filter((record) => record.enabled)
      .filter((record) => wanted.size === 0 || wanted.has(record.id))
      .map((record) => {
        const descriptor = overrides.get(record.id);
        if (!descriptor) return record;
        return {
          ...record,
          name: descriptor.name?.trim() || record.name,
          platformCategory: normalizePlatformCategory(
            descriptor.platformCategory ?? record.platformCategory,
          ),
        };
      });

    return this.searchRecords(records, query, {
      aliases: options.aliases ?? [],
      releaseYear: options.releaseYear ?? null,
      matchFloor: options.matchFloor ?? MIN_MATCH_SCORE,
    });
  }

  /**
   * Run exactly one plugin for exactly this call, reporting the outcome
   * directly instead of through shared registry `lastError` state (which
   * concurrent searches race on). `options.scoreQuery` scores hits against
   * a different query than the one fetched — used by search retries, whose
   * cleaned/alias queries fetch candidate rows that must still be judged
   * against the user's original title.
   */
  async searchPluginDetailed(
    pluginId: string,
    query: string,
    options: PluginSearchOptions = {},
  ): Promise<{ results: PluginDownloadResult[]; error: string | null }> {
    const record = this.registry.get(pluginId);
    if (!record || !record.enabled) {
      return { results: [], error: "Plugin is not available" };
    }
    const aliases = options.aliases ?? [];
    const releaseYear = options.releaseYear ?? null;
    try {
      const rawResults = await this.searchRecord(record, query, aliases, releaseYear);
      this.clearError(record.id);
      return {
        results: this.convertResults(
          rawResults.map((result) => ({ record, result })),
          options.scoreQuery ?? query,
          aliases,
          releaseYear,
          options.matchFloor ?? MIN_MATCH_SCORE,
        ),
        error: null,
      };
    } catch (error) {
      const message = messageOf(error);
      this.logger(`[plugins] search ${record.id} failed: ${message}`);
      this.recordError(record.id, message);
      return { results: [], error: message };
    }
  }

  /** Invalidate cached results for one plugin (config/toggle/remove). */
  invalidate(id: string): void {
    this.sourceHashCache.delete(id);
    this.detailUnsupported.delete(id);
    const prefix = `${id}\u0000`;
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
    for (const key of [...this.inFlight.keys()]) {
      if (key.startsWith(prefix)) this.inFlight.delete(key);
    }
    for (const key of [...this.recentRawResults.keys()]) {
      if (key.startsWith(prefix)) this.recentRawResults.delete(key);
    }
    for (const key of [...this.detailRawCache.keys()]) {
      if (key.startsWith(prefix)) this.detailRawCache.delete(key);
    }
  }

  private rememberRawResult(pluginId: string, raw: PluginRawResult): void {
    const key = `${pluginId}\u0000${rawResultKeyOf(raw)}`;
    this.recentRawResults.set(key, { at: Date.now(), raw: { ...raw } });
    this.pruneMap(this.recentRawResults, MAX_RECENT_RAW_RESULTS);
  }

  private rememberRawResults(pluginId: string, rows: readonly PluginRawResult[]): void {
    for (const raw of rows) this.rememberRawResult(pluginId, raw);
  }

  private pruneMap<T extends { at: number }>(map: Map<string, T>, maxEntries: number): void {
    while (map.size > maxEntries) {
      const oldest = map.keys().next();
      if (oldest.done) break;
      map.delete(oldest.value);
    }
  }

  // ── Internals ─────────────────────────────────────────────────────────

  private requireRecord(id: string): PluginRecord {
    const safeId = assertValidPluginId(id);
    const record = this.registry.get(safeId);
    if (!record) throw new Error(`Plugin not found: ${safeId}`);
    return record;
  }

  private readSourceFile(file: string): string {
    let source: string;
    try {
      source = fs.readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(`read plugin file ${file}: ${messageOf(error)}`);
    }
    if (source.includes("\u0000")) {
      throw new Error(`Plugin file is not text: ${file}`);
    }
    return source;
  }

  private evaluateSource(source: string, label: string): Promise<PluginManifest> {
    return evaluatePluginSource(source, {
      pluginId: label,
      limits: this.limits,
      httpText: this.httpText,
      fetchTorrent: this.fetchTorrent,
      fetchBytes: this.fetchBytes,
      logger: (line) => this.logger(line),
    });
  }

  /**
   * `httpGetTorrent`: fetch the .torrent (or parse a magnet) and hand back the
   * file list. Torrent decoding needs `parse-torrent`, which cannot run in the
   * QuickJS sandbox, so the host does it here.
   */
  private async parseTorrent(url: string, options: HttpRequestOptions): Promise<string | null> {
    const specifier = "parse-torrent";
    const mod = (await import(specifier)) as {
      default?: (input: string | Uint8Array) => unknown;
    };
    const parse = mod.default;
    if (typeof parse !== "function") throw new Error("parse-torrent failed to load");

    let input: string | Uint8Array = url;
    if (!/^magnet:/i.test(url)) {
      const buffer = await httpBuffer(url, {
        headers: options.headers,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        maxBytes: MAX_TORRENT_BYTES,
        fetchImpl: this.fetchImpl,
        redirect: options.redirect,
        validateRedirectUrl: options.validateRedirectUrl,
      });
      input = new Uint8Array(buffer);
    }

    const parsed = (await parse(input)) as {
      name?: string;
      length?: number;
      infoHash?: string;
      files?: Array<{ path?: string; name?: string; length?: number }>;
    } | null;
    if (!parsed || typeof parsed !== "object") return null;
    return JSON.stringify({
      name: parsed.name ?? "",
      totalSize: parsed.length ?? 0,
      infohash: parsed.infoHash ?? null,
      files: (parsed.files ?? []).slice(0, MAX_TORRENT_FILE_ENTRIES).map((file) => ({
        name: file.path ?? file.name ?? "file",
        size: file.length ?? 0,
      })),
    });
  }

  /** `httpGetBytes`: binary body for plugins that need raw bytes as base64. */
  private async readBytes(url: string, options: HttpRequestOptions): Promise<string> {
    const buffer = await httpBuffer(url, {
      headers: options.headers,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      maxBytes: options.maxBytes,
      fetchImpl: this.fetchImpl,
      redirect: options.redirect,
      validateRedirectUrl: options.validateRedirectUrl,
    });
    return buffer.toString("base64");
  }

  private reloadManifest(record: PluginRecord): Promise<PluginManifest> {
    const source = this.registry.readSource(record.id);
    return this.evaluateSource(source, record.id);
  }

  private runSandbox(
    record: PluginRecord,
    source: string,
    manifest: PluginManifest,
    query: string,
    aliases: readonly string[] = [],
    releaseYear: number | null = null,
  ): Promise<PluginRawResult[]> {
    return runPluginSearch({
      pluginId: record.id,
      source,
      manifest,
      query,
      aliases: [...aliases],
      releaseYear,
      config: this.registry.configValues(record.id),
      limits: this.limits,
      httpText: this.httpText,
      fetchTorrent: this.fetchTorrent,
      fetchBytes: this.fetchBytes,
      logger: (line) => this.logger(line),
    });
  }

  private cacheTtlMs(record: PluginRecord): number {
    const declared = record.manifest.cacheTtlSecs;
    if (typeof declared === "number" && Number.isFinite(declared) && declared >= 0) {
      return Math.min(declared, 3600) * 1000;
    }
    return PLUGIN_CACHE_TTL_MS;
  }

  /**
   * The manifest that describes the plugin file on disk.
   *
   * The index stores the manifest validated at install/toggle time, so while the
   * file is byte-identical (hash match) it goes straight to the search sandbox:
   * `runPluginSearch` evaluates the source itself, and re-validating it in a
   * *second* QuickJS context used to double every search's CPU and memory.
   *
   * A file edited on disk pays for the re-evaluation once and has the stored
   * manifest — and with it the egress policy (`allowedHosts`, `rateLimitMs`) —
   * refreshed for the next searches.
   */
  private async manifestFor(record: PluginRecord, source: string): Promise<PluginManifest> {
    // Identical text (=== on strings is value equality) hashes identically,
    // so a hit here cannot change the trust check below; a miss replaces
    // the entry, and `invalidate()` drops it on config/toggle/remove.
    let hash: string;
    const cachedHash = this.sourceHashCache.get(record.id);
    if (cachedHash && cachedHash.source === source) {
      hash = cachedHash.hash;
    } else {
      hash = sha256Hex(source);
      this.sourceHashCache.set(record.id, { source, hash });
    }
    const stored = record.manifest;
    const storedIsTrusted =
      record.fileHash === hash &&
      stored != null &&
      stored.id === record.id &&
      typeof stored.version === "string" &&
      stored.version.length > 0;
    if (storedIsTrusted) return stored;

    const manifest = await this.evaluateSource(source, record.id);
    try {
      this.registry.writeManifest(record.id, manifest);
      this.registry.patch(record.id, {
        fileHash: hash,
        manifest: toStoredManifest(manifest),
        name: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description,
        sourceUrl: manifest.sourceUrl,
        platformCategory: normalizePlatformCategory(manifest.platformCategory),
      });
    } catch (error) {
      // A stale index entry is not a search failure: this run still uses the
      // freshly evaluated manifest.
      this.logger(`[plugins] could not refresh ${record.id}:`, error);
    }
    return manifest;
  }

  private async searchRecord(
    record: PluginRecord,
    query: string,
    aliases: readonly string[] = [],
    releaseYear: number | null = null,
  ): Promise<PluginRawResult[]> {
    // Aliases are part of the answer: the same title with a different alias
    // set can match different rows, so they belong in the cache key.
    const aliasKey = aliases.length > 0 ? `\u0001${aliases.join("\u0001")}` : "";
    const key = `${record.id}\u0000${query}${aliasKey}`;
    const ttl = this.cacheTtlMs(record);
    if (ttl > 0) {
      const cached = this.cache.get(key);
      if (cached) {
        const entryTtl =
          cached.results.length > 0 ? ttl : Math.min(ttl, EMPTY_RESULT_TTL_MS);
        if (Date.now() - cached.at < entryTtl) {
          this.rememberRawResults(record.id, cached.results);
          return cached.results;
        }
      }
    }

    const running = this.inFlight.get(key);
    if (running) return running;

    const task = (async (): Promise<PluginRawResult[]> => {
      const source = this.registry.readSource(record.id);
      const manifest = await this.manifestFor(record, source);
      const results = await this.runSandbox(
        record,
        source,
        manifest,
        query,
        aliases,
        releaseYear,
      );
      this.rememberRawResults(record.id, results);

      if (ttl > 0) {
        const now = Date.now();
        // Drop expired entries so the map does not retain every query ever run.
        for (const [entryKey, entry] of this.cache) {
          if (now - entry.at >= PLUGIN_CACHE_TTL_MS) this.cache.delete(entryKey);
        }
        while (this.cache.size >= PLUGIN_CACHE_MAX_ENTRIES) {
          let oldestKey: string | null = null;
          let oldestAt = Number.POSITIVE_INFINITY;
          for (const [entryKey, entry] of this.cache) {
            if (entry.at < oldestAt) {
              oldestAt = entry.at;
              oldestKey = entryKey;
            }
          }
          if (oldestKey === null) break;
          this.cache.delete(oldestKey);
        }
        this.cache.set(key, { at: now, results });
      }

      return results;
    })();

    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      if (this.inFlight.get(key) === task) this.inFlight.delete(key);
    }
  }

  /** Convert raw plugin hits to scored rows (newest first), floor-filtered and deduped. */
  private convertResults(
    entries: Array<{ record: PluginRecord; result: PluginRawResult }>,
    scoreQuery: string,
    aliases: string[],
    releaseYear: number | null,
    matchFloor: number,
  ): PluginDownloadResult[] {
    const sorted = [...entries].sort(
      (a, b) =>
        (b.result.uploadDate ?? Number.NEGATIVE_INFINITY) -
        (a.result.uploadDate ?? Number.NEGATIVE_INFINITY),
    );
    const converted: PluginDownloadResult[] = [];
    for (const { record, result } of sorted) {
      const row = toDownloadResult(record, result, scoreQuery, aliases, releaseYear);
      if (row && row.matchScore >= matchFloor) converted.push(row);
    }
    return mergeDuplicates(converted);
  }

  private async searchRecords(
    records: PluginRecord[],
    query: string,
    options: { aliases: string[]; releaseYear: number | null; matchFloor: number },
  ): Promise<PluginDownloadResult[]> {
    if (records.length === 0) return [];
    const settled = await Promise.allSettled(
      records.map(async (record) => ({
        record,
        results: await this.searchRecord(
          record,
          query,
          options.aliases,
          options.releaseYear,
        ),
      })),
    );

    const raw: { record: PluginRecord; result: PluginRawResult }[] = [];
    for (let index = 0; index < settled.length; index += 1) {
      const outcome = settled[index];
      const record = records[index];
      if (outcome.status === "fulfilled") {
        this.clearError(record.id);
        for (const result of outcome.value.results) raw.push({ record, result });
      } else {
        const message = messageOf(outcome.reason);
        this.logger(`[plugins] search ${record.id} failed: ${message}`);
        this.recordError(record.id, message);
      }
    }

    return this.convertResults(raw, query, options.aliases, options.releaseYear, options.matchFloor);
  }

  private countMatches(
    record: PluginRecord,
    results: PluginRawResult[],
    query: string,
    aliases: string[],
    releaseYear: number | null,
  ): number {
    let matches = 0;
    for (const raw of results) {
      const row = toDownloadResult(record, raw, query, aliases, releaseYear);
      if (row && row.matchScore >= MIN_MATCH_SCORE) matches += 1;
    }
    return matches;
  }

  private async probeAvailability(
    record: PluginRecord,
    query: string,
    aliases: string[],
    releaseYear: number | null,
  ): Promise<PluginAvailabilityHit> {
    const base = {
      pluginId: record.id,
      name: record.name,
      platformCategory: normalizePlatformCategory(record.platformCategory),
    };

    try {
      const results = await this.searchRecord(record, query, aliases, releaseYear);
      let matches = this.countMatches(record, results, query, aliases, releaseYear);
      if (matches === 0) {
        const cleaned = cleanSearchQuery(query);
        if (cleaned && cleaned !== query) {
          const retry = await this.searchRecord(record, cleaned, aliases, releaseYear);
          matches = this.countMatches(record, retry, cleaned, aliases, releaseYear);
        }
      }
      // The site may index a game only under an alias (an abbreviation,
      // localized title or renamed release). Probe the top aliases before
      // declaring the plugin unavailable for this game.
      if (matches === 0) {
        for (const alias of aliases.slice(0, 1)) {
          const retry = await this.searchRecord(record, alias, aliases, releaseYear);
          matches = this.countMatches(record, retry, alias, aliases, releaseYear);
          if (matches > 0) break;
        }
      }
      this.clearError(record.id);
      return { ...base, matches, error: null };
    } catch (error) {
      const message = messageOf(error);
      this.logger(`[plugins] availability ${record.id} failed: ${message}`);
      this.recordError(record.id, message);
      return { ...base, matches: 0, error: message };
    }
  }

  private recordError(id: string, message: string): void {
    try {
      const redacted = redactErrorText(message);
      pluginErrorRecords += 1;
      recordBreadcrumb("plugins", `${id}: ${redacted}`);
      const record = this.registry.get(id);
      if (!record || record.lastError === redacted) return;
      this.registry.patch(id, { lastError: redacted });
    } catch (error) {
      this.logger(`[plugins] could not record error for ${id}:`, error);
    }
  }

  private clearError(id: string): void {
    try {
      const record = this.registry.get(id);
      if (!record || record.lastError === null) return;
      this.registry.patch(id, { lastError: null });
    } catch (error) {
      this.logger(`[plugins] could not clear error for ${id}:`, error);
    }
  }
}

/**
 * Rebuild a raw plugin row from a renderer display row when the original raw
 * search row is no longer in memory (e.g. after an app restart). Plugins only
 * receive the fields they returned in `search()`, so this keeps the common
 * id/title/url/version/size/mirror fields available to `detail()`.
 */
function rawFromDisplayResult(
  pluginId: string,
  row: Partial<PluginDownloadResult>,
  fallbackId: string,
): PluginRawResult {
  const uris = Array.isArray(row.uris) ? row.uris.filter((uri): uri is string => typeof uri === "string") : [];
  const directUrls = uris.filter((uri) => !uri.startsWith("magnet:"));
  const rawInput: Record<string, unknown> = {
    id: row.pluginResultId ?? fallbackId ?? "",
    title: row.title ?? "",
    size: row.fileSize ?? "",
    sizeKind: row.sizeKind,
    version: row.version ?? undefined,
    versionKind: row.versionKind,
    releaseGroup: row.releaseGroup ?? undefined,
    coverUrl: row.coverUrl ?? undefined,
    description: row.description ?? undefined,
    url: row.detailUrl ?? undefined,
    magnet: row.magnet ?? undefined,
    torrentUrl: row.torrentUrl ?? undefined,
    infohash: row.infohash ?? undefined,
    directUrls: directUrls.length > 0 ? directUrls : undefined,
    browserUrl: row.browserUrl ?? undefined,
    referer: row.referer ?? undefined,
    platform: row.platform ?? undefined,
    matchTitle: row.matchTitle ?? undefined,
    seeds: row.seeds ?? undefined,
    peers: row.peers ?? undefined,
    verified: row.verified ?? undefined,
    recommended: row.recommended ?? undefined,
    fileList: row.fileList ?? undefined,
    checksums: row.checksums ?? undefined,
    region: row.region ?? undefined,
    provenance: row.provenance ?? undefined,
  };
  return (
    normalizeRawResult(rawInput) ?? {
      id: row.pluginResultId ?? `${pluginId}:unknown`,
      title: row.title ?? "",
      size: row.fileSize ?? "",
    }
  );
}

function toInfo(record: PluginRecord): PluginInfo {
  return {
    id: record.id,
    name: record.name,
    version: record.version,
    author: record.author,
    description: record.description,
    sourceUrl: record.sourceUrl,
    fileHash: record.fileHash,
    filePath: "",
    manifest: record.manifest,
    enabled: record.enabled,
    importedAt: record.importedAt,
    lastError: record.lastError,
    platformCategory: normalizePlatformCategory(record.platformCategory),
  };
}

/**
 * Convert one raw plugin hit into the merged download-search shape. Returns
 * null when the title does not clear the 0.2 floor (the year penalty is
 * applied after the floor check, exactly like the Rust pipeline).
 */
export function toDownloadResult(
  record: PluginRecord,
  raw: PluginRawResult,
  query: string,
  aliases: readonly string[],
  releaseYear: number | null,
): PluginDownloadResult | null {
  const matchSource =
    raw.matchTitle && raw.matchTitle.trim() ? raw.matchTitle.trim() : raw.title ?? "";
  const floorScore = bestTitleSimilarity(query, aliases, matchSource);
  if (floorScore < MIN_MATCH_SCORE) return null;
  const matchScore = applyReleaseYearAdjustment(floorScore, matchSource, releaseYear);

  const uris: string[] = [];
  for (const uri of [raw.magnet, raw.torrentUrl, ...(raw.directUrls ?? [])]) {
    if (typeof uri === "string" && uri && !uris.includes(uri)) uris.push(uri);
  }
  const magnet =
    raw.magnet && raw.magnet.trim()
      ? raw.magnet
      : uris.find((uri) => uri.startsWith("magnet:")) ?? null;

  const uploadDate =
    raw.uploadDateIso && raw.uploadDateIso.trim()
      ? raw.uploadDateIso
      : typeof raw.uploadDate === "number" && Number.isFinite(raw.uploadDate)
        ? formatUploadDate(raw.uploadDate)
        : null;

  const platformCategory = normalizePlatformCategory(record.platformCategory);
  const declaredSize = typeof raw.size === "string" ? raw.size.trim() : "";
  const fileSize = declaredSize || formatBytes(raw.sizeBytes);
  const sizeKind: MetadataBasis =
    raw.sizeKind ?? (fileSize ? "stated" : "unknown");
  const versionKind: MetadataBasis =
    raw.versionKind ?? (raw.version?.trim() ? "stated" : "unknown");

  return {
    id: `${record.id}:${raw.id ?? ""}`,
    sourceName: record.name,
    sourceId: record.id,
    title: raw.title ?? "",
    fileSize,
    sizeKind,
    versionKind,
    pluginResultId: raw.id?.trim() ? raw.id : null,
    uris,
    magnet,
    uploadDate,
    matchScore,
    isNew: false,
    provider: "plugin",
    pluginId: record.id,
    infohash: raw.infohash ?? null,
    seeds: raw.seeds ?? null,
    peers: raw.peers ?? null,
    torrentUrl: raw.torrentUrl ?? null,
    verified: raw.verified ?? null,
    detailUrl: raw.url ?? null,
    platform: raw.platform ?? null,
    provenance: raw.provenance ?? null,
    referer: raw.referer ?? null,
    browserUrl: raw.browserUrl ?? null,
    platformCategory,
    matchTitle: raw.matchTitle?.trim() ? raw.matchTitle : null,
    fileList: raw.fileList && raw.fileList.length > 0 ? raw.fileList : null,
    checksums: raw.checksums && raw.checksums.length > 0 ? raw.checksums : null,
    version: raw.version ?? null,
    region: raw.region ?? null,
    coverUrl: raw.coverUrl ?? null,
    description: raw.description ?? null,
    releaseGroup: raw.releaseGroup ?? null,
    recommended: raw.recommended ?? null,
  };
}

function mergeKey(row: PluginDownloadResult): string | null {
  const infohash = row.infohash?.trim().toLowerCase();
  if (infohash) return `h:${infohash}`;
  const title = normalizeTitle(row.title);
  if (title.length < 2) return null;
  // Version/region/group distinguish editions of the same base title,
  // matching the backend and renderer dedupe keys.
  const releaseKey = [row.version, row.region, row.releaseGroup]
    .map((value) => value?.trim().toLowerCase() ?? "")
    .join("\u0000");
  return `t:${title}\u0000${releaseKey}`;
}

function mergeInto(kept: PluginDownloadResult, incoming: PluginDownloadResult): void {
  const max = (a: number | null, b: number | null): number | null =>
    a === null ? b : b === null ? a : Math.max(a, b);

  const winner = incoming.matchScore > kept.matchScore ? incoming : kept;
  const loser = incoming.matchScore > kept.matchScore ? kept : incoming;

  const uris = [...winner.uris];
  for (const uri of loser.uris) if (uri && !uris.includes(uri)) uris.push(uri);

  const loserSizeBetter =
    basisRank(loser.sizeKind) > basisRank(winner.sizeKind) || !winner.fileSize.trim();
  const loserVersionBetter =
    basisRank(loser.versionKind) > basisRank(winner.versionKind) || !winner.version?.trim();

  Object.assign(kept, winner, {
    uris,
    seeds: max(winner.seeds, loser.seeds),
    peers: max(winner.peers, loser.peers),
    verified: winner.verified ?? loser.verified,
    torrentUrl: winner.torrentUrl ?? loser.torrentUrl,
    browserUrl: winner.browserUrl ?? loser.browserUrl,
    referer: winner.referer ?? loser.referer,
    detailUrl: winner.detailUrl ?? loser.detailUrl,
    uploadDate: winner.uploadDate ?? loser.uploadDate,
    // A duplicate listing that knows its size more authoritatively wins.
    fileSize: loserSizeBetter ? loser.fileSize || winner.fileSize : winner.fileSize,
    sizeKind: loserSizeBetter ? loser.sizeKind : winner.sizeKind,
    version: loserVersionBetter ? loser.version ?? winner.version : winner.version,
    versionKind: loserVersionBetter ? loser.versionKind : winner.versionKind,
    pluginResultId: winner.pluginResultId ?? loser.pluginResultId,
    // Fill-if-absent identity/detail fields from the loser.
    region: winner.region ?? loser.region,
    releaseGroup: winner.releaseGroup ?? loser.releaseGroup,
    recommended: winner.recommended ?? loser.recommended,
    coverUrl: winner.coverUrl ?? loser.coverUrl,
    description: winner.description ?? loser.description,
    fileList: winner.fileList ?? loser.fileList,
    checksums: winner.checksums ?? loser.checksums,
    platform: winner.platform ?? loser.platform,
    provenance: winner.provenance ?? loser.provenance,
    matchTitle: winner.matchTitle ?? loser.matchTitle,
  });
}

/** Collapse duplicate releases (same infohash or normalised title). */
export function mergeDuplicates(rows: PluginDownloadResult[]): PluginDownloadResult[] {
  const out: PluginDownloadResult[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    const key = mergeKey(row);
    if (key === null) {
      out.push(row);
      continue;
    }
    const at = index.get(key);
    if (at === undefined) {
      index.set(key, out.length);
      out.push(row);
    } else {
      mergeInto(out[at], row);
    }
  }
  return out;
}
