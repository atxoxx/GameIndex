import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useToast } from "../../context/ToastContext";
import { useGameActions } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import type { Game } from "../../types/game";
import type { UplayClientInfo, UplaySettings, UplaySyncResult } from "../../types/uplay";

/**
 * useUplayIntegration — Ubisoft Connect is a pure installed-games +
 * owned-library scan (no account/auth), plus a small persisted settings
 * blob for the import toggles.
 */
export function useUplayIntegration(active = true) {
  const { showToast } = useToast();
  const { addGames, updateGame, getGame } = useGameActions();
  const { t } = useLanguage();

  const [uplaySyncResult, setUplaySyncResult] = useState<UplaySyncResult | null>(null);
  const [isUplaySyncing, setIsUplaySyncing] = useState(false);
  // Client detection is seeded on mount so the tile shows its
  // detected/connected state right away, before (and independent of) a
  // full library scan.
  const [uplayClient, setUplayClient] = useState<UplayClientInfo>({
    clientInstalled: false,
    clientPath: "",
  });
  const [uplaySettings, setUplaySettings] = useState<UplaySettings>({
    // Matches the backend defaults; the stored value replaces this on load.
    importInstalledGames: true,
    importUninstalledGames: true,
  });

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    (async () => {
      try {
        const s = await invoke<UplaySettings>("uplay_get_settings");
        if (!cancelled && s) setUplaySettings(s);
      } catch (e) {
        console.error("Failed to load Uplay settings:", e);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    (async () => {
      try {
        const info = await invoke<UplayClientInfo>("uplay_detect_client");
        if (!cancelled && info) setUplayClient(info);
      } catch (e) {
        console.error("Failed to detect Ubisoft Connect:", e);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [active]);

  async function updateUplaySetting<K extends keyof UplaySettings>(
    key: K,
    value: UplaySettings[K],
  ) {
    const next = { ...uplaySettings, [key]: value };
    setUplaySettings(next);
    try {
      await invoke("uplay_save_settings", { settings: next });
    } catch (err) {
      showToast(t("settings.uplaySaveFailed", { error: err }), "error");
    }
  }

  async function handleUplaySync() {
    setIsUplaySyncing(true);
    setUplaySyncResult(null);
    try {
      const result: UplaySyncResult = await invoke("uplay_sync_library");
      setUplaySyncResult(result);
      setUplayClient({ clientInstalled: result.clientInstalled, clientPath: result.clientPath });
      if (result.success) {
        const newGames: Game[] = [];
        for (const entry of result.syncedGames ?? []) {
          if (getGame(entry.id)) continue;
          newGames.push({
            id: entry.id,
            name: entry.title,
            path: entry.installDir ?? "",
            platform: "Ubisoft",
            installed: entry.isInstalled,
            playTime: "0h 0m",
            addedAt: Date.now(),
            uplayGameId: entry.uplayId,
            uplayIsConnect: true,
            coverArtUrl: entry.coverImage,
            iconUrl: entry.iconImage,
            sizeBytes: entry.sizeBytes,
            sizeRootPath: entry.sizeRootPath,
            sizeDetectedAt:
              entry.sizeBytes !== undefined ? new Date().toISOString() : undefined,
          });
        }
        if (newGames.length > 0) {
          addGames(newGames);
          showToast(
            t("settings.ubisoftScannedNew", { games: result.gamesImported, new: newGames.length }),
            "success"
          );
        } else {
          showToast(
            t("settings.ubisoftScannedAll", { games: result.gamesImported }),
            "success"
          );
        }

        for (const entry of result.syncedGames ?? []) {
          const game = getGame(entry.id);
          if (!game) continue;
          const patch: Partial<Game> = {};
          if (game.installed !== entry.isInstalled) patch.installed = entry.isInstalled;
          // Cache artwork fills gaps only — never replaces custom art.
          if (entry.coverImage && !game.coverArtUrl) patch.coverArtUrl = entry.coverImage;
          if (entry.iconImage && !game.iconUrl) patch.iconUrl = entry.iconImage;
          if (entry.sizeBytes !== undefined) {
            patch.sizeBytes = entry.sizeBytes;
            patch.sizeRootPath = entry.sizeRootPath;
            patch.sizeDetectedAt = new Date().toISOString();
          }
          if (Object.keys(patch).length > 0) updateGame(game.id, patch);
        }
      }
    } catch (err) {
      setUplaySyncResult({
        success: false,
        gamesImported: 0,
        gamesSkipped: 0,
        errors: [String(err)],
        lastSync: 0,
        clientInstalled: false,
        clientPath: "",
        syncedGames: [],
      });
      showToast(t("settings.ubisoftScanFailed", { error: err }), "error");
    } finally {
      setIsUplaySyncing(false);
    }
  }

  return {
    uplaySyncResult,
    uplayClient,
    isUplaySyncing,
    uplaySettings,
    updateUplaySetting,
    handleUplaySync,
  };
}
