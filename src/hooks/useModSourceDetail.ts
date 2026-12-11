import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { RemoteModDetail } from "../types/mods";
import type { ModDetailTarget } from "../components/mods/modDetailTarget";

interface ModSourceDetail {
  detail: RemoteModDetail | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Fetch the remote detail payload (description, gallery, stats) for an
 * installed mod: a Workshop published file or a Nexus mod page. Mods without
 * a remote link have no target and never issue a request.
 */
export function useModSourceDetail(target: ModDetailTarget | null): ModSourceDetail {
  const [detail, setDetail] = useState<RemoteModDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const targetKey = target
    ? `${target.source}:${target.externalId}:${target.modId}`
    : null;

  useEffect(() => {
    if (!target || !targetKey) {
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
      source: target.source,
      externalId: target.externalId,
      modId: target.modId,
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
    // The joined key covers every target field without depending on the
    // object identity rebuilt by the caller.
  }, [targetKey, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return useMemo(() => ({ detail, loading, error, retry }), [detail, loading, error, retry]);
}
