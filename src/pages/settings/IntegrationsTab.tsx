import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

import "../../styles/settings-tabs-b.css";
import { useSettings, type SyncIntervalMinutes } from "../../context/SettingsContext";
import { useAchievements } from "../../context/AchievementContext";
import { useGames } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { formatDateTime } from "../../utils/localeFormat";
import { formatRelative } from "../../utils/savesTime";
import { Button, ConfirmModal } from "../../components/ui";
import SettingsSection from "./SettingsSection";
import SettingsCategory from "./SettingsCategory";
import ModSitesSettings from "./ModSitesSettings";
import IntegrationTile, {
  type AutosyncStatusLike,
  type IntegrationHealth,
  type IntegrationLastResult,
} from "./IntegrationTile";
import BetaIntegrationTile from "./BetaIntegrationTile";
import { isBetaIntegrationAvailable } from "./useBetaIntegration";
import SyncResultBanner from "./SyncResultBanner";
import {
  gameHasStore,
  platformForStoreKey,
  readImportExclusions,
  storeIdForGame,
  writeImportExclusions,
  type ImportExclusion,
  type useIntegrations,
} from "./useIntegrations";
import { HumbleToggle, PersistedToggle, UplayToggle } from "./IntegrationToggles";
import { useSectionScroll } from "./useSectionScroll";
import { BattleNetIcon, EAIcon, EpicIcon, GogIcon, HumbleIcon, IntegrationsIcon, ItchIcon, RockstarIcon, SteamIcon, UplayIcon, XboxIcon } from "./settingsIcons";
import { IconFamily } from "../../components/game/icons";
import type { StoredStoreSyncStatus } from "../../types/storeSync";

type Integrations = ReturnType<typeof useIntegrations>;

interface ConfirmRequest {
  title: string;
  message: ReactNode;
  onConfirm: () => void;
}

/** Modal-based replacement for the old `window.confirm()` disconnect /
 *  remove-games flows — consistent with the rest of the app. */
function useConfirm() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  return {
    request,
    confirm: (req: ConfirmRequest) => setRequest(req),
    dismiss: () => setRequest(null),
  };
}

/** Tile ids of the integrations, in display order. */
const TILE_IDS = [
  "integration-steam",
  "integration-epic",
  "integration-gog",
  "integration-humble",
  "integration-rockstar",
  "integration-uplay",
  "integration-battlenet",
  "integration-ea",
  "integration-xbox",
  "integration-itch",
];

/** Deep-link anchor id → the collapsible category that must open to reveal it. */
const CATEGORY_OF_SECTION: Record<string, string> = {
  "integration-steam": "stores",
  "integration-epic": "stores",
  "integration-gog": "stores",
  "integration-humble": "stores",
  "integration-rockstar": "launchers",
  "integration-uplay": "launchers",
  "integration-battlenet": "beta",
  "integration-ea": "beta",
  "integration-xbox": "beta",
  "integration-itch": "beta",
  "section-mods": "mods",
  "section-retro": "achievements",
  "section-datasync": "sync",
};

/**
 * The newest of the auth metadata timestamp and the persisted sync status.
 * They can disagree after a reload: the metadata blob is written by the login
 * handler, the status by the sync itself (and is what survives a partial run).
 * Older builds wrote milliseconds into this blob, so both inputs are normalised
 * to unix seconds before comparing.
 */
function latestSyncSeconds(
  authLastSync: number | undefined,
  status: StoredStoreSyncStatus | null,
): number {
  const toSeconds = (value: number | undefined) => {
    if (!value || !Number.isFinite(value)) return 0;
    return value > 1_000_000_000_000 ? Math.floor(value / 1000) : value;
  };
  const authSec = toSeconds(authLastSync);
  const statusSec = toSeconds(status?.lastSync);
  if (authSec > 0 && statusSec > 0 && authSec !== statusSec) {
    return Math.min(authSec, statusSec);
  }
  return Math.max(authSec, statusSec);
}

function syncTimesDisagree(
  authLastSync: number | undefined,
  status: StoredStoreSyncStatus | null,
): boolean {
  const toSeconds = (value: number | undefined) => {
    if (!value || !Number.isFinite(value)) return 0;
    return value > 1_000_000_000_000 ? Math.floor(value / 1000) : value;
  };
  const authSec = toSeconds(authLastSync);
  const statusSec = toSeconds(status?.lastSync);
  return authSec > 0 && statusSec > 0 && authSec !== statusSec;
}

/** Outcome icon state from a persisted big-3 status (or `syncing` while running). */
function resultFromPersisted(
  status: StoredStoreSyncStatus | null | undefined,
): IntegrationLastResult | null {
  if (!status) return null;
  if (status.cancelled) return "cancelled";
  return status.success ? "success" : "error";
}

/** Background auto-sync outcome written by the scheduler slice. */
function readAutosyncStatus(storeKey: string): AutosyncStatusLike | null {
  try {
    const raw = localStorage.getItem(`gamelib-autosync-status-${storeKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: unknown; ok?: unknown };
    const at = typeof parsed.at === "number" ? parsed.at : 0;
    if (!at) return null;
    return { at, ok: parsed.ok !== false };
  } catch {
    return null;
  }
}

/** 3-state health: grey disconnected, amber needs-attention, green ok. */
function healthFor(
  connected: boolean,
  result: IntegrationLastResult | null,
  autosync: AutosyncStatusLike | null,
  needsAttention = false,
): IntegrationHealth {
  if (!connected) return "disconnected";
  if (needsAttention || result === "error" || result === "cancelled" || autosync?.ok === false) {
    return "attention";
  }
  return "ok";
}

export default function IntegrationsTab({
  integrations,
  sectionIds,
  accountsOnly = false,
}: {
  integrations: Integrations;
  sectionIds: string[];
  /** Render only the store/account categories. The setup wizard embeds
   *  this view so connecting a store stays inside the wizard; the mods,
   *  RetroAchievements and data-sync sections remain Settings-only. */
  accountsOnly?: boolean;
}) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const { syncIntervalMinutes, setSyncIntervalMinutes, historyCapDays, setHistoryCapDays, hideAchievementProgress, setHideAchievementProgress, steamAutoDetect, setSteamAutoDetect } = useSettings();
  const { settings: achievementSettings, updateSettings: updateAchievementSettings, getRetroSettings, saveRetroSettings, getRetroConsoles } = useAchievements();

  const confirm = useConfirm();

  // ── RetroAchievements section state ──────────────────────────────
  const [retro, setRetro] = useState({
    username: "",
    apiKey: "",
    hasApiKey: false,
    enabled: false,
    consoleMap: [] as { platform: string; consoleId: number }[],
    consoles: [] as { id: number; name: string }[],
    loading: true,
    saving: false,
  });

  // Dirty tracking vs the loaded RetroAchievements values: warn on
  // unload/close while username, enabled, console mappings, or a freshly
  // typed API key differ from what was loaded (and not yet saved).
  const retroLoadedRef = useRef<string | null>(null);
  const retroDirty =
    retro.apiKey.trim().length > 0 ||
    (retroLoadedRef.current !== null &&
      retroLoadedRef.current !==
        JSON.stringify({
          username: retro.username,
          enabled: retro.enabled,
          consoleMap: retro.consoleMap,
        }));
  useEffect(() => {
    if (!retroDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [retroDirty]);

  useEffect(() => {
    // The wizard only embeds the account categories — skip the backend
    // round-trip for RetroAchievements settings it will never render.
    if (accountsOnly) return;
    let cancelled = false;
    (async () => {
      try {
        const [settings, consoles] = await Promise.all([
          getRetroSettings(),
          getRetroConsoles(),
        ]);
        if (cancelled) return;
        retroLoadedRef.current = JSON.stringify({
          username: settings.username ?? "",
          enabled: settings.enabled,
          consoleMap: settings.consoleMap ?? [],
        });
        setRetro({
          username: settings.username ?? "",
          apiKey: "",
          hasApiKey: settings.hasApiKey,
          enabled: settings.enabled,
          consoleMap: settings.consoleMap ?? [],
          consoles,
          loading: false,
          saving: false,
        });
      } catch (err) {
        if (!cancelled) {
          setRetro((prev) => ({ ...prev, loading: false }));
          showToast(t("settings.retro.loadFailed", { error: String(err) }), "error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accountsOnly, getRetroSettings, getRetroConsoles, showToast, t]);

  async function handleRetroSave() {
    setRetro((prev) => ({ ...prev, saving: true }));
    try {
      const partial: {
        username?: string;
        apiKey?: string;
        enabled?: boolean;
        consoleMap?: { platform: string; consoleId: number }[];
      } = {
        username: retro.username.trim() || undefined,
        enabled: retro.enabled,
        consoleMap: retro.consoleMap
          .filter((r) => r.platform.trim().length > 0)
          .map((r) => ({ platform: r.platform.trim(), consoleId: r.consoleId })),
      };
      if (retro.apiKey.trim()) partial.apiKey = retro.apiKey.trim();
      await saveRetroSettings(partial);
      // Re-read so the "saved" indicator reflects the keychain state.
      const settings = await getRetroSettings();
      retroLoadedRef.current = JSON.stringify({
        username: settings.username ?? "",
        enabled: settings.enabled,
        consoleMap: settings.consoleMap ?? [],
      });
      setRetro((prev) => ({
        ...prev,
        hasApiKey: settings.hasApiKey,
        apiKey: "",
        saving: false,
      }));
      showToast(t("settings.retro.saved"), "success");
    } catch (err) {
      setRetro((prev) => ({ ...prev, saving: false }));
      showToast(t("settings.retro.saveFailed", { error: String(err) }), "error");
    }
  }

  const {
    steam,
    epic,
    gog,
    humble,
    rockstar,
    uplay,
    battlenet,
    ea,
    xbox,
    itch,
    platformGameCount,
    removeIntegrationGames,
  } = integrations;

  const steamLastSync = latestSyncSeconds(steam.steamAuth.lastSync, steam.lastStatus);
  const epicLastSync = latestSyncSeconds(epic.epicAuth.lastSync, epic.lastStatus);
  const gogLastSync = latestSyncSeconds(gog.gogAuth.lastSync, gog.lastStatus);

  // ── Collapsed-status descriptors ─────────────────────────────────────
  // Big 3 (Steam/Epic/GOG): persisted status is the source of truth.
  // Others: the hook's in-memory `syncResult` / `auth.lastSync`.
  const { games } = useGames();
  const steamAutosync = readAutosyncStatus("steam");
  const epicAutosync = readAutosyncStatus("epic");
  const gogAutosync = readAutosyncStatus("gog");
  const humbleAutosync = readAutosyncStatus("humble");
  const rockstarAutosync = readAutosyncStatus("rockstar");
  const uplayAutosync = readAutosyncStatus("uplay");

  const steamResult: IntegrationLastResult | null = steam.isSyncing
    ? "syncing"
    : resultFromPersisted(steam.lastStatus);
  const epicResult: IntegrationLastResult | null = epic.isEpicSyncing
    ? "syncing"
    : resultFromPersisted(epic.lastStatus);
  const gogResult: IntegrationLastResult | null = gog.isGogSyncing
    ? "syncing"
    : resultFromPersisted(gog.lastStatus);

  const inMemoryResult = (
    syncResult: { success: boolean } | null | undefined,
    syncingFlag: boolean,
  ): IntegrationLastResult | null => {
    if (syncingFlag) return "syncing";
    if (!syncResult) return null;
    return syncResult.success ? "success" : "error";
  };
  const humbleResult = inMemoryResult(humble.humbleSyncResult, humble.isHumbleSyncing);
  const rockstarResult = inMemoryResult(rockstar.rockstarSyncResult, rockstar.isRockstarSyncing);
  const uplayResult = inMemoryResult(uplay.uplaySyncResult, uplay.isUplaySyncing);

  const anySyncing =
    steam.isSyncing ||
    epic.isEpicSyncing ||
    gog.isGogSyncing ||
    humble.isHumbleSyncing ||
    rockstar.isRockstarSyncing ||
    uplay.isUplaySyncing ||
    battlenet.isSyncing ||
    ea.isSyncing ||
    xbox.isSyncing ||
    itch.isSyncing;

  /** Games linked to this store whose primary platform is another store. */
  const linkedCountFor = (platform: string) =>
    games.filter((game) => gameHasStore(game, platform) && game.platform !== platform).length;
  const linkedSubtextFor = (platform: string): ReactNode => {
    const count = linkedCountFor(platform);
    return count > 0 ? t("settings.integrations.linkedGames", { count }) : undefined;
  };
  /** "· N linked from other stores" suffix for a just-finished sync summary. */
  const linkedThisSyncSuffix = (count: number | undefined): string =>
    count && count > 0
      ? ` · ${t("settings.integrations.linkedThisSync", { count })}`
      : "";

  // ── Sync-all (sequential, stop-between-stores) ───────────────────────
  const syncAllCancelRef = useRef(false);
  const [syncAllState, setSyncAllState] = useState<{
    name: string;
    current: number;
    total: number;
  } | null>(null);

  async function handleSyncAll() {
    if (syncAllState) return;
    syncAllCancelRef.current = false;
    const runnables: Array<{ name: string; run: () => Promise<unknown> }> = [];
    if (steam.steamAuth.isAuthenticated && !steam.isSyncing) {
      runnables.push({
        name: t("settings.integration.steam"),
        run: () => steam.handleSyncNow(),
      });
    }
    if (epic.epicAuth.isAuthenticated && !epic.isEpicSyncing) {
      runnables.push({
        name: t("settings.integration.epicGames"),
        run: () => epic.handleEpicSync(),
      });
    }
    if (gog.gogAuth.isAuthenticated && !gog.isGogSyncing) {
      runnables.push({
        name: t("settings.integration.gogGalaxy"),
        run: () => gog.handleGogSync(),
      });
    }
    if (humble.humbleAuth.isAuthenticated && !humble.isHumbleSyncing) {
      runnables.push({
        name: t("settings.integration.humbleBundle"),
        run: () => humble.handleHumbleSync(),
      });
    }
    if (!rockstar.isRockstarSyncing) {
      runnables.push({
        name: t("settings.integration.rockstarGamesLauncher"),
        run: () => rockstar.handleRockstarSync(),
      });
    }
    if (!uplay.isUplaySyncing) {
      runnables.push({
        name: t("settings.integration.ubisoftConnect"),
        run: () => uplay.handleUplaySync(),
      });
    }
    const betaStores = [
      { hook: battlenet, name: t("settings.integration.battleNet"), key: "battlenet" as const },
      { hook: ea, name: t("settings.integration.ea"), key: "ea" as const },
      { hook: xbox, name: t("settings.integration.xbox"), key: "xbox" as const },
      { hook: itch, name: t("settings.integration.itch"), key: "itch" as const },
    ];
    for (const beta of betaStores) {
      if (
        isBetaIntegrationAvailable(beta.key) &&
        beta.hook.auth.isAuthenticated &&
        !beta.hook.isSyncing
      ) {
        runnables.push({ name: beta.name, run: () => beta.hook.handleSync() });
      }
    }
    if (runnables.length === 0) return;
    for (let i = 0; i < runnables.length; i += 1) {
      if (syncAllCancelRef.current) break;
      setSyncAllState({ name: runnables[i].name, current: i + 1, total: runnables.length });
      try {
        await runnables[i].run();
      } catch {
        /* a failed store does not stop the rest of the pass */
      }
    }
    setSyncAllState(null);
  }

  const connectedSyncAllCount =
    (steam.steamAuth.isAuthenticated && !steam.isSyncing ? 1 : 0) +
    (epic.epicAuth.isAuthenticated && !epic.isEpicSyncing ? 1 : 0) +
    (gog.gogAuth.isAuthenticated && !gog.isGogSyncing ? 1 : 0) +
    (humble.humbleAuth.isAuthenticated && !humble.isHumbleSyncing ? 1 : 0) +
    (!rockstar.isRockstarSyncing ? 1 : 0) +
    (!uplay.isUplaySyncing ? 1 : 0);

  // ── Store link mode (merge vs separate rows) ─────────────────────────
  const [linkMode, setLinkMode] = useState<"merge" | "separate">(() => {
    try {
      return localStorage.getItem("gamelib-store-link-mode") === "separate" ? "separate" : "merge";
    } catch {
      return "merge";
    }
  });

  // ── Import exclusions (managed in Sync & data) ───────────────────────
  const [exclusions, setExclusions] = useState<ImportExclusion[]>(() => readImportExclusions());
  const [excludeOnRemove, setExcludeOnRemove] = useState(false);
  const excludeOnRemoveRef = useRef(false);

  function removeExclusion(target: ImportExclusion) {
    const next = writeImportExclusions(
      readImportExclusions().filter(
        (entry) => !(entry.store === target.store && entry.storeId === target.storeId),
      ),
    );
    setExclusions(next);
  }

  function exclusionGameName(entry: ImportExclusion): string | undefined {
    const platform = platformForStoreKey(entry.store);
    return games.find((game) => storeIdForGame(game, platform) === entry.storeId)?.name;
  }

  // Accordion state — one flag per category and one per tile. Every
  // category starts collapsed; deep links (search / jump bar / ?section=)
  // auto-expand the targeted category (and tile) before scrolling there.
  const [openCats, setOpenCats] = useState<Record<string, boolean>>({});
  const [openTiles, setOpenTiles] = useState<Record<string, boolean>>({});
  const scrollTarget = useSectionScroll(sectionIds);
  const location = useLocation();

  // Keyed on the navigation too: searching for the same destination twice
  // replays the scroll (see useSectionScroll), so it must also replay the
  // auto-open even though the section id string did not change — otherwise
  // a manually collapsed category stays collapsed and the jump lands on
  // inert, zero-height content.
  useEffect(() => {
    if (!scrollTarget) return;
    const category = CATEGORY_OF_SECTION[scrollTarget];
    if (category) {
      setOpenCats((prev) => (prev[category] ? prev : { ...prev, [category]: true }));
    }
    if (TILE_IDS.includes(scrollTarget)) {
      setOpenTiles((prev) => (prev[scrollTarget] ? prev : { ...prev, [scrollTarget]: true }));
    }
  }, [scrollTarget, location.key]);

  const toggleCategory = (id: string) => {
    // Closing the RetroAchievements category with unsaved edits asks first;
    // confirming discards the drafts back to the loaded values.
    if (id === "achievements" && openCats[id] && retroDirty) {
      confirm.confirm({
        title: t("settings.retro.unsavedTitle"),
        message: t("settings.retro.unsavedMessage"),
        onConfirm: () => {
          if (retroLoadedRef.current) {
            try {
              const loaded = JSON.parse(retroLoadedRef.current) as {
                username: string;
                enabled: boolean;
                consoleMap: { platform: string; consoleId: number }[];
              };
              setRetro((prev) => ({
                ...prev,
                username: loaded.username,
                enabled: loaded.enabled,
                consoleMap: loaded.consoleMap,
                apiKey: "",
              }));
            } catch {
              /* malformed snapshot: just close */
            }
          }
          setOpenCats((prev) => ({ ...prev, [id]: false }));
        },
      });
      return;
    }
    setOpenCats((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleTile = (id: string) =>
    setOpenTiles((prev) => ({ ...prev, [id]: !prev[id] }));

  /** Overview chip click: expand the category + tile and bring it into view. */
  const jumpToTile = (id: string) => {
    const category = CATEGORY_OF_SECTION[id];
    if (category) setOpenCats((prev) => ({ ...prev, [category]: true }));
    setOpenTiles((prev) => ({ ...prev, [id]: true }));
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (!el) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      if (!reduced) el.classList.add("settings-flash");
    });
  };

  // Chip row data: rebuilt when a connection flag, sync outcome, or the
  // language changes — not on every keystroke in a tile form below.
  const overview = useMemo(() => {
    const chip = (
      id: string,
      icon: ReactNode,
      name: string,
      connected: boolean,
      username: string | undefined,
      lastSyncSec: number,
      result: IntegrationLastResult | null,
      autosync: AutosyncStatusLike | null,
      needsAttention = false,
    ) => ({
      id,
      icon,
      name,
      connected,
      username,
      lastSyncSec,
      result,
      health: healthFor(connected, result, autosync, needsAttention),
    });
    const betaChip = (
      id: string,
      icon: ReactNode,
      name: string,
      hook: typeof battlenet,
      storeKey: string,
    ) =>
      chip(
        id,
        icon,
        name,
        isBetaIntegrationAvailable(storeKey as "battlenet") && hook.auth.isAuthenticated,
        hook.auth.username,
        hook.auth.lastSync ?? 0,
        hook.isSyncing ? "syncing" : hook.syncResult ? (hook.syncResult.success ? "success" : "error") : null,
        readAutosyncStatus(storeKey),
      );
    return [
      chip(
        "integration-steam",
        <SteamIcon />,
        t("settings.integration.steam"),
        steam.steamAuth.isAuthenticated,
        steam.steamAuth.session?.displayName,
        steamLastSync,
        steamResult,
        steamAutosync,
      ),
      chip(
        "integration-epic",
        <EpicIcon />,
        t("settings.integration.epicGames"),
        epic.epicAuth.isAuthenticated,
        epic.epicAuth.displayName,
        epicLastSync,
        epicResult,
        epicAutosync,
        Boolean(epic.epicStaleSession),
      ),
      chip(
        "integration-gog",
        <GogIcon />,
        t("settings.integration.gogGalaxy"),
        gog.gogAuth.isAuthenticated,
        gog.gogAuth.username,
        gogLastSync,
        gogResult,
        gogAutosync,
      ),
      chip(
        "integration-humble",
        <HumbleIcon />,
        t("settings.integration.humbleBundle"),
        humble.humbleAuth.isAuthenticated,
        humble.humbleAuth.username,
        humble.humbleAuth.lastSync ?? 0,
        humbleResult,
        humbleAutosync,
      ),
      chip(
        "integration-rockstar",
        <RockstarIcon />,
        t("settings.integration.rockstarGamesLauncher"),
        rockstar.rockstarClient.clientInstalled,
        rockstar.rockstarClient.clientPath || undefined,
        rockstar.rockstarSyncResult?.lastSync ?? 0,
        rockstarResult,
        rockstarAutosync,
      ),
      chip(
        "integration-uplay",
        <UplayIcon />,
        t("settings.integration.ubisoftConnect"),
        uplay.uplayClient.clientInstalled,
        uplay.uplayClient.clientPath || undefined,
        uplay.uplaySyncResult?.lastSync ?? 0,
        uplayResult,
        uplayAutosync,
      ),
      betaChip("integration-battlenet", <BattleNetIcon />, t("settings.integration.battleNet"), battlenet, "battlenet"),
      betaChip("integration-ea", <EAIcon />, t("settings.integration.ea"), ea, "ea"),
      betaChip("integration-xbox", <XboxIcon />, t("settings.integration.xbox"), xbox, "xbox"),
      betaChip("integration-itch", <ItchIcon />, t("settings.integration.itch"), itch, "itch"),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
      t,
      language,
      steam.steamAuth.isAuthenticated,
      steam.steamAuth.session?.displayName,
      steamLastSync,
      steamResult,
      steamAutosync?.ok,
      steamAutosync?.at,
      epic.epicAuth.isAuthenticated,
      epic.epicAuth.displayName,
      epicLastSync,
      epicResult,
      epicAutosync?.ok,
      epicAutosync?.at,
      Boolean(epic.epicStaleSession),
      gog.gogAuth.isAuthenticated,
      gog.gogAuth.username,
      gogLastSync,
      gogResult,
      gogAutosync?.ok,
      gogAutosync?.at,
      humble.humbleAuth.isAuthenticated,
      humble.humbleAuth.username,
      humble.humbleAuth.lastSync,
      humbleResult,
      humbleAutosync?.ok,
      humbleAutosync?.at,
      rockstar.rockstarClient.clientInstalled,
      rockstar.rockstarClient.clientPath,
      rockstar.rockstarSyncResult?.lastSync,
      rockstarResult,
      rockstarAutosync?.ok,
      rockstarAutosync?.at,
      uplay.uplayClient.clientInstalled,
      uplay.uplayClient.clientPath,
      uplay.uplaySyncResult?.lastSync,
      uplayResult,
      uplayAutosync?.ok,
      uplayAutosync?.at,
      battlenet.auth.isAuthenticated,
      battlenet.auth.username,
      battlenet.auth.lastSync,
      battlenet.isSyncing,
      battlenet.syncResult,
      ea.auth.isAuthenticated,
      ea.auth.username,
      ea.auth.lastSync,
      ea.isSyncing,
      ea.syncResult,
      xbox.auth.isAuthenticated,
      xbox.auth.username,
      xbox.auth.lastSync,
      xbox.isSyncing,
      xbox.syncResult,
      itch.auth.isAuthenticated,
      itch.auth.username,
      itch.auth.lastSync,
      itch.isSyncing,
      itch.syncResult,
    ]);

  /** Open the confirm modal for wiping every game imported from a store. */
  const confirmRemoveGames = (platform: string) => {
    const count = platformGameCount(platform);
    if (count === 0) return;
    excludeOnRemoveRef.current = false;
    setExcludeOnRemove(false);
    confirm.confirm({
      title: t("settings.integrations.removeGames"),
      message: (
        <>
          <p>
            {t("settings.integrations.confirmRemoveGames", { count, platform })}
          </p>
          <label className="integration-exclude-checkbox">
            <input
              type="checkbox"
              defaultChecked={excludeOnRemove}
              onChange={(e) => {
                excludeOnRemoveRef.current = e.target.checked;
                setExcludeOnRemove(e.target.checked);
              }}
            />
            <span>{t("settings.integrations.excludeOnRemove")}</span>
          </label>
        </>
      ),
      onConfirm: () => {
        removeIntegrationGames(platform, { exclude: excludeOnRemoveRef.current });
        setExclusions(readImportExclusions());
      },
    });
  };

  const removeGamesButton = (platform: string) => {
    const count = platformGameCount(platform);
    return (
      <Button
        variant="danger"
        disabled={count === 0}
        onClick={() => confirmRemoveGames(platform)}
      >
        {t("settings.integrations.removeGamesCount", { count })}
      </Button>
    );
  };

  const disconnectMessage = (heading: string): ReactNode => (
    <>
      <p>{heading}</p>
      <p>{t("settings.integrations.disconnectBodyKeep")}</p>
    </>
  );

  /** Open the confirm modal for disconnecting a store account. */
  const confirmDisconnect = (
    platformKey: string,
    onConfirm: () => void,
  ) => {
    confirm.confirm({
      title: t("settings.integrations.removeConnection"),
      message: disconnectMessage(t(platformKey)),
      onConfirm,
    });
  };

  /** Confirm modal for a beta store — the message takes a `{store}` name. */
  const confirmBetaDisconnect = (storeName: string, onConfirm: () => void) => {
    confirm.confirm({
      title: t("settings.integrations.removeConnection"),
      message: disconnectMessage(t("settings.beta.confirmRemove", { store: storeName })),
      onConfirm,
    });
  };

  return (
    <>
      <SettingsSection
        id="section-integrations"
        helpArticle="keychain"
        icon={<IntegrationsIcon />}
        title={t("settings.overview.storesTitle")}
        desc={t("settings.overview.storesDesc")}
      >
        {/* ── Overview controls — Sync all, auto-sync interval, link mode ── */}
        <div className="integration-overview-controls">
          <Button
            variant="primary"
            onClick={() => void handleSyncAll()}
            disabled={syncAllState !== null || connectedSyncAllCount === 0}
          >
            {syncAllState
              ? t("settings.integrations.syncingStore", {
                  name: syncAllState.name,
                  current: syncAllState.current,
                  total: syncAllState.total,
                })
              : t("settings.integrations.syncAll")}
          </Button>
          {syncAllState && (
            <Button
              variant="secondary"
              onClick={() => {
                syncAllCancelRef.current = true;
              }}
            >
              {t("common.cancel")}
            </Button>
          )}
          {anySyncing && !syncAllState && (
            <span className="integration-syncing-indicator" role="status">
              {t("settings.integrations.syncing")}
            </span>
          )}
          <span className="integration-overview-control">
            <span className="integration-overview-control-label">
              {t("settings.label.autoSync")}
            </span>
            <span className="integration-overview-control-hint">
              {t("settings.integrations.autosyncStores")}
            </span>
            <select
              className="settings-select"
              value={syncIntervalMinutes}
              onChange={(e) => {
                const raw = parseInt(e.target.value, 10);
                const next = raw as SyncIntervalMinutes;
                setSyncIntervalMinutes(next);
                showToast(
                  next === 0
                    ? t("settings.sync.autoDisabled")
                    : t("settings.sync.updated", {
                        interval: t(AUTOSYNC_TOAST_KEY[next]),
                      }),
                  "success",
                );
              }}
              aria-label={t("settings.label.autoSync")}
            >
              <option value={0}>{t("settings.autosync.off")}</option>
              <option value={15}>{t("settings.autosync.15m")}</option>
              <option value={30}>{t("settings.autosync.30m")}</option>
              <option value={60}>{t("settings.autosync.1h")}</option>
              <option value={360}>{t("settings.autosync.6h")}</option>
              <option value={720}>{t("settings.autosync.12h")}</option>
              <option value={1440}>{t("settings.autosync.24h")}</option>
            </select>
          </span>
          <span className="integration-overview-control">
            <span className="integration-overview-control-label">
              {t("settings.integrations.linkModeTitle")}
            </span>
            <span className="integration-overview-control-hint">
              {t("settings.integrations.linkModeDesc")}
            </span>
            <select
              className="settings-select"
              value={linkMode}
              onChange={(e) => {
                const next = e.target.value === "separate" ? "separate" : "merge";
                setLinkMode(next);
                try {
                  localStorage.setItem("gamelib-store-link-mode", next);
                } catch {
                  /* storage unavailable */
                }
              }}
              aria-label={t("settings.integrations.linkModeTitle")}
            >
              <option value="merge">{t("settings.integrations.linkModeMerge")}</option>
              <option value="separate">{t("settings.integrations.linkModeSeparate")}</option>
            </select>
          </span>
        </div>

        {/* ── Status overview — one chip per store, connected state at a glance ── */}
        <div className="integration-overview" role="list" aria-label={t("settings.tab.integrations")}>
          {overview.map((store) => {
            const relMs =
              store.lastSyncSec && store.lastSyncSec > 0
                ? store.lastSyncSec > 1_000_000_000_000
                  ? store.lastSyncSec
                  : store.lastSyncSec * 1000
                : 0;
            const rel = relMs > 0 ? formatRelative(relMs, language) : "";
            const resultIcon =
              store.result === "syncing"
                ? "⟳"
                : store.result === "success"
                  ? "✓"
                  : store.result === "error"
                    ? "✗"
                    : store.result === "cancelled"
                      ? "⊘"
                      : "";
            const chipTitle = [
              store.name,
              store.connected
                ? t("settings.integrations.chipConnected", { name: store.name })
                : t("settings.integrations.chipDisconnected", { name: store.name }),
              store.username ?? "",
              rel,
              store.health === "attention" ? t("settings.integrations.needsAttention") : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <button
                key={store.id}
                type="button"
                role="listitem"
                className="integration-chip"
                data-connected={store.connected || undefined}
                onClick={() => jumpToTile(store.id)}
                title={chipTitle}
              >
                <span className="integration-chip-icon" aria-hidden>
                  {store.icon}
                </span>
                <span className="integration-chip-name">{store.name}</span>
                {store.username && (
                  <span className="integration-chip-user" aria-hidden>
                    {store.username}
                  </span>
                )}
                {rel && (
                  <span className="integration-chip-rel" aria-hidden>
                    {rel}
                  </span>
                )}
                {resultIcon && (
                  <span
                    className={`integration-chip-result${store.result === "syncing" ? " is-syncing" : ""}`}
                    data-result={store.result ?? undefined}
                    aria-hidden
                  >
                    {resultIcon}
                  </span>
                )}
                <span
                  className={`integration-chip-dot${store.health === "ok" ? " on" : ""}${store.health === "attention" ? " attention" : ""}`}
                  aria-hidden
                />
                <span className="sr-only">
                  {store.connected
                    ? t("settings.integrations.chipConnected", { name: store.name })
                    : t("settings.integrations.chipDisconnected", {
                        name: store.name,
                      })}
                </span>
              </button>
            );
          })}
        </div>

        {/* ── Game stores — the four linked account integrations ── */}
        <SettingsCategory
          icon={<SteamIcon />}
          title={t("settings.integrations.categoryStores")}
          open={!!openCats["stores"]}
          onToggle={() => toggleCategory("stores")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integrations.categoryStores") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integrations.categoryStores") })}
        >
        {/* ── Steam ── */}
        <IntegrationTile
          brand="steam"
          id="integration-steam"
          helpArticle="steam" helpHeading="setup-instructions"
          icon={<SteamIcon />}
          name={t("settings.integration.steam")}
          description={t("settingsPage.steamIntegration")}
          connected={steam.steamAuth.isAuthenticated}
          badgeLabel={t("settingsPage.connected")}
          username={steam.steamAuth.session?.displayName}
          lastSyncSec={steamLastSync > 0 ? steamLastSync : undefined}
          lastResult={steamResult}
          health={healthFor(steam.steamAuth.isAuthenticated, steamResult, steamAutosync)}
          autosyncStatus={steamAutosync}
          linkedSubtext={linkedSubtextFor("Steam")}
          syncing={steam.isSyncing}
          status={
            steam.steamAuth.isAuthenticated ? (
              <div className="auth-status">
                {t("settingsPage.connected")}
                {steam.steamAuth.session?.displayName ? ` ${t("settings.integrations.connectedAs", { name: steam.steamAuth.session.displayName })}` : ""}
                {steam.steamAuth.session?.steamId ? ` (${t("settings.integrations.idValue", { id: `${steam.steamAuth.session.steamId.slice(0, 8)}…` })})` : ""}
              </div>
            ) : (
              <p className="connect-prompt">{t("settingsPage.steamConnectPrompt")}</p>
            )
          }
          note={t("settingsPage.steamAuthNote")}
          actions={
            <>
              {steam.steamAuth.isAuthenticated ? (
                <Button variant="primary" onClick={() => steam.handleSyncNow()} isLoading={steam.isSyncing}>
                  {t("settings.integrations.syncLibrary")}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  onClick={() => { void steam.handleSteamLogin(); }}
                  isLoading={steam.isSteamLoggingIn}
                  disabled={!steam.steamAuthReady}
                >
                  {t("settings.integrations.connectSteam")}
                </Button>
              )}
              {removeGamesButton("Steam")}
            </>
          }
          result={
            steam.lastStatus && (
              <SyncResultBanner
                status={steam.lastStatus}
                summary={
                  <>
                    {t("settings.sync.steamOk", {
                      games: steam.lastStatus.games ?? 0,
                      playtime: steam.lastStatus.playtime ?? 0,
                      ach: (steam.lastStatus.achievements ?? 0) > 0
                        ? t("settings.sync.achSynced", { count: steam.lastStatus.achievements })
                        : "",
                    })}
                    {linkedThisSyncSuffix(steam.linkedCount)}
                  </>
                }
                onRetry={() => void steam.handleSyncNow()}
                onReconnect={() => void steam.handleSteamLogin({ autoSync: false })}
              />
            )
          }
          lastSync={
            steamLastSync > 0 ? (
              <p className="sync-result-time">
                {t("settingsPage.lastSync", { time: formatDateTime(steamLastSync * 1000, language) })}{syncTimesDisagree(steam.steamAuth.lastSync, steam.lastStatus) ? ` ${t("settings.integrations.staleSyncHint")}` : ""}
              </p>
            ) : undefined
          }
          progress={steam.syncProgress}
          onCancelSync={() => void steam.cancelSync()}
          dangerZone={
            steam.steamAuth.isAuthenticated && (
              <div className="danger-zone">
                <p className="danger-zone-text">{t("settingsPage.disconnectSteam")}</p>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    confirmDisconnect("settings.integrations.confirmRemove.steam", () => {
                      void steam.disconnectSteam();
                    })
                  }
                >
                  {t("settings.disconnect")}
                </Button>
              </div>
            )
          }
          open={!!openTiles["integration-steam"]}
          onToggle={() => toggleTile("integration-steam")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integration.steam") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integration.steam") })}
        >
          {/* API-key + SteamID64 paste-in flow (only when disconnected) */}
          {!steam.steamAuth.isAuthenticated && steam.steamAuthReady && (
            <div className="integration-tile-form">
              <label className="settings-control">
                <div className="settings-label-row">
                  <span className="settings-label">{t("settings.label.steamApiKey")}</span>
                  <a
                    href="https://steamcommunity.com/dev/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="settings-link"
                  >
                    {t("settingsPage.getApiKey")}
                  </a>
                </div>
                <input
                  type="password"
                  className="settings-input"
                  value={steam.steamApiKey}
                  onChange={(e) => {
                    steam.setSteamApiKey(e.target.value);
                  }}
                  autoComplete="off"
                  placeholder={
                    steam.hasApiKey && !steam.steamApiKey
                      ? t("settings.steamApiKeySavedPlaceholder")
                      : t("settingsPage.steamApiKey")
                  }
                  disabled={steam.isSteamLoggingIn}
                />
              </label>
              <label className="settings-control">
                <div className="settings-label-row">
                  <span className="settings-label">{t("settings.label.steamId")}</span>
                  <a
                    href="https://steamid.pro/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="settings-link"
                  >
                    {t("settingsPage.findSteamId")}
                  </a>
                </div>
                <input
                  type="text"
                  className="settings-input"
                  value={steam.steamId}
                  onChange={(e) => {
                    steam.setSteamId(e.target.value);
                    localStorage.setItem("gamelib-steam-steamid", e.target.value);
                  }}
                  autoComplete="off"
                  inputMode="numeric"
                  pattern="[0-9]{17}"
                  placeholder={t("settingsPage.steamIdHint")}
                  disabled={steam.isSteamLoggingIn}
                />
              </label>
            </div>
          )}

          {steam.steamAuth.isAuthenticated && (
            <div className="settings-toggles-group">
              <p className="settings-toggles-group-title">{t("settingsPage.syncBehaviour")}</p>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={steam.steamSettings.autoSyncOnLaunch}
                  onChange={(e) => {
                    const u = { ...steam.steamSettings, autoSyncOnLaunch: e.target.checked };
                    steam.setSteamSettings(u);
                    localStorage.setItem("gamelib-steam-settings", JSON.stringify(u));
                  }}
                />
                <span>{t("settingsPage.autoSyncLaunch")}</span>
              </label>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={steam.steamSettings.syncPlaytime}
                  onChange={(e) => {
                    const u = { ...steam.steamSettings, syncPlaytime: e.target.checked };
                    steam.setSteamSettings(u);
                    localStorage.setItem("gamelib-steam-settings", JSON.stringify(u));
                  }}
                />
                <span>{t("settingsPage.syncPlaytime")}</span>
              </label>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={steam.steamSettings.syncAchievements}
                  onChange={(e) => {
                    const u = { ...steam.steamSettings, syncAchievements: e.target.checked };
                    steam.setSteamSettings(u);
                    localStorage.setItem("gamelib-steam-settings", JSON.stringify(u));
                  }}
                />
                <div className="settings-checkbox-text">
                  <span className="settings-checkbox-title">{t("settingsPage.syncAchievements")}</span>
                  <span className="settings-checkbox-desc">{t("settingsPage.syncAchievementsHint")}</span>
                </div>
              </label>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={steam.steamSettings.syncFamilySharing}
                  onChange={(e) => {
                    const u = { ...steam.steamSettings, syncFamilySharing: e.target.checked };
                    steam.setSteamSettings(u);
                    localStorage.setItem("gamelib-steam-settings", JSON.stringify(u));
                  }}
                />
                <div className="settings-checkbox-text">
                  <span className="settings-checkbox-title">{t("settingsPage.syncFamilySharing")}</span>
                  <span className="settings-checkbox-desc">{t("settingsPage.syncFamilySharingHint")}</span>
                </div>
              </label>
              <label className="settings-checkbox-label settings-checkbox-label--disabled">
                <input type="checkbox" checked disabled />
                <span>{t("settingsPage.igdbAutoLoad")}</span>
              </label>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={steamAutoDetect}
                  onChange={(e) => {
                    setSteamAutoDetect(e.target.checked);
                  }}
                />
                <span>{t("settingsPage.detectNewSteam")}</span>
              </label>
              <PersistedToggle
                label={t("settings.integrations.includeInAutosync")}
                storageKey="gamelib-autosync-include-steam"
                defaultValue
              />

              {steam.familyGroup && (
                <div className="steam-family-group-section">
                  <div className="steam-family-group-header">
                    <div className="steam-family-group-title">
                      <span className="steam-family-group-title__icon">
                        <IconFamily size={16} />
                      </span>
                      <span>
                        {t("dlc.familyGroupName", { name: steam.familyGroup.name })}
                      </span>
                    </div>
                    <span className="dlc-badge dlc-badge--owned">
                      {t("dlc.familyMembersCount", { count: steam.familyGroup.members.length })}
                    </span>
                  </div>
                  <div className="steam-family-members-grid">
                    {steam.familyGroup.members.map((member) => (
                      <div
                        key={member.steamId}
                        className={`steam-family-member-card ${
                          member.isCurrentUser ? "steam-family-member-card--current" : ""
                        }`}
                      >
                        {member.avatarUrl ? (
                          <img
                            src={member.avatarUrl}
                            alt={member.personaName || member.steamId}
                            className="steam-family-member-card__avatar"
                          />
                        ) : (
                          <div className="steam-family-member-card__avatar" style={{ background: "var(--color-accent)" }} />
                        )}
                        <div className="steam-family-member-card__info">
                          <span className="steam-family-member-card__name">
                            {member.personaName ||
                              t("settings.steamIdValue", {
                                id: member.accountId,
                              })}
                          </span>
                          <span className="steam-family-member-card__badge">
                            {member.isCurrentUser
                              ? t("dlc.you")
                              : member.role === 1
                              ? t("dlc.familyAdult")
                              : t("dlc.familyChild")}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </IntegrationTile>

        {/* ── Epic Games ── */}
        <IntegrationTile
          brand="epic"
          id="integration-epic"
          helpArticle="epic" helpHeading="authorization-flow"
          icon={<EpicIcon />}
          name={t("settings.integration.epicGames")}
          description={t("settingsPage.epicIntegration")}
          connected={epic.epicAuth.isAuthenticated}
          badgeLabel={t("settingsPage.connected")}
          username={epic.epicAuth.displayName}
          lastSyncSec={epicLastSync > 0 ? epicLastSync : undefined}
          lastResult={epicResult}
          health={healthFor(epic.epicAuth.isAuthenticated, epicResult, epicAutosync, Boolean(epic.epicStaleSession))}
          autosyncStatus={epicAutosync}
          linkedSubtext={linkedSubtextFor("Epic")}
          syncing={epic.isEpicSyncing}
          status={
            epic.epicAuth.isAuthenticated ? (
              <div className="auth-status">
                {t("settingsPage.connected")}
                {epic.epicAuth.displayName ? ` ${t("settings.integrations.connectedAs", { name: epic.epicAuth.displayName })}` : ""}
                {epic.epicAuth.accountId ? ` (${t("settings.integrations.idValue", { id: `${epic.epicAuth.accountId.slice(0, 8)}…` })})` : ""}
              </div>
            ) : (
              <p className="connect-prompt">{t("settingsPage.epicConnectPrompt")}</p>
            )
          }
          actions={
            <>
              {epic.epicAuth.isAuthenticated ? (
                <Button variant="primary" onClick={() => void epic.handleEpicSync()} isLoading={epic.isEpicSyncing}>
                  {t("settings.integrations.syncLibrary")}
                </Button>
              ) : (
                <Button variant="primary" onClick={epic.handleEpicLogin} isLoading={epic.isEpicLoggingIn}>
                  {t("settings.integrations.connectEpic")}
                </Button>
              )}
              {removeGamesButton("Epic")}
            </>
          }
          result={
            epic.lastStatus && (
              <SyncResultBanner
                status={epic.lastStatus}
                summary={
                  <>
                    {t("settings.sync.importedOk", {
                      games: epic.lastStatus.games ?? 0,
                      extra: (epic.lastStatus.skipped ?? 0) > 0
                        ? t("settings.sync.skipped", { count: epic.lastStatus.skipped })
                        : "",
                    })}
                    {linkedThisSyncSuffix(
                      (epic.epicSyncResult as unknown as { linkedCount?: number } | null)
                        ?.linkedCount,
                    )}
                  </>
                }
                onRetry={() => void epic.handleEpicSync()}
                onReconnect={() =>
                  epic.epicStaleSession
                    ? void epic.handleEpicRecover()
                    : void epic.handleEpicLogin()
                }
              />
            )
          }
          lastSync={
            epicLastSync > 0 ? (
              <p className="sync-result-time">
                {t("settingsPage.lastSync", { time: formatDateTime(epicLastSync * 1000, language) })}{syncTimesDisagree(epic.epicAuth.lastSync, epic.lastStatus) ? ` ${t("settings.integrations.staleSyncHint")}` : ""}
              </p>
            ) : undefined
          }
          progress={epic.syncProgress}
          onCancelSync={() => void epic.cancelSync()}
          dangerZone={
            epic.epicAuth.isAuthenticated && (
              <div className="danger-zone">
                <p className="danger-zone-text">{t("settingsPage.disconnectEpic")}</p>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    confirmDisconnect("settings.integrations.confirmRemove.epic", () => {
                      void epic.disconnectEpic();
                    })
                  }
                >
                  {t("settings.disconnect")}
                </Button>
              </div>
            )
          }
          open={!!openTiles["integration-epic"]}
          onToggle={() => toggleTile("integration-epic")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integration.epicGames") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integration.epicGames") })}
        >
          {epic.epicStaleSession && (
            <div className="epic-stale-banner">
              <p className="epic-stale-banner-text">{t("settingsPage.epicStaleBanner")}</p>
              <Button size="sm" variant="primary" onClick={epic.handleEpicRecover} isLoading={epic.isEpicRecovering}>
                {t("settings.integrations.reconnectToken")}
              </Button>
            </div>
          )}
          <div className="humble-settings-grid">
            <PersistedToggle
              label={t("settings.integrations.syncPlaytime")}
              storageKey="gamelib-epic-sync-playtime"
              defaultValue
            />
            <PersistedToggle
              label={t("settings.integrations.syncAchievements")}
              storageKey="gamelib-epic-sync-achievements"
            />
            <PersistedToggle
              label={t("settings.integrations.autosyncOnLaunch")}
              storageKey="gamelib-epic-autosync-launch"
            />
            <PersistedToggle
              label={t("settings.integrations.uploadPlaytime")}
              storageKey="gamelib-epic-upload-playtime"
            />
            <PersistedToggle
              label={t("settings.integrations.includeInAutosync")}
              storageKey="gamelib-autosync-include-epic"
              defaultValue
            />
          </div>
        </IntegrationTile>

        {/* ── GOG Galaxy ── */}
        <IntegrationTile
          brand="gog"
          id="integration-gog"
          helpArticle="gog" helpHeading="connecting-gog"
          icon={<GogIcon />}
          name={t("settings.integration.gogGalaxy")}
          description={t("settingsPage.gogIntegration")}
          connected={gog.gogAuth.isAuthenticated}
          badgeLabel={t("settingsPage.connected")}
          username={gog.gogAuth.username}
          lastSyncSec={gogLastSync > 0 ? gogLastSync : undefined}
          lastResult={gogResult}
          health={healthFor(gog.gogAuth.isAuthenticated, gogResult, gogAutosync)}
          autosyncStatus={gogAutosync}
          linkedSubtext={linkedSubtextFor("GOG")}
          syncing={gog.isGogSyncing}
          status={
            gog.gogAuth.isAuthenticated ? (
              <div className="auth-status">
                {t("settingsPage.connected")}
                {gog.gogAuth.username ? ` ${t("settings.integrations.connectedAs", { name: gog.gogAuth.username })}` : ""}
                {gog.gogAuth.userId ? ` (${t("settings.integrations.idValue", { id: gog.gogAuth.userId })})` : ""}
              </div>
            ) : (
              <p className="connect-prompt">{t("settingsPage.gogConnectPrompt")}</p>
            )
          }
          note={t("settingsPage.gogAuthNote")}
          actions={
            <>
              {gog.gogAuth.isAuthenticated ? (
                <Button variant="primary" onClick={() => void gog.handleGogSync()} isLoading={gog.isGogSyncing}>
                  {t("settings.integrations.syncLibrary")}
                </Button>
              ) : (
                <Button variant="primary" onClick={gog.handleGogLogin} isLoading={gog.isGogLoggingIn}>
                  {t("settings.integrations.connectGog")}
                </Button>
              )}
              {removeGamesButton("GOG")}
            </>
          }
          result={
            gog.lastStatus && (
              <SyncResultBanner
                status={gog.lastStatus}
                summary={
                  <>
                    {t("settings.sync.importedOk", {
                      games: gog.lastStatus.games ?? 0,
                      extra: (gog.lastStatus.skipped ?? 0) > 0
                        ? t("settings.sync.skipped", { count: gog.lastStatus.skipped })
                        : gog.lastStatus.warnings.length > 0
                          ? t("settings.sync.warnings", { count: gog.lastStatus.warnings.length })
                          : "",
                    })}
                    {linkedThisSyncSuffix(
                      (gog.gogSyncResult as unknown as { linkedCount?: number } | null)
                        ?.linkedCount,
                    )}
                  </>
                }
                onRetry={() => void gog.handleGogSync()}
                onReconnect={() => void gog.handleGogLogin()}
              />
            )
          }
          lastSync={
            gogLastSync > 0 ? (
              <p className="sync-result-time">
                {t("settingsPage.lastSync", { time: formatDateTime(gogLastSync * 1000, language) })}{syncTimesDisagree(gog.gogAuth.lastSync, gog.lastStatus) ? ` ${t("settings.integrations.staleSyncHint")}` : ""}
              </p>
            ) : undefined
          }
          progress={gog.syncProgress}
          onCancelSync={() => void gog.cancelSync()}
          dangerZone={
            gog.gogAuth.isAuthenticated && (
              <div className="danger-zone">
                <p className="danger-zone-text">{t("settingsPage.disconnectGog")}</p>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    confirmDisconnect("settings.integrations.confirmRemove.gog", () => {
                      void gog.disconnectGog();
                    })
                  }
                >
                  {t("settings.disconnect")}
                </Button>
              </div>
            )
          }
          open={!!openTiles["integration-gog"]}
          onToggle={() => toggleTile("integration-gog")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integration.gogGalaxy") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integration.gogGalaxy") })}
        >
          <div className="humble-settings-grid">
            <PersistedToggle
              label={t("settings.integrations.syncPlaytime")}
              storageKey="gamelib-gog-sync-playtime"
              defaultValue
            />
            <PersistedToggle
              label={t("settings.integrations.syncAchievements")}
              storageKey="gamelib-gog-sync-achievements"
            />
            <PersistedToggle
              label={t("settings.integrations.autosyncOnLaunch")}
              storageKey="gamelib-gog-autosync-launch"
            />
            <PersistedToggle
              label={t("settings.integrations.uploadPlaytime")}
              storageKey="gamelib-gog-upload-playtime"
            />
            <PersistedToggle
              label={t("settings.integrations.includeInAutosync")}
              storageKey="gamelib-autosync-include-gog"
              defaultValue
            />
          </div>
        </IntegrationTile>

        {/* ── Humble Bundle ── */}
        <IntegrationTile
          brand="humble"
          id="integration-humble"
          helpArticle="humble" helpHeading="connecting-humble"
          icon={<HumbleIcon />}
          name={t("settings.integration.humbleBundle")}
          description={t("settingsPage.humbleIntegration")}
          connected={humble.humbleAuth.isAuthenticated}
          badgeLabel={t("settingsPage.connected")}
          username={humble.humbleAuth.username}
          lastSyncSec={humble.humbleAuth.lastSync ?? undefined}
          lastResult={humbleResult}
          health={healthFor(humble.humbleAuth.isAuthenticated, humbleResult, humbleAutosync)}
          autosyncStatus={humbleAutosync}
          linkedSubtext={linkedSubtextFor("Humble")}
          syncing={humble.isHumbleSyncing}
          status={
            humble.humbleAuth.isAuthenticated ? (
              <div className="auth-status">
                {t("settingsPage.connected")}
                {humble.humbleAuth.username ? ` ${t("settings.integrations.connectedAs", { name: humble.humbleAuth.username })}` : ""}
              </div>
            ) : (
              <p className="connect-prompt">{t("settingsPage.humbleConnectPrompt")}</p>
            )
          }
          note={t("settingsPage.humbleAuthNote")}
          actions={
            <>
              {humble.humbleAuth.isAuthenticated ? (
                <Button variant="primary" onClick={humble.handleHumbleSync} isLoading={humble.isHumbleSyncing}>
                  {t("settings.integrations.syncLibrary")}
                </Button>
              ) : (
                <Button variant="primary" onClick={humble.handleHumbleLogin} isLoading={humble.isHumbleLoggingIn}>
                  {t("settings.integrations.connectHumble")}
                </Button>
              )}
              {removeGamesButton("Humble")}
            </>
          }
          result={
            humble.humbleSyncResult && (
              <div className={`sync-result ${humble.humbleSyncResult.success ? "success" : "error"}`}>
                <span>
                  {humble.humbleSyncResult.success
                    ? `✓ ${t("settings.sync.importedOk", {
                        games: humble.humbleSyncResult.gamesImported,
                        extra: humble.humbleSyncResult.errors.length > 0
                          ? t("settings.sync.warnings", { count: humble.humbleSyncResult.errors.length })
                          : "",
                      })}`
                    : `✗ ${humble.humbleSyncResult.errors?.[0] || t("settings.sync.failed")}`}
                </span>
                {!humble.humbleSyncResult.success && (
                  <Button variant="secondary" size="sm" onClick={() => void humble.handleHumbleSync()}>
                    {t("common.retry")}
                  </Button>
                )}
              </div>
            )
          }
          lastSync={
            humble.humbleAuth.lastSync ? (
              <p className="sync-result-time">
                {t("settingsPage.lastSync", { time: formatDateTime(humble.humbleAuth.lastSync * 1000, language) })}
              </p>
            ) : undefined
          }
          dangerZone={
            humble.humbleAuth.isAuthenticated && (
              <div className="danger-zone">
                <p className="danger-zone-text">{t("settingsPage.disconnectHumble")}</p>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() =>
                    confirmDisconnect("settings.integrations.confirmRemove.humble", () => {
                      void humble.disconnectHumble();
                    })
                  }
                >
                  {t("settings.disconnect")}
                </Button>
              </div>
            )
          }
          open={!!openTiles["integration-humble"]}
          onToggle={() => toggleTile("integration-humble")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integration.humbleBundle") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integration.humbleBundle") })}
        >
          <div className="humble-settings-grid">
            <HumbleToggle
              label={t("settingsPage.humbleToggleGeneralLib")}
              hint={t("settingsPage.humbleToggleGeneralLibHint")}
              checked={humble.humbleSettings.importGeneralLibrary}
              disabled={!humble.humbleAuth.isAuthenticated}
              onChange={(v) => humble.updateHumbleSetting("importGeneralLibrary", v)}
            />
            <HumbleToggle
              label={t("settingsPage.humbleToggleGameExtras")}
              hint={t("settingsPage.humbleToggleGameExtrasHint")}
              checked={humble.humbleSettings.importGameExtras}
              disabled={!humble.humbleAuth.isAuthenticated}
              onChange={(v) => humble.updateHumbleSetting("importGameExtras", v)}
            />
            <HumbleToggle
              label={t("settingsPage.humbleToggleTrove")}
              hint={t("settingsPage.humbleToggleTroveHint")}
              checked={humble.humbleSettings.importTroveGames}
              disabled={!humble.humbleAuth.isAuthenticated}
              onChange={(v) => humble.updateHumbleSetting("importTroveGames", v)}
            />
            <HumbleToggle
              label={t("settingsPage.humbleToggleIgnoreThirdParty")}
              hint={t("settingsPage.humbleToggleIgnoreThirdPartyHint")}
              checked={humble.humbleSettings.ignoreThirdPartyStoreGames}
              disabled={!humble.humbleAuth.isAuthenticated}
              onChange={(v) => humble.updateHumbleSetting("ignoreThirdPartyStoreGames", v)}
            />
            <HumbleToggle
              label={t("settingsPage.humbleToggleThirdPartyDrmFree")}
              hint={t("settingsPage.humbleToggleThirdPartyDrmFreeHint")}
              checked={humble.humbleSettings.importThirdPartyDrmFree}
              disabled={!humble.humbleAuth.isAuthenticated}
              onChange={(v) => humble.updateHumbleSetting("importThirdPartyDrmFree", v)}
            />
            <HumbleToggle
              label={t("settingsPage.humbleToggleLaunchApp")}
              hint={t("settingsPage.humbleToggleLaunchAppHint")}
              checked={humble.humbleSettings.launchViaHumbleApp}
              disabled={!humble.humbleAuth.isAuthenticated}
              onChange={(v) => humble.updateHumbleSetting("launchViaHumbleApp", v)}
            />
            <PersistedToggle
              label={t("settings.integrations.includeInAutosync")}
              storageKey="gamelib-autosync-include-humble"
              defaultValue
              disabled={!humble.humbleAuth.isAuthenticated}
            />
          </div>
        </IntegrationTile>
        </SettingsCategory>

        {/* ── Local launchers — account-less registry scans ── */}
        <SettingsCategory
          icon={<RockstarIcon />}
          title={t("settings.integrations.categoryLaunchers")}
          open={!!openCats["launchers"]}
          onToggle={() => toggleCategory("launchers")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integrations.categoryLaunchers") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integrations.categoryLaunchers") })}
        >
        {/* ── Rockstar Games Launcher ── */}
        <IntegrationTile
          brand="rockstar"
          id="integration-rockstar"
          helpArticle="other-stores"
          icon={<RockstarIcon />}
          name={t("settings.integration.rockstarGamesLauncher")}
          description={t("settings.rockstar.desc")}
          connected={rockstar.rockstarClient.clientInstalled}
          badgeLabel={t("settings.integration.detected")}
          lastSyncSec={rockstar.rockstarSyncResult?.lastSync || undefined}
          lastResult={rockstarResult}
          health={healthFor(rockstar.rockstarClient.clientInstalled, rockstarResult, rockstarAutosync)}
          autosyncStatus={rockstarAutosync}
          linkedSubtext={linkedSubtextFor("Rockstar")}
          syncing={rockstar.isRockstarSyncing}
          status={
            rockstar.rockstarClient.clientInstalled ? (
              <div className="auth-status">
                {t("settings.rockstar.detected")}
                {rockstar.rockstarClient.clientPath
                  ? t("settings.integrations.detectedAt", { path: rockstar.rockstarClient.clientPath })
                  : ""}
              </div>
            ) : (
              <p className="connect-prompt">{t("settings.rockstar.notInstalled")}</p>
            )
          }
          note={t("settings.rockstar.localNote")}
          actions={
            <>
              <Button variant="primary" onClick={rockstar.handleRockstarSync} isLoading={rockstar.isRockstarSyncing}>
                {t("settings.rockstar.scanBtn")}
              </Button>
              {removeGamesButton("Rockstar")}
            </>
          }
          result={
            rockstar.rockstarSyncResult && (
              <div className={`sync-result ${rockstar.rockstarSyncResult.success ? "success" : "error"}`}>
                <span>
                  {rockstar.rockstarSyncResult.success
                    ? `✓ ${t("settings.sync.scannedOk", {
                        games: rockstar.rockstarSyncResult.gamesImported,
                        extra: rockstar.rockstarSyncResult.errors.length > 0
                          ? t("settings.sync.warnings", { count: rockstar.rockstarSyncResult.errors.length })
                          : "",
                      })}`
                    : `✗ ${rockstar.rockstarSyncResult.errors?.[0] || t("settings.scan.failed")}`}
                </span>
                {!rockstar.rockstarSyncResult.success && (
                  <Button variant="secondary" size="sm" onClick={() => void rockstar.handleRockstarSync()}>
                    {t("common.retry")}
                  </Button>
                )}
              </div>
            )
          }
          lastSync={
            rockstar.rockstarSyncResult?.lastSync ? (
              <p className="sync-result-time">
                {t("settingsPage.lastScan", { time: formatDateTime(rockstar.rockstarSyncResult.lastSync * 1000, language) })}
              </p>
            ) : undefined
          }
          open={!!openTiles["integration-rockstar"]}
          onToggle={() => toggleTile("integration-rockstar")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integration.rockstarGamesLauncher") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integration.rockstarGamesLauncher") })}
        >
          <div className="humble-settings-grid">
            <PersistedToggle
              label={t("settings.integrations.includeInAutosync")}
              storageKey="gamelib-autosync-include-rockstar"
              defaultValue
            />
          </div>
        </IntegrationTile>

        {/* ── Ubisoft Connect (Uplay) ── */}
        <IntegrationTile
          brand="uplay"
          id="integration-uplay"
          helpArticle="other-stores"
          icon={<UplayIcon />}
          name={t("settings.integration.ubisoftConnect")}
          description={t("settings.ubisoft.desc")}
          connected={uplay.uplayClient.clientInstalled}
          badgeLabel={t("settings.integration.detected")}
          lastSyncSec={uplay.uplaySyncResult?.lastSync || undefined}
          lastResult={uplayResult}
          health={healthFor(uplay.uplayClient.clientInstalled, uplayResult, uplayAutosync)}
          autosyncStatus={uplayAutosync}
          linkedSubtext={linkedSubtextFor("Ubisoft")}
          syncing={uplay.isUplaySyncing}
          status={
            uplay.uplayClient.clientInstalled ? (
              <div className="auth-status">
                {t("settings.ubisoft.detected")}
                {uplay.uplayClient.clientPath
                  ? ` ${t("settings.integrations.detectedAt", { path: uplay.uplayClient.clientPath })}`
                  : ""}
              </div>
            ) : (
              <p className="connect-prompt">{t("settings.ubisoft.notInstalled")}</p>
            )
          }
          note={t("settings.ubisoft.localNote")}
          actions={
            <>
              <Button variant="primary" onClick={uplay.handleUplaySync} isLoading={uplay.isUplaySyncing}>
                {t("settings.ubisoft.syncBtn")}
              </Button>
              {removeGamesButton("Ubisoft")}
            </>
          }
          result={
            uplay.uplaySyncResult && (
              <div className={`sync-result ${uplay.uplaySyncResult.success ? "success" : "error"}`}>
                <span>
                  {uplay.uplaySyncResult.success
                    ? `✓ ${t("settings.sync.scannedOk", {
                        games: uplay.uplaySyncResult.gamesImported,
                        extra: uplay.uplaySyncResult.errors.length > 0
                          ? t("settings.sync.warnings", { count: uplay.uplaySyncResult.errors.length })
                          : "",
                      })}`
                    : `✗ ${uplay.uplaySyncResult.errors?.[0] || t("settings.sync.failed")}`}
                </span>
                {!uplay.uplaySyncResult.success && (
                  <Button variant="secondary" size="sm" onClick={() => void uplay.handleUplaySync()}>
                    {t("common.retry")}
                  </Button>
                )}
              </div>
            )
          }
          lastSync={
            uplay.uplaySyncResult?.lastSync ? (
              <p className="sync-result-time">
                {t("settingsPage.lastSync", { time: formatDateTime(uplay.uplaySyncResult.lastSync * 1000, language) })}
              </p>
            ) : undefined
          }
          open={!!openTiles["integration-uplay"]}
          onToggle={() => toggleTile("integration-uplay")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integration.ubisoftConnect") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integration.ubisoftConnect") })}
        >
          <div className="humble-settings-grid">
            <UplayToggle
              label={t("settings.integrations.uplay.importInstalled")}
              hint={t("settings.integrations.uplay.importInstalledHint")}
              checked={uplay.uplaySettings.importInstalledGames}
              onChange={(v) => uplay.updateUplaySetting("importInstalledGames", v)}
            />
            <UplayToggle
              label={t("settings.integrations.uplay.importUninstalled")}
              hint={t("settings.integrations.uplay.importUninstalledHint")}
              checked={uplay.uplaySettings.importUninstalledGames}
              onChange={(v) => uplay.updateUplaySetting("importUninstalledGames", v)}
            />
            <PersistedToggle
              label={t("settings.integrations.includeInAutosync")}
              storageKey="gamelib-autosync-include-uplay"
              defaultValue
            />
          </div>
        </IntegrationTile>
        </SettingsCategory>

        {/* ── Beta stores — experimental, WebView-login integrations ── */}
        <SettingsCategory
          icon={<BattleNetIcon />}
          title={t("settings.integrations.categoryBeta")}
          desc={t("settings.beta.desc")}
          open={!!openCats["beta"]}
          onToggle={() => toggleCategory("beta")}
          expandLabel={t("settings.aria.expand", { name: t("settings.integrations.categoryBeta") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.integrations.categoryBeta") })}
        >
          <BetaIntegrationTile
            id="integration-battlenet"
            brand="battlenet"
            icon={<BattleNetIcon />}
            storeName={t("settings.integration.battleNet")}
            integration={battlenet}
            available={isBetaIntegrationAvailable("battlenet")}
            hasImportedGames={platformGameCount("Battle.net") > 0}
            removeCount={platformGameCount("Battle.net")}
            open={!!openTiles["integration-battlenet"]}
            onToggle={() => toggleTile("integration-battlenet")}
            onRemoveGames={() => confirmRemoveGames("Battle.net")}
            onConfirmDisconnect={() =>
              confirmBetaDisconnect(t("settings.integration.battleNet"), () => {
                void battlenet.disconnect();
              })
            }
          />
          <BetaIntegrationTile
            id="integration-ea"
            brand="ea"
            icon={<EAIcon />}
            storeName={t("settings.integration.ea")}
            integration={ea}
            available={isBetaIntegrationAvailable("ea")}
            hasImportedGames={platformGameCount("EA") > 0}
            removeCount={platformGameCount("EA")}
            open={!!openTiles["integration-ea"]}
            onToggle={() => toggleTile("integration-ea")}
            onRemoveGames={() => confirmRemoveGames("EA")}
            onConfirmDisconnect={() =>
              confirmBetaDisconnect(t("settings.integration.ea"), () => {
                void ea.disconnect();
              })
            }
          />
          <BetaIntegrationTile
            id="integration-xbox"
            brand="xbox"
            icon={<XboxIcon />}
            storeName={t("settings.integration.xbox")}
            integration={xbox}
            available={isBetaIntegrationAvailable("xbox")}
            hasImportedGames={platformGameCount("Xbox") > 0}
            removeCount={platformGameCount("Xbox")}
            open={!!openTiles["integration-xbox"]}
            onToggle={() => toggleTile("integration-xbox")}
            onRemoveGames={() => confirmRemoveGames("Xbox")}
            onConfirmDisconnect={() =>
              confirmBetaDisconnect(t("settings.integration.xbox"), () => {
                void xbox.disconnect();
              })
            }
          />
          <BetaIntegrationTile
            id="integration-itch"
            brand="itch"
            icon={<ItchIcon />}
            storeName={t("settings.integration.itch")}
            integration={itch}
            available={isBetaIntegrationAvailable("itch")}
            hasImportedGames={platformGameCount("itch.io") > 0}
            removeCount={platformGameCount("itch.io")}
            open={!!openTiles["integration-itch"]}
            onToggle={() => toggleTile("integration-itch")}
            onRemoveGames={() => confirmRemoveGames("itch.io")}
            onConfirmDisconnect={() =>
              confirmBetaDisconnect(t("settings.integration.itch"), () => {
                void itch.disconnect();
              })
            }
          />
        </SettingsCategory>

        {!accountsOnly && (
          <>
        {/* ── Mods & community — mod site API keys ── */}
        <SettingsCategory
          id="section-mods"
          helpArticle="mods-discover"
          advanced
          icon={<ModsIcon />}
          title={t("settings.mods.title")}
          desc={t("settings.mods.desc")}
          open={!!openCats["mods"]}
          onToggle={() => toggleCategory("mods")}
          expandLabel={t("settings.aria.expand", { name: t("settings.mods.title") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.mods.title") })}
        >
          <ModSitesSettings />
        </SettingsCategory>

        {/* ── Achievements — emulated / local game achievements ── */}
        <SettingsCategory
          id="section-retro"
          helpArticle="retroachievements"
          advanced
          icon={<RetroIcon />}
          title={t("settings.retro.title")}
          desc={t("settings.retro.desc")}
          open={!!openCats["achievements"]}
          onToggle={() => toggleCategory("achievements")}
          expandLabel={t("settings.aria.expand", { name: t("settings.retro.title") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.retro.title") })}
        >
        <div className="retro-settings">
          <div className="retro-card">
            <div className="retro-field-grid">
              <label className="settings-control">
                <span className="settings-label">{t("settings.retro.username")}</span>
                <input
                  type="text"
                  className="settings-input"
                  value={retro.username}
                  onChange={(e) => setRetro((p) => ({ ...p, username: e.target.value }))}
                  autoComplete="off"
                  placeholder={t("settings.retro.usernamePlaceholder")}
                  disabled={retro.saving}
                />
              </label>
              <label className="settings-control">
                <div className="settings-label-row">
                  <span className="settings-label">{t("settings.retro.apiKey")}</span>
                  <a
                    href="https://retroachievements.org/settings"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="settings-link"
                  >
                    {t("settings.retro.getKey")}
                  </a>
                </div>
                <div className="settings-input-group">
                  <input
                    type="password"
                    className="settings-input"
                    value={retro.apiKey}
                    onChange={(e) => setRetro((p) => ({ ...p, apiKey: e.target.value }))}
                    autoComplete="new-password"
                    placeholder={t("settings.retro.apiKeyPlaceholder")}
                    disabled={retro.saving}
                  />
                  {retro.hasApiKey && (
                    <span className="retro-key-saved">{t("settings.retro.keySaved")}</span>
                  )}
                </div>
                <p className="settings-helper-text">{t("settings.retro.apiKeyHint")}</p>
              </label>
            </div>

            <label className="settings-checkbox-label retro-toggle">
              <input
                type="checkbox"
                checked={retro.enabled}
                onChange={(e) => setRetro((p) => ({ ...p, enabled: e.target.checked }))}
                disabled={retro.saving}
              />
              <div className="settings-checkbox-text">
                <span className="settings-checkbox-title">{t("settings.retro.enabled")}</span>
                <span className="settings-checkbox-desc">{t("settings.retro.enabledDesc")}</span>
              </div>
            </label>
          </div>

          <div className="retro-card">
            <div className="retro-card-head">
              <span className="retro-card-title">{t("settings.retro.consoleMap")}</span>
              <p className="settings-helper-text">{t("settings.retro.consoleMapDesc")}</p>
            </div>

            {retro.loading ? (
              <p className="settings-helper-text">{t("common.loading")}</p>
            ) : retro.consoles.length === 0 ? (
              <p className="retro-empty">{t("settings.retro.noConsoles")}</p>
            ) : (
              <>
                <div className="retro-map-head" aria-hidden>
                  <span>{t("settings.retro.platform")}</span>
                  <span>{t("settings.retro.console")}</span>
                  <span />
                </div>
                {retro.consoleMap.map((row, i) => (
                  <div className="retro-map-row" key={i}>
                    <input
                      type="text"
                      className="settings-input retro-map-platform"
                      value={row.platform}
                      onChange={(e) =>
                        setRetro((p) => {
                          const consoleMap = [...p.consoleMap];
                          consoleMap[i] = { ...consoleMap[i], platform: e.target.value };
                          return { ...p, consoleMap };
                        })
                      }
                      placeholder={t("settings.retro.platformPlaceholder")}
                      disabled={retro.saving}
                    />
                    <select
                      className="settings-select retro-map-console"
                      value={row.consoleId}
                      onChange={(e) =>
                        setRetro((p) => {
                          const consoleMap = [...p.consoleMap];
                          consoleMap[i] = { ...consoleMap[i], consoleId: Number(e.target.value) };
                          return { ...p, consoleMap };
                        })
                      }
                      aria-label={t("settings.retro.console")}
                      disabled={retro.saving}
                    >
                      {retro.consoles.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="retro-map-remove"
                      onClick={() =>
                        setRetro((p) => ({
                          ...p,
                          consoleMap: p.consoleMap.filter((_, idx) => idx !== i),
                        }))
                      }
                      aria-label={t("settings.retro.removeMapping")}
                      disabled={retro.saving}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="14" height="14">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="retro-map-add"
                  onClick={() =>
                    setRetro((p) => ({
                      ...p,
                      consoleMap: [
                        ...p.consoleMap,
                        { platform: "", consoleId: p.consoles[0]?.id ?? 0 },
                      ],
                    }))
                  }
                  disabled={retro.saving || retro.consoles.length === 0}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="14" height="14">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                  {t("settings.retro.addMapping")}
                </button>
              </>
            )}
          </div>

          <div className="retro-settings-actions">
            <Button
              variant="primary"
              onClick={handleRetroSave}
              isLoading={retro.saving}
              disabled={retro.loading}
            >
              {t("common.save")}
            </Button>
          </div>
        </div>
        </SettingsCategory>

        {/* ── Sync & data preferences (across vendors) ── */}
        <SettingsCategory
          id="section-datasync"
          advanced
          icon={<IntegrationsIcon />}
          title={t("settings.section.dataSync")}
          desc={t("settings.dataSync.desc")}
          open={!!openCats["sync"]}
          onToggle={() => toggleCategory("sync")}
          expandLabel={t("settings.aria.expand", { name: t("settings.section.dataSync") })}
          collapseLabel={t("settings.aria.collapse", { name: t("settings.section.dataSync") })}
        >
        <div className="settings-data-panel">
          {/* Auto-sync interval + link mode live in the overview controls. */}
          <div className="settings-data-row">
            <div className="settings-data-row-text">
              <span className="settings-data-row-title">
                {t("settings.integrations.exclusionsTitle")} ({exclusions.length})
              </span>
              <details className="integration-exclusions-details">
                <summary>{t("settings.integrations.exclusionsTitle")}</summary>
                {exclusions.length === 0 ? (
                  <p className="integration-exclusions-empty">—</p>
                ) : (
                  <ul className="integration-exclusions-list">
                    {exclusions.map((entry) => {
                      const gameName = exclusionGameName(entry);
                      return (
                        <li
                          key={`${entry.store}-${entry.storeId}`}
                          className="integration-exclusions-item"
                        >
                          <span className="integration-exclusions-item-text">
                            {entry.store}: {entry.storeId}
                            {gameName ? ` — ${gameName}` : ""}
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => removeExclusion(entry)}
                          >
                            {t("common.remove")}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </details>
            </div>
          </div>

          <div className="settings-data-row">
            <div className="settings-data-row-text">
              <span className="settings-data-row-title">
                {t("settings.label.historyRetention")}
              </span>
              <span className="settings-data-row-desc">
                {t("settings.historyRetention.desc")}
              </span>
            </div>
            <select
              className="settings-select settings-data-row-select"
              value={historyCapDays}
              onChange={(e) => {
                const raw = parseInt(e.target.value, 10);
                const next = (raw === 7 || raw === 30 ? raw : 1) as 1 | 7 | 30;
                setHistoryCapDays(next);
                showToast(
                  next === 1
                    ? t("settings.history.rollsOffOneDay")
                    : next === 7
                    ? t("settings.history.rollsOffOneWeek")
                    : t("settings.history.rollsOffOneMonth"),
                  "info",
                );
              }}
              aria-label={t("settings.label.historyRetention")}
            >
              <option value={1}>{t("settingsPage.retention1Day")}</option>
              <option value={7}>{t("settingsPage.retention1Week")}</option>
              <option value={30}>{t("settingsPage.retention1Month")}</option>
            </select>
          </div>

          <label className="settings-data-row">
            <input
              type="checkbox"
              className="settings-data-row-check"
              checked={hideAchievementProgress}
              onChange={(e) => setHideAchievementProgress(e.target.checked)}
            />
            <div className="settings-data-row-text">
              <span className="settings-data-row-title">
                {t("settings.achievements.noSpoilersTitle")}
              </span>
              <span className="settings-data-row-desc">
                {t("settings.achievements.noSpoilersDesc")}
              </span>
            </div>
          </label>

          <label className="settings-data-row">
            <input
              type="checkbox"
              className="settings-data-row-check"
              checked={achievementSettings.localAchievementsEnabled}
              onChange={(e) =>
                updateAchievementSettings({ localAchievementsEnabled: e.target.checked })
              }
            />
            <div className="settings-data-row-text">
              <span className="settings-data-row-title">
                {t("settings.achievements.localTitle")}
              </span>
              <span className="settings-data-row-desc">
                {t("settings.achievements.localDesc")}
              </span>
            </div>
          </label>
        </div>
        </SettingsCategory>
          </>
        )}

        <p className="integration-footer">{t("settings.integrations.footerNotice")}</p>
      </SettingsSection>

      <ConfirmModal
        open={confirm.request !== null}
        title={confirm.request?.title ?? ""}
        message={confirm.request?.message ?? ""}
        confirmLabel={t("common.confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          confirm.request?.onConfirm();
          confirm.dismiss();
        }}
        onCancel={confirm.dismiss}
      />
    </>
  );
}

/** Maps auto-sync interval minutes to their i18n key for the toast. */
const AUTOSYNC_TOAST_KEY: Record<number, string> = {
  15: "settings.autosync.15m",
  30: "settings.autosync.30m",
  60: "settings.autosync.1h",
  360: "settings.autosync.6h",
  720: "settings.autosync.12h",
  1440: "settings.autosync.24h",
};

/** Retro gamepad glyph for the RetroAchievements settings section. */
function RetroIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="6" width="20" height="12" rx="3" />
      <path d="M7 10v4M5 12h4" />
      <circle cx="16" cy="11" r="0.5" fill="currentColor" />
      <circle cx="18" cy="13" r="0.5" fill="currentColor" />
    </svg>
  );
}

/** Package glyph for the Mods & community category. */
function ModsIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
      <line x1="12" y1="22.08" x2="12" y2="12" />
    </svg>
  );
}
