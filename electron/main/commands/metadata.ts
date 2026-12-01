/**
 * Metadata, artwork, prices, news and external scores.
 *
 * Workstream: `metadata`. See `STUBS_BY_AREA.md` → "metadata" and
 * `ARCHITECTURE.md`.
 *
 * Reference implementations (deleted from the tree, in git history):
 * `src-tauri/src/game_scraper/`, `steamgriddb.rs`, `hltb.rs`,
 * `game_scraper/reviews/`, `protondb.rs`, `deals.rs`, `news.rs`,
 * `db/news.rs`, `review_quotes.rs`, `media.rs`, `price.rs`, `map_sources.rs`.
 *
 * Every provider command degrades to a clear, actionable error when its key
 * is missing; the UI never receives invented data.
 */
import { registerCommand, type CommandHandler } from "../ipc";
import { createBoundedQueue } from "../lib/concurrency";
import {
  readKeyBoolean as bool,
  readKeyNumber as num,
  readKeyString as str,
  readRecord as recordArg,
} from "../lib/args";

import { artworkAssetUrl, deleteGameArtwork, downloadArtwork, downloadImageAsDataUrl, ensureArtworkThumbnails, listGameArtwork, storeArtworkFile } from "../features/metadata/artwork";
import { fetchGamepassCatalog, fetchGamePricesBatch, fetchGiveaways, fetchIsthereanydealDeals } from "../features/metadata/deals";
import { fetchIgdbPlatforms, fetchIgdbStoreGames, fetchSpotlightGames } from "../features/metadata/igdb";
import { fetchSteamGenresAndTags, fetchGameReviews, getSteamGameStats, getSteamPlayerCount, getSteamPlayerHistory } from "../features/metadata/steam";
import { getMmoEstimate, getTwitchViewers } from "../features/metadata/community";
import { fetchTimeToBeat } from "../features/metadata/hltb";
import {
  readMediaFile,
  saveScreenshot,
  searchLaunchboxImages,
} from "../features/metadata/media";
import { fetchGameMaps, searchMapGames } from "../features/metadata/maps";
import * as news from "../features/metadata/newsStore";
import { fetchProtonDbStatus } from "../features/metadata/protondb";
import { fetchExternalReviews, fetchMetacriticScore } from "../features/metadata/reviews";
import * as quotes from "../features/metadata/reviewQuotes";
import { getIgdbGameById, searchGameMetadata } from "../features/metadata/search";
import { sgdbGetAllAssets, sgdbGetAnimatedGrid, sgdbGetAssets, sgdbGetAssetsBatch, sgdbSearchGames } from "../features/metadata/steamgriddb";
import {
  fetchUrlText,
  loadSourceCache,
  loadStoreCache,
  saveSourceCache,
  saveStoreCache,
} from "../features/metadata/stores";

/**
 * Bounded queues for the two bursty art paths.
 *
 * The renderer enriches a library by firing one command per cover (and the
 * progressive-image hook fetches one preview per visible element while
 * scrolling). Each write decodes and re-encodes through `nativeImage` on the
 * main thread, so an unbounded burst stacked hundreds of decodes back to back.
 * Three artwork writes / four preview fetches in flight is enough to keep the
 * network busy without monopolising the thread; a single command never waits.
 */
const artworkWriteQueue = createBoundedQueue(3);
const previewFetchQueue = createBoundedQueue(4);

export const metadataCommands: Record<string, CommandHandler> = {
  // ── IGDB ───────────────────────────────────────────────────────────
  search_game_metadata: (args) =>
    searchGameMetadata(
      str(args, "gameName") ?? "",
      num(args, "steamAppId") ?? null,
    ),
  get_igdb_game_by_id: (args) =>
    getIgdbGameById(num(args, "id") ?? 0, str(args, "gameName") ?? null),
  get_igdb_platforms: () => fetchIgdbPlatforms(),

  // ── Steam store / community ────────────────────────────────────────
  get_steam_player_count: (args) => getSteamPlayerCount(num(args, "appId") ?? 0),
  get_steam_player_history: (args) =>
    getSteamPlayerHistory(num(args, "appId") ?? 0, num(args, "rangeDays") ?? 0),
  get_twitch_viewers: (args) =>
    getTwitchViewers(num(args, "igdbId") ?? null, str(args, "gameName") ?? null),
  get_mmo_estimate: (args) => getMmoEstimate(str(args, "gameName") ?? ""),
  get_steam_game_stats: (args) => getSteamGameStats(num(args, "appId") ?? 0),
  get_steam_tags: (args) => fetchSteamGenresAndTags(num(args, "appId") ?? 0),
  fetch_game_reviews: (args) =>
    fetchGameReviews(str(args, "gameName") ?? "", num(args, "steamAppId") ?? null, {
      cursor: str(args, "cursor") ?? null,
      language: str(args, "language") ?? null,
      filterType: str(args, "filterType") ?? null,
      purchaseType: str(args, "purchaseType") ?? null,
      playtimeMinHours: num(args, "playtimeMinHours") ?? null,
      playtimeMaxHours: num(args, "playtimeMaxHours") ?? null,
      reviewType: str(args, "reviewType") ?? null,
      playtimeDevice: str(args, "playtimeDevice") ?? null,
      useHelpfulSystem: bool(args, "useHelpfulSystem") ?? null,
    }),
  fetch_external_reviews: (args) =>
    fetchExternalReviews(str(args, "gameName") ?? "", str(args, "source") ?? ""),
  fetch_metacritic_score: (args) => fetchMetacriticScore(str(args, "gameName") ?? ""),
  fetch_protondb_status: (args) => fetchProtonDbStatus(num(args, "appId") ?? 0),

  // ── HowLongToBeat ──────────────────────────────────────────────────
  fetch_hltb_stats: (args) =>
    fetchTimeToBeat(str(args, "gameName") ?? "", num(args, "hltbId") ?? null),

  // ── SteamGridDB artwork ────────────────────────────────────────────
  sgdb_get_assets: (args) =>
    sgdbGetAssets(num(args, "steamAppId") ?? null, str(args, "gameName") ?? null),
  sgdb_get_all_assets: (args) =>
    sgdbGetAllAssets(
      num(args, "steamAppId") ?? null,
      str(args, "gameName") ?? null,
      num(args, "sgdbGameId") ?? null,
    ),
  sgdb_get_assets_batch: (args) => {
    const ids = Array.isArray(args.steamAppIds)
      ? args.steamAppIds.map((value) => Number(value)).filter((value) => Number.isFinite(value))
      : [];
    return sgdbGetAssetsBatch(ids);
  },
  sgdb_get_animated_grid: (args) =>
    sgdbGetAnimatedGrid(
      num(args, "steamAppId") ?? null,
      str(args, "gameName") ?? null,
    ),
  sgdb_search_games: (args) => sgdbSearchGames(str(args, "query") ?? ""),

  artwork_asset_url: (args) => artworkAssetUrl(str(args, "relativePath") ?? ""),
  list_game_artwork: (args) => listGameArtwork(str(args, "gameId") ?? ""),
  delete_game_artwork: (args) =>
    deleteGameArtwork(str(args, "gameId") ?? "", str(args, "fileKey") ?? ""),
  ensure_artwork_thumbnails: () => ensureArtworkThumbnails(),
  download_image: (args) =>
    previewFetchQueue.run(() => downloadImageAsDataUrl(str(args, "url") ?? "")),
  download_artwork: (args) =>
    artworkWriteQueue.run(() =>
      downloadArtwork(
        str(args, "gameId") ?? "",
        str(args, "slot") ?? "",
        str(args, "url") ?? "",
      ),
    ),
  // The only registration for this command (the stores workstream no longer
  // registers its older synchronous copy). Reads snake_case too because the
  // previous handler accepted both spellings.
  store_artwork_file: (args) =>
    artworkWriteQueue.run(() =>
      storeArtworkFile(
        str(args, "gameId") ?? str(args, "game_id") ?? "",
        str(args, "slot") ?? "",
        str(args, "filePath") ?? str(args, "file_path") ?? "",
      ),
    ),

  // ── Deals / prices / Game Pass ─────────────────────────────────────
  fetch_game_prices_batch: (args) => {
    const names = Array.isArray(args.gameNames)
      ? args.gameNames.map((value) => String(value))
      : [];
    return fetchGamePricesBatch(names);
  },
  fetch_isthereanydeal_deals: (args) => {
    const filters = recordArg(args.filters);
    return fetchIsthereanydealDeals({
      platform: typeof filters.platform === "string" ? filters.platform : null,
      minDiscount: typeof filters.minDiscount === "number" ? filters.minDiscount : null,
      store: typeof filters.store === "string" ? filters.store : null,
    });
  },
  fetch_giveaways: () => fetchGiveaways(),
  fetch_gamepass_catalog: (args) => {
    const filters = recordArg(args.filters);
    return fetchGamepassCatalog({
      region: typeof filters.region === "string" ? filters.region : null,
      categories: Array.isArray(filters.categories)
        ? filters.categories.map((value) => String(value))
        : null,
      platform: typeof filters.platform === "string" ? filters.platform : null,
    });
  },
  fetch_spotlight_games: (args) =>
    fetchSpotlightGames(str(args, "category") ?? "hot", num(args, "limit") ?? 15),

  // ── Maps ───────────────────────────────────────────────────────────
  fetch_game_maps: (args) => fetchGameMaps(str(args, "gameName") ?? ""),
  search_map_games: (args) =>
    searchMapGames(str(args, "query") ?? "", num(args, "limit") ?? 8),

  // ── Media ──────────────────────────────────────────────────────────
  read_media_file: (args) => readMediaFile(str(args, "filePath") ?? ""),
  save_screenshot: (args) =>
    saveScreenshot(str(args, "filePath") ?? null, str(args, "base64Data") ?? ""),
  search_launchbox_images: (args) => searchLaunchboxImages(str(args, "gameName") ?? ""),

  // ── News store ─────────────────────────────────────────────────────
  news_snapshot: () => news.newsSnapshot(),
  news_replace_feeds: (args) =>
    news.replaceFeeds(Array.isArray(args.feeds) ? (args.feeds as never) : []),
  news_ingest: (args) =>
    news.ingest(Array.isArray(args.payloads) ? (args.payloads as never) : []),
  news_article: (args) => news.readArticle(str(args, "link") ?? ""),
  news_set_read: (args) => {
    news.setRead(str(args, "link") ?? "", Boolean(args.read));
    return null;
  },
  news_mark_all_read: (args) => {
    news.markAllRead(Array.isArray(args.links) ? args.links.map((value) => String(value)) : []);
    return null;
  },
  news_toggle_saved: (args) => news.toggleSaved(recordArg(args.article) as never),
  news_add_history: (args) => {
    news.addHistory(recordArg(args.article) as never);
    return null;
  },
  news_clear_history: () => {
    news.clearHistory();
    return null;
  },
  news_remove_history: (args) => {
    news.removeHistory(str(args, "link") ?? "");
    return null;
  },
  news_set_pref: (args) => {
    news.setPref(str(args, "key") ?? "", str(args, "value") ?? "");
    return null;
  },
  news_clear_articles: () => {
    news.clearArticles();
    return null;
  },

  // ── Review quotes ──────────────────────────────────────────────────
  review_quote_list: (args) => quotes.reviewQuoteList(str(args, "gameId") ?? null),
  review_quote_save: (args) =>
    quotes.reviewQuoteSave(recordArg(args.quote) as never),
  review_quote_delete: (args) => quotes.reviewQuoteDelete(str(args, "id") ?? ""),

  // ── Opaque caches / feed fetch ─────────────────────────────────────
  fetch_url: (args) => fetchUrlText(str(args, "url") ?? ""),
  save_store_cache: (args) => {
    saveStoreCache(str(args, "data") ?? "");
    return null;
  },
  load_store_cache: () => loadStoreCache(),
  save_source_cache: (args) => {
    saveSourceCache(str(args, "data") ?? "");
    return null;
  },
  load_source_cache: () => loadSourceCache(),

  // ── Store catalogue / spotlight (stores workstream may own these) ──
  fetch_store_games: (args) =>
    fetchIgdbStoreGames({
      category: str(args, "category") ?? "all",
      offset: num(args, "offset") ?? 0,
      limit: num(args, "limit") ?? 24,
      genres: Array.isArray(args.genres) ? args.genres.map((value) => String(value)) : undefined,
      platforms: Array.isArray(args.platforms)
        ? args.platforms.map((value) => Number(value)).filter((value) => Number.isFinite(value))
        : undefined,
      yearMin: num(args, "yearMin") ?? null,
      yearMax: num(args, "yearMax") ?? null,
      ratingMin: num(args, "ratingMin") ?? null,
      sort: str(args, "sort") ?? null,
    }),
};

/**
 * Register without `override`, so a sibling workstream that already claimed a
 * shared name (`download_image`, store caches, `fetch_store_games`, …) keeps
 * its implementation. Registrars run before the stub layer, so unclaimed
 * names here still beat the rejecting stub.
 *
 * Missing API keys are a *configuration* state, not an error: those commands
 * resolve to an empty result and warn once per provider. Without this, every
 * page that asks for metadata on boot floods the console with stack traces.
 */
const warnedProviders = new Set<string>();

/**
 * Classify a provider failure that should degrade to an empty result instead of
 * rejecting (and flooding the renderer log):
 *  - missing key            → "not configured"
 *  - bad key / offline / 5xx / cooldown → transient provider availability
 * Real programming errors are re-thrown.
 */
function providerIssue(error: unknown): { key: string; message: string } | null {
  const message = error instanceof Error ? error.message : String(error);
  const configured = /is not configured/i.test(message);
  const unavailable =
    /authentication failed|credentials|cooling down|fetch failed|network|socket|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|HTTP 5\d\d|rate.?limit|timed out/i.test(
      message,
    );
  if (!configured && !unavailable) return null;
  const provider = message.split(/[—:-]/)[0].trim().slice(0, 48) || "provider";
  return { key: `${provider}|${configured ? "config" : "unavailable"}`, message };
}

function emptyFallback(name: string): unknown {
  if (
    /^(search_|sgdb_|news_)/.test(name) ||
    /_list$/.test(name) ||
    /^fetch_(game_reviews|external_reviews|giveaways|playtester_games|game_maps|available_runners|achievements|gamepass_catalog|spotlight_games)/.test(
      name,
    )
  ) {
    return [];
  }
  return null;
}

export function registerMetadataCommands(): void {
  for (const [name, handler] of Object.entries(metadataCommands)) {
    registerCommand(name, async (args, ctx) => {
      try {
        return await handler(args, ctx);
      } catch (error) {
        const issue = providerIssue(error);
        if (!issue) throw error;
        if (!warnedProviders.has(issue.key)) {
          // Provider failures are few, but the key includes a message prefix;
          // keep the de-dup set hard-bounded across a long session.
          if (warnedProviders.size >= 64) warnedProviders.clear();
          warnedProviders.add(issue.key);
          console.warn(`[metadata] ${issue.message}`);
        }
        return emptyFallback(name);
      }
    });
  }
}
