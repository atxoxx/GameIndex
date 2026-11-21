import { type ReactNode } from "react";
import type { GamePrice } from "../types/game";
import {
  createBatchedLookupStore,
  useBatchedLookup,
} from "./createBatchedLookupStore";

/**
 * Batched CheapShark price lookups.
 *
 * Mirrors `CrackWatchContext`: the debounce/cache/listener state moved out of
 * a provider and into a module-level store, so cards subscribe directly and
 * only the cards for the resolved names re-render.
 */
const priceStore = createBatchedLookupStore<GamePrice, string>(
  "fetch_game_prices_batch",
  (name) => name,
  150,
  "gameNames",
  "__gamelib_price_store__",
);

/** Subscribe a single card to the batched price lookup for a game name. */
export function usePrice(name: string): GamePrice | null {
  return useBatchedLookup(priceStore, name, (value) => Boolean(value));
}

/**
 * @deprecated Lookups are a module-level store now; this component renders
 * `children` unchanged and only exists so older import sites keep compiling.
 */
export function PriceProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
