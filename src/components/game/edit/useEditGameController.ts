import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useGames } from "../../../context/GameContext";
import { useToast } from "../../../context/ToastContext";
import { useLanguage } from "../../../context/LanguageContext";
import { useSettings } from "../../../context/SettingsContext";
import { useSizeUnit } from "../../../hooks/useSizeUnit";
import { getCachedInstalledVersion } from "../../../hooks/useGameUpdateCheck";
import {
  type Game,
  type CompanionApp,
  type GameExecutable,
  type SimilarGame,
  formatSize,
  formatPlayTime,
  extractSteamAppId,
  extractSteamAppIdFromWebsites,
} from "../../../types/game";
import {
  type GameMo2Config,
  saveGameMo2Config,
} from "../../../utils/mo2Storage";
import type { SteamLaunchOption } from "../../../types/steam";
import { DRAFT_FIELDS, SECTION_DRAFT_KEYS, type DraftKey } from "./draftRegistry";
import { sameValue } from "./draftMapping";
import { useGameDraft } from "./hooks/useGameDraft";
import { useMo2Config } from "./hooks/useMo2Config";
import { useCompatibilityDraft } from "./hooks/useCompatibilityDraft";
import { useArtworkEditor } from "./hooks/useArtworkEditor";
import { useMetadataSearch } from "./hooks/useMetadataSearch";

interface EditGameControllerArgs {
  game: Game;
  onClose: () => void;
}

export function useEditGameController({ game, onClose }: EditGameControllerArgs) {
  const { showToast } = useToast();
  const { updateGame, isGameUntracked, toggleGameTracking } = useGames();
  const { unit: sizeUnit } = useSizeUnit();
  const { t } = useLanguage();
  const { showFullLinuxUi, isWindowsHost, isLinuxHost } = useSettings();

  // Snapshot of the values the modal opened with. Dirty counts compare the
  // live draft against this, and section resets write these values back.
  // Artwork is persisted immediately, so `markBaseline` moves those keys
  // forward when a pick lands.
  const baselineRef = useRef<Record<string, unknown> | null>(null);
  const markBaseline = (updates: Record<string, unknown>) => {
    if (baselineRef.current) Object.assign(baselineRef.current, updates);
  };

  // Windows executables on a Linux host run through the Wine/Proton
  // compatibility layer by default (the launcher routes `.exe` files
  // there even without a saved profile), so the toggle should reflect
  // that instead of showing the layer as off. Only an explicit
  // saved `enabled` value overrides the platform default.
  const compatEnabledByDefault =
    showFullLinuxUi && isLinuxHost && /\.exe$/i.test(game.path || "");


  // ── Core game draft (domain hook) ───────────────────────────────────
  const {
    editName,
    setEditName,
    editDisplayName,
    setEditDisplayName,
    editPlatform,
    setEditPlatform,
    cachedVersion,
    editVersion,
    setEditVersion,
    detectingVersion,
    setDetectingVersion,
    editPlayStatus,
    setEditPlayStatus,
    editUntracked,
    setEditUntracked,
    editDeveloper,
    setEditDeveloper,
    editPublisher,
    setEditPublisher,
    editReleaseDate,
    setEditReleaseDate,
    editDescription,
    setEditDescription,
    editStoryline,
    setEditStoryline,
    editIgdbRating,
    setEditIgdbRating,
    editCriticRating,
    setEditCriticRating,
    editGenres,
    setEditGenres,
    editThemes,
    setEditThemes,
    editGameModes,
    setEditGameModes,
    editPlayerPerspectives,
    setEditPlayerPerspectives,
    editTimeToBeatMain,
    setEditTimeToBeatMain,
    editTimeToBeatExtra,
    setEditTimeToBeatExtra,
    editTimeToBeatComple,
    setEditTimeToBeatComple,
    editSimilarGamesNames,
    setEditSimilarGamesNames,
    editCollection,
    setEditCollection,
    editFranchise,
    setEditFranchise,
    editGameCategory,
    setEditGameCategory,
    editReleaseStatus,
    setEditReleaseStatus,
    editIsVr,
    setEditIsVr,
    editRecomp,
    setEditRecomp,
    editAlternativeNames,
    setEditAlternativeNames,
    editScreenshots,
    setEditScreenshots,
    editVideos,
    setEditVideos,
    editWebsites,
    setEditWebsites,
    editSizeBytes,
    setEditSizeBytes,
    editSizeRootPath,
    setEditSizeRootPath,
    detectingSize,
    setDetectingSize,
    editMetadataSource,
    setEditMetadataSource,
    editMetadataUrl,
    setEditMetadataUrl,
    editReleases,
    setEditReleases,
    editLanguageSupports,
    setEditLanguageSupports,
    editPlaytimeHours,
    setEditPlaytimeHours,
    editPlaytimeMinutes,
    setEditPlaytimeMinutes,
    editCost,
    setEditCost,
    editCurrency,
    setEditCurrency,
    prefillingCost,
    costSource,
    setCostSource,
    parsedEditCost,
    validEditCost,
    editCostPerHour,
    handlePrefillCost,
    resetPlaytimeEdits,
  } = useGameDraft({ game, markBaseline });

  const [editSteamAppId, setEditSteamAppId] = useState<string>(
    game.steamAppId ? String(game.steamAppId) : "",
  );
  const [editPath, setEditPath] = useState(game.path || "");
  const [editLaunchArguments, setEditLaunchArguments] = useState(game.launchArguments || "");
  const [editRunAsAdmin, setEditRunAsAdmin] = useState(game.runAsAdmin || false);
  const [editShowSteamLaunchSelection, setEditShowSteamLaunchSelection] = useState(game.showSteamLaunchSelection || false);
  const [editPreLaunchScript, setEditPreLaunchScript] = useState(game.preLaunchScript || "");
  const [editPreLaunchAdmin, setEditPreLaunchAdmin] = useState(game.preLaunchAdmin || false);
  const [editPostExitScript, setEditPostExitScript] = useState(game.postExitScript || "");
  const [editPostExitAdmin, setEditPostExitAdmin] = useState(game.postExitAdmin || false);
  const [editCompanionApps, setEditCompanionApps] = useState<CompanionApp[]>(
    game.companionApps && game.companionApps.length > 0
      ? game.companionApps.map((c) => ({ ...c }))
      : []
  );

  const [editExtraExecutables, setEditExtraExecutables] = useState<GameExecutable[]>(
    game.extraExecutables && game.extraExecutables.length > 0
      ? game.extraExecutables.map((e) => ({ ...e }))
      : []
  );

  // ── Mod Organizer 2 (domain hook) ────────────────────────────────────
  const {
    mo2Instances,
    mo2InstanceError,
    mo2Resolving,
    activeMo2Instance,
    browseMo2Instance,
    applyMo2InstancePath,
    editMo2LaunchEnabled,
    setEditMo2LaunchEnabled,
    editMo2Profile,
    setEditMo2Profile,
    editMo2Executable,
    setEditMo2Executable,
    editMo2InstancePath,
    setEditMo2InstancePath,
  } = useMo2Config({ game, markBaseline });

  // ── Compatibility draft (domain hook) ──────────────────────────────
  const {
    compatEnabled,
    compatRunnerType,
    compatCustomRunner,
    compatPrefix,
    compatArch,
    compatWorkingDir,
    compatOnlineFix,
    onlineFixInfo,
    anticheatInfo,
    compatDxvk,
    compatVkd3d,
    compatVkd3dDescriptorHeap,
    compatEsync,
    compatFsync,
    compatNvapi,
    compatNtsync,
    compatDxvkAsync,
    compatWayland,
    compatWow64,
    compatLargeAddress,
    compatWineDebug,
    compatAudioDriver,
    compatVirtualDesktop,
    compatVirtualDesktopRes,
    compatDxvkHud,
    compatMangoHud,
    compatMangoHudHidden,
    compatUmu,
    compatController,
    compatAnticheat,
    compatGameMode,
    compatGamescope,
    compatGamescopeArgs,
    compatGamescopeMode,
    compatGamescopeGameWidth,
    compatGamescopeGameHeight,
    compatGamescopeWindowWidth,
    compatGamescopeWindowHeight,
    compatGamescopeFilter,
    compatGamescopeFsrSharpness,
    compatGamescopeFpsLimit,
    compatGamescopeRefreshRate,
    compatGamescopeAdaptiveSync,
    compatGamescopeHdr,
    compatGamescopeStretch,
    compatGamescopeForceWindowsFullscreen,
    compatPrime,
    compatUseSpecificGpu,
    compatPreLaunch,
    compatEnvPairs,
    compatDllPairs,
    excludedGlobalEnv,
    excludedGlobalDlls,
    globalCompatSettings,
    availableRunners,
    availablePrefixes,
    runningTool,
    setCompatEnabled,
    setCompatRunnerType,
    setCompatCustomRunner,
    setCompatPrefix,
    setCompatArch,
    setCompatWorkingDir,
    setCompatOnlineFix,
    setCompatDxvk,
    setCompatVkd3d,
    setCompatVkd3dDescriptorHeap,
    setCompatEsync,
    setCompatFsync,
    setCompatNvapi,
    setCompatNtsync,
    setCompatDxvkAsync,
    setCompatWayland,
    setCompatWow64,
    setCompatLargeAddress,
    setCompatWineDebug,
    setCompatAudioDriver,
    setCompatVirtualDesktop,
    setCompatVirtualDesktopRes,
    setCompatDxvkHud,
    setCompatMangoHud,
    setCompatMangoHudHidden,
    setCompatUmu,
    setCompatController,
    setCompatAnticheat,
    setCompatGameMode,
    setCompatGamescope,
    setCompatGamescopeArgs,
    setCompatGamescopeMode,
    setCompatGamescopeGameWidth,
    setCompatGamescopeGameHeight,
    setCompatGamescopeWindowWidth,
    setCompatGamescopeWindowHeight,
    setCompatGamescopeFilter,
    setCompatGamescopeFsrSharpness,
    setCompatGamescopeFpsLimit,
    setCompatGamescopeRefreshRate,
    setCompatGamescopeAdaptiveSync,
    setCompatGamescopeHdr,
    setCompatGamescopeStretch,
    setCompatGamescopeForceWindowsFullscreen,
    setCompatPrime,
    setCompatUseSpecificGpu,
    setCompatPreLaunch,
    setCompatEnvPairs,
    setCompatDllPairs,
    setExcludedGlobalEnv,
    setExcludedGlobalDlls,
    mangohudActive,
    selectedRunner,
    runnerSelectValue,
    defaultPrefixPath,
    defaultPrefixDisplay,
    compatPrefixOverride,
    hasUnknownPrefix,
    globalRunnerLabel,
    globalAudioDriverLabel,
    globalGamescopeModeLabel,
    globalGamescopeFilterLabel,
    globalSettingNone,
    globalWineDebugLabel,
    globalVirtualDesktopResLabel,
    globalGameResLabel,
    globalOutputResLabel,
    globalGamescopeArgsLabel,
    globalFsrSharpnessLabel,
    globalFpsLimitLabel,
    globalRefreshRateLabel,
    handleToggleExcludeGlobalEnv,
    handleToggleExcludeGlobalDll,
    handleRemoveFromGlobalEnv,
    handleRemoveFromGlobalDll,
    handlePickRunner,
    handlePickPrefix,
    handlePickWorkingDir,
    handleRunWineTool,
  } = useCompatibilityDraft({ game, compatEnabledByDefault });

  const [steamLaunchOptions, setSteamLaunchOptions] = useState<SteamLaunchOption[] | null>(null);
  useEffect(() => {
    if (game.platform !== "Steam" || !game.steamAppId) {
      setSteamLaunchOptions(null);
      return;
    }
    let cancelled = false;
    invoke<SteamLaunchOption[]>("steam_launch_options", { steamAppId: game.steamAppId })
      .then((options) => {
        if (!cancelled) setSteamLaunchOptions(options);
      })
      .catch(() => {
        if (!cancelled) setSteamLaunchOptions(null);
      });
    return () => {
      cancelled = true;
    };
  }, [game.platform, game.steamAppId]);

  const steamLaunchListLabel = steamLaunchOptions
    ? steamLaunchOptions
        .map((o) => o.description.trim() || `Option ${o.index}`)
        .join(", ")
    : "";

  // ── Artwork domain hook ─────────────────────────────────────────────
  const {
    editIcon,
    editCover,
    editHero,
    editLogo,
    editCoverSource,
    editLogoSource,
    setEditIcon,
    setEditCover,
    setEditHero,
    setEditLogo,
    setEditCoverSource,
    setEditLogoSource,
    artworkSearchQuery,
    artworkFilesVersion,
    mediaFetchSlot,
    fetchingImageKey,
    setArtworkSearchQuery,
    setMediaFetchSlot,
    handleFetchImage,
    handleApplyFetchedImage,
    handlePickImage,
    handleRemoveImage,
    clearArtworkSlots,
    handleApplyIgdbImage,
    bumpArtworkFilesVersion,
    restoreOriginalArtwork,
    artworkChangedFromOpen,
  } = useArtworkEditor({ game, markBaseline });


  // ── Draft setters (shared by domain hooks and dirty tracking) ───────
  type DraftSetter = (value: never) => void;
  const DRAFT_SETTERS: Partial<Record<DraftKey, DraftSetter>> = {
    editName: setEditName,
    editDisplayName: setEditDisplayName,
    editPlayStatus: setEditPlayStatus,
    editPlatform: setEditPlatform,
    editVersion: setEditVersion,
    editReleaseDate: setEditReleaseDate,
    editDeveloper: setEditDeveloper,
    editPublisher: setEditPublisher,
    editDescription: setEditDescription,
    editSizeBytes: setEditSizeBytes,
    editSizeRootPath: setEditSizeRootPath,
    editPlaytimeHours: setEditPlaytimeHours,
    editPlaytimeMinutes: setEditPlaytimeMinutes,
    editCost: setEditCost,
    editCurrency: setEditCurrency,
    editGenres: setEditGenres,
    editThemes: setEditThemes,
    editGameModes: setEditGameModes,
    editPlayerPerspectives: setEditPlayerPerspectives,
    editStoryline: setEditStoryline,
    editIgdbRating: setEditIgdbRating,
    editCriticRating: setEditCriticRating,
    editTimeToBeatMain: setEditTimeToBeatMain,
    editTimeToBeatExtra: setEditTimeToBeatExtra,
    editTimeToBeatComple: setEditTimeToBeatComple,
    editCollection: setEditCollection,
    editFranchise: setEditFranchise,
    editGameCategory: setEditGameCategory,
    editReleaseStatus: setEditReleaseStatus,
    editIsVr: setEditIsVr,
    editRecomp: setEditRecomp,
    editSimilarGamesNames: setEditSimilarGamesNames,
    editAlternativeNames: setEditAlternativeNames,
    editMetadataSource: setEditMetadataSource,
    editMetadataUrl: setEditMetadataUrl,
    editReleases: setEditReleases,
    editLanguageSupports: setEditLanguageSupports,
    editIcon: setEditIcon,
    editCover: setEditCover,
    editHero: setEditHero,
    editLogo: setEditLogo,
    editCoverSource: setEditCoverSource,
    editLogoSource: setEditLogoSource,
    editScreenshots: setEditScreenshots,
    editVideos: setEditVideos,
    editWebsites: setEditWebsites,
    editSteamAppId: setEditSteamAppId,
    editPath: setEditPath,
    editExtraExecutables: setEditExtraExecutables,
    editLaunchArguments: setEditLaunchArguments,
    editRunAsAdmin: setEditRunAsAdmin,
    editShowSteamLaunchSelection: setEditShowSteamLaunchSelection,
    editPreLaunchScript: setEditPreLaunchScript,
    editPreLaunchAdmin: setEditPreLaunchAdmin,
    editPostExitScript: setEditPostExitScript,
    editPostExitAdmin: setEditPostExitAdmin,
    editCompanionApps: setEditCompanionApps,
    editMo2LaunchEnabled: setEditMo2LaunchEnabled,
    editMo2Profile: setEditMo2Profile,
    editMo2Executable: setEditMo2Executable,
    editMo2InstancePath: setEditMo2InstancePath,
    editUntracked: setEditUntracked,
    compatEnabled: setCompatEnabled,
    compatRunnerType: setCompatRunnerType,
    compatCustomRunner: setCompatCustomRunner,
    compatPrefix: setCompatPrefix,
    compatArch: setCompatArch,
    compatWorkingDir: setCompatWorkingDir,
    compatOnlineFix: setCompatOnlineFix,
    compatWayland: setCompatWayland,
    compatWow64: setCompatWow64,
    compatLargeAddress: setCompatLargeAddress,
    compatAudioDriver: setCompatAudioDriver,
    compatWineDebug: setCompatWineDebug,
    compatDxvk: setCompatDxvk,
    compatVkd3d: setCompatVkd3d,
    compatVkd3dDescriptorHeap: setCompatVkd3dDescriptorHeap,
    compatDxvkAsync: setCompatDxvkAsync,
    compatNtsync: setCompatNtsync,
    compatEsync: setCompatEsync,
    compatFsync: setCompatFsync,
    compatNvapi: setCompatNvapi,
    compatUseSpecificGpu: setCompatUseSpecificGpu,
    compatDxvkHud: setCompatDxvkHud,
    compatVirtualDesktop: setCompatVirtualDesktop,
    compatVirtualDesktopRes: setCompatVirtualDesktopRes,
    compatMangoHud: setCompatMangoHud,
    compatMangoHudHidden: setCompatMangoHudHidden,
    compatUmu: setCompatUmu,
    compatController: setCompatController,
    compatAnticheat: setCompatAnticheat,
    compatGameMode: setCompatGameMode,
    compatPrime: setCompatPrime,
    compatGamescope: setCompatGamescope,
    compatGamescopeArgs: setCompatGamescopeArgs,
    compatGamescopeMode: setCompatGamescopeMode,
    compatGamescopeGameWidth: setCompatGamescopeGameWidth,
    compatGamescopeGameHeight: setCompatGamescopeGameHeight,
    compatGamescopeWindowWidth: setCompatGamescopeWindowWidth,
    compatGamescopeWindowHeight: setCompatGamescopeWindowHeight,
    compatGamescopeFilter: setCompatGamescopeFilter,
    compatGamescopeFsrSharpness: setCompatGamescopeFsrSharpness,
    compatGamescopeFpsLimit: setCompatGamescopeFpsLimit,
    compatGamescopeRefreshRate: setCompatGamescopeRefreshRate,
    compatGamescopeAdaptiveSync: setCompatGamescopeAdaptiveSync,
    compatGamescopeHdr: setCompatGamescopeHdr,
    compatGamescopeStretch: setCompatGamescopeStretch,
    compatGamescopeForceWindowsFullscreen: setCompatGamescopeForceWindowsFullscreen,
    compatEnvPairs: setCompatEnvPairs,
    compatDllPairs: setCompatDllPairs,
    excludedGlobalEnv: setExcludedGlobalEnv,
    excludedGlobalDlls: setExcludedGlobalDlls,
    compatPreLaunch: setCompatPreLaunch,
  };

  const applyDraft = (patch: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(patch)) {
      const setter = DRAFT_SETTERS[key as DraftKey];
      if (setter) (setter as (v: unknown) => void)(value);
    }
  };

  // ── Metadata search domain hook ─────────────────────────────────────
  const {
    fetchingMetadata,
    metadataResults,
    showMetadataPanel,
    applyingMetadata,
    setShowMetadataPanel,
    handleFetchMetadata,
    handleApplyMetadata,
  } = useMetadataSearch({
    game,
    editName,
    applyDraft,
    setArtworkSearchQuery,
    bumpArtworkFilesVersion,
  });


  async function openFolderAndDetectSize() {
    if (detectingSize) return;
    setDetectingSize(true);
    try {
      const picked = await open({ directory: true, multiple: false, title: t("edit.dialog.selectGameFolder") });
      if (!picked || Array.isArray(picked)) return;
      const folder = picked as string;
      const result = await invoke<{ sizeBytes: number; rootPath: string }>("detect_game_size", {
        exePath: "",
        gameName: (editName || game.name || "").trim(),
        rootOverride: folder,
      });
      setEditSizeBytes(result.sizeBytes);
      setEditSizeRootPath(result.rootPath);
      showToast(t("edit.toast.sizeDetected", { size: formatSize(result.sizeBytes, sizeUnit) }), "success");
    } catch (err) {
      console.error("detect_game_size failed", err);
      showToast(t("edit.toast.sizeReadFailed", { error: String(err) }), "error");
    } finally {
      setDetectingSize(false);
    }
  }

  function clearSize() {
    setEditSizeBytes(undefined);
    setEditSizeRootPath(undefined);
  }

  async function handleDetectVersion() {
    if (detectingVersion) return;
    const cached = getCachedInstalledVersion(game.id);
    if (cached && !editVersion) {
      setEditVersion(cached);
    }
    setDetectingVersion(true);
    try {
      let detected: string | null = null;
      try {
        const res = await invoke<{ version: string; source: string } | string | null>("detect_game_version", {
          query: {
            gameId: game.id,
            path: editPath || game.path,
            detectedExe: game.detectedExe,
            installDir: editSizeRootPath || game.sizeRootPath,
            platform: editPlatform || game.platform,
            steamAppId: game.steamAppId,
          },
        });
        if (typeof res === "string" && res.trim()) {
          detected = res.trim();
        } else if (res && typeof res === "object" && "version" in res && res.version) {
          detected = res.version.trim();
        }
      } catch {
        // Fall back to get_exe_file_version
      }

      if (!detected) {
        const exe = (editPath || game.path || game.detectedExe || "").trim();
        if (exe) {
          detected = await invoke<string | null>("get_exe_file_version", { path: exe }).catch(() => null);
        }
      }

      const finalDetected = detected || cached;
      if (finalDetected) {
        setEditVersion(finalDetected);
        showToast(t("edit.versionDetected", { version: finalDetected }), "success");
      } else {
        showToast(t("edit.versionDetectNotFound"), "info");
      }
    } catch {
      if (cached) {
        setEditVersion(cached);
        showToast(t("edit.versionDetected", { version: cached }), "success");
      } else {
        showToast(t("edit.versionDetectNotFound"), "info");
      }
    } finally {
      setDetectingVersion(false);
    }
  }

  async function handlePickExecutable() {
    try {
      const filePath = await open({
        multiple: false,
        directory: false,
        title: t("edit.dialog.selectGameExe"),
        filters: [
          { name: t("edit.dialog.filter.executables"), extensions: ["exe", "bat", "lnk", "cmd"] },
          { name: t("edit.dialog.filter.allFiles"), extensions: ["*"] },
        ],
      });
      if (filePath && typeof filePath === "string") setEditPath(filePath);
    } catch (err) {
      showToast(t("edit.toast.selectExecutableFailed"), "error");
    }
  }

  async function handlePickScript(setter: (path: string) => void, title: string) {
    try {
      const filePath = await open({
        multiple: false,
        directory: false,
        title,
        filters: [
          { name: t("edit.dialog.filter.scripts"), extensions: ["bat", "cmd", "ps1", "exe"] },
          { name: t("edit.dialog.filter.allFiles"), extensions: ["*"] },
        ],
      });
      if (filePath && typeof filePath === "string") setter(filePath);
    } catch (err) {
      showToast(t("edit.toast.selectFileFailed"), "error");
    }
  }

  async function handlePickCompanion(index: number) {
    try {
      const filePath = await open({
        multiple: false,
        directory: false,
        title: t("edit.dialog.selectCompanion"),
        filters: [
          { name: t("edit.dialog.filter.executables"), extensions: ["exe", "bat", "lnk", "cmd"] },
          { name: t("edit.dialog.filter.allFiles"), extensions: ["*"] },
        ],
      });
      if (filePath && typeof filePath === "string") {
        setEditCompanionApps((prev) =>
          prev.map((c, i) => (i === index ? { ...c, path: filePath } : c))
        );
      }
    } catch (err) {
      showToast(t("edit.toast.selectFileFailed"), "error");
    }
  }

  function addCompanionApp() {
    setEditCompanionApps((prev) => [
      ...prev,
      { path: "", arguments: "", delayMs: 0, runAsAdmin: false },
    ]);
  }

  function updateCompanionApp(index: number, patch: Partial<CompanionApp>) {
    setEditCompanionApps((prev) =>
      prev.map((c, i) => (i === index ? { ...c, ...patch } : c))
    );
  }

  function removeCompanionApp(index: number) {
    setEditCompanionApps((prev) => prev.filter((_, i) => i !== index));
  }

  // ── Additional executables (alternate launch targets) ──────────────
  function updateExtraExe(index: number, patch: Partial<GameExecutable>) {
    setEditExtraExecutables((prev) =>
      prev.map((e, i) => (i === index ? { ...e, ...patch } : e))
    );
  }

  function addExtraExe() {
    setEditExtraExecutables((prev) => [...prev, { path: "" }]);
  }

  function removeExtraExe(index: number) {
    setEditExtraExecutables((prev) => prev.filter((_, i) => i !== index));
  }

  async function handlePickExtraExe(index: number) {
    try {
      const filePath = await open({
        multiple: false,
        directory: false,
        title: t("edit.dialog.selectExecutable"),
        filters: [
          { name: t("edit.dialog.filter.executables"), extensions: ["exe", "bat", "lnk", "cmd"] },
          { name: t("edit.dialog.filter.allFiles"), extensions: ["*"] },
        ],
      });
      if (filePath && typeof filePath === "string") {
        updateExtraExe(index, { path: filePath });
      }
    } catch {
      showToast(t("edit.toast.selectFileFailed"), "error");
    }
  }

  function appendLaunchArg(arg: string) {
    const trimmed = editLaunchArguments.trim();
    if (!trimmed) {
      setEditLaunchArguments(arg);
    } else if (!trimmed.includes(arg)) {
      setEditLaunchArguments(`${trimmed} ${arg}`);
    }
  }

  /** Symmetric chip toggle: clicking an active preset removes that arg. */
  function toggleLaunchArg(arg: string) {
    if (editLaunchArguments.includes(arg)) {
      const next = editLaunchArguments
        .replace(arg, "")
        .replace(/\s{2,}/g, " ")
        .trim();
      setEditLaunchArguments(next);
    } else {
      appendLaunchArg(arg);
    }
  }

  function saveEdits() {
    const newName = editName.trim() || game.name;
    const newPlatform = editPlatform.trim() || game.platform;
    const newIcon = editIcon || undefined;
    const newSizeBytes = editSizeBytes;
    const newSizeRootPath = editSizeRootPath;
    const newSizeDetectedAt = editSizeBytes != null ? new Date().toISOString() : undefined;
    const newCover = editCover || undefined;
    const newHero = editHero || undefined;
    const newLogo = editLogo || undefined;

    const newDescription = editDescription.trim() || undefined;
    const newDeveloper = editDeveloper.trim() || undefined;
    const newPublisher = editPublisher.trim() || undefined;
    const newReleaseDate = editReleaseDate.trim() || undefined;
    const newGenres = editGenres.length > 0 ? editGenres : undefined;
    const newStoryline = editStoryline.trim() || undefined;
    const newIgdbRating = editIgdbRating > 0 ? Number(editIgdbRating) : undefined;
    const newCriticRating = editCriticRating > 0 ? Number(editCriticRating) : undefined;
    const newThemes = editThemes.length > 0 ? editThemes : undefined;
    const newGameModes = editGameModes.length > 0 ? editGameModes : undefined;
    const newPlayerPerspectives = editPlayerPerspectives.length > 0 ? editPlayerPerspectives : undefined;

    const existingSims = game.similarGames || [];
    const newSimilarGames: SimilarGame[] = editSimilarGamesNames
      .map((name, index) => {
        const existing = existingSims.find((g) => g.name.toLowerCase() === name.toLowerCase());
        return {
          id: existing ? existing.id : index,
          name,
          coverUrl: existing ? existing.coverUrl : undefined,
        };
      });

    const newReleases = editReleases.filter((r) => r.platform);
    const newLanguageSupports = editLanguageSupports.length > 0 ? editLanguageSupports : undefined;
    const newAlternativeNames = editAlternativeNames.filter(Boolean);

    // The explicit App ID field wins; blank/invalid falls back to the
    // derived chain (path, then websites) so clearing the field re-derives
    // instead of silently dropping the link.
    const parsedSteamAppId = Number.parseInt(editSteamAppId.trim(), 10);
    const newSteamAppId =
      (Number.isFinite(parsedSteamAppId) && parsedSteamAppId > 0
        ? parsedSteamAppId
        : undefined) ??
      extractSteamAppId(editPath || game.path || "") ??
      extractSteamAppIdFromWebsites(editWebsites) ??
      undefined;

    // `enabled` is the one field whose "unset" state must still be persisted:
    // a game that defaults to the compatibility layer needs an explicit
    // `false` to opt out, and the merge helper ignores `undefined`. Any other
    // override also forces the object to be written.
    const hasCompatOverride =
      compatEnabled !== compatEnabledByDefault ||
      compatRunnerType !== "default" ||
      compatCustomRunner.trim() !== "" ||
      compatPrefix.trim() !== "" ||
      compatArch !== "win64" ||
      compatWorkingDir.trim() !== "" ||
      compatOnlineFix ||
      compatDxvk !== null ||
      compatVkd3d !== null ||
      compatVkd3dDescriptorHeap !== null ||
      compatEsync !== null ||
      compatFsync !== null ||
      compatNvapi !== null ||
      compatNtsync !== null ||
      compatDxvkAsync !== null ||
      compatWayland !== null ||
      compatWow64 !== null ||
      compatLargeAddress !== null ||
      compatWineDebug.trim() !== "" ||
      compatAudioDriver.trim() !== "" ||
      compatVirtualDesktop !== null ||
      compatVirtualDesktopRes.trim() !== "" ||
      compatDxvkHud.trim() !== "" ||
      compatMangoHud !== null ||
      compatMangoHudHidden !== null ||
      compatUmu !== null ||
      compatController !== null ||
      compatAnticheat !== null ||
      compatGameMode !== null ||
      compatGamescope !== null ||
      compatGamescopeArgs.trim() !== "" ||
      compatGamescopeMode.trim() !== "" ||
      compatGamescopeGameWidth !== undefined ||
      compatGamescopeGameHeight !== undefined ||
      compatGamescopeWindowWidth !== undefined ||
      compatGamescopeWindowHeight !== undefined ||
      compatGamescopeFilter.trim() !== "" ||
      compatGamescopeFsrSharpness !== undefined ||
      compatGamescopeFpsLimit !== undefined ||
      compatGamescopeRefreshRate !== undefined ||
      compatGamescopeAdaptiveSync !== null ||
      compatGamescopeHdr !== null ||
      compatGamescopeStretch !== null ||
      compatGamescopeForceWindowsFullscreen !== null ||
      compatPrime !== null ||
      compatUseSpecificGpu !== null ||
      compatPreLaunch.trim() !== "" ||
      compatEnvPairs.length > 0 ||
      compatDllPairs.length > 0 ||
      excludedGlobalEnv.length > 0 ||
      excludedGlobalDlls.length > 0;

    updateGame(game.id, {
      name: newName,
      displayName: editDisplayName.trim() || undefined,
      platform: newPlatform,
      steamAppId: newSteamAppId,
      iconUrl: newIcon,
      coverArtUrl: newCover,
      coverSourceUrl: editCoverSource || (/^https:\/\//i.test(newCover || "") ? newCover : undefined),
      bannerUrl: newHero,
      logoUrl: newLogo,
      logoSourceUrl: editLogoSource || (/^https:\/\//i.test(newLogo || "") ? newLogo : undefined),
      description: newDescription,
      sizeBytes: newSizeBytes,
      sizeRootPath: newSizeRootPath,
      sizeDetectedAt: newSizeDetectedAt,
      developer: newDeveloper,
      publisher: newPublisher,
      releaseDate: newReleaseDate,
      genres: newGenres,
      storyline: newStoryline,
      igdbRating: newIgdbRating,
      criticRating: newCriticRating,
      themes: newThemes,
      gameModes: newGameModes,
      playerPerspectives: newPlayerPerspectives,
      screenshots: editScreenshots.length > 0 ? editScreenshots : undefined,
      videos: editVideos.length > 0 ? editVideos : undefined,
      websites: editWebsites.length > 0 ? editWebsites : undefined,
      timeToBeat: {
        // Keep the HLTB stat sheet (and the legacy IGDB-only fields)
        // intact — the form only edits the three headline values.
        ...(game.timeToBeat?.hltb ? { hltb: game.timeToBeat.hltb } : {}),
        ...(game.timeToBeat?.hastily ? { hastily: game.timeToBeat.hastily } : {}),
        ...(game.timeToBeat?.allStyles ? { allStyles: game.timeToBeat.allStyles } : {}),
        normally: editTimeToBeatMain > 0 ? editTimeToBeatMain * 3600 : undefined,
        mainExtra: editTimeToBeatExtra > 0 ? editTimeToBeatExtra * 3600 : undefined,
        completely: editTimeToBeatComple > 0 ? editTimeToBeatComple * 3600 : undefined,
      },
      similarGames: newSimilarGames.length > 0 ? newSimilarGames : undefined,
      releases: newReleases.length > 0 ? newReleases : undefined,
      igdbReviews: game.igdbReviews,
      alternativeNames: newAlternativeNames.length > 0 ? newAlternativeNames : undefined,
      collection: editCollection.trim() || undefined,
      franchise: editFranchise.trim() || undefined,
      gameCategory: editGameCategory.trim() || undefined,
      releaseStatus: editReleaseStatus.trim() || undefined,
      isVr: editIsVr,
      recomp: editRecomp,
      languageSupports: newLanguageSupports,
      metadataSource: editMetadataSource ? editMetadataSource : undefined,
      metadataUrl: editMetadataUrl ? editMetadataUrl : undefined,
      version: editVersion.trim() || undefined,
      // Always persist a plain string — `undefined` here crashes the
      // sidebar's path-dedup pass (`g.path.toLowerCase()` outside the
      // error boundary) on the next re-render, blanking the whole app.
      path: editPath.trim(),
      // Attaching an executable means the game is present on disk — flip
      // it to installed. One-way only: clearing a path never downgrades
      // installed (launcher titles stay installed without a local exe).
      installed: editPath.trim() ? true : game.installed,
      launchArguments: editLaunchArguments.trim() || undefined,
      runAsAdmin: editRunAsAdmin || undefined,
      showSteamLaunchSelection: editShowSteamLaunchSelection || undefined,
      preLaunchScript: editPreLaunchScript.trim() || undefined,
      preLaunchAdmin: editPreLaunchAdmin || undefined,
      postExitScript: editPostExitScript.trim() || undefined,
      postExitAdmin: editPostExitAdmin || undefined,
      companionApps:
        editCompanionApps.length > 0
          ? editCompanionApps
              .filter((c) => c.path.trim())
              .map((c) => ({
                path: c.path.trim(),
                arguments: c.arguments?.trim() || undefined,
                delayMs: Math.max(0, Number(c.delayMs) || 0),
                runAsAdmin: c.runAsAdmin || undefined,
              }))
          : undefined,
      extraExecutables:
        editExtraExecutables.length > 0
          ? editExtraExecutables
              .filter((e) => e.path.trim())
              .map((e) => ({
                path: e.path.trim(),
                label: e.label?.trim() || undefined,
                arguments: e.arguments?.trim() || undefined,
                runAsAdmin: e.runAsAdmin || undefined,
              }))
          : undefined,
      mo2LaunchEnabled: editMo2LaunchEnabled,
      mo2Profile: editMo2Profile.trim() || undefined,
      mo2Executable: editMo2Executable.trim() || undefined,
      mo2InstancePath: editMo2InstancePath.trim() || undefined,
      playStatus: editPlayStatus,
      playTime: formatPlayTime(
        Math.max(0, Math.floor(editPlaytimeHours)) * 60 +
        Math.max(0, Math.min(59, Math.floor(editPlaytimeMinutes)))
      ),
      // $/hour tracker: persist a cleared field as "unknown" rather than
      // 0 — a zero cost reads as "free game" in the value stats.
      purchaseCost: validEditCost ? parsedEditCost : undefined,
      purchaseCurrency: validEditCost
        ? editCurrency.trim().toUpperCase() || "USD"
        : undefined,
      compatibility: hasCompatOverride
          ? {
              enabled: compatEnabled,
              runnerType: compatRunnerType,
              customRunnerPath: compatCustomRunner.trim() || undefined,
              customWinePrefix: compatPrefix.trim() || undefined,
              arch: compatArch,
              workingDir: compatWorkingDir.trim() || undefined,
              onlineFix: compatOnlineFix || undefined,
              enableDxvk: compatDxvk,
              enableVkd3d: compatVkd3d,
              enableVkd3dDescriptorHeap: compatVkd3dDescriptorHeap,
              enableEsync: compatEsync,
              enableFsync: compatFsync,
              enableDxvkNvapi: compatNvapi,
              enableNtsync: compatNtsync,
              enableDxvkAsync: compatDxvkAsync,
              enableWayland: compatWayland,
              enableWow64: compatWow64,
              enableLargeAddressAware: compatLargeAddress,
              wineDebug: compatWineDebug.trim() || undefined,
              audioDriver: compatAudioDriver.trim() || undefined,
              virtualDesktop: compatVirtualDesktop,
              virtualDesktopRes: compatVirtualDesktopRes.trim() || undefined,
              dxvkHud: compatDxvkHud.trim() || undefined,
              enableMangoHud: compatMangoHud,
              mangohudHidden: compatMangoHudHidden,
              enableUmuLauncher: compatUmu,
              enableControllerSupport: compatController,
              enableAnticheatSupport: compatAnticheat,
              enableGameMode: compatGameMode,
              enableGamescope: compatGamescope,
              gamescopeArgs: compatGamescopeArgs.trim() || undefined,
              gamescopeMode: compatGamescopeMode ? compatGamescopeMode : undefined,
              gamescopeGameWidth: compatGamescopeGameWidth,
              gamescopeGameHeight: compatGamescopeGameHeight,
              gamescopeWindowWidth: compatGamescopeWindowWidth,
              gamescopeWindowHeight: compatGamescopeWindowHeight,
              gamescopeFilter: compatGamescopeFilter ? compatGamescopeFilter : undefined,
              gamescopeFsrSharpness: compatGamescopeFsrSharpness,
              gamescopeFpsLimit: compatGamescopeFpsLimit,
              gamescopeRefreshRate: compatGamescopeRefreshRate,
              gamescopeAdaptiveSync: compatGamescopeAdaptiveSync,
              gamescopeHdr: compatGamescopeHdr,
              gamescopeStretch: compatGamescopeStretch,
              gamescopeForceWindowsFullscreen: compatGamescopeForceWindowsFullscreen,
              primeRenderOffload: compatPrime,
              useSpecificGpu: compatUseSpecificGpu,
              preLaunchWrapper: compatPreLaunch.trim() || undefined,
              environmentVariables: compatEnvPairs.reduce((acc, { key, value }) => {
                if (key.trim()) acc[key.trim()] = value;
                return acc;
              }, {} as Record<string, string>),
              dllOverrides: compatDllPairs.reduce((acc, { dll, mode }) => {
                if (dll.trim()) acc[dll.trim()] = mode;
                return acc;
              }, {} as Record<string, string>),
              excludedGlobalEnv: excludedGlobalEnv.length > 0 ? excludedGlobalEnv : undefined,
              excludedGlobalDlls: excludedGlobalDlls.length > 0 ? excludedGlobalDlls : undefined,
            }
          : game.compatibility
            ? null
            : undefined,
    });
    // Omitted keys keep their stored value: the helper merges, so an explicit
    // `undefined` would erase a previously saved instance path.
    const mo2Config: GameMo2Config = { enabled: editMo2LaunchEnabled };
    const mo2ProfileValue = editMo2Profile.trim();
    const mo2ExecutableValue = editMo2Executable.trim();
    const mo2InstanceValue = editMo2InstancePath.trim();
    if (mo2ProfileValue) mo2Config.profile = mo2ProfileValue;
    if (mo2ExecutableValue) mo2Config.executable = mo2ExecutableValue;
    if (mo2InstanceValue) mo2Config.instancePath = mo2InstanceValue;
    saveGameMo2Config(game.id, mo2Config);
    if (editUntracked !== (game.untracked ?? isGameUntracked(game.id))) {
      toggleGameTracking(game.id, editUntracked);
    }
    onClose();
    showToast(t("edit.toast.gameUpdated"), "success");
  }

  // `activeMo2Instance` is derived in `useMo2Config`.
  // ── Draft / dirty tracking ─────────────────────────────────────────
  const draftSnapshot: Record<DraftKey, unknown> = {
    editName,
    editDisplayName,
    editPlayStatus,
    editPlatform,
    editVersion,
    editReleaseDate,
    editDeveloper,
    editPublisher,
    editDescription,
    editSizeBytes,
    editSizeRootPath,
    editPlaytimeHours,
    editPlaytimeMinutes,
    editCost,
    editCurrency,
    editGenres,
    editThemes,
    editGameModes,
    editPlayerPerspectives,
    editStoryline,
    editIgdbRating,
    editCriticRating,
    editTimeToBeatMain,
    editTimeToBeatExtra,
    editTimeToBeatComple,
    editCollection,
    editFranchise,
    editGameCategory,
    editReleaseStatus,
    editIsVr,
    editRecomp,
    editSimilarGamesNames,
    editAlternativeNames,
    editMetadataSource,
    editMetadataUrl,
    editReleases,
    editLanguageSupports,
    editIcon,
    editCover,
    editHero,
    editLogo,
    editCoverSource,
    editLogoSource,
    editScreenshots,
    editVideos,
    editWebsites,
    editSteamAppId,
    editPath,
    editExtraExecutables,
    editLaunchArguments,
    editRunAsAdmin,
    editShowSteamLaunchSelection,
    editPreLaunchScript,
    editPreLaunchAdmin,
    editPostExitScript,
    editPostExitAdmin,
    editCompanionApps,
    editMo2LaunchEnabled,
    editMo2Profile,
    editMo2Executable,
    editMo2InstancePath,
    editUntracked,
    compatEnabled,
    compatRunnerType,
    compatCustomRunner,
    compatPrefix,
    compatArch,
    compatWorkingDir,
    compatOnlineFix,
    compatWayland,
    compatWow64,
    compatLargeAddress,
    compatAudioDriver,
    compatWineDebug,
    compatDxvk,
    compatVkd3d,
    compatVkd3dDescriptorHeap,
    compatDxvkAsync,
    compatNtsync,
    compatEsync,
    compatFsync,
    compatNvapi,
    compatUseSpecificGpu,
    compatDxvkHud,
    compatVirtualDesktop,
    compatVirtualDesktopRes,
    compatMangoHud,
    compatMangoHudHidden,
    compatUmu,
    compatController,
    compatAnticheat,
    compatGameMode,
    compatPrime,
    compatGamescope,
    compatGamescopeArgs,
    compatGamescopeMode,
    compatGamescopeGameWidth,
    compatGamescopeGameHeight,
    compatGamescopeWindowWidth,
    compatGamescopeWindowHeight,
    compatGamescopeFilter,
    compatGamescopeFsrSharpness,
    compatGamescopeFpsLimit,
    compatGamescopeRefreshRate,
    compatGamescopeAdaptiveSync,
    compatGamescopeHdr,
    compatGamescopeStretch,
    compatGamescopeForceWindowsFullscreen,
    compatEnvPairs,
    compatDllPairs,
    excludedGlobalEnv,
    excludedGlobalDlls,
    compatPreLaunch,
  };

  if (!baselineRef.current) {
    baselineRef.current = { ...draftSnapshot };
  }

  const dirtyKeys = DRAFT_FIELDS.filter(
    (field) => !sameValue(draftSnapshot[field.key], baselineRef.current?.[field.key]),
  ).map((field) => field.key);
  const dirtySet = new Set<DraftKey>(dirtyKeys);
  const dirtyBySection = Object.fromEntries(
    Object.entries(SECTION_DRAFT_KEYS).map(([section, keys]) => [
      section,
      keys.filter((key) => dirtySet.has(key)).length,
    ]),
  ) as Record<keyof typeof SECTION_DRAFT_KEYS, number>;
  const dirtyCount = dirtyKeys.length;

  function resetSection(section: keyof typeof SECTION_DRAFT_KEYS) {
    const baseline = baselineRef.current;
    if (!baseline) return;
    for (const field of DRAFT_FIELDS) {
      if (field.section === section) {
        DRAFT_SETTERS[field.key]?.(baseline[field.key] as never);
      }
    }
  }

  function resetAll() {
    const baseline = baselineRef.current;
    if (!baseline) return;
    for (const field of DRAFT_FIELDS) {
      DRAFT_SETTERS[field.key]?.(baseline[field.key] as never);
    }
  }
  return {
    game,
    t,
    sizeUnit,
    showFullLinuxUi,
    isWindowsHost,
    isLinuxHost,
    cachedVersion,
    activeMo2Instance,
    selectedRunner,
    runnerSelectValue,
    defaultPrefixPath,
    defaultPrefixDisplay,
    compatPrefixOverride,
    hasUnknownPrefix,
    globalRunnerLabel,
    globalAudioDriverLabel,
    globalGamescopeModeLabel,
    globalGamescopeFilterLabel,
    globalSettingNone,
    globalWineDebugLabel,
    globalVirtualDesktopResLabel,
    globalGameResLabel,
    globalOutputResLabel,
    globalGamescopeArgsLabel,
    globalFsrSharpnessLabel,
    globalFpsLimitLabel,
    globalRefreshRateLabel,
    mangohudActive,
    steamLaunchOptions,
    steamLaunchListLabel,
    editName,
    setEditName,
    editDisplayName,
    setEditDisplayName,
    editVersion,
    setEditVersion,
    detectingVersion,
    editPlayStatus,
    setEditPlayStatus,
    editUntracked,
    setEditUntracked,
    editDeveloper,
    setEditDeveloper,
    editPublisher,
    setEditPublisher,
    editReleaseDate,
    setEditReleaseDate,
    editDescription,
    setEditDescription,
    editStoryline,
    setEditStoryline,
    editIgdbRating,
    setEditIgdbRating,
    editCriticRating,
    setEditCriticRating,
    editGenres,
    setEditGenres,
    editThemes,
    setEditThemes,
    editGameModes,
    setEditGameModes,
    editPlayerPerspectives,
    setEditPlayerPerspectives,
    editTimeToBeatMain,
    setEditTimeToBeatMain,
    editTimeToBeatExtra,
    setEditTimeToBeatExtra,
    editTimeToBeatComple,
    setEditTimeToBeatComple,
    editSimilarGamesNames,
    setEditSimilarGamesNames,
    editCollection,
    setEditCollection,
    editFranchise,
    setEditFranchise,
    editGameCategory,
    setEditGameCategory,
    editReleaseStatus,
    setEditReleaseStatus,
    editIsVr,
    setEditIsVr,
    editRecomp,
    setEditRecomp,
    editAlternativeNames,
    setEditAlternativeNames,
    editPlatform,
    setEditPlatform,
    editIcon,
    editCover,
    editHero,
    editLogo,
    editCoverSource,
    editLogoSource,
    editScreenshots,
    setEditScreenshots,
    editVideos,
    setEditVideos,
    editWebsites,
    setEditWebsites,
    editSteamAppId,
    setEditSteamAppId,
    editSizeBytes,
    editSizeRootPath,
    detectingSize,
    editMetadataSource,
    setEditMetadataSource,
    editMetadataUrl,
    setEditMetadataUrl,
    editReleases,
    setEditReleases,
    editLanguageSupports,
    setEditLanguageSupports,
    editPlaytimeHours,
    setEditPlaytimeHours,
    editPlaytimeMinutes,
    setEditPlaytimeMinutes,
    editCost,
    setEditCost,
    editCurrency,
    setEditCurrency,
    prefillingCost,
    costSource,
    setCostSource,
    parsedEditCost,
    validEditCost,
    editCostPerHour,
    editPath,
    setEditPath,
    editLaunchArguments,
    setEditLaunchArguments,
    editRunAsAdmin,
    setEditRunAsAdmin,
    editShowSteamLaunchSelection,
    setEditShowSteamLaunchSelection,
    editPreLaunchScript,
    setEditPreLaunchScript,
    editPreLaunchAdmin,
    setEditPreLaunchAdmin,
    editPostExitScript,
    setEditPostExitScript,
    editPostExitAdmin,
    setEditPostExitAdmin,
    editCompanionApps,
    setEditCompanionApps,
    editExtraExecutables,
    setEditExtraExecutables,
    updateExtraExe,
    addExtraExe,
    removeExtraExe,
    handlePickExtraExe,
    appendLaunchArg,
    toggleLaunchArg,
    mo2Instances,
    mo2InstanceError,
    mo2Resolving,
    browseMo2Instance,
    applyMo2InstancePath,
    editMo2LaunchEnabled,
    setEditMo2LaunchEnabled,
    editMo2Profile,
    setEditMo2Profile,
    editMo2Executable,
    setEditMo2Executable,
    editMo2InstancePath,
    setEditMo2InstancePath,
    compatEnabled,
    setCompatEnabled,
    compatRunnerType,
    setCompatRunnerType,
    compatCustomRunner,
    setCompatCustomRunner,
    compatPrefix,
    setCompatPrefix,
    compatArch,
    setCompatArch,
    compatWorkingDir,
    setCompatWorkingDir,
    compatOnlineFix,
    setCompatOnlineFix,
    onlineFixInfo,
    anticheatInfo,
    compatDxvk,
    setCompatDxvk,
    compatVkd3d,
    setCompatVkd3d,
    compatVkd3dDescriptorHeap,
    setCompatVkd3dDescriptorHeap,
    compatEsync,
    setCompatEsync,
    compatFsync,
    setCompatFsync,
    compatNvapi,
    setCompatNvapi,
    compatNtsync,
    setCompatNtsync,
    compatDxvkAsync,
    setCompatDxvkAsync,
    compatWayland,
    setCompatWayland,
    compatWow64,
    setCompatWow64,
    compatLargeAddress,
    setCompatLargeAddress,
    compatWineDebug,
    setCompatWineDebug,
    compatAudioDriver,
    setCompatAudioDriver,
    compatVirtualDesktop,
    setCompatVirtualDesktop,
    compatVirtualDesktopRes,
    setCompatVirtualDesktopRes,
    compatDxvkHud,
    setCompatDxvkHud,
    compatMangoHud,
    setCompatMangoHud,
    compatMangoHudHidden,
    setCompatMangoHudHidden,
    compatUmu,
    setCompatUmu,
    compatController,
    setCompatController,
    compatAnticheat,
    setCompatAnticheat,
    compatGameMode,
    setCompatGameMode,
    compatGamescope,
    setCompatGamescope,
    compatGamescopeArgs,
    setCompatGamescopeArgs,
    compatGamescopeMode,
    setCompatGamescopeMode,
    compatGamescopeGameWidth,
    setCompatGamescopeGameWidth,
    compatGamescopeGameHeight,
    setCompatGamescopeGameHeight,
    compatGamescopeWindowWidth,
    setCompatGamescopeWindowWidth,
    compatGamescopeWindowHeight,
    setCompatGamescopeWindowHeight,
    compatGamescopeFilter,
    setCompatGamescopeFilter,
    compatGamescopeFsrSharpness,
    setCompatGamescopeFsrSharpness,
    compatGamescopeFpsLimit,
    setCompatGamescopeFpsLimit,
    compatGamescopeRefreshRate,
    setCompatGamescopeRefreshRate,
    compatGamescopeAdaptiveSync,
    setCompatGamescopeAdaptiveSync,
    compatGamescopeHdr,
    setCompatGamescopeHdr,
    compatGamescopeStretch,
    setCompatGamescopeStretch,
    compatGamescopeForceWindowsFullscreen,
    setCompatGamescopeForceWindowsFullscreen,
    compatPrime,
    setCompatPrime,
    compatUseSpecificGpu,
    setCompatUseSpecificGpu,
    compatPreLaunch,
    setCompatPreLaunch,
    compatEnvPairs,
    setCompatEnvPairs,
    compatDllPairs,
    setCompatDllPairs,
    excludedGlobalEnv,
    setExcludedGlobalEnv,
    excludedGlobalDlls,
    setExcludedGlobalDlls,
    globalCompatSettings,
    availableRunners,
    availablePrefixes,
    runningTool,
    fetchingMetadata,
    metadataResults,
    showMetadataPanel,
    setShowMetadataPanel,
    applyingMetadata,
    mediaFetchSlot,
    setMediaFetchSlot,
    fetchingImageKey,
    artworkSearchQuery,
    setArtworkSearchQuery,
    artworkFilesVersion,
    clearArtworkSlots,
    handlePrefillCost,
    resetPlaytimeEdits,
    handleFetchMetadata,
    handleApplyMetadata,
    handleFetchImage,
    handleApplyFetchedImage,
    handlePickImage,
    handleRemoveImage,
    handleApplyIgdbImage,
    restoreOriginalArtwork,
    artworkChangedFromOpen,
    openFolderAndDetectSize,
    clearSize,
    handleDetectVersion,
    handlePickExecutable,
    handlePickScript,
    handlePickCompanion,
    addCompanionApp,
    updateCompanionApp,
    removeCompanionApp,
    handlePickRunner,
    handlePickPrefix,
    handlePickWorkingDir,
    handleRunWineTool,
    handleToggleExcludeGlobalEnv,
    handleToggleExcludeGlobalDll,
    handleRemoveFromGlobalEnv,
    handleRemoveFromGlobalDll,
    saveEdits,
    isDirty: dirtyCount > 0,
    dirtyCount,
    dirtyBySection,
    dirtyKeys,
    resetSection,
    resetAll,
  };
}


