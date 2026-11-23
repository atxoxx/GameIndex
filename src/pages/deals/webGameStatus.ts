/**
 * Shared portal status store for the Web games group.
 *
 * The single-portal feed and the merged "All portals" feed both talk to the
 * same four `fetch_webgames` adapters, but only one of them is mounted at a
 * time. Keeping the last known state per portal in this tiny external store
 * lets the health strip show every portal - including the three that the
 * current view has not touched - without prop-drilling a second cache.
 *
 * Deliberately not persisted: this is live fetch telemetry, not a preference.
 */
import { useSyncExternalStore } from "react";

import type { WebGamesPortalStatus, WebGameSource } from "../../types/webgames";
import { WEB_GAME_SOURCES } from "../../types/webgames";

type StatusMap = Record<WebGameSource, WebGamesPortalStatus>;

type Listener = () => void;

function emptyStatus(source: WebGameSource): WebGamesPortalStatus {
  return {
    source,
    loading: false,
    error: null,
    count: 0,
    total: null,
    fetchedAt: null,
    stale: false,
  };
}

function emptyMap(): StatusMap {
  return WEB_GAME_SOURCES.reduce((map, source) => {
    map[source] = emptyStatus(source);
    return map;
  }, {} as StatusMap);
}

let statuses: StatusMap = emptyMap();
let version = 0;
let snapshot: { version: number; list: WebGamesPortalStatus[] } | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function listSnapshot(): WebGamesPortalStatus[] {
  if (!snapshot || snapshot.version !== version) {
    snapshot = {
      version,
      list: WEB_GAME_SOURCES.map((source) => statuses[source]),
    };
  }
  return snapshot.list;
}

function sameStatus(current: WebGamesPortalStatus, next: WebGamesPortalStatus): boolean {
  return (
    current.loading === next.loading &&
    current.error === next.error &&
    current.count === next.count &&
    current.total === next.total &&
    current.fetchedAt === next.fetchedAt &&
    current.stale === next.stale
  );
}

/** Merge one portal's state. Bails out when nothing changed so subscribers
 *  are not woken on every render pass. */
export function setWebGamePortalStatus(
  source: WebGameSource,
  patch: Partial<Omit<WebGamesPortalStatus, "source">>,
): void {
  const current = statuses[source];
  const next: WebGamesPortalStatus = { ...current, ...patch, source };
  if (sameStatus(current, next)) return;
  statuses = { ...statuses, [source]: next };
  emit();
}

export function getWebGamePortalStatuses(): WebGamesPortalStatus[] {
  return listSnapshot();
}

/** Live statuses in portal order, for the health strip. */
export function useWebGamePortalStatuses(): WebGamesPortalStatus[] {
  return useSyncExternalStore(subscribe, listSnapshot, listSnapshot);
}

/** Test hook: forget everything without touching storage (there is none). */
export function resetWebGameStatusForTests(): void {
  statuses = emptyMap();
  snapshot = null;
  emit();
}
