import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GameMod } from "../types/mods";
import { isWorkshopPlaceholder, workshopItemId } from "../components/mods/modNames";

const STORAGE_KEY = "gamelib.workshop_titles_v1";
const MAX_CACHED_TITLES = 500;

/** Titles are stable copy shared by the list, detail pane and export, so keep
 *  the last answers around: the first paint after a restart already shows the
 *  real names instead of the scanner's `Workshop #<id>` placeholders. */
function loadCachedTitles(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const titles: Record<string, string> = {};
    for (const [id, title] of Object.entries(parsed as Record<string, unknown>)) {
      if (/^\d+$/.test(id) && typeof title === "string" && title.trim()) {
        titles[id] = title;
      }
    }
    return titles;
  } catch {
    return {};
  }
}

function saveCachedTitles(titles: Record<string, string>): void {
  try {
    const entries = Object.entries(titles).slice(-MAX_CACHED_TITLES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* storage full or unavailable */
  }
}

/**
 * Public Steam titles for installed Workshop items the scanner could only name
 * `Workshop #<id>`. One batched IPC call per distinct id set; the main process
 * caches the answers for the session, so reopening a view is free.
 */
export function useWorkshopTitles(mods: GameMod[]): {
  titles: Record<string, string>;
  resolving: boolean;
} {
  const requestIds = useMemo(() => {
    const ids = new Set<string>();
    for (const mod of mods) {
      if (!isWorkshopPlaceholder(mod.name)) continue;
      const id = workshopItemId(mod);
      if (id) ids.add(id);
    }
    return [...ids].sort();
  }, [mods]);
  const requestKey = useMemo(() => requestIds.join(","), [requestIds]);

  const [titles, setTitles] = useState<Record<string, string>>(loadCachedTitles);
  const [pending, setPending] = useState(false);
  const titlesRef = useRef(titles);
  titlesRef.current = titles;

  useEffect(() => {
    if (!requestKey) return;
    let cancelled = false;
    setPending(true);
    invoke<Record<string, string>>("mods_workshop_titles", { ids: requestKey.split(",") })
      .then((resolved) => {
        if (cancelled || !resolved) return;
        const next = { ...titlesRef.current };
        let changed = false;
        for (const [id, title] of Object.entries(resolved)) {
          if (title && next[id] !== title) {
            next[id] = title;
            changed = true;
          }
        }
        if (changed) {
          titlesRef.current = next;
          saveCachedTitles(next);
          setTitles(next);
        }
      })
      .catch(() => {
        /* offline or outside Electron: keep the cached titles / placeholders */
      })
      .finally(() => {
        if (!cancelled) setPending(false);
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey]);

  // Copy stays disabled only while the first answer is still missing; cached
  // names are usable immediately even if a background refresh is in flight.
  const unresolved = useMemo(
    () => requestIds.some((id) => !titles[id]),
    [requestIds, titles]
  );

  return { titles, resolving: pending && unresolved };
}
