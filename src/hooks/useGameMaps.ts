import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { MapSourceResult } from "../types/game";

export interface GameMapsLookup {
  /** "loading" while providers are being resolved; "ready" otherwise. */
  status: "loading" | "ready";
  /** Every provider that has a map for this game. Empty = no Map tab. */
  sources: MapSourceResult[];
}

/** Shared empty result so repeated ready/loading resets can bail out. */
const EMPTY_SOURCES: MapSourceResult[] = [];

export interface GameMapsOptions {
  /**
   * Resolve the providers only when the surface that needs them is open.
   *
   * The first lookup of a session can load or rebuild five provider
   * catalogues; on the game page it is only needed for the Map tab badge and
   * the tab body. Firing it during the Overview mount put that work on the
   * busiest frames of the first game open, so the page passes `false` until
   * the Map tab is actually selected. A persisted result still shows the
   * badge immediately on revisit.
   */
  enabled?: boolean;
}

/**
 * Resolve the external map providers that host a map for a game. The
 * backend caches each provider's catalog, so repeated mounts are cheap.
 * A failed lookup is reported as an empty `ready` result rather than
 * thrown, so callers can simply gate the Map tab on `sources.length`.
 */
export function useGameMaps(
  gameName: string | undefined,
  options: GameMapsOptions = {},
): GameMapsLookup {
  const { enabled = true } = options;
  const [lookup, setLookup] = useState<GameMapsLookup>({
    status: "loading",
    sources: EMPTY_SOURCES,
  });
  const completedNameRef = useRef("");
  const completedSourcesRef = useRef<MapSourceResult[]>(EMPTY_SOURCES);

  const name = gameName?.trim() ?? "";

  useEffect(() => {
    if (!name) {
      completedNameRef.current = "";
      completedSourcesRef.current = EMPTY_SOURCES;
      setLookup((prev) =>
        prev.status === "ready" && prev.sources.length === 0
          ? prev
          : { status: "ready", sources: EMPTY_SOURCES }
      );
      return;
    }

    const restoreCompleted = () => {
      setLookup((previous) =>
        previous.status === "ready"
          ? previous
          : { status: "ready", sources: completedSourcesRef.current },
      );
    };

    // Not needed yet: stay in the unresolved state so the tab badge keeps its
    // "unknown" rendering instead of reporting a false negative. If this name
    // was already resolved, keep that result when the consumer navigates away
    // instead of refetching the provider catalogues on every tab revisit.
    if (!enabled) {
      if (completedNameRef.current === name) restoreCompleted();
      else {
        setLookup((prev) =>
          prev.status === "loading" && prev.sources.length === 0
            ? prev
            : { status: "loading", sources: EMPTY_SOURCES }
        );
      }
      return;
    }

    // A → B → A can return while B is still in flight. The cleanup cancelled
    // B's response, so republish A's completed result instead of leaving the
    // lookup stuck on B's loading state.
    if (completedNameRef.current === name) {
      restoreCompleted();
      return;
    }

    let cancelled = false;
    setLookup((prev) =>
      prev.status === "loading" && prev.sources.length === 0
        ? prev
        : { status: "loading", sources: EMPTY_SOURCES }
    );

    invoke<MapSourceResult[]>("fetch_game_maps", { gameName: name })
      .then((result) => {
        if (cancelled) return;
        completedNameRef.current = name;
        completedSourcesRef.current = result ?? EMPTY_SOURCES;
        setLookup({ status: "ready", sources: completedSourcesRef.current });
      })
      .catch(() => {
        if (cancelled) return;
        completedNameRef.current = name;
        completedSourcesRef.current = EMPTY_SOURCES;
        setLookup({ status: "ready", sources: EMPTY_SOURCES });
      });

    return () => {
      cancelled = true;
    };
  }, [name, enabled]);

  return lookup;
}
