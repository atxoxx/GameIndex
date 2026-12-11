import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useToast } from "../../context/ToastContext";
import { useGameActions } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { formatPlayTime, type Game } from "../../types/game";
import type {
  BetaAuthState,
  BetaSettings,
  BetaSyncedGame,
  BetaSyncResult,
  BetaStoreKey,
} from "../../types/betaStores";

/** IPC command name for a beta store: `<key>_<command>`. */
export function betaCommand(key: BetaStoreKey, command: string): string {
  return `${key}_${command}`;
}

/**
 * Which beta stores actually work in this build. The backend implements
 * cookie/OAuth sign-in plus local-library scans for all four stores (itch.io
 * additionally via an optional API key, Xbox additionally via the Xbox Live
 * token chain), so every tile's connect/sync actions are enabled. Cloud
 * failures degrade to the local scan and surface as sync warnings.
 */
export const BETA_INTEGRATION_AVAILABILITY: Record<BetaStoreKey, boolean> = {
  battlenet: true,
  ea: true,
  xbox: true,
  itch: true,
};

/** True when the beta store's backend commands are implemented. */
export function isBetaIntegrationAvailable(key: BetaStoreKey): boolean {
  return BETA_INTEGRATION_AVAILABILITY[key];
}

/**
 * Renderer-side view of the beta settings blob. `apiKey` only ever travels
 * renderer → main inside `saveApiKey` (the main process stores it encrypted
 * and never sends the value back); `hasApiKey` tells the tile a key is
 * stored without exposing it. The shared `BetaSettings` type in
 * `types/betaStores.ts` does not model these fields yet.
 */
export type BetaSettingsWithApiKey = BetaSettings & {
  apiKey?: string;
  hasApiKey?: boolean;
};

const DEFAULT_SETTINGS: BetaSettingsWithApiKey = {
  connectAccount: true,
  importInstalledGames: true,
  importUninstalledGames: true,
};

const SYNC_INFO_PREFIX = "gamelib-beta-sync-info-";

/**
 * Map a sync result's entries into library `Game` objects. Pure so it can
 * be unit-tested without rendering the hook. Entries without an id are
 * dropped defensively.
 */
export function toLibGames(
  entries: BetaSyncedGame[] | undefined,
  platform: string
): Game[] {
  return (entries ?? [])
    .filter((entry) => Boolean(entry?.id))
    .map((entry) => ({
      id: entry.id,
      name: entry.title,
      path: entry.installPath ?? "",
      platform,
      installed: entry.isInstalled,
      playTime: formatPlayTime(entry.playtimeMinutes ?? 0),
      addedAt: Date.now(),
      coverArtUrl: entry.coverUrl,
      lastPlayed: entry.lastPlayed ? entry.lastPlayed * 1000 : undefined,
    }));
}

/**
 * useBetaIntegration — generic state + handlers for one beta store.
 *
 * All four beta stores expose the same IPC surface, so a single hook is
 * parameterized by the store key. `platform` is the library platform
 * string games are tagged with (also used as the `{store}` label in the
 * i18n strings).
 */
export function useBetaIntegration(
  key: BetaStoreKey,
  platform: string,
  active = true,
) {
  const { showToast } = useToast();
  const { addGames, getGame } = useGameActions();
  const { t } = useLanguage();

  const [auth, setAuth] = useState<BetaAuthState>({ isAuthenticated: false });
  const [settings, setSettings] = useState<BetaSettingsWithApiKey>(DEFAULT_SETTINGS);
  const [syncResult, setSyncResult] = useState<BetaSyncResult | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const syncInfoKey = `${SYNC_INFO_PREFIX}${key}`;

  useEffect(() => {
    // Skip the IPC round-trips entirely while Settings is inactive, or for
    // a store whose backend is not available in this build.
    if (!active || !isBetaIntegrationAvailable(key)) return;
    let cancelled = false;
    (async () => {
      try {
        const authenticated: boolean = await invoke(betaCommand(key, "is_authenticated"));
        if (cancelled) return;
        setAuth({ isAuthenticated: authenticated });
        if (authenticated) {
          const saved = localStorage.getItem(syncInfoKey);
          if (saved) {
            try {
              setAuth((prev) => ({ ...prev, ...JSON.parse(saved) }));
            } catch {
              /* malformed entry — ignore */
            }
          }
        }
      } catch {
        /* not authenticated */
      }
      try {
        const loaded = await invoke<BetaSettingsWithApiKey>(betaCommand(key, "get_settings"));
        if (!cancelled && loaded) setSettings({ ...DEFAULT_SETTINGS, ...loaded });
      } catch {
        /* keep defaults */
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key, syncInfoKey]);

  async function handleLogin() {
    if (!isBetaIntegrationAvailable(key)) return;
    setIsLoggingIn(true);
    try {
      showToast(t("settings.beta.loginHint", { store: platform }), "info");
      const session = await invoke<{ username: string }>(betaCommand(key, "start_login"));
      setAuth({ isAuthenticated: true, username: session.username });
      localStorage.setItem(
        syncInfoKey,
        JSON.stringify({ username: session.username })
      );
      showToast(
        t("settings.beta.connected", {
          store: platform,
          display: session.username ? ` ${session.username}` : "",
        }),
        "success"
      );
      await handleSync();
    } catch (err) {
      showToast(
        t("settings.beta.connectFailed", { store: platform, error: String(err) }),
        "error"
      );
    } finally {
      setIsLoggingIn(false);
    }
  }

  async function handleSync() {
    if (!isBetaIntegrationAvailable(key)) return;
    setIsSyncing(true);
    setSyncResult(null);
    try {
      const result: BetaSyncResult = await invoke(betaCommand(key, "sync_library"));
      setSyncResult(result);
      if (result.success) {
        // Dedup on the persisted game id — survives restarts, unlike the
        // in-memory store-id fields the first-party hooks rely on.
        const newGames = toLibGames(result.syncedGames, platform).filter(
          (game) => !getGame(game.id)
        );
        if (newGames.length > 0) {
          addGames(newGames);
          showToast(
            t("settings.beta.syncedNew", {
              store: platform,
              games: result.gamesImported,
              new: newGames.length,
            }),
            "success"
          );
        } else {
          showToast(
            t("settings.beta.syncedAll", {
              store: platform,
              games: result.gamesImported,
            }),
            "success"
          );
        }
        setAuth((prev) => ({ ...prev, lastSync: result.lastSync }));
        try {
          const info = JSON.parse(localStorage.getItem(syncInfoKey) || "{}");
          localStorage.setItem(
            syncInfoKey,
            JSON.stringify({ ...info, lastSync: result.lastSync })
          );
        } catch {
          /* malformed entry — ignore */
        }
      }
    } catch (err) {
      setSyncResult({
        success: false,
        gamesImported: 0,
        gamesSkipped: 0,
        errors: [String(err)],
        lastSync: 0,
        syncedGames: [],
      });
      showToast(
        t("settings.beta.syncFailed", { store: platform, error: String(err) }),
        "error"
      );
    } finally {
      setIsSyncing(false);
    }
  }

  async function disconnect() {
    try {
      await invoke(betaCommand(key, "logout"));
      setAuth({ isAuthenticated: false });
      setSyncResult(null);
      // The backend clears any stored API key / Xbox tokens on logout.
      setSettings((prev) => ({ ...prev, apiKey: undefined, hasApiKey: false }));
      localStorage.removeItem(syncInfoKey);
      showToast(t("settings.beta.disconnected", { store: platform }), "info");
    } catch (err) {
      showToast(t("settings.failed", { error: String(err) }), "error");
    }
  }

  async function updateSetting<K extends keyof BetaSettingsWithApiKey>(
    settingKey: K,
    value: BetaSettingsWithApiKey[K]
  ) {
    const next = { ...settings, [settingKey]: value };
    setSettings(next);
    try {
      // Never send a stored key back: the `apiKey` field is omitted from
      // toggle saves so the backend keeps the encrypted copy untouched
      // (it only replaces/clears the secret when the field is present).
      const payload: BetaSettingsWithApiKey = { ...next };
      delete payload.apiKey;
      await invoke(betaCommand(key, "save_settings"), { settings: payload });
    } catch (err) {
      showToast(
        t("settings.beta.saveFailed", { store: platform, error: String(err) }),
        "error"
      );
    }
  }

  /**
   * Save an API key (itch.io) through the existing `save_settings` command.
   * The backend stores it encrypted and answers with `hasApiKey` only, so
   * the plaintext is dropped from renderer state as soon as it is sent.
   * Returns false (and toasts) when the save fails.
   */
  async function saveApiKey(apiKey: string): Promise<boolean> {
    const trimmed = apiKey.trim();
    if (!trimmed) return false;
    try {
      const payload: BetaSettingsWithApiKey = { ...settings, apiKey: trimmed };
      await invoke(betaCommand(key, "save_settings"), { settings: payload });
      setSettings((prev) => ({ ...prev, apiKey: undefined, hasApiKey: true }));
      return true;
    } catch (err) {
      showToast(
        t("settings.beta.saveFailed", { store: platform, error: String(err) }),
        "error"
      );
      return false;
    }
  }

  return {
    auth,
    settings,
    syncResult,
    isLoggingIn,
    isSyncing,
    handleLogin,
    handleSync,
    disconnect,
    updateSetting,
    saveApiKey,
  };
}
