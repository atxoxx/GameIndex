import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { RemoteModDetail } from "../types/mods";

interface WorkshopItemDetail {
  detail: RemoteModDetail | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Fetch the Steam Workshop detail payload (description, gallery, tags,
 * required items) for an installed item. The item id is the published-file
 * id recovered from the scanner's notes/path.
 */
export function useWorkshopItemDetail(itemId: string | null): WorkshopItemDetail {
  const [detail, setDetail] = useState<RemoteModDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!itemId) {
      setDetail(null);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setDetail(null);
    setLoading(true);
    setError(null);

    invoke<RemoteModDetail>("mods_source_detail", {
      source: "workshop",
      externalId: "",
      modId: itemId,
    })
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [itemId, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { detail, loading, error, retry };
}
