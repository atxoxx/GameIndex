import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

import { useLanguage } from "../../../../context/LanguageContext";
import { useToast } from "../../../../context/ToastContext";
import type { AnticheatCheckResult, Game, OnlineFixInfo } from "../../../../types/game";
import type { CompatibilitySettings } from "../../../../pages/settings/compatibility/types";

export interface UseCompatibilityDraftArgs {
  game: Game;
  /** Platform default for the Wine/Proton toggle on a Linux host. */
  compatEnabledByDefault: boolean;
}

/**
 * Per-game compatibility draft: Wine/Proton settings, global-compat
 * introspection, the compat-specific file pickers and wine-tool launcher,
 * plus the derived labels shown in the compatibility sections.
 */
export function useCompatibilityDraft({
  game,
  compatEnabledByDefault,
}: UseCompatibilityDraftArgs) {
  const { t } = useLanguage();
  const { showToast } = useToast();


  // ── Compatibility / Proton / Wine State ──────────────────────────
  const [compatEnabled, setCompatEnabled] = useState(
    game.compatibility?.enabled ?? compatEnabledByDefault
  );
  const [compatRunnerType, setCompatRunnerType] = useState<"default" | "proton" | "wine" | "custom">(
    game.compatibility?.runnerType ?? "default"
  );
  const [compatCustomRunner, setCompatCustomRunner] = useState(
    game.compatibility?.customRunnerPath ?? ""
  );
  const [compatPrefix, setCompatPrefix] = useState(
    game.compatibility?.customWinePrefix ?? ""
  );
  const [compatArch, setCompatArch] = useState<"win64" | "win32">(
    game.compatibility?.arch ?? "win64"
  );
  const [compatWorkingDir, setCompatWorkingDir] = useState(
    game.compatibility?.workingDir ?? ""
  );
  const [compatOnlineFix, setCompatOnlineFix] = useState(
    game.compatibility?.onlineFix === true
  );
  const [onlineFixInfo, setOnlineFixInfo] = useState<OnlineFixInfo | null>(null);
  useEffect(() => {
    if (!/\.exe$/i.test(game.path || "")) {
      setOnlineFixInfo(null);
      return;
    }
    let cancelled = false;
    invoke<OnlineFixInfo>("detect_online_fix", { exePath: game.path })
      .then((info) => {
        if (!cancelled) setOnlineFixInfo(info);
      })
      .catch(() => {
        if (!cancelled) setOnlineFixInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [game.path]);
  const [compatDxvk, setCompatDxvk] = useState<boolean | null>(
    game.compatibility?.enableDxvk ?? null
  );
  const [compatVkd3d, setCompatVkd3d] = useState<boolean | null>(
    game.compatibility?.enableVkd3d ?? null
  );
  const [compatVkd3dDescriptorHeap, setCompatVkd3dDescriptorHeap] = useState<boolean | null>(
    game.compatibility?.enableVkd3dDescriptorHeap ?? null
  );
  const [compatEsync, setCompatEsync] = useState<boolean | null>(
    game.compatibility?.enableEsync ?? null
  );
  const [compatFsync, setCompatFsync] = useState<boolean | null>(
    game.compatibility?.enableFsync ?? null
  );
  const [compatNvapi, setCompatNvapi] = useState<boolean | null>(
    game.compatibility?.enableDxvkNvapi ?? null
  );
  const [compatNtsync, setCompatNtsync] = useState<boolean | null>(
    game.compatibility?.enableNtsync ?? null
  );
  const [compatDxvkAsync, setCompatDxvkAsync] = useState<boolean | null>(
    game.compatibility?.enableDxvkAsync ?? null
  );
  const [compatWayland, setCompatWayland] = useState<boolean | null>(
    game.compatibility?.enableWayland ?? null
  );
  const [compatWow64, setCompatWow64] = useState<boolean | null>(
    game.compatibility?.enableWow64 ?? null
  );
  const [compatLargeAddress, setCompatLargeAddress] = useState<boolean | null>(
    game.compatibility?.enableLargeAddressAware ?? null
  );
  const [compatWineDebug, setCompatWineDebug] = useState(
    game.compatibility?.wineDebug ?? ""
  );
  const [compatAudioDriver, setCompatAudioDriver] = useState(
    game.compatibility?.audioDriver ?? ""
  );
  const [compatVirtualDesktop, setCompatVirtualDesktop] = useState<boolean | null>(
    game.compatibility?.virtualDesktop ?? null
  );
  const [compatVirtualDesktopRes, setCompatVirtualDesktopRes] = useState(
    game.compatibility?.virtualDesktopRes ?? ""
  );
  const [compatDxvkHud, setCompatDxvkHud] = useState(
    game.compatibility?.dxvkHud ?? ""
  );
  const [compatMangoHud, setCompatMangoHud] = useState<boolean | null>(
    game.compatibility?.enableMangoHud ?? null
  );
  const [compatMangoHudHidden, setCompatMangoHudHidden] = useState<boolean | null>(
    game.compatibility?.mangohudHidden ?? null
  );
  const [compatUmu, setCompatUmu] = useState<boolean | null>(
    game.compatibility?.enableUmuLauncher ?? null
  );
  const [compatController, setCompatController] = useState<boolean | null>(
    game.compatibility?.enableControllerSupport ?? null
  );
  const [compatAnticheat, setCompatAnticheat] = useState<boolean | null>(
    game.compatibility?.enableAnticheatSupport ?? null
  );
  const [compatGameMode, setCompatGameMode] = useState<boolean | null>(
    game.compatibility?.enableGameMode ?? null
  );
  const [compatGamescope, setCompatGamescope] = useState<boolean | null>(
    game.compatibility?.enableGamescope ?? null
  );
  const [compatGamescopeArgs, setCompatGamescopeArgs] = useState(
    game.compatibility?.gamescopeArgs ?? ""
  );
  const [compatGamescopeMode, setCompatGamescopeMode] = useState<"fullscreen" | "borderless" | "windowed" | "">(
    (game.compatibility?.gamescopeMode as "fullscreen" | "borderless" | "windowed") || ""
  );
  const [compatGamescopeGameWidth, setCompatGamescopeGameWidth] = useState<number | undefined>(
    game.compatibility?.gamescopeGameWidth ?? undefined
  );
  const [compatGamescopeGameHeight, setCompatGamescopeGameHeight] = useState<number | undefined>(
    game.compatibility?.gamescopeGameHeight ?? undefined
  );
  const [compatGamescopeWindowWidth, setCompatGamescopeWindowWidth] = useState<number | undefined>(
    game.compatibility?.gamescopeWindowWidth ?? undefined
  );
  const [compatGamescopeWindowHeight, setCompatGamescopeWindowHeight] = useState<number | undefined>(
    game.compatibility?.gamescopeWindowHeight ?? undefined
  );
  const [compatGamescopeFilter, setCompatGamescopeFilter] = useState<"fsr" | "nis" | "linear" | "nearest" | "integer" | "">(
    (game.compatibility?.gamescopeFilter as "fsr" | "nis" | "linear" | "nearest" | "integer") || ""
  );
  const [compatGamescopeFsrSharpness, setCompatGamescopeFsrSharpness] = useState<number | undefined>(
    game.compatibility?.gamescopeFsrSharpness ?? undefined
  );
  const [compatGamescopeFpsLimit, setCompatGamescopeFpsLimit] = useState<number | undefined>(
    game.compatibility?.gamescopeFpsLimit ?? undefined
  );
  const [compatGamescopeRefreshRate, setCompatGamescopeRefreshRate] = useState<number | undefined>(
    game.compatibility?.gamescopeRefreshRate ?? undefined
  );
  const [compatGamescopeAdaptiveSync, setCompatGamescopeAdaptiveSync] = useState<boolean | null>(
    game.compatibility?.gamescopeAdaptiveSync ?? null
  );
  const [compatGamescopeHdr, setCompatGamescopeHdr] = useState<boolean | null>(
    game.compatibility?.gamescopeHdr ?? null
  );
  const [compatGamescopeStretch, setCompatGamescopeStretch] = useState<boolean | null>(
    game.compatibility?.gamescopeStretch ?? null
  );
  const [compatGamescopeForceWindowsFullscreen, setCompatGamescopeForceWindowsFullscreen] = useState<boolean | null>(
    game.compatibility?.gamescopeForceWindowsFullscreen ?? null
  );
  const [compatPrime, setCompatPrime] = useState<boolean | null>(
    game.compatibility?.primeRenderOffload ?? null
  );
  const [compatUseSpecificGpu, setCompatUseSpecificGpu] = useState<boolean | null>(
    game.compatibility?.useSpecificGpu ?? null
  );
  const [compatPreLaunch, setCompatPreLaunch] = useState(
    game.compatibility?.preLaunchWrapper ?? ""
  );
  const [compatEnvPairs, setCompatEnvPairs] = useState<{ key: string; value: string }[]>(() => {
    if (!game.compatibility?.environmentVariables) return [];
    return Object.entries(game.compatibility.environmentVariables).map(([k, v]) => ({ key: k, value: v }));
  });
  const [compatDllPairs, setCompatDllPairs] = useState<{ dll: string; mode: string }[]>(() => {
    if (!game.compatibility?.dllOverrides) return [];
    return Object.entries(game.compatibility.dllOverrides).map(([k, v]) => ({ dll: k, mode: v }));
  });
  const [excludedGlobalEnv, setExcludedGlobalEnv] = useState<string[]>(
    game.compatibility?.excludedGlobalEnv ?? []
  );
  const [excludedGlobalDlls, setExcludedGlobalDlls] = useState<string[]>(
    game.compatibility?.excludedGlobalDlls ?? []
  );
  const [globalCompatSettings, setGlobalCompatSettings] = useState<CompatibilitySettings | null>(null);
  const [availableRunners, setAvailableRunners] = useState<Array<{ id: string; name: string; path: string; kind: string }>>([]);
  const [availablePrefixes, setAvailablePrefixes] = useState<Array<{ id: string; name: string; path: string }>>([]);
  const [runningTool, setRunningTool] = useState<string | null>(null);

  // The "hide MangoHud by default" override only makes sense when the
  // overlay will actually run: explicitly on for this game, or left on
  // the global default and the global setting enables MangoHud.
  const mangohudActive =
    compatMangoHud === true ||
    (compatMangoHud === null && (globalCompatSettings?.enableMangoHud ?? false));

  useEffect(() => {
    invoke<Array<{ id: string; name: string; path: string; kind: string }>>("list_compatibility_runners")
      .then((r) => setAvailableRunners(r || []))
      .catch(() => {});
    invoke<CompatibilitySettings>("get_compatibility_settings")
      .then((s) => setGlobalCompatSettings(s || null))
      .catch(() => {});
    invoke<Array<{ id: string; name: string; path: string }>>("list_wine_prefixes")
      .then((list) => setAvailablePrefixes(list || []))
      .catch(() => {});
  }, []);

  // Advisory anti-cheat warning (backend `detect_anticheat_problem`): only
  // warns on concrete evidence (markers next to the exe or a known-blocked
  // title) plus a missing runtime / disabled support / non-Proton runner.
  // Re-runs when the runner or the toggle changes so the chip clears as
  // soon as the setup is fixed. Never gates a launch.
  const [anticheatInfo, setAnticheatInfo] = useState<AnticheatCheckResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    invoke<AnticheatCheckResult>("detect_anticheat_problem", {
      exePath: game.path || "",
      title: game.name || "",
      steamAppId: game.steamAppId ?? null,
      runnerType: compatRunnerType,
      customRunnerPath: compatCustomRunner.trim() || null,
      defaultRunnerPath: globalCompatSettings?.defaultRunnerPath ?? null,
      enableAnticheatSupport:
        compatAnticheat ?? globalCompatSettings?.enableAnticheatSupport ?? null,
    })
      .then((info) => {
        if (!cancelled) setAnticheatInfo(info ?? null);
      })
      .catch(() => {
        if (!cancelled) setAnticheatInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    game.path,
    game.name,
    game.steamAppId,
    compatRunnerType,
    compatCustomRunner,
    compatAnticheat,
    globalCompatSettings?.defaultRunnerPath,
    globalCompatSettings?.enableAnticheatSupport,
  ]);

  const handleToggleExcludeGlobalEnv = (key: string) => {
    setExcludedGlobalEnv((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleToggleExcludeGlobalDll = (dll: string) => {
    setExcludedGlobalDlls((prev) =>
      prev.includes(dll) ? prev.filter((d) => d !== dll) : [...prev, dll]
    );
  };

  const handleRemoveFromGlobalEnv = async (key: string) => {
    if (!globalCompatSettings) return;
    const updatedEnv = { ...globalCompatSettings.customEnvironmentVariables };
    delete updatedEnv[key];
    const updatedSettings: CompatibilitySettings = {
      ...globalCompatSettings,
      customEnvironmentVariables: updatedEnv,
    };
    try {
      await invoke("set_compatibility_settings", { settings: updatedSettings });
      setGlobalCompatSettings(updatedSettings);
      setExcludedGlobalEnv((prev) => prev.filter((k) => k !== key));
      showToast(t("gameEdit.compatibility.globalEnvRemoved", { key }) || `Removed ${key} from global environment`, "success");
    } catch (err) {
      showToast(t("edit.toast.globalSettingsFailed", { error: String(err) }), "error");
    }
  };

  const handleRemoveFromGlobalDll = async (dll: string) => {
    if (!globalCompatSettings) return;
    const updatedDlls = { ...globalCompatSettings.customDllOverrides };
    delete updatedDlls[dll];
    const updatedSettings: CompatibilitySettings = {
      ...globalCompatSettings,
      customDllOverrides: updatedDlls,
    };
    try {
      await invoke("set_compatibility_settings", { settings: updatedSettings });
      setGlobalCompatSettings(updatedSettings);
      setExcludedGlobalDlls((prev) => prev.filter((d) => d !== dll));
      showToast(t("gameEdit.compatibility.globalDllRemoved", { dll }) || `Removed ${dll} from global DLL overrides`, "success");
    } catch (err) {
      showToast(t("edit.toast.globalSettingsFailed", { error: String(err) }), "error");
    }
  };

  const handlePickRunner = async () => {
    try {
      const picked = await open({ multiple: false, title: t("gameEdit.compatibility.pickRunner") || "Select Wine/Proton runner" });
      if (picked && typeof picked === "string") {
        setCompatCustomRunner(picked);
        setCompatRunnerType("custom");
      }
    } catch (err) {
      console.error("Failed to pick runner", err);
    }
  };

  const handlePickPrefix = async () => {
    try {
      const picked = await open({ directory: true, multiple: false, title: t("gameEdit.compatibility.pickPrefix") || "Select WINEPREFIX directory" });
      if (picked && typeof picked === "string") {
        setCompatPrefix(picked);
      }
    } catch (err) {
      console.error("Failed to pick prefix", err);
    }
  };

  const handlePickWorkingDir = async () => {
    try {
      const picked = await open({ directory: true, multiple: false, title: t("gameEdit.compatibility.pickWorkingDir") || "Select Working Directory" });
      if (picked && typeof picked === "string") {
        setCompatWorkingDir(picked);
      }
    } catch (err) {
      console.error("Failed to pick working dir", err);
    }
  };

  const handleRunWineTool = async (tool: string, args?: string[]) => {
    setRunningTool(tool);
    try {
      const effectivePrefix = compatPrefix.trim() || undefined;
      const effectiveRunner = compatRunnerType === "custom" && compatCustomRunner.trim()
        ? compatCustomRunner.trim()
        : undefined;

      await invoke("run_wine_tool", {
        gameId: game.id,
        prefixPath: effectivePrefix,
        runnerPath: effectiveRunner,
        tool,
        args,
      });
      showToast(t("gameEdit.compatibility.toolStarted", { tool }) || `Launched ${tool}`, "success");
    } catch (err) {
      showToast(t("gameEdit.compatibility.toolError", { tool, error: String(err) }) || `Failed to run ${tool}: ${err}`, "error");
    } finally {
      setRunningTool(null);
    }
  };

  const selectedRunner = availableRunners.find(
    (r) => r.path === compatCustomRunner.trim()
  );
  const hasRunnerOverride =
    Boolean(compatCustomRunner.trim()) || compatRunnerType !== "default";
  const runnerSelectValue =
    selectedRunner?.path ?? (hasRunnerOverride ? "custom" : "default");

  const defaultPrefixPath = globalCompatSettings?.defaultPrefix?.trim() || "";
  const defaultPrefixDisplay = (() => {
    if (!defaultPrefixPath) return "";
    const known = availablePrefixes.find((p) => p.path === defaultPrefixPath);
    return known ? `${known.name} (${known.path})` : defaultPrefixPath;
  })();
  const compatPrefixOverride = compatPrefix.trim();
  const hasUnknownPrefix =
    Boolean(compatPrefixOverride) &&
    !availablePrefixes.some((p) => p.path === compatPrefixOverride);

  const globalRunnerLabel = (() => {
    const path = globalCompatSettings?.defaultRunnerPath?.trim();
    if (!path) return t("gameEdit.compatibility.globalRunnerAuto") || "Auto-detect";
    return availableRunners.find((r) => r.path === path)?.name ?? path;
  })();
  const globalAudioDriverLabel = (() => {
    const driver = globalCompatSettings?.audioDriver;
    if (!driver || driver === "auto") return t("gameEdit.compatibility.globalAudioAuto") || "Auto";
    if (driver === "pulse") return "PulseAudio";
    if (driver === "alsa") return "ALSA";
    if (driver === "oss") return "OSS";
    return driver;
  })();
  const globalGamescopeModeLabel = (() => {
    const mode = globalCompatSettings?.gamescopeMode || "fullscreen";
    if (mode === "borderless") return t("compatibility.mode_borderless") || "Borderless";
    if (mode === "windowed") return t("compatibility.mode_windowed") || "Windowed";
    return t("compatibility.mode_fullscreen") || "Fullscreen";
  })();
  const globalGamescopeFilterLabel = (() => {
    switch (globalCompatSettings?.gamescopeFilter || "fsr") {
      case "auto":
        return t("compatibility.filter_auto") || "Auto";
      case "nis":
        return t("compatibility.filter_nis") || "NVIDIA NIS";
      case "linear":
        return t("compatibility.filter_linear") || "Linear";
      case "nearest":
        return t("compatibility.filter_nearest") || "Nearest";
      case "integer":
        return t("compatibility.filter_integer") || "Integer Scaling";
      default:
        return t("compatibility.filter_fsr") || "AMD FSR";
    }
  })();
  const globalSettingNone = t("gameEdit.compatibility.globalSettingNotSet") || "Not set";
  const globalWineDebugLabel = globalCompatSettings?.wineDebug || "-all";
  const globalVirtualDesktopResLabel = globalCompatSettings?.virtualDesktopRes || "1920x1080";
  const globalGameResLabel =
    globalCompatSettings?.gamescopeGameWidth && globalCompatSettings.gamescopeGameHeight
      ? `${globalCompatSettings.gamescopeGameWidth}x${globalCompatSettings.gamescopeGameHeight}`
      : globalSettingNone;
  const globalOutputResLabel =
    globalCompatSettings?.gamescopeWindowWidth && globalCompatSettings.gamescopeWindowHeight
      ? `${globalCompatSettings.gamescopeWindowWidth}x${globalCompatSettings.gamescopeWindowHeight}`
      : globalSettingNone;
  const globalGamescopeArgsLabel = globalCompatSettings?.gamescopeArgs || globalSettingNone;
  const globalFsrSharpnessLabel = String(globalCompatSettings?.gamescopeFsrSharpness ?? 5);
  const globalFpsLimitLabel =
    globalCompatSettings?.gamescopeFpsLimit != null
      ? String(globalCompatSettings.gamescopeFpsLimit)
      : globalSettingNone;
  const globalRefreshRateLabel =
    globalCompatSettings?.gamescopeRefreshRate != null
      ? String(globalCompatSettings.gamescopeRefreshRate)
      : globalSettingNone;


  return {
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
  };
}
