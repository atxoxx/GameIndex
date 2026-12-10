import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Only filesystem-looking paths get existence warnings — protocol/URL
 *  launch targets (steam://, https://) are not probed. */
export function looksLikeLocalPath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[a-z]:[\\/]/i.test(trimmed)) {
    return false;
  }
  return trimmed.includes("\\") || trimmed.includes("/") || /^[a-z]:/i.test(trimmed);
}

/**
 * Debounced existence probe for a set of typed paths, via the existing
 * batched `check_paths_exist` invoke (same command the storage health
 * surface uses). Returns a path → exists map containing only checked paths;
 * unchecked/unknown paths are absent. `checkNow` forces an immediate probe
 * (wired to blur) for paths that changed since the last debounce fired.
 * Failures fail open (no warning) — a broken probe must never block saving.
 */
export function usePathsExist(paths: string[]) {
  const [existsByPath, setExistsByPath] = useState<Record<string, boolean>>({});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pathsKey = paths.filter(looksLikeLocalPath).sort().join("\n");

  const probe = useCallback(async (targets: string[]) => {
    const unique = [...new Set(targets.filter(looksLikeLocalPath))];
    if (unique.length === 0) return;
    try {
      const results = await invoke<boolean[]>("check_paths_exist", {
        paths: unique,
      });
      if (!Array.isArray(results)) return;
      setExistsByPath((prev) => {
        const next = { ...prev };
        unique.forEach((path, index) => {
          next[path] = Boolean(results[index]);
        });
        return next;
      });
    } catch {
      // Fail open: no warning when the probe itself is unavailable.
    }
  }, []);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!pathsKey) return;
    timerRef.current = setTimeout(() => {
      void probe(pathsKey.split("\n"));
    }, 500);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [pathsKey, probe]);

  const checkNow = useCallback(
    (targets: string[]) => {
      void probe(targets);
    },
    [probe],
  );

  const isMissing = useCallback(
    (path: string) =>
      looksLikeLocalPath(path) && existsByPath[path] === false,
    [existsByPath],
  );

  return { existsByPath, isMissing, checkNow };
}
