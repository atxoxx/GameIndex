import { useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { startTask, type TaskHandle } from "../../state/taskStore";
import {
  extractSteamAppIdFromWebsites,
  mergeTimeToBeat,
  type Game,
  type GameMetadataResult,
  type IgdbReview,
  type TimeToBeat,
} from "../../types/game";
import type { SgdbAssets } from "../../types/steamgriddb";
import { useLanguage } from "../LanguageContext";
import { isUsableImageUrl, toWebviewAssetUrl } from "../../utils/artworkUrl";
import { deduplicateAndMergeTags } from "../../utils/genreTags";
import { normalizeTitle } from "../../utils/gameTitle";

export const NO_IGDB_MATCH_SOURCE = "Steam (no IGDB match)";

const MAX_ENRICH_ATTEMPTS = 2;
const enrichAttemptsThisSession = new Map<string, number>();
/**
 * Game ids whose HowLongToBeat stats were already requested this session.
 *
 * A game with no HLTB record otherwise retried the lookup on every game-page
 * open, which looked like "metadata is searched every time". One attempt per
 * session is enough; a later launch retries once.
 */
const hltbAttemptsThisSession = new Set<string>();

/**
 * True when the stored IGDB URL names a different game from the row.
 *
 * A legacy fuzzy Steam lookup once linked Star Citizen to Citizen Sleeper 2,
 * which then wrote that game's IGDB URL. Comparing the slug locally lets the
 * next launch re-run enrichment and repair the identity without a network
 * request for every healthy row.
 */
export function metadataUrlDisagreesWithName(game: Game): boolean {
  const url = game.metadataUrl;
  if (!url) return false;
  const slug = /\/(?:games|game)\/([^/?#]+)/i.exec(url)?.[1];
  if (!slug) return false;
  const name = normalizeTitle(game.name);
  const fromSlug = normalizeTitle(slug.replace(/-/g, " "));
  if (!name || !fromSlug) return false;
  return !name.includes(fromSlug) && !fromSlug.includes(name);
}

/** Check if a game could benefit from background metadata enrichment. */
export function gameNeedsEnrichment(game: Game): boolean {
  // If it's a Steam game and missing genres, always enrich so Steam genres appear
  const isSteamGame = !!game.steamAppId || game.platform === "Steam" || game.id.startsWith("steam-");
  if (isSteamGame && (!game.genres || game.genres.length === 0)) {
    return true;
  }

  if (game.metadataSource === NO_IGDB_MATCH_SOURCE) {
    // If it has a steamAppId but no genres, we can still fetch Steam tags once
    if (game.steamAppId && (!game.genres || game.genres.length === 0)) {
      return true;
    }
    // SteamGridDB can still provide artwork by title even when IGDB has no
    // match, so retry a no-match row that has no cover at all. The
    // per-session attempt cap keeps this from looping forever.
    if (!game.coverArtUrl) return true;
    return false;
  }
  // A non-Steam row can still carry a legacy Steam appid from the old fuzzy
  // lookup (`Star Citizen` -> `Citizen Sleeper 2`). Enrich it once so the appid
  // is validated against the IGDB title and the row links to the right game.
  if (
    game.steamAppId &&
    game.platform !== "Steam" &&
    !game.id.startsWith("steam-") &&
    (game.igdbId == null || metadataUrlDisagreesWithName(game))
  ) {
    return true;
  }
  // Missing basic metadata or relations or genres
  if (!game.description || game.description.trim().length === 0) return true;
  if (!game.genres || game.genres.length < 2) return true;
  if (!game.similarGames && !game.collection && !game.franchise) return true;
  return false;
}

/**
 * True iff `u` is an image the webview can render (base64 data URL or a
 * Tauri asset-protocol URL) — i.e. artwork we successfully downloaded to
 * disk. Used by the unpoison block in `enrichGameMetadata` to decide
 * whether a retry is necessary when cover art eventually fails to load.
 *
 * Note: raw `file://` URLs (the pre-asset-protocol format) are NOT
 * usable — the webview refuses to load them — so a legacy row carrying
 * one is treated as empty and replaced on the next enrichment.
 */
const isFrontendUsableImage = isUsableImageUrl;

/**
 * Drop `undefined` entries from a patch before it is spread over the live
 * record.
 *
 * `updateGame` replaces every key it receives, so an explicit `undefined`
 * (for example `screenshots` when the full record could not be loaded) erases
 * the field instead of leaving it alone. Enrichment only fills empty fields,
 * so "no value" must mean "no change".
 */
function definedOnly(patch: Partial<Game>): Partial<Game> {
  for (const key of Object.keys(patch) as Array<keyof Game>) {
    if (patch[key] === undefined) delete patch[key];
  }
  return patch;
}

/** Discord's large/small image must be a public https URL; data: URIs are skipped. */
function discordAsset(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  const normalized = url.startsWith("//") ? `https:${url}` : url;
  return /^https:\/\//i.test(normalized) ? normalized : undefined;
}

/** Download a single image to base64, falling back to the remote URL. */
async function downloadImageSafe(url: string | undefined | null): Promise<string | undefined> {
  if (!url) return undefined;
  try {
    const dataUrl: string | null = await invoke("download_image", { url });
    return dataUrl ?? url;
  } catch {
    return url;
  }
}

async function downloadArtworkSafe(gameId: string, slot: string, url: string | undefined | null): Promise<string | undefined> {
  if (!url) return undefined;
  try {
    const relative = await invoke<string | null>("download_artwork", { gameId, slot, url });
    if (!relative) return url;
    // `artwork_asset_url` returns a `file://` URL, which the webview
    // refuses to load; convert it to the asset protocol first.
    const assetUrl = await invoke<string>("artwork_asset_url", { relativePath: relative });
    return toWebviewAssetUrl(assetUrl);
  } catch {
    // Never fall back to a base64 data URL here: `download_image` returns the
    // full image as a `data:` string, and each one pins a multi-MB blob in the
    // JS heap (plus its decoded bitmap) for the whole session. The remote URL
    // is a tiny string the webview fetches and caches itself.
    return url;
  }
}

/** Batch-download images from a metadata result: cover, hero, banner, logo. */
async function fetchAllImages(images: { icon?: string | null; cover?: string | null; hero?: string | null; banner?: string | null; logo?: string | null }, gameId?: string) {
  const downloader = gameId
    ? (slot: string, url: string | null | undefined) => downloadArtworkSafe(gameId, slot, url)
    : (_slot: string, url: string | null | undefined) => downloadImageSafe(url);
  const [coverUrl, heroUrl, bannerUrl, logoUrl] = await Promise.all([
    downloader("cover", images.cover),
    downloader("hero", images.hero),
    downloader("banner", images.banner),
    downloader("logo", images.logo),
  ]);
  return {
    coverArtUrl: coverUrl ?? undefined,
    coverSourceUrl: discordAsset(images.cover),
    bannerUrl: heroUrl ?? bannerUrl ?? undefined,
    logoUrl: logoUrl ?? undefined,
    logoSourceUrl: discordAsset(images.logo),
  };
}

interface EnrichQueueItem {
  id: string;
  name: string;
  steamAppId?: number;
  /**
   * How many times the item was put back because the game record was not in
   * `gamesRef` yet. Add flows enqueue in the same tick as `setGames`, so the
   * first pass can legitimately miss a brand-new row.
   */
  missingTries?: number;
}

export function useEnrich(options: {
  gamesRef: React.MutableRefObject<Game[]>;
  updateGame: (id: string, updates: Partial<Game>) => void;
  loadGameDetail: (id: string) => Promise<Game | null>;
}) {
  const { gamesRef, updateGame, loadGameDetail } = options;
  const { t } = useLanguage();

  // Background auto-enrichment queue
  const queueRef = useRef<EnrichQueueItem[]>([]);
  const queuedIdsRef = useRef<Set<string>>(new Set());
  const isProcessingRef = useRef<boolean>(false);

  // Activity-centre task mirroring the queue. `taskInFlightRef` is the item
  // that has been shifted off `queueRef` but not finished yet, so the reported
  // total stays stable while a request is running.
  const taskRef = useRef<TaskHandle | null>(null);
  const taskCompletedRef = useRef(0);
  const taskInFlightRef = useRef(false);
  const taskCancelledRef = useRef(false);

  /** Keep the background task's counts in step with the live queue. */
  const syncTaskProgress = useCallback((detail?: string) => {
    const task = taskRef.current;
    if (!task) return;
    task.update({
      completed: taskCompletedRef.current,
      total:
        taskCompletedRef.current +
        queueRef.current.length +
        (taskInFlightRef.current ? 1 : 0),
      ...(detail ? { detail } : {}),
    });
  }, []);

  /** Cancel from the activity centre: let the in-flight request finish, then stop. */
  const cancelQueuedWork = useCallback(() => {
    taskCancelledRef.current = true;
    queueRef.current = [];
    queuedIdsRef.current.clear();
  }, []);

  /** On-demand & background metadata enrichment.
   *  Fetches IGDB metadata, extracts Steam user tags, deduplicates genres/tags,
   *  and updates game relations.
   */
  const enrichGameMetadata = useCallback(async (gameId: string, gameName: string, steamAppId?: number) => {
    // Drop from queue if currently pending so it's not processed twice
    queuedIdsRef.current.delete(gameId);
    const queueLengthBefore = queueRef.current.length;
    queueRef.current = queueRef.current.filter((q) => q.id !== gameId);
    if (queueRef.current.length !== queueLengthBefore) syncTaskProgress();

    const previousAttempts = enrichAttemptsThisSession.get(gameId) ?? 0;
    if (previousAttempts >= MAX_ENRICH_ATTEMPTS) return;

    try {
      // Enrichment writes heavy fields (screenshots, videos, reviews, …);
      // load the full record first so a summary base can't drop them.
      const full = await loadGameDetail(gameId);
      const current = full ?? gamesRef.current.find((g) => g.id === gameId);
      if (!current) return;
      // Only count an attempt once the row actually exists: a miss here is
      // the add-time race, and the queue will retry it.
      enrichAttemptsThisSession.set(gameId, previousAttempts + 1);

      let resolvedSteamAppId =
        steamAppId ??
        current.steamAppId ??
        (current.id.startsWith("steam-")
          ? parseInt(current.id.replace("steam-", ""), 10) || undefined
          : undefined) ??
        extractSteamAppIdFromWebsites(current.websites) ??
        undefined;

      const results: GameMetadataResult[] = [];
      if (current.igdbId != null) {
        try {
          const byId = await invoke<GameMetadataResult | null>("get_igdb_game_by_id", {
            id: current.igdbId,
            gameName,
          });
          if (byId) results.push({ ...byId, sourceName: "IGDB" });
        } catch (e) {
          console.warn(`IGDB by-id fetch failed for ${gameName}:`, e);
        }
      }
      if (results.length === 0) {
        const searched = await invoke<GameMetadataResult[]>("search_game_metadata", {
          gameName,
          skipLaunchbox: !!resolvedSteamAppId,
          steamAppId: resolvedSteamAppId,
        });
        results.push(...searched);
      }

      if (results.length === 0) {
        // No IGDB match. If we have a Steam App ID, still fetch Steam community user tags
        let steamTags: string[] = [];
        if (resolvedSteamAppId) {
          try {
            steamTags = await invoke<string[]>("get_steam_tags", { appId: resolvedSteamAppId });
          } catch (err) {
            console.warn(`Steam tags fetch failed for ${gameName} (${resolvedSteamAppId}):`, err);
          }
        }
        // HowLongToBeat might still know the game even when IGDB doesn't.
        // Re-read the record after all awaits so a user edit made while the
        // searches ran (e.g. custom artwork in the edit modal) is not rolled
        // back by this full-row persist.
        let latest = gamesRef.current.find((g) => g.id === gameId) ?? current;

        let hltb: TimeToBeat | null = null;
        if (!latest.timeToBeat?.hltb) {
          try {
            hltb = await invoke<TimeToBeat | null>("fetch_hltb_stats", { gameName, hltbId: null });
          } catch (err) {
            console.warn(`HLTB fetch failed for ${gameName}:`, err);
          }
        }
        latest = gamesRef.current.find((g) => g.id === gameId) ?? latest;
        const mergedGenres = deduplicateAndMergeTags(latest.genres, steamTags);
        const timeToBeat = mergeTimeToBeat(latest.timeToBeat, hltb);

        // IGDB/Steam had no metadata, but SteamGridDB can still find the game
        // by title (or by appid). Without this, a non-Steam/local game stayed
        // on the placeholder cover forever — "no IGDB match" also meant "no
        // artwork download".
        const artPatch: Partial<Game> = {};
        try {
          const sgdb = await invoke<SgdbAssets | null>("sgdb_get_assets", {
            steamAppId: resolvedSteamAppId ?? null,
            gameName: gameName || undefined,
          });
          if (sgdb) {
            const wantCover = !isFrontendUsableImage(latest.coverArtUrl) && !!sgdb.gridUrl;
            const wantHero =
              !isFrontendUsableImage(latest.bannerUrl) &&
              !!(sgdb.heroUrl ?? sgdb.gridUrl);
            const wantLogo = !isFrontendUsableImage(latest.logoUrl) && !!sgdb.logoUrl;
            const wantIcon = !isFrontendUsableImage(latest.iconUrl) && !!sgdb.iconUrl;
            const [cover, hero, logo, icon] = await Promise.all([
              wantCover ? downloadArtworkSafe(gameId, "cover", sgdb.gridUrl) : undefined,
              wantHero
                ? downloadArtworkSafe(gameId, "hero", sgdb.heroUrl ?? sgdb.gridUrl)
                : undefined,
              wantLogo ? downloadArtworkSafe(gameId, "logo", sgdb.logoUrl) : undefined,
              wantIcon ? downloadArtworkSafe(gameId, "icon", sgdb.iconUrl) : undefined,
            ]);
            if (cover) {
              artPatch.coverArtUrl = cover;
              artPatch.coverSourceUrl = discordAsset(sgdb.gridUrl);
            }
            if (hero) artPatch.bannerUrl = hero;
            if (logo) {
              artPatch.logoUrl = logo;
              artPatch.logoSourceUrl = discordAsset(sgdb.logoUrl);
            }
            if (icon) artPatch.iconUrl = icon;
          }
        } catch (err) {
          console.warn(`SteamGridDB fallback failed for ${gameName}:`, err);
        }

        // A download may take seconds; re-read once more so a concurrent edit
        // is not overwritten.
        latest = gamesRef.current.find((g) => g.id === gameId) ?? latest;
        const noMatchPatch: Partial<Game> = definedOnly({
          metadataSource: latest.metadataSource ?? NO_IGDB_MATCH_SOURCE,
          steamAppId: resolvedSteamAppId,
          ...(mergedGenres.length > 0 ? { genres: mergedGenres } : {}),
          ...(timeToBeat ? { timeToBeat } : {}),
          ...artPatch,
        });
        updateGame(gameId, noMatchPatch);
        invoke("save_game", { game: { ...latest, ...noMatchPatch } }).catch((err) =>
          console.warn(`Immediate persist (no-match) failed for ${gameName}:`, err)
        );
        enrichAttemptsThisSession.delete(gameId);
        if (artPatch.coverArtUrl || artPatch.bannerUrl || artPatch.logoUrl || artPatch.iconUrl) {
          console.log(`Enriched ${gameName} with SteamGridDB artwork`);
        }
        return;
      }

      // Prefer IGDB for its richer metadata
      const meta = results.find((r) => r.sourceName === "IGDB") ?? results[0];

      if (meta.steamAppIdMismatch) {
        // The stored appid named a different game (for example a legacy
        // `Star Citizen` -> `Citizen Sleeper 2` match). Drop it before the
        // artwork lookups below so the correct title is used instead.
        console.warn(
          `[metadata] ignoring Steam appid ${resolvedSteamAppId} for ${gameName}: it names ${meta.title}`,
        );
        resolvedSteamAppId = extractSteamAppIdFromWebsites(meta.websites) ?? undefined;
      }

      // Update resolvedSteamAppId from meta websites if not known yet
      if (!resolvedSteamAppId) {
        const websitesForSteamId =
          meta.websites ??
          results.find((r) => r.websites && r.websites.length > 0)?.websites;
        resolvedSteamAppId = extractSteamAppIdFromWebsites(websitesForSteamId) ?? undefined;
      }

      // Fetch Steam user tags if we have a steamAppId
      let steamTags: string[] = [];
      if (resolvedSteamAppId) {
        try {
          steamTags = await invoke<string[]>("get_steam_tags", { appId: resolvedSteamAppId });
        } catch (err) {
          console.warn(`Steam tags fetch failed for ${gameName} (${resolvedSteamAppId}):`, err);
        }
      }

      const pickImage = (key: "cover" | "hero" | "banner" | "logo"): string | null => {
        if (resolvedSteamAppId && (key === "hero" || key === "banner")) {
          const steam = results.find((r) => r.sourceName === "Steam");
          if (steam?.images[key]) return steam.images[key];
        }
        if (key === "cover") {
          const igdb = results.find((r) => r.sourceName === "IGDB");
          if (igdb?.images.cover) return igdb.images.cover;
          const steam = results.find((r) => r.sourceName === "Steam");
          return steam?.images.cover ?? null;
        }
        if (key === "logo") {
          const igdb = results.find((r) => r.sourceName === "IGDB");
          return igdb?.images.logo ?? null;
        }
        if (meta.images[key]) return meta.images[key];
        for (const r of results) {
          if (r.images[key]) return r.images[key];
        }
        return null;
      };

      // Snapshot used to decide which slots still need artwork downloaded.
      const latestBeforeImages = gamesRef.current.find((g) => g.id === gameId) ?? current;
      // A rejected appid means the existing artwork may belong to the wrong
      // game (that is exactly how a Star Citizen page ended up with Citizen
      // Sleeper 2's logo). Re-fetch every slot from the corrected identity and
      // clear any slot the new identity cannot fill.
      const replaceArtwork = meta.steamAppIdMismatch === true;

      const images = await fetchAllImages({
        // Normally never re-download a slot the user has already filled:
        // enrichment writes to the same `artwork/<gameId>/<slot>.<ext>` path,
        // so it would silently replace their picked file on disk. A rejected
        // appid is the exception - the stored art points at another game.
        cover:
          !replaceArtwork && isFrontendUsableImage(latestBeforeImages.coverArtUrl)
            ? null
            : pickImage("cover"),
        hero:
          !replaceArtwork && isFrontendUsableImage(latestBeforeImages.bannerUrl)
            ? null
            : pickImage("hero"),
        banner:
          !replaceArtwork && isFrontendUsableImage(latestBeforeImages.bannerUrl)
            ? null
            : pickImage("banner"),
        logo:
          !replaceArtwork && isFrontendUsableImage(latestBeforeImages.logoUrl)
            ? null
            : pickImage("logo"),
      }, gameId);

      const setIfEmptyFrom = <K extends keyof Game>(
        base: Game,
        key: K,
        value: Game[K] | undefined
      ): Game[K] | undefined => {
        if (base[key] === undefined || base[key] === null) return value;
        return base[key];
      };

      let sgdbIconUrl: string | undefined;
      let sgdbLogoUrl: string | undefined;
      let sgdbLogoSourceUrl: string | undefined;
      let sgdbCoverUrl: string | undefined;
      let sgdbCoverSourceUrl: string | undefined;
      let sgdbHeroUrl: string | undefined;
      if (resolvedSteamAppId || gameName) {
        try {
          const sgdb = await invoke<SgdbAssets | null>("sgdb_get_assets", {
            steamAppId: resolvedSteamAppId ?? null,
            gameName: gameName || undefined,
          });
          if (sgdb) {
            if (!images.logoUrl && sgdb.logoUrl) {
              sgdbLogoUrl = await downloadArtworkSafe(gameId, "logo", sgdb.logoUrl);
              sgdbLogoSourceUrl = discordAsset(sgdb.logoUrl);
            }
            if (!isFrontendUsableImage(current.iconUrl) && sgdb.iconUrl) {
              sgdbIconUrl = await downloadArtworkSafe(gameId, "icon", sgdb.iconUrl);
            }
            // IGDB/Steam can miss a vertical cover or a wide hero even when
            // the rest of the metadata matched. Fill those slots from SGDB
            // while we are already here instead of leaving the card blank.
            if (
              !images.coverArtUrl &&
              !isFrontendUsableImage(latestBeforeImages.coverArtUrl) &&
              sgdb.gridUrl
            ) {
              sgdbCoverUrl = await downloadArtworkSafe(gameId, "cover", sgdb.gridUrl);
              sgdbCoverSourceUrl = discordAsset(sgdb.gridUrl);
            }
            if (
              !images.bannerUrl &&
              !isFrontendUsableImage(latestBeforeImages.bannerUrl) &&
              (sgdb.heroUrl ?? sgdb.gridUrl)
            ) {
              sgdbHeroUrl = await downloadArtworkSafe(
                gameId,
                "hero",
                sgdb.heroUrl ?? sgdb.gridUrl,
              );
            }
          }
        } catch (err) {
          console.warn(`SteamGridDB fill failed for ${gameName}:`, err);
        }
      }

      // Re-read the record after every await above: the metadata search and
      // artwork downloads can take seconds, and the user may have edited this
      // game meanwhile (e.g. picked custom cover/icon/hero/logo in the edit
      // modal, which persists those slots instantly). Building the patch from
      // the stale `current` snapshot would write those slots straight back to
      // their pre-edit values. `latest` is the source of truth; enrichment
      // only fills fields that are still empty on it.
      const latest = gamesRef.current.find((g) => g.id === gameId) ?? current;
      const mergedGenres = deduplicateAndMergeTags(
        latest.genres,
        meta.genres,
        meta.themes,
        steamTags
      );

      const enrichPatch: Partial<Game> = definedOnly({
        // `mergeGameRecords` ignores undefined, so clearing a bad appid needs
        // an explicit falsy value rather than leaving the field out.
        steamAppId: replaceArtwork ? (resolvedSteamAppId ?? 0) : resolvedSteamAppId,
        description: setIfEmptyFrom(latest, "description", meta.description ?? undefined),
        developer: setIfEmptyFrom(latest, "developer", meta.developer ?? undefined),
        publisher: setIfEmptyFrom(latest, "publisher", meta.publisher ?? undefined),
        releaseDate: setIfEmptyFrom(latest, "releaseDate", meta.releaseDate ?? undefined),
        genres: mergedGenres.length > 0 ? mergedGenres : latest.genres,
        coverArtUrl: replaceArtwork
          ? (images.coverArtUrl ?? sgdbCoverUrl ?? "")
          : isFrontendUsableImage(latest.coverArtUrl)
            ? latest.coverArtUrl
            : (images.coverArtUrl ?? sgdbCoverUrl ?? latest.coverArtUrl),
        coverSourceUrl: replaceArtwork
          ? (images.coverSourceUrl ?? sgdbCoverSourceUrl ?? "")
          : isFrontendUsableImage(latest.coverArtUrl)
            ? latest.coverSourceUrl
            : (images.coverSourceUrl ?? sgdbCoverSourceUrl ?? latest.coverSourceUrl),
        bannerUrl: replaceArtwork
          ? (images.bannerUrl ?? sgdbHeroUrl ?? "")
          : isFrontendUsableImage(latest.bannerUrl)
            ? latest.bannerUrl
            : (images.bannerUrl ?? sgdbHeroUrl ?? latest.bannerUrl),
        logoUrl: replaceArtwork
          ? (images.logoUrl ?? sgdbLogoUrl ?? "")
          : isFrontendUsableImage(latest.logoUrl)
            ? latest.logoUrl
            : (images.logoUrl ?? sgdbLogoUrl ?? latest.logoUrl),
        logoSourceUrl: replaceArtwork
          ? (images.logoSourceUrl ?? sgdbLogoSourceUrl ?? "")
          : isFrontendUsableImage(latest.logoUrl)
            ? latest.logoSourceUrl
            : (images.logoSourceUrl ?? sgdbLogoSourceUrl ?? latest.logoSourceUrl),
        iconUrl: replaceArtwork
          ? (sgdbIconUrl ?? "")
          : isFrontendUsableImage(latest.iconUrl)
            ? latest.iconUrl
            : (sgdbIconUrl ?? latest.iconUrl),
        igdbRating: latest.igdbRating ?? meta.igdbRating ?? undefined,
        criticRating: latest.criticRating ?? meta.criticRating ?? undefined,
        themes: latest.themes ?? meta.themes ?? undefined,
        gameModes: latest.gameModes ?? meta.gameModes ?? undefined,
        playerPerspectives: latest.playerPerspectives ?? meta.playerPerspectives ?? undefined,
        screenshots: latest.screenshots ?? meta.screenshots ?? undefined,
        videos: latest.videos ?? meta.videos ?? undefined,
        websites: latest.websites ?? meta.websites ?? undefined,
        timeToBeat: mergeTimeToBeat(latest.timeToBeat, meta.timeToBeat),
        similarGames: latest.similarGames ?? meta.similarGames ?? undefined,
        releases: latest.releases ?? meta.releases ?? undefined,
        igdbReviews: latest.igdbReviews ?? meta.igdbReviews ?? undefined,
        collection: setIfEmptyFrom(latest, "collection", meta.collection ?? undefined),
        collectionId: setIfEmptyFrom(latest, "collectionId", meta.collectionId ?? undefined),
        franchise: setIfEmptyFrom(latest, "franchise", meta.franchise ?? undefined),
        igdbId: meta.steamAppIdMismatch
          ? meta.igdbId
          : setIfEmptyFrom(latest, "igdbId", meta.igdbId ?? undefined),
        metadataSource: meta.sourceName,
        metadataUrl: meta.sourceUrl,
        // Adopt the source's VR flag only when the user hasn't set an
        // explicit override. A bare `undefined` here would clobber an
        // existing value once the patch is spread over `latest`.
        ...(latest.isVr == null && meta.isVr != null ? { isVr: meta.isVr } : {}),
      });

      updateGame(gameId, enrichPatch);
      invoke("save_game", { game: { ...latest, ...enrichPatch } }).catch((err) =>
        console.warn(`Immediate persist failed for ${gameName}:`, err)
      );

      if (
        isFrontendUsableImage(images.coverArtUrl) ||
        isFrontendUsableImage(images.bannerUrl) ||
        isFrontendUsableImage(images.logoUrl) ||
        isFrontendUsableImage(sgdbIconUrl) ||
        isFrontendUsableImage(sgdbLogoUrl) ||
        isFrontendUsableImage(sgdbCoverUrl) ||
        isFrontendUsableImage(sgdbHeroUrl) ||
        !!current.coverArtUrl
      ) {
        enrichAttemptsThisSession.delete(gameId);
      }
      console.log(`Enriched ${gameName} via ${meta.sourceName}`);
    } catch (err) {
      console.error("enrichGameMetadata failed:", err);
      enrichAttemptsThisSession.delete(gameId);
    }
  }, [gamesRef, updateGame, loadGameDetail, syncTaskProgress]);

  /** Refresh only the HowLongToBeat stats for a game (no IGDB
   *  metadata round-trip). Used by the game page to upgrade rows that
   *  still carry legacy IGDB time-to-beat values or none at all. */
  const fetchGameHltb = useCallback(
    async (gameId: string, gameName: string) => {
      // One request per game per session. A game with no HLTB record would
      // otherwise re-run the lookup every time its page opens.
      if (hltbAttemptsThisSession.has(gameId)) return;
      hltbAttemptsThisSession.add(gameId);
      const full = await loadGameDetail(gameId);
      const current = full ?? gamesRef.current.find((g) => g.id === gameId);
      if (!current) return;
      try {
        const fresh = await invoke<TimeToBeat | null>("fetch_hltb_stats", {
          gameName,
          hltbId: current.timeToBeat?.hltb?.gameId ?? null,
        });
        if (!fresh) return;
        // Re-read after the network round-trip, then persist only the
        // `timeToBeat` column. A full-row save from the pre-await snapshot
        // would roll back artwork the user changed while HLTB was loading.
        const latest = gamesRef.current.find((g) => g.id === gameId) ?? current;
        const timeToBeat = mergeTimeToBeat(latest.timeToBeat, fresh);
        if (!timeToBeat) return;
        updateGame(gameId, { timeToBeat });
        invoke("patch_game", { id: gameId, patch: { timeToBeat } }).catch((err) =>
          console.warn(`HLTB persist failed for ${gameName}:`, err)
        );
      } catch (err) {
        console.warn(`HLTB fetch failed for ${gameName}:`, err);
      }
    },
    [gamesRef, updateGame, loadGameDetail]
  );

  /** Sequential queue processor with 350ms pacing between requests. */
  const processQueue = useCallback(async () => {
    if (isProcessingRef.current) return;
    isProcessingRef.current = true;
    try {
      if (queueRef.current.length > 0 && !taskRef.current) {
        taskCompletedRef.current = 0;
        taskInFlightRef.current = false;
        taskRef.current = startTask({
          area: "metadata",
          title: t("tasks.metadata"),
          total: queueRef.current.length,
          cancellable: true,
          onCancel: cancelQueuedWork,
        });
      }

      while (queueRef.current.length > 0) {
        const item = queueRef.current.shift();
        if (!item) break;

        const current = gamesRef.current.find((g) => g.id === item.id);
        if (!current) {
          // Add flows enqueue before React has committed the new row to
          // `gamesRef`. Put the item back and give the render a moment
          // instead of silently dropping it (the old behaviour, which meant
          // artwork was never fetched at add time).
          const tries = item.missingTries ?? 0;
          if (tries < 20) {
            queuedIdsRef.current.add(item.id);
            queueRef.current.push({ ...item, missingTries: tries + 1 });
            syncTaskProgress();
            await new Promise((resolve) => setTimeout(resolve, 100));
            continue;
          }
          // The game was deleted while queued: release the reservation.
          queuedIdsRef.current.delete(item.id);
          continue;
        }

        queuedIdsRef.current.delete(item.id);
        taskInFlightRef.current = true;
        syncTaskProgress(item.name);

        if ((enrichAttemptsThisSession.get(item.id) ?? 0) < MAX_ENRICH_ATTEMPTS) {
          try {
            await enrichGameMetadata(item.id, item.name, item.steamAppId);
          } catch (err) {
            console.warn(`Queue enrich failed for ${item.name}:`, err);
          }
          // Pacing to respect rate limits and keep app completely fluid
          taskInFlightRef.current = false;
          taskCompletedRef.current += 1;
          syncTaskProgress();
          // A cancel only stops the queue; the request already in flight runs
          // to completion so its artwork is not half-written.
          if (taskCancelledRef.current) break;
          await new Promise((resolve) => setTimeout(resolve, 350));
        } else {
          taskInFlightRef.current = false;
          taskCompletedRef.current += 1;
          syncTaskProgress();
        }
      }
    } finally {
      taskInFlightRef.current = false;
      const task = taskRef.current;
      taskRef.current = null;
      if (task) {
        if (taskCancelledRef.current) task.cancel();
        else task.complete();
      }
      isProcessingRef.current = false;
    }
  }, [enrichGameMetadata, gamesRef, cancelQueuedWork, syncTaskProgress, t]);

  /** Enqueue a single game for background enrichment. */
  const enqueueEnrich = useCallback(
    (game: { id: string; name: string; steamAppId?: number }, highPriority = false) => {
      if ((enrichAttemptsThisSession.get(game.id) ?? 0) >= MAX_ENRICH_ATTEMPTS) return;
      if (queuedIdsRef.current.has(game.id)) {
        if (highPriority) {
          queueRef.current = queueRef.current.filter((q) => q.id !== game.id);
          queueRef.current.unshift(game);
        }
        return;
      }
      queuedIdsRef.current.add(game.id);
      if (highPriority) {
        queueRef.current.unshift(game);
      } else {
        queueRef.current.push(game);
      }
      // New work after a cancelled run starts clean; a running task only grows.
      taskCancelledRef.current = false;
      syncTaskProgress();
      void processQueue();
    },
    [processQueue, syncTaskProgress]
  );

  /** Enqueue a batch of games for background enrichment. */
  const enqueueEnrichBatch = useCallback(
    (games: { id: string; name: string; steamAppId?: number }[]) => {
      let addedAny = false;
      for (const game of games) {
        if ((enrichAttemptsThisSession.get(game.id) ?? 0) >= MAX_ENRICH_ATTEMPTS) continue;
        if (queuedIdsRef.current.has(game.id)) continue;
        queuedIdsRef.current.add(game.id);
        queueRef.current.push(game);
        addedAny = true;
      }
      if (addedAny) {
        taskCancelledRef.current = false;
        syncTaskProgress();
        void processQueue();
      }
    },
    [processQueue, syncTaskProgress]
  );

  /** Fetch reviews for a game from the best available source (Steam first,
   *  IGDB fallback) and persist them on the game record. Safe to call any
   *  time — does not block the UI and never wipes existing reviews on empty
   *  results. */
  const fetchGameReviews = useCallback(
    async (gameId: string, gameName: string, steamAppId?: number) => {
      try {
        // Reviews are a heavy field: ensure the full record is resident so
        // the follow-up update is persisted as a full row, not a patch.
        await loadGameDetail(gameId);
        const result = await invoke<{ reviews: IgdbReview[]; source: string; error?: string }>(
          "fetch_game_reviews",
          { gameName, steamAppId }
        );
        if (result.reviews.length > 0) {
          updateGame(gameId, { igdbReviews: result.reviews });
        }
      } catch (err) {
        console.error(`Fetch reviews failed for ${gameName}:`, err);
      }
    },
    [updateGame, loadGameDetail]
  );

  return {
    enrichGameMetadata,
    enqueueEnrich,
    enqueueEnrichBatch,
    fetchGameHltb,
    fetchGameReviews,
    fetchAllImages,
    downloadImageSafe,
    isFrontendUsableImage,
    enrichAttemptsThisSession,
    MAX_ENRICH_ATTEMPTS,
  };
}

export { isFrontendUsableImage, fetchAllImages, downloadImageSafe, enrichAttemptsThisSession, MAX_ENRICH_ATTEMPTS };
