import { invoke } from "@tauri-apps/api/core";
import type { StoreGameSummary } from "../../types/game";

/** The hero needs the largest initial hot slice; Quick Picks derives from it. */
export const HOT_SPOTLIGHT_LIMIT = 15;

let hotSpotlightCache: StoreGameSummary[] | null = null;
let hotSpotlightRequest: Promise<StoreGameSummary[]> | null = null;

/**
 * Share the initial hot spotlight request between the hero and Quick Picks.
 * A successful non-empty response stays warm for the session; failures are not
 * cached so a later mount can retry.
 */
export function fetchHotSpotlightGames(limit = HOT_SPOTLIGHT_LIMIT): Promise<StoreGameSummary[]> {
  if (hotSpotlightCache) return Promise.resolve(hotSpotlightCache);
  if (hotSpotlightRequest) return hotSpotlightRequest;

  const requestLimit = Math.max(HOT_SPOTLIGHT_LIMIT, limit);
  hotSpotlightRequest = invoke<StoreGameSummary[]>("fetch_spotlight_games", {
    category: "hot",
    limit: requestLimit,
  })
    .then((results) => {
      const list = results ?? [];
      if (list.length > 0) hotSpotlightCache = list;
      return list;
    })
    .finally(() => {
      hotSpotlightRequest = null;
    });
  return hotSpotlightRequest;
}
