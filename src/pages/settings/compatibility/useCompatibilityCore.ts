import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";

import type { CompatibilityRunner, LinuxSystemStatus } from "./types";
import { useCompatibilitySettings } from "./useCompatibilitySettings";

/**
 * Core compatibility state: the global settings store, detected runners, the
 * Linux system status, and the generic maintenance / env / DLL actions that
 * are shared by more than one subtab.
 */
export function useCompatibilityCore() {
  const { t } = useLanguage();
  const { showToast } = useToast();

  const { settings, updateSettings, replaceSettings } = useCompatibilitySettings(
    useCallback(
      (err: unknown) => showToast(t("compatibility.saveFailed", { error: String(err) }), "error"),
      [showToast, t],
    ),
  );

  const [runners, setRunners] = useState<CompatibilityRunner[]>([]);
  const [systemStatus, setSystemStatus] = useState<LinuxSystemStatus | null>(null);
  const [loadingRunners, setLoadingRunners] = useState(false);
  const [runningMaintenance, setRunningMaintenance] = useState(false);
  const [installingRuntimes, setInstallingRuntimes] = useState(false);
  const [killingWineserver, setKillingWineserver] = useState(false);

  // New env var inputs
  const [newEnvKey, setNewEnvKey] = useState("");
  const [newEnvVal, setNewEnvVal] = useState("");

  // New DLL override inputs
  const [newDllName, setNewDllName] = useState("");
  const [newDllMode, setNewDllMode] = useState("n,b");

  const fetchSystemStatus = useCallback(() => {
    invoke<LinuxSystemStatus>("get_compatibility_system_status")
      .then((status) => setSystemStatus(status))
      .catch((e) => console.error("Failed to fetch system status", e));
  }, []);

  const fetchRunners = useCallback(async () => {
    setLoadingRunners(true);
    try {
      const list = await invoke<CompatibilityRunner[]>("list_compatibility_runners");
      setRunners(list);
    } catch (err) {
      console.error("Failed to detect compatibility runners", err);
    } finally {
      setLoadingRunners(false);
    }
  }, []);

  useEffect(() => {
    fetchRunners();
    fetchSystemStatus();
  }, [fetchRunners, fetchSystemStatus]);

  const handleInstallRuntimes = useCallback(async () => {
    setInstallingRuntimes(true);
    try {
      await invoke("install_anticheat_runtimes");
      showToast(t("compatibility.runtimesInstalled"), "success");
    } catch (err) {
      showToast(t("compatibility.runtimesInstallFailed", { error: String(err) }), "error");
    } finally {
      setInstallingRuntimes(false);
      fetchSystemStatus();
    }
  }, [fetchSystemStatus, showToast, t]);

  const handleBrowsePrefixDir = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: t("compatibility.selectPrefixDir"),
      });
      if (selected && typeof selected === "string") {
        updateSettings((prev) => ({ ...prev, defaultPrefixBaseDir: selected }));
        showToast(t("compatibility.prefixDirUpdated"), "success");
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleBrowseRunner = async () => {
    try {
      const selected = await openDialog({
        directory: false,
        multiple: false,
        title: t("compatibility.selectRunnerExecutable"),
      });
      if (selected && typeof selected === "string") {
        updateSettings((prev) => ({ ...prev, defaultRunnerPath: selected }));
        showToast(t("compatibility.runnerSelected"), "success");
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleAddEnvVar = () => {
    const k = newEnvKey.trim();
    if (!k) return;
    updateSettings((prev) => ({
      ...prev,
      customEnvironmentVariables: {
        ...prev.customEnvironmentVariables,
        [k]: newEnvVal.trim(),
      },
    }));
    setNewEnvKey("");
    setNewEnvVal("");
  };

  const handleRemoveEnvVar = (k: string) => {
    updateSettings((prev) => {
      const copy = { ...prev.customEnvironmentVariables };
      delete copy[k];
      return { ...prev, customEnvironmentVariables: copy };
    });
  };

  const handleAddDllOverride = () => {
    const name = newDllName.trim().toLowerCase().replace(/\.dll$/, "");
    if (!name) return;
    updateSettings((prev) => ({
      ...prev,
      customDllOverrides: {
        ...prev.customDllOverrides,
        [name]: newDllMode,
      },
    }));
    setNewDllName("");
  };

  const handleRemoveDllOverride = (name: string) => {
    updateSettings((prev) => {
      const copy = { ...prev.customDllOverrides };
      delete copy[name];
      return { ...prev, customDllOverrides: copy };
    });
  };

  const handleRunTool = async (tool: string) => {
    setRunningMaintenance(true);
    try {
      await invoke("run_wine_tool", {
        runnerPath: settings.defaultRunnerPath || null,
        prefixPath: null,
        gameId: null,
        tool,
        args: null,
      });
      showToast(t("compatibility.toolLaunched", { tool }), "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setRunningMaintenance(false);
    }
  };

  const handleKillAllWineservers = async () => {
    setKillingWineserver(true);
    try {
      await invoke("run_wine_tool", {
        runnerPath: null,
        prefixPath: null,
        gameId: null,
        tool: "kill",
        args: null,
      });
      showToast(t("compatibility.killWineserverSuccess"), "success");
    } catch (err) {
      showToast(t("compatibility.killWineserverError", { error: String(err) }), "error");
    } finally {
      setKillingWineserver(false);
    }
  };

  return {
    // state
    settings,
    runners,
    systemStatus,
    loadingRunners,
    runningMaintenance,
    installingRuntimes,
    newEnvKey,
    newEnvVal,
    newDllName,
    newDllMode,
    killingWineserver,
    // setters
    setNewEnvKey,
    setNewEnvVal,
    setNewDllName,
    setNewDllMode,
    replaceSettings,
    // handlers
    updateSettings,
    fetchRunners,
    fetchSystemStatus,
    handleInstallRuntimes,
    handleBrowsePrefixDir,
    handleBrowseRunner,
    handleAddEnvVar,
    handleRemoveEnvVar,
    handleAddDllOverride,
    handleRemoveDllOverride,
    handleRunTool,
    handleKillAllWineservers,
  };
}

export type CompatibilityCore = ReturnType<typeof useCompatibilityCore>;
