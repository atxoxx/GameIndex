import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { MmoPlayerEstimate, TwitchViewerCount } from "../types/game";

/**
 * useCommunityStats
 * ─────────────────
 * Audience signals for games Steam cannot describe: live Twitch viewers
 * (an attention proxy) and the MMO Stats modelled daily-player estimate.
 *
 * Both commands are deliberately independent: Twitch needs the IGDB/Twitch
 * credentials configured for metadata, MMO Stats needs only a title, and a
 * failure in one must never blank the other card. Each resolves to `null`
 * when the provider has nothing trustworthy to say — never to a zero.
 *
 * Fetching is on demand. The modal is the only consumer, so opening it is the
 * only trigger; there is no polling, and the backend cache (2 min Twitch,
 * 6 h MMO Stats) absorbs repeat opens. `refresh()` forces a new round and
 * resolves when both requests settle, so the modal spinner reflects real work.
 */

export interface UseCommunityStatsOptions {
  /** Exact Twitch category resolution when the IGDB id is known. */
  igdbId?: number;
  /** Title used for the Twitch fallback lookup and the MMO Stats slug. */
  gameName?: string;
  /** `false` skips every request and keeps the current state. */
  enabled?: boolean;
}

export interface CommunityStatsResult {
  twitch: TwitchViewerCount | null;
  mmo: MmoPlayerEstimate | null;
  /** Per-provider failures, so one card can explain itself independently. */
  twitchError: boolean;
  mmoError: boolean;
  isLoading: boolean;
  updatedAt: number | null;
  /** Re-run both providers. Resolves once they settle. */
  refresh: () => Promise<void>;
}

const EMPTY: Omit<CommunityStatsResult, "refresh"> = {
  twitch: null,
  mmo: null,
  twitchError: false,
  mmoError: false,
  isLoading: false,
  updatedAt: null,
};

export function useCommunityStats({
  igdbId,
  gameName,
  enabled = true,
}: UseCommunityStatsOptions): CommunityStatsResult {
  const title = gameName?.trim() || "";
  const [state, setState] = useState<Omit<CommunityStatsResult, "refresh">>(EMPTY);
  const requestIdRef = useRef(0);
  const cancelledRef = useRef(false);

  const igdbIdRef = useRef(igdbId);
  igdbIdRef.current = igdbId;
  const titleRef = useRef(title);
  titleRef.current = title;

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  const load = useCallback(async (): Promise<void> => {
    const id = igdbIdRef.current;
    const name = titleRef.current;
    if (!name && !id) {
      // Invalidate any in-flight request for the previous title so its
      // late result cannot repopulate state after the clear.
      requestIdRef.current += 1;
      setState(EMPTY);
      return;
    }

    const requestId = ++requestIdRef.current;
    setState((current) => ({ ...current, isLoading: true }));

    const [twitchResult, mmoResult] = await Promise.allSettled([
      invoke<TwitchViewerCount | null>("get_twitch_viewers", {
        igdbId: id ?? null,
        gameName: name || null,
      }),
      name
        ? invoke<MmoPlayerEstimate | null>("get_mmo_estimate", { gameName: name })
        : Promise.resolve(null),
    ]);

    if (cancelledRef.current || requestIdRef.current !== requestId) return;

    setState({
      twitch: twitchResult.status === "fulfilled" ? twitchResult.value ?? null : null,
      mmo: mmoResult.status === "fulfilled" ? mmoResult.value ?? null : null,
      twitchError: twitchResult.status === "rejected",
      mmoError: mmoResult.status === "rejected",
      isLoading: false,
      updatedAt: Date.now(),
    });
  }, []);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, igdbId, title, load]);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    await load();
  }, [enabled, load]);

  return { ...state, refresh };
}
