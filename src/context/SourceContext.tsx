// React context for the source-link feature.
//
// Wraps the Tauri commands exposed by `src-tauri/src/source_manager.rs`:
//
//   * `sources_list()` — current source metadata (id, url, name, enabled, …)
//   * `sources_add(url, name)` — add a new source (validates via fetch)
//   * `sources_remove(id)` — drop a source
//   * `sources_toggle(id)` — flip a source's enabled flag
//   * `sources_refresh(id)` — re-fetch a single source
//   * `sources_refresh_all()` — re-fetch every enabled source
//   * `sources_search_game(query)` — fuzzy-match `query` against every
//     enabled source's cached downloads; returns sorted matches
//
// The Rust side persists source metadata (id, url, name, enabled,
// last_fetched, game_count) to `<app_data_dir>/sources.json` after
// every mutation, so the list survives a restart. We just hydrate
// from `sources_list()` on mount.

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "./ToastContext";
import { useLanguage } from "./LanguageContext";
import type { BulkAddResult, MatchedDownload, SourceLink } from "../types/source";
import type { DownloadSearchResult, SearchProgressEvent } from "../types/plugins";

/** Identity hints passed with a search so the backend can score matches
 *  against the game's real metadata. Only releaseYear (from the game's
 *  release date) and aliases (IGDB/local alternative names) today. */
export interface SearchHints {
  releaseYear?: number | null;
  aliases?: string[];
}

interface SourceContextValue {
  /** Current list of sources, in user-added order. */
  sources: SourceLink[];
  /** True until the initial `sources_list` resolves. */
  loading: boolean;
  /** Add a new source. Fetches + parses the source JSON and returns
   *  the new `SourceLink`. */
  addSource: (url: string, name: string) => Promise<SourceLink>;
  /** Add many sources at once (one URL per line). Returns a summary
   *  of which links were added, skipped (duplicates), or failed. */
  addSourceBulk: (urls: string[]) => Promise<BulkAddResult>;
  removeSource: (id: string) => Promise<void>;
  toggleSource: (id: string) => Promise<void>;
  refreshSource: (id: string) => Promise<void>;
  refreshAllSources: () => Promise<void>;
  /** Fuzzy-match `query` against every enabled source's cache. */
  searchSources: (query: string, steamAppId?: number) => Promise<MatchedDownload[]>;
  /** Combined search: source matches (score-sorted, as `searchSources`) followed by
   *  plugin-provided results pre-sorted newest-first. This is the default order;
   *  the download modal re-sorts both blocks when the user picks a sort. */
  searchDownloads: (query: string, steamAppId?: number) => Promise<DownloadSearchResult[]>;
  /** Streaming parallel search: streams matches in real time with progress events per source.
   *  `hints` carries optional identity metadata (release year, alternative names) that
   *  the backend uses to score matches; omitting it keeps the historical behaviour. */
  searchDownloadsStream: (
    query: string,
    steamAppId?: number,
    onProgress?: (event: SearchProgressEvent) => void,
    hints?: SearchHints,
  ) => Promise<DownloadSearchResult[]>;
}

const SourceContext = createPersistentContext<SourceContextValue | null>("__gamelib_source_context__", null);

const EMPTY_SOURCES: SourceLink[] = [];

export function SourceProvider({ children }: { children: ReactNode }) {
  const { showToast } = useToast();
  const { t } = useLanguage();
  // Latest translator behind a ref: `t` changes identity on every language
  // switch, and keying the mutations (and the mount effect below) on it
  // would re-publish the whole context value and re-run `sources_list`
  // for a language change that does not touch source state. Toast copy
  // still resolves in the language active at call time.
  const tRef = useRef(t);
  tRef.current = t;
  const [sources, setSources] = useState<SourceLink[]>(EMPTY_SOURCES);
  const [loading, setLoading] = useState(true);
  // Suppress toast spam if the user clicks Refresh All rapidly.
  // The ref tracks the most recent in-flight refresh so the
  // subsequent `refreshAllSources` call can either skip or
  // wait. We just skip + dedupe the toast.
  const inFlightRefresh = useRef<Promise<void> | null>(null);

  // ── Initial load ───────────────────────────────────────────────────
  // Kept on the boot path: the Store catalogue and download search read this
  // list, and both want it resolved before their first render
  // (`sourcesLoading` gates their empty state). It is a single small table
  // read, so it stays as-is rather than trading a skeleton flash for a
  // marginally shorter boot queue.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await invoke<SourceLink[]>("sources_list");
        if (!cancelled && Array.isArray(list)) {
          setSources(list);
        }
      } catch (err) {
        // Not catastrophic — the Settings page will show the empty
        // state and the user can add a source.
        console.error("[SourceContext] sources_list failed:", err);
        showToast(tRef.current("sourceContext.loadFailed", { error: String(err) }), "error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  // ── Mutations ──────────────────────────────────────────────────────
  // Each mutation goes through a `setSources` callback to keep the
  // local cache in sync with whatever the Rust side has just
  // persisted. We then surface a success/error toast.

  const addSource = useCallback(
    async (url: string, name: string): Promise<SourceLink> => {
      const created = await invoke<SourceLink>("sources_add", { url, name });
      // Re-pull the full list so the freshly-added row reflects the
      // authoritative persisted state (name, last_fetched, game_count).
      // Appending `created` alone can leave the UI displaying a stale or
      // mismatched count.
      try {
        const list = await invoke<SourceLink[]>("sources_list");
        if (Array.isArray(list)) setSources(list);
      } catch {
        // Fall back to appending the returned record if the list can't
        // be re-read right now.
        setSources((prev) => [...prev, created]);
      }
      showToast(tRef.current("sourceContext.added", { name: created.name }), "success");
      return created;
    },
    [showToast],
  );

  const removeSource = useCallback(
    async (id: string) => {
      await invoke("sources_remove", { id });
      setSources((prev) => prev.filter((s) => s.id !== id));
      // Don't toast — the SourceManager UI is the only caller and it
      // renders its own success indication (the row disappears).
    },
    [],
  );

  const addSourceBulk = useCallback(
    async (urls: string[]): Promise<BulkAddResult> => {
      const result = await invoke<BulkAddResult>(
        "sources_add_bulk",
        { urls, names: [] },
      );
      if (Array.isArray(result.added) && result.added.length > 0) {
        // Re-pull the full list so every newly-added row reflects the
        // authoritative persisted state (correct game_count, etc.),
        // matching what `addSource` does for a single add.
        try {
          const list = await invoke<SourceLink[]>("sources_list");
          if (Array.isArray(list)) setSources(list);
        } catch {
          setSources((prev) => [...prev, ...result.added]);
        }
      }
      return result;
    },
    [],
  );

  const toggleSource = useCallback(
    async (id: string) => {
      await invoke("sources_toggle", { id });
      setSources((prev) =>
        prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)),
      );
    },
    [],
  );

  const refreshSource = useCallback(
    async (id: string) => {
      try {
        await invoke("sources_refresh", { id });
        // The Rust side updates last_fetched + game_count on the
        // persisted record; re-pull the full list so the UI sees
        // those updated fields.
        const list = await invoke<SourceLink[]>("sources_list");
        if (Array.isArray(list)) setSources(list);
      } catch (err) {
        showToast(tRef.current("sourceContext.refreshFailed", { error: String(err) }), "error");
        throw err;
      }
    },
    [showToast],
  );

  const refreshAllSources = useCallback(async () => {
    if (inFlightRefresh.current) {
      // A refresh is already running; piggyback on the existing
      // promise so the second click doesn't double-fire the
      // network work.
      return inFlightRefresh.current;
    }
    const p = (async () => {
      try {
        await invoke("sources_refresh_all");
        const list = await invoke<SourceLink[]>("sources_list");
        if (Array.isArray(list)) setSources(list);
        showToast(tRef.current("sourceContext.allRefreshed"), "success");
      } catch (err) {
        showToast(tRef.current("sourceContext.refreshFailed", { error: String(err) }), "error");
        throw err;
      }
    })();
    inFlightRefresh.current = p;
    try {
      await p;
    } finally {
      inFlightRefresh.current = null;
    }
  }, [showToast]);

  const searchSources = useCallback(
    async (query: string, steamAppId?: number): Promise<MatchedDownload[]> => {
      const trimmed = query.trim();
      if (!trimmed) return [];
      return await invoke<MatchedDownload[]>("sources_search_game", {
        query: trimmed,
        steamAppId: steamAppId ?? null,
      });
    },
    [],
  );

  const value = useMemo<SourceContextValue>(
    () => ({
      sources,
      loading,
      addSource,
      addSourceBulk,
      removeSource,
      toggleSource,
      refreshSource,
      refreshAllSources,
      searchSources,
      searchDownloads,
      searchDownloadsStream,
    }),
    [
      sources,
      loading,
      addSource,
      addSourceBulk,
      removeSource,
      toggleSource,
      refreshSource,
      refreshAllSources,
      searchSources,
    ],
  );

  return <SourceContext.Provider value={value}>{children}</SourceContext.Provider>;
}

export async function searchDownloadsStream(
  query: string,
  steamAppId?: number,
  onProgress?: (event: SearchProgressEvent) => void,
  hints?: SearchHints,
  searchIdOverride?: string,
  options?: { sourceIds?: string[] },
): Promise<DownloadSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const searchId =
    searchIdOverride?.trim() ||
    `search-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  let unlisten: (() => void) | null = null;
  if (onProgress) {
    unlisten = await listen<SearchProgressEvent>("search-downloads-progress", (evt) => {
      if (evt.payload.searchId === searchId) {
        onProgress(evt.payload);
      }
    });
  }

  try {
    const sourceIds = (options?.sourceIds ?? [])
      .map((id) => id.trim())
      .filter(Boolean);
    return await invoke<DownloadSearchResult[]>("search_downloads_stream", {
      query: trimmed,
      steamAppId: steamAppId ?? null,
      searchId,
      releaseYear: hints?.releaseYear ?? null,
      aliases: hints?.aliases?.length ? hints.aliases : null,
      ...(sourceIds.length > 0 ? { sourceIds } : {}),
    });
  } finally {
    if (unlisten) unlisten();
  }
}

export async function searchDownloads(
  query: string,
  steamAppId?: number,
): Promise<DownloadSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  return await invoke<DownloadSearchResult[]>("search_downloads", {
    query: trimmed,
    steamAppId: steamAppId ?? null,
  });
}

export function useSources(): SourceContextValue {
  const ctx = useContext(SourceContext);
  if (!ctx) {
    throw new Error("useSources must be used within a SourceProvider");
  }
  return ctx;
}
