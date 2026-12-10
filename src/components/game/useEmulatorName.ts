import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Emulator } from "../../types/emulator";

/**
 * useEmulatorName — resolve an emulator instance id (as stamped on scanned
 * ROM games) to its configured display name via `list_emulators`.
 *
 * There is no emulator store/context to read from, so this fetches the
 * list once per session (module-level cache + in-flight dedupe); every
 * consumer on the game page (InfoKpiCard, QuickStats) shares the result.
 */

let cache: Emulator[] | null = null;
let inflight: Promise<Emulator[]> | null = null;

function loadEmulators(): Promise<Emulator[]> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = invoke<Emulator[]>("list_emulators")
      .then((list) => {
        cache = list ?? [];
        return cache;
      })
      .catch(() => {
        cache = [];
        return cache;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export function useEmulatorName(emulatorId: string | undefined): string | null {
  const [name, setName] = useState<string | null>(() => {
    if (!emulatorId || !cache) return null;
    return cache.find((e) => e.id === emulatorId)?.name ?? null;
  });

  useEffect(() => {
    if (!emulatorId) {
      setName(null);
      return;
    }
    let cancelled = false;
    void loadEmulators().then((list) => {
      if (cancelled) return;
      setName(list.find((e) => e.id === emulatorId)?.name ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [emulatorId]);

  return name;
}
