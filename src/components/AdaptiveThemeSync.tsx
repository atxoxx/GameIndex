import { useEffect, useMemo, useRef } from "react";
import { useLocation } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { useTheme } from "../context/ThemeContext";
import { useGames, useSelectedGameId } from "../context/GameContext";
import {
  setActiveGameArtwork,
  useActiveGameArtwork,
} from "../utils/activeGameArtwork";
import {
  applyAdaptiveTheme,
  cancelAdaptiveThemeCrossfade,
  crossfadeAdaptiveTheme,
  DEFAULT_ADAPTIVE_COLORS,
  deriveAdaptiveTheme,
  sampledPaletteClose,
  sampleArtworkColors,
  type SampledColors,
} from "../utils/adaptiveTheme";

export const ADAPTIVE_PALETTE_STORAGE_KEY = "gamelib_adaptive_palette";

function persistAdaptivePalette(tokens: Record<string, string>) {
  const palette = {
    bg: tokens["--color-bg-primary"],
    text: tokens["--color-text-primary"],
    sub: tokens["--color-text-secondary"],
    accent: tokens["--color-accent"],
    accent2: tokens["--color-accent-2"],
  };
  const json = JSON.stringify(palette);
  try {
    localStorage.setItem(ADAPTIVE_PALETTE_STORAGE_KEY, json);
  } catch {
    /* ignore */
  }
  invoke("set_adaptive_palette", { palette: json }).catch(() => {});
  invoke("set_accent_color", { accent: palette.accent }).catch(() => {});
}

/**
 * AdaptiveThemeSync
 *
 * Runs inside the provider tree to synchronize the active game's artwork
 * with the global design system when the "Adaptive" theme is selected.
 *
 * When the user opens a game page (from library or store), it extracts the
 * game's average and dominant colors and smoothly updates the background
 * surfaces, text hierarchy, borders, and accents on the root document
 * element. Navigating between pages keeps the last used palette — the
 * colors are only recomputed when a new game page is opened.
 */
export function AdaptiveThemeSync() {
  const { currentTheme } = useTheme();
  const { games, runningGameIds, getGame } = useGames();
  const selectedGameId = useSelectedGameId();
  const location = useLocation();
  const isAdaptive = currentTheme === "adaptive";

  const activeArtworkUrl = useActiveGameArtwork();

  // Fast-path for direct library game page routes (/library/:id or /game/:id)
  const libraryRouteArtwork = useMemo(() => {
    if (!isAdaptive) return null;
    const gameMatch = location.pathname.match(/^\/(?:library|game)\/([^/?#]+)/);
    if (!gameMatch) return null;
    const g = getGame(gameMatch[1]);
    if (!g) return null;
    return (
      g.coverArtUrl ||
      g.bannerUrl ||
      (g.steamAppId
        ? `https://cdn.akamai.steamstatic.com/steam/apps/${g.steamAppId}/library_hero.jpg`
        : null)
    );
  }, [isAdaptive, location.pathname, getGame]);

  // When a library game page is opened directly, ensure it is recorded as active
  useEffect(() => {
    if (libraryRouteArtwork) {
      setActiveGameArtwork(libraryRouteArtwork);
    }
  }, [libraryRouteArtwork]);

  // Initial fallback artwork on cold boot if no game page was ever opened
  const fallbackArtworkUrl = useMemo<string | null>(() => {
    if (!isAdaptive) return null;

    if (runningGameIds.length > 0) {
      const runningGame = getGame(runningGameIds[0]);
      if (runningGame) {
        return runningGame.coverArtUrl || runningGame.bannerUrl || null;
      }
    }

    if (selectedGameId) {
      const selected = getGame(selectedGameId);
      if (selected) {
        return selected.coverArtUrl || selected.bannerUrl || null;
      }
    }

    if (games.length > 0) {
      let topGame = games[0];
      let maxT = typeof topGame.lastPlayed === "number" ? topGame.lastPlayed : 0;
      for (let i = 1; i < games.length; i++) {
        const g = games[i];
        const t = typeof g.lastPlayed === "number" ? g.lastPlayed : 0;
        if (t > maxT) {
          maxT = t;
          topGame = g;
        }
      }
      return topGame.coverArtUrl || topGame.bannerUrl || null;
    }

    return null;
  }, [isAdaptive, runningGameIds, selectedGameId, games, getGame]);

  const targetArtworkUrl =
    activeArtworkUrl || libraryRouteArtwork || fallbackArtworkUrl;

  const lastAppliedTokensRef = useRef<Record<string, string> | null>(null);
  const lastSampledUrlRef = useRef<string | null>(null);
  const lastSampledColorsRef = useRef<SampledColors | null>(null);

  useEffect(() => {
    const root = document.documentElement;

    if (!isAdaptive) {
      cancelAdaptiveThemeCrossfade();
      applyAdaptiveTheme(root, null);
      lastSampledUrlRef.current = null;
      lastSampledColorsRef.current = null;
      return;
    }

    if (!targetArtworkUrl) {
      if (!lastAppliedTokensRef.current) {
        lastAppliedTokensRef.current = deriveAdaptiveTheme(DEFAULT_ADAPTIVE_COLORS);
      }
      applyAdaptiveTheme(root, lastAppliedTokensRef.current);
      return;
    }

    // Re-apply cached tokens if artwork has not changed
    if (
      targetArtworkUrl === lastSampledUrlRef.current &&
      lastAppliedTokensRef.current
    ) {
      applyAdaptiveTheme(root, lastAppliedTokensRef.current);
      return;
    }

    let cancelled = false;

    // Enrichment can replace a cover URL several times in a burst. Debounce
    // the canvas sample so only the final URL is decoded and quantized.
    const timer = window.setTimeout(() => {
      sampleArtworkColors(targetArtworkUrl).then((sampled) => {
        if (cancelled) return;
        if (!sampled) {
          if (!lastAppliedTokensRef.current) {
            lastAppliedTokensRef.current = deriveAdaptiveTheme(DEFAULT_ADAPTIVE_COLORS);
          }
          applyAdaptiveTheme(root, lastAppliedTokensRef.current);
          return;
        }
        // Hysteresis: artwork that is perceptually a continuation of the
        // applied palette keeps the current tokens, so browsing similar covers
        // does not produce a small distracting drift. The sampled refs keep
        // pointing at the applied palette so a chain of near-identical covers
        // can never drift away from what is actually on screen.
        if (
          lastAppliedTokensRef.current &&
          lastSampledColorsRef.current &&
          sampledPaletteClose(lastSampledColorsRef.current, sampled)
        ) {
          applyAdaptiveTheme(root, lastAppliedTokensRef.current);
          return;
        }
        const tokens = deriveAdaptiveTheme(sampled);
        lastAppliedTokensRef.current = tokens;
        lastSampledUrlRef.current = targetArtworkUrl;
        lastSampledColorsRef.current = sampled;
        crossfadeAdaptiveTheme(root, tokens);
        persistAdaptivePalette(tokens);
      });
    }, 400);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isAdaptive, targetArtworkUrl]);

  // Stop a rAF-driven crossfade if the app unmounts mid-fade.
  useEffect(() => () => cancelAdaptiveThemeCrossfade(), []);

  return null;
}
