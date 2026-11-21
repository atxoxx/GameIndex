import { type ReactNode } from "react";
import type { CrackWatchStatus } from "../types/game";
import {
  createBatchedLookupStore,
  useBatchedLookup,
} from "./createBatchedLookupStore";

/**
 * Batched CrackWatch lookups.
 *
 * The old provider kept a debounce/cache/listener set in component refs and
 * published them through a React context. The state is global and tiny, so it
 * now lives in a module-level store (same shape as `useStoreInstalls`): the
 * provider is gone from the tree and `useCrackWatch` reads the store directly
 * with fine-grained `useSyncExternalStore` subscriptions — a resolved batch
 * re-renders only the cards that asked for those names.
 */
const crackWatchStore = createBatchedLookupStore<CrackWatchStatus, string>(
  "fetch_crackwatch_status_batch",
  (name) => name,
  120,
  "gameNames",
  "__gamelib_crackwatch_store__",
);

/** Subscribe a single card to the batched CrackWatch lookup for a game name. */
export function useCrackWatch(name: string): CrackWatchStatus | null {
  return useBatchedLookup(crackWatchStore, name, (value) => Boolean(value));
}

/**
 * @deprecated Lookups are a module-level store now; this component renders
 * `children` unchanged and only exists so older import sites keep compiling.
 */
export function CrackWatchProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
