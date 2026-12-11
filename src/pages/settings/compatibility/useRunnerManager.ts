import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import { usePersistedState } from "../../../hooks/usePersistedState";

import {
  PROTON_SOURCES,
  type CompatSettingsSubtab,
  type CompatibilityRunner,
  type RemoteRunnerRelease,
  type RunnerInstallProgress,
} from "./types";
import type { CompatibilityCore } from "./useCompatibilityCore";

export type RunnerViewMode = "installed" | "download" | "settings";
export type RunnerSource =
  | "ge-proton"
  | "cachyos"
  | "proton-em"
  | "wine-ge"
  | "kron4ek"
  | "soda"
  | "custom";

/**
 * Runner manager state and actions: installed runners, remote releases,
 * installs / cancels / deletes and the live install-progress event listener.
 */
export function useRunnerManager(
  core: Pick<CompatibilityCore, "runners" | "fetchRunners" | "settings" | "setRunners">,
  activeSubtab: CompatSettingsSubtab,
) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { runners, fetchRunners, setRunners } = core;

  const [runnerViewMode, setRunnerViewMode] = usePersistedState<RunnerViewMode>(
    "gamelib.settings.compatibility.runner_view_mode_v1",
    "installed",
    ["installed", "download", "settings"],
  );
  const [runnerSearch, setRunnerSearch] = useState("");
  const [runnerFilter, setRunnerFilter] = useState<"all" | "proton" | "wine">("all");
  const [activeSource, setActiveSource] = useState<RunnerSource>("ge-proton");
  const [releases, setReleases] = useState<RemoteRunnerRelease[]>([]);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [customUrl, setCustomUrl] = useState("");
  const [customRunnerName, setCustomRunnerName] = useState("");
  const [customTargetType, setCustomTargetType] = useState<"proton" | "wine">("proton");
  const [activeProgress, setActiveProgress] = useState<RunnerInstallProgress | null>(null);
  const [runnerToDelete, setRunnerToDelete] = useState<CompatibilityRunner | null>(null);
  const [isDeletingRunner, setIsDeletingRunner] = useState(false);
  const [installingRunners, setInstallingRunners] = useState<Record<string, boolean>>({});
  const [scanningInstalledRunners, setScanningInstalledRunners] = useState(false);

  const totalRunnerStorage = useMemo(() => {
    return runners.reduce((acc, r) => acc + (r.sizeBytes || 0), 0);
  }, [runners]);

  const activeDefaultRunner = useMemo(() => {
    // The runner paths are compared against the live settings store via the
    // caller's `updateSettings` owner, so read the current value lazily.
    const defaultPath = core.settings.defaultRunnerPath;
    if (!defaultPath) return null;
    return runners.find((r) => r.path === defaultPath) || null;
  }, [runners, core.settings.defaultRunnerPath]);

  const deferredRunnerSearch = useDeferredValue(runnerSearch);

  const filteredRunners = useMemo(() => {
    const q = deferredRunnerSearch.trim().toLowerCase();
    return runners.filter((r) => {
      if (runnerFilter === "proton" && !r.isProton) return false;
      if (runnerFilter === "wine" && r.isProton) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.kind.toLowerCase().includes(q) ||
        r.path.toLowerCase().includes(q) ||
        (r.version && r.version.toLowerCase().includes(q))
      );
    });
  }, [runners, deferredRunnerSearch, runnerFilter]);

  useEffect(() => {
    const unlistenPromise = listen<RunnerInstallProgress>("runner-install-progress", (event) => {
      const payload = event.payload;
      const status = payload.status || payload.phase;
      const errorMsg = payload.error || payload.errorMessage;
      setActiveProgress({
        ...payload,
        phase: (status as any) || payload.phase || "downloading",
        errorMessage: errorMsg,
      });
      if (status === "completed") {
        showToast(t("compatibility.installSuccess", { name: payload.runnerName }), "success");
        fetchRunners();
        setInstallingRunners((prev) => ({ ...prev, [payload.runnerName]: false }));
        setTimeout(() => {
          setActiveProgress((curr) => (curr?.runnerName === payload.runnerName ? null : curr));
        }, 4000);
      } else if (status === "failed" || status === "error") {
        showToast(
          t("compatibility.installError", {
            error: errorMsg || payload.runnerName,
          }),
          "error"
        );
        setInstallingRunners((prev) => ({ ...prev, [payload.runnerName]: false }));
      }
    });

    return () => {
      unlistenPromise.then((fn) => fn()).catch(console.error);
    };
  }, [fetchRunners, showToast, t]);

  // Sequence guard: switching sources quickly must not let a slow earlier
  // response overwrite the list (or spinner) of the source now on screen.
  const releasesRequestRef = useRef(0);

  const fetchReleases = useCallback(
    async (source: string, forceRefresh = false) => {
      if (source === "custom") return;
      const request = ++releasesRequestRef.current;
      setLoadingReleases(true);
      try {
        const list = await invoke<RemoteRunnerRelease[]>("fetch_available_runners", {
          source,
          forceRefresh,
        });
        if (request !== releasesRequestRef.current) return;
        setReleases(list);
      } catch (err) {
        if (request !== releasesRequestRef.current) return;
        console.error("Failed to fetch available runners:", err);
        showToast(t("compatibility.archiveInstallError", { error: String(err) }), "error");
      } finally {
        if (request === releasesRequestRef.current) setLoadingReleases(false);
      }
    },
    [showToast, t]
  );

  useEffect(() => {
    if (activeSubtab === "runners" && runnerViewMode === "download" && activeSource !== "custom") {
      fetchReleases(activeSource);
    }
  }, [activeSubtab, runnerViewMode, activeSource, fetchReleases]);

  // Deep auto-detection: the backend returns listRunners() plus anything
  // found only by scanning the other well-known install roots. Merge by
  // path (existing entries win, in place) so the scan only ever appends.
  const handleScanInstalledRunners = useCallback(async () => {
    if (scanningInstalledRunners) return;
    setScanningInstalledRunners(true);
    try {
      const scanned = await invoke<CompatibilityRunner[]>("scan_installed_runners");
      const seen = new Set(runners.map((r) => r.path.toLowerCase()));
      const merged = [...runners];
      let added = 0;
      for (const runner of scanned) {
        const key = runner.path.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(runner);
        added += 1;
      }
      if (added > 0) setRunners(merged);
      showToast(
        t("compatibility.scanInstalledRunnersResult", { added, total: merged.length }),
        "success",
      );
    } catch (err) {
      showToast(t("compatibility.scanInstalledRunnersError", { error: String(err) }), "error");
    } finally {
      setScanningInstalledRunners(false);
    }
  }, [runners, scanningInstalledRunners, setRunners, showToast, t]);

  const handleInstallRelease = async (rel: RemoteRunnerRelease) => {
    try {
      setInstallingRunners((prev) => ({ ...prev, [rel.name]: true }));
      const targetType = rel.targetType || (PROTON_SOURCES.includes(rel.source) ? "proton" : "wine");
      await invoke("install_compatibility_runner", {
        downloadUrl: rel.downloadUrl,
        filename: rel.filename,
        runnerName: rel.name,
        targetType,
      });
    } catch (err) {
      showToast(t("compatibility.installError", { error: String(err) }), "error");
      setInstallingRunners((prev) => ({ ...prev, [rel.name]: false }));
    }
  };

  const handleCancelInstall = async () => {
    if (!activeProgress) return;
    try {
      await invoke("cancel_runner_install", { runnerName: activeProgress.runnerName });
      showToast(t("compatibility.cancelInstall"), "info");
      setActiveProgress(null);
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleInstallCustomUrl = async () => {
    const url = customUrl.trim();
    if (!url) return;
    const name = customRunnerName.trim() || url.split("/").pop()?.split("?")[0] || "custom-runner";
    const filename = url.split("/").pop()?.split("?")[0] || `${name}.tar.xz`;
    try {
      setInstallingRunners((prev) => ({ ...prev, [name]: true }));
      await invoke("install_compatibility_runner", {
        downloadUrl: url,
        filename,
        runnerName: name,
        targetType: customTargetType,
      });
      setCustomUrl("");
      setCustomRunnerName("");
    } catch (err) {
      showToast(t("compatibility.installError", { error: String(err) }), "error");
      setInstallingRunners((prev) => ({ ...prev, [name]: false }));
    }
  };

  const handleInstallFromArchive = async () => {
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        title: t("compatibility.selectArchiveFile"),
        filters: [
          {
            name: t("compatibility.runnerArchiveFilter"),
            extensions: ["gz", "xz", "zst", "zip", "tar"],
          },
        ],
      });
      if (selected && typeof selected === "string") {
        const extractedName = await invoke<string>("install_runner_from_archive", {
          archivePath: selected,
          targetType: "proton",
        });
        showToast(t("compatibility.archiveInstallSuccess", { name: extractedName }), "success");
        fetchRunners();
      }
    } catch (err) {
      showToast(t("compatibility.archiveInstallError", { error: String(err) }), "error");
    }
  };

  const handleDeleteRunnerConfirm = async () => {
    if (!runnerToDelete) return;
    setIsDeletingRunner(true);
    try {
      await invoke("delete_compatibility_runner", {
        runnerId: runnerToDelete.id,
        path: runnerToDelete.installDir || runnerToDelete.path,
      });
      showToast(t("compatibility.uninstallSuccess", { name: runnerToDelete.name }), "success");
      setRunnerToDelete(null);
      fetchRunners();
    } catch (err) {
      showToast(t("compatibility.uninstallError", { error: String(err) }), "error");
    } finally {
      setIsDeletingRunner(false);
    }
  };

  const handleOpenRunnerFolder = async (dirPath: string) => {
    try {
      await openPath(dirPath);
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  return {
    // state
    runnerViewMode,
    runnerSearch,
    runnerFilter,
    activeSource,
    releases,
    loadingReleases,
    customUrl,
    customRunnerName,
    customTargetType,
    activeProgress,
    runnerToDelete,
    isDeletingRunner,
    installingRunners,
    scanningInstalledRunners,
    // derived
    totalRunnerStorage,
    activeDefaultRunner,
    filteredRunners,
    // setters
    setRunnerViewMode,
    setRunnerSearch,
    setRunnerFilter,
    setActiveSource,
    setCustomUrl,
    setCustomRunnerName,
    setCustomTargetType,
    setActiveProgress,
    setRunnerToDelete,
    // handlers
    fetchReleases,
    handleScanInstalledRunners,
    handleInstallRelease,
    handleCancelInstall,
    handleInstallCustomUrl,
    handleInstallFromArchive,
    handleDeleteRunnerConfirm,
    handleOpenRunnerFolder,
  };
}

export type RunnerManager = ReturnType<typeof useRunnerManager>;
