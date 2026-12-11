import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const SUGGESTION_DEBOUNCE_MS = 250;
const MIN_QUERY_LENGTH = 2;

/** Shared empty result so repeated resets bail out instead of rerendering. */
const EMPTY_SUGGESTIONS: string[] = [];

/**
 * Autocomplete titles from the resolvable map-provider catalogs. The backend
 * reads the same day-long cache the initial lookup filled, so results are
 * cheap; keystrokes are debounced and superseded requests are dropped.
 */
export function useMapSuggestions(query: string, enabled: boolean): string[] {
  const [suggestions, setSuggestions] = useState<string[]>(EMPTY_SUGGESTIONS);
  // Key the effect on the trimmed query: a whitespace-only edit would
  // otherwise restart the debounce and refetch the identical search.
  const trimmed = query.trim();

  useEffect(() => {
    if (!enabled || trimmed.length < MIN_QUERY_LENGTH) {
      setSuggestions(EMPTY_SUGGESTIONS);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const found = await invoke<string[]>("search_map_games", {
          query: trimmed,
          limit: 8,
        });
        if (cancelled) return;
        const next = found ?? EMPTY_SUGGESTIONS;
        setSuggestions((prev) =>
          prev.length === next.length && prev.every((s, i) => s === next[i])
            ? prev
            : next
        );
      } catch {
        if (!cancelled) setSuggestions(EMPTY_SUGGESTIONS);
      }
    }, SUGGESTION_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed, enabled]);

  return suggestions;
}
