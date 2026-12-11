import { useState, useMemo, useCallback, useEffect, useRef, type SyntheticEvent } from "react";
import { useSteamGridArt } from "../context/SteamGridDbContext";
import { useAnimatedMediaEnabled } from "../context/SettingsContext";
import { useAnimatedGridArt } from "./useAnimatedGridArt";
import { thumbVariantUrl } from "../utils/artworkUrl";
import {
  extractSteamAppId,
  extractSteamAppIdFromWebsites,
  type Game,
  type StoreGameSummary,
} from "../types/game";

export interface UseGameCardArtOptions {
  game?:
    | Partial<Game>
    | StoreGameSummary
    | {
        id?: string | number;
        name?: string;
        steamAppId?: number | null;
        websites?: string[] | null;
        path?: string | null;
        coverArtUrl?: string | null;
        coverUrl?: string | null;
        iconUrl?: string | null;
      }
    | null;
  appId?: number | null;
  defaultCoverUrl?: string | null;
  defaultIconUrl?: string | null;
  isHovered?: boolean;
  isFocused?: boolean;
  isListOrSmall?: boolean;
  /**
   * Skip the six-kind batched SGDB lookup; resolve only the animated grid when
   * the preview activates. Used by the store grid so a page of cards does not
   * queue hundreds of throttled requests.
   */
  lazySgdb?: boolean;
  /**
   * Decode the full-resolution cover instead of the downscaled `_thumb` and
   * SGDB `thumb` renditions. Used by Big Screen, where a card is drawn at
   * several times the desktop grid size and the thumbnails would be upscaled
   * into visible pixelation.
   */
  fullResolution?: boolean;
}

interface UseGameCardArtResult {
  /** The final active image URL to display in <img> or background */
  displayUrl: string | null;
  /** True when the currently displayed image is animated (APNG / animated WebP) */
  isAnimated: boolean;
  /** True when the currently displayed image is an icon (rather than a poster) */
  isIcon: boolean;
  /** Best available static poster URL */
  staticPosterUrl: string | null;
  /** Best available animated poster URL */
  animatedPosterUrl: string | null;
  /** Best available icon URL */
  iconUrl: string | null;
  /** Resolved Steam AppID (or null) */
  steamAppId: number | null;
  /** Error event handler for <img> tag fallback chains */
  handleError: (e: SyntheticEvent<HTMLImageElement>) => void;
  /** Whether SteamGridDB lookups failed */
  sgdbFailed: boolean;
}

/** Resolve Steam AppID from game object or websites/path. */
export function resolveSteamAppId(
  game?: UseGameCardArtOptions["game"],
  fallbackAppId?: number | string | null
): number | null {
  if (fallbackAppId != null) {
    const n = typeof fallbackAppId === "number" ? fallbackAppId : parseInt(String(fallbackAppId), 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  if (!game) return null;

  if ("steamAppId" in game && game.steamAppId != null) {
    const n = typeof game.steamAppId === "number" ? game.steamAppId : parseInt(String(game.steamAppId), 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  if ("path" in game && typeof game.path === "string" && game.path) {
    const fromPath = extractSteamAppId(game.path);
    if (fromPath != null) return fromPath;
  }
  if ("websites" in game && Array.isArray(game.websites)) {
    const fromWebsites = extractSteamAppIdFromWebsites(game.websites);
    if (fromWebsites != null) return fromWebsites;
  }
  return null;
}

/**
 * useGameCardArt
 * ──────────────
 * Unified artwork hook for all game cards across the app.
 *
 * 1. Resolves Steam AppID from game metadata (game.steamAppId, steam:// path, or IGDB websites).
 * 2. Fetches SteamGridDB community assets (batched via SteamGridDbContext).
 * 3. Eagerly prefetches the animated WebP/APNG grid so hover transitions are instant.
 * 4. In list detailed rows or compact/small UI (`isListOrSmall`), prioritizes square icons
 *    (`game.iconUrl ?? sgdb?.iconUrl`) over vertical posters.
 * 5. When hovered or focused in grid/cinematic modes, swaps to the animated SteamGridDB grid
 *    if available.
 * 6. Handles CDN failure fallback chains (animated -> static -> coverArtUrl -> Steam CDN).
 */
export function useGameCardArt(options: UseGameCardArtOptions): UseGameCardArtResult {
  const {
    game,
    appId: explicitAppId,
    defaultCoverUrl,
    defaultIconUrl,
    isHovered = false,
    isFocused = false,
    isListOrSmall = false,
    lazySgdb = false,
    fullResolution = false,
  } = options;

  const [sgdbAnimatedFailed, setSgdbAnimatedFailed] = useState(false);
  const [sgdbStaticFailed, setSgdbStaticFailed] = useState(false);
  const [sgdbStaticThumbFailed, setSgdbStaticThumbFailed] = useState(false);
  const [sgdbIconFailed, setSgdbIconFailed] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [coverThumbFailed, setCoverThumbFailed] = useState(false);
  const [iconFailed, setIconFailed] = useState(false);

  // Resolve the AppID from the primitive identity fields only, so an
  // unrelated library patch that recreates the `game` object (same
  // AppID/path/websites) does not recompute it — or reset the image
  // failure flags below — on every card in the grid.
  const gameSteamAppId: unknown =
    game && "steamAppId" in game ? game.steamAppId : null;
  const gamePath =
    game && "path" in game && typeof game.path === "string" ? game.path : null;
  const gameWebsites =
    game && "websites" in game && Array.isArray(game.websites)
      ? game.websites
      : null;
  const steamAppId = useMemo(() => {
    if (explicitAppId != null) {
      const n =
        typeof explicitAppId === "number"
          ? explicitAppId
          : parseInt(String(explicitAppId), 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
    if (gameSteamAppId != null) {
      const n =
        typeof gameSteamAppId === "number"
          ? gameSteamAppId
          : parseInt(String(gameSteamAppId), 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
    if (gamePath) {
      const fromPath = extractSteamAppId(gamePath);
      if (fromPath != null) return fromPath;
    }
    if (gameWebsites) {
      const fromWebsites = extractSteamAppIdFromWebsites(gameWebsites);
      if (fromWebsites != null) return fromWebsites;
    }
    return null;
  }, [explicitAppId, gameSteamAppId, gamePath, gameWebsites]);

  const sgdb = useSteamGridArt(lazySgdb && !isListOrSmall ? null : steamAppId);

  // Animated covers honor the Settings → Appearance → Motion master switch.
  // When off we resolve to the static poster only, so no animated asset is
  // requested or rendered anywhere a card is shown.
  const animatedMediaEnabled = useAnimatedMediaEnabled();
  const isActive = isHovered || isFocused;
  const gameName =
    game && "name" in game && typeof game.name === "string" ? game.name : null;
  // Store cards resolve only this one asset once the hover preview activates;
  // the 140 ms hover delay already filters out pointer sweeps.
  const onDemandAnimated = useAnimatedGridArt(
    steamAppId,
    gameName,
    Boolean(lazySgdb && !isListOrSmall && animatedMediaEnabled && isActive),
  );

  // Extract base assets
  const ownCoverFull = useMemo(() => {
    if (defaultCoverUrl) return defaultCoverUrl;
    if (!game) return null;
    if ("coverArtUrl" in game && game.coverArtUrl) return game.coverArtUrl;
    if ("coverUrl" in game && game.coverUrl) return game.coverUrl;
    return null;
  }, [defaultCoverUrl, game]);

  // Grid/list cards render the downscaled thumbnail (a 600x900 poster decoded
  // into a 200px box wastes most of its bitmap). Detail surfaces read the
  // full-resolution field directly. A missing thumbnail falls back to the
  // original via `handleError`.
  const ownCoverThumb = useMemo(
    () => (fullResolution || coverThumbFailed ? null : thumbVariantUrl(ownCoverFull)),
    [ownCoverFull, coverThumbFailed, fullResolution]
  );
  const ownCover = ownCoverThumb ?? ownCoverFull;

  const ownIcon = useMemo(() => {
    if (defaultIconUrl) return defaultIconUrl;
    if (!game) return null;
    if ("iconUrl" in game && game.iconUrl) return game.iconUrl;
    return null;
  }, [defaultIconUrl, game]);

  // Reset the image-failure flags only when the artwork identity changes
  // (AppID, name-keyed animated lookup, or own cover/icon URL), not on
  // every new `game` object identity. The name is part of the identity:
  // `useAnimatedGridArt` keys on it when there is no AppID (and the
  // backend falls back to it when the AppID has no animated grid), so a
  // failure recorded for one name must not suppress another name's art.
  // Keyed on the pre-fallback URLs (`ownCoverFull`, not the thumb-resolved
  // `ownCover`) so a thumb -> full fallback cannot retrigger the reset.
  useEffect(() => {
    setSgdbAnimatedFailed(false);
    setSgdbStaticFailed(false);
    setSgdbStaticThumbFailed(false);
    setSgdbIconFailed(false);
    setCoverFailed(false);
    setCoverThumbFailed(false);
    setIconFailed(false);
  }, [steamAppId, ownCoverFull, ownIcon, gameName]);

  const sgdbStaticFull = sgdb?.gridUrl && !sgdbStaticFailed ? sgdb.gridUrl : null;
  // Community grids go up to ~1000×1500; SGDB exposes a small `thumb`
  // rendition for each upload. Cards decode the thumb (mirroring how the
  // own-cover path prefers `*_thumb`); a broken thumb falls back to the
  // full grid instead of a placeholder.
  const sgdbStaticThumb =
    !fullResolution && !sgdbStaticThumbFailed && sgdb?.gridThumbUrl ? sgdb.gridThumbUrl : null;
  const sgdbStatic = sgdbStaticThumb ?? sgdbStaticFull;
  const sgdbAnimated =
    animatedMediaEnabled && !sgdbAnimatedFailed
      ? onDemandAnimated ?? sgdb?.gridAnimatedUrl ?? null
      : null;
  const sgdbIcon = sgdb?.iconUrl && !sgdbIconFailed ? sgdb.iconUrl : null;
  const animatedFailureAtRef = useRef(0);

  // A later hover may retry an animated image that failed earlier (transient
  // CDN/decoder errors) instead of disabling the card for the whole session.
  useEffect(() => {
    if (!isActive || !sgdbAnimatedFailed) return;
    if (Date.now() - animatedFailureAtRef.current > 30_000) {
      setSgdbAnimatedFailed(false);
    }
  }, [isActive, sgdbAnimatedFailed]);

  // Do not prefetch animated artwork. Decoding animated WebP/APNG files for
  // cards before they are visible can allocate several large frame buffers.
  // The browser will load the image when the active card actually renders.

  // Resolve best icon & poster
  const resolvedIcon = !iconFailed && ownIcon ? ownIcon : sgdbIcon;
  const resolvedStaticPoster = !coverFailed && ownCover ? ownCover : sgdbStatic;

  // Determine final display URL and type
  const { displayUrl, isAnimated, isIcon } = useMemo(() => {
    // 1. In list detailed row or compact/small UI mode: prefer icon!
    if (isListOrSmall) {
      if (resolvedIcon) {
        return { displayUrl: resolvedIcon, isAnimated: false, isIcon: true };
      }
      // If no icon available, fall back to poster/animated
      if (isActive && sgdbAnimated) {
        return { displayUrl: sgdbAnimated, isAnimated: true, isIcon: false };
      }
      return { displayUrl: resolvedStaticPoster, isAnimated: false, isIcon: false };
    }

    // 2. In card/grid modes: on hover/focus, use animated grid if available!
    if (isActive && sgdbAnimated) {
      return { displayUrl: sgdbAnimated, isAnimated: true, isIcon: false };
    }

    // 3. Default: static poster
    if (resolvedStaticPoster) {
      return { displayUrl: resolvedStaticPoster, isAnimated: false, isIcon: false };
    }

    // 4. Fallback to icon if no poster exists
    if (resolvedIcon) {
      return { displayUrl: resolvedIcon, isAnimated: false, isIcon: true };
    }

    return { displayUrl: null, isAnimated: false, isIcon: false };
  }, [isListOrSmall, resolvedIcon, isActive, sgdbAnimated, resolvedStaticPoster]);

  // Robust error fallback handler
  const handleError = useCallback(
    (e: SyntheticEvent<HTMLImageElement>) => {
      const img = e.currentTarget;
      const src = img.src;

      if (sgdbAnimated && (src === sgdbAnimated || src.includes(sgdbAnimated))) {
        animatedFailureAtRef.current = Date.now();
        setSgdbAnimatedFailed(true);
        return;
      }
      if (
        sgdbStaticThumb &&
        (src === sgdbStaticThumb || src.includes(sgdbStaticThumb))
      ) {
        // Thumb missing/failed — retry with the full-size grid rather
        // than a placeholder.
        setSgdbStaticThumbFailed(true);
        return;
      }
      if (sgdbStatic && (src === sgdbStatic || src.includes(sgdbStatic))) {
        setSgdbStaticFailed(true);
        return;
      }
      if (sgdbIcon && (src === sgdbIcon || src.includes(sgdbIcon))) {
        setSgdbIconFailed(true);
        return;
      }
      if (ownCoverThumb && (src === ownCoverThumb || src.includes(ownCoverThumb))) {
        // Thumbnail missing on disk (e.g. not backfilled yet) — fall back to
        // the full-resolution cover rather than showing a placeholder.
        setCoverThumbFailed(true);
        return;
      }
      if (ownIcon && (src === ownIcon || src.includes(ownIcon))) {
        setIconFailed(true);
        return;
      }

      // Steam CDN ladder fallback for Steam games
      if (steamAppId) {
        if (src.includes("library_600x900_2x")) {
          img.src = `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/library_600x900.jpg`;
          return;
        }
        if (src.includes("library_600x900")) {
          img.src = `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/header.jpg`;
          return;
        }
      }

      setCoverFailed(true);
    },
    [sgdbAnimated, sgdbStatic, sgdbStaticThumb, sgdbIcon, ownCoverThumb, ownIcon, steamAppId]
  );

  const sgdbFailed = Boolean(sgdbAnimatedFailed && sgdbStaticFailed);

  return useMemo(
    () => ({
      displayUrl,
      isAnimated,
      isIcon,
      staticPosterUrl: resolvedStaticPoster,
      animatedPosterUrl: sgdbAnimated,
      iconUrl: resolvedIcon,
      steamAppId,
      handleError,
      sgdbFailed,
    }),
    [
      displayUrl,
      isAnimated,
      isIcon,
      resolvedStaticPoster,
      sgdbAnimated,
      resolvedIcon,
      steamAppId,
      handleError,
      sgdbFailed,
    ]
  );
}
