import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  ProtonDBStatus,
  ProtonDBTier,
  SteamStoreFeaturesPayload,
} from "../../types/game";
import { steamCodeForUi } from "../../i18n/languages";

/**
 * useGameCompatSummary
 *
 *  One lightweight glance-zone summary for a Steam app: the REAL ProtonDB
 *  tier (official, falling back to the provisional estimate while pending),
 *  the anti-cheat signal and the controller signal from the Steam store
 *  features payload. The ProtonDB and Steam Features cards still fetch
 *  their own full payloads when the rail group is opened; this hook is a
 *  second lightweight fetch per page visit (both commands are cached
 *  server-side) so the collapsed rail header and the QuickStats tile can
 *  show the worst-severity signal without opening anything.
 */

export type AntiCheatState = "broken" | "present" | "none";

export interface GameCompatSummary {
  tier: ProtonDBTier | null;
  antiCheat: { state: AntiCheatState; text?: string } | null;
  controller: "full" | "partial" | "none" | null;
  loading: boolean;
  error: boolean;
}

const EMPTY: GameCompatSummary = {
  tier: null,
  antiCheat: null,
  controller: null,
  loading: false,
  error: false,
};

const BROKEN_RE =
  /broken|not work|won't work|will not work|unsupported|kernel-mode|kernel level|kernel-level/i;

function effectiveTier(status: ProtonDBStatus | null): ProtonDBTier | null {
  if (!status?.found) return null;
  if (status.tier === "pending" && status.provisionalTier) {
    return status.provisionalTier;
  }
  return status.tier;
}

function readAntiCheat(
  payload: SteamStoreFeaturesPayload | null,
): GameCompatSummary["antiCheat"] {
  const notices = payload?.notices ?? [];
  const anti = notices.find((n) => n.isAnticheat);
  if (!anti) return { state: "none" };
  return {
    state: BROKEN_RE.test(anti.text) ? "broken" : "present",
    text: anti.text,
  };
}

function readController(
  payload: SteamStoreFeaturesPayload | null,
): GameCompatSummary["controller"] {
  const c = payload?.controllerSupport;
  if (!c) return null;
  if (c.fullSupport) return "full";
  if (c.partialSupport) return "partial";
  return "none";
}

interface CompatFetchResult {
  protonStatus: ProtonDBStatus | null;
  featurePayload: SteamStoreFeaturesPayload | null;
}

/**
 * Module-level in-flight dedupe (mirrors `useSteamGameStats` /
 * `useSteamDlc`): concurrent consumers for the same appid+lang — and a
 * StrictMode remount whose first effect was cancelled mid-flight — share
 * one IPC pair instead of firing one per mount. The entry drops as soon
 * as it settles, so sequential visits still re-check (the commands are
 * server-cached); no result is retained here.
 */
const inFlightCompat = new Map<string, Promise<CompatFetchResult>>();

function requestCompatSummary(
  steamAppId: number,
  steamLang: string,
): Promise<CompatFetchResult> {
  const key = `${steamAppId}:${steamLang}`;
  const existing = inFlightCompat.get(key);
  if (existing) return existing;

  const promise = Promise.all([
    invoke<ProtonDBStatus>("fetch_protondb_status", {
      appId: steamAppId,
    }).catch(() => null),
    invoke<SteamStoreFeaturesPayload | null>("get_steam_page_features", {
      steamAppId,
      lang: steamLang,
    }).catch(() => null),
  ]).then(([protonStatus, featurePayload]) => ({ protonStatus, featurePayload }));

  inFlightCompat.set(key, promise);
  const cleanup = () => {
    if (inFlightCompat.get(key) === promise) inFlightCompat.delete(key);
  };
  void promise.then(cleanup, cleanup);
  return promise;
}

export function useGameCompatSummary(
  steamAppId: number | null | undefined,
  enabled = true,
  language?: string,
): GameCompatSummary {
  const [summary, setSummary] = useState<GameCompatSummary>(EMPTY);

  useEffect(() => {
    if (!enabled || !steamAppId) {
      setSummary(EMPTY);
      return;
    }
    let cancelled = false;
    setSummary((prev) => ({ ...prev, loading: true, error: false }));

    void requestCompatSummary(steamAppId, steamCodeForUi(language ?? "")).then(
      ({ protonStatus, featurePayload }) => {
        if (cancelled) return;
        setSummary({
          tier: effectiveTier(protonStatus),
          antiCheat: readAntiCheat(featurePayload),
          controller: readController(featurePayload),
          loading: false,
          // Only call it an error when BOTH sources came back empty-handed.
          error: protonStatus === null && featurePayload === null,
        });
      },
    );

    return () => {
      cancelled = true;
    };
  }, [steamAppId, enabled, language]);

  return summary;
}
