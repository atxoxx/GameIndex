import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";

import type { CompatSettingsSubtab, WinePrefixInfo } from "./types";
import type { CompatibilityCore } from "./useCompatibilityCore";
import type { RunnerViewMode } from "./useRunnerManager";

export type PrefixFilter = "all" | "games" | "standalone" | "win64" | "win32";
export type PrefixSort = "name" | "size" | "date" | "games";

/**
 * Wine prefix manager: list/filter state plus all of the prefix CRUD dialogs
 * and the per-prefix tool / winetricks / folder actions.
 */
export function usePrefixManager(
  core: Pick<CompatibilityCore, "settings" | "replaceSettings">,
  activeSubtab: CompatSettingsSubtab,
  runnerViewMode: RunnerViewMode,
) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { settings, replaceSettings } = core;

  // ── Prefix Manager State ────────────────────────────────────────────────
  const [prefixes, setPrefixes] = useState<WinePrefixInfo[]>([]);
  const [loadingPrefixes, setLoadingPrefixes] = useState(false);
  const [prefixSearch, setPrefixSearch] = useState("");
  const [prefixFilter, setPrefixFilter] = useState<PrefixFilter>("all");
  const [prefixSort, setPrefixSort] = useState<PrefixSort>("name");

  // Prefix Action & Dialog States
  const [createPrefixOpen, setCreatePrefixOpen] = useState(false);
  const [newPrefixName, setNewPrefixName] = useState("");
  const [newPrefixCustomPath, setNewPrefixCustomPath] = useState(false);
  const [newPrefixPath, setNewPrefixPath] = useState("");
  const [newPrefixArch, setNewPrefixArch] = useState<"win64" | "win32">("win64");
  const [newPrefixRunner, setNewPrefixRunner] = useState<string>("");
  const [creatingPrefix, setCreatingPrefix] = useState(false);

  const [duplicateTarget, setDuplicateTarget] = useState<WinePrefixInfo | null>(null);
  const [duplicateName, setDuplicateName] = useState("");
  const [duplicatingPrefix, setDuplicatingPrefix] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<WinePrefixInfo | null>(null);
  const [deletingPrefix, setDeletingPrefix] = useState(false);

  const [clearTarget, setClearTarget] = useState<WinePrefixInfo | null>(null);
  const [clearingPrefix, setClearingPrefix] = useState(false);

  // Orphan finder: prefixes with no linked game, outside the default base.
  // Loaded on demand (the scan walks every prefix to measure sizes).
  const [orphanPrefixes, setOrphanPrefixes] = useState<WinePrefixInfo[]>([]);
  const [loadingOrphans, setLoadingOrphans] = useState(false);
  const [orphanScanDone, setOrphanScanDone] = useState(false);
  const [orphanDeleteTarget, setOrphanDeleteTarget] = useState<WinePrefixInfo | null>(null);
  const [deletingOrphan, setDeletingOrphan] = useState(false);

  const [quickVerbsTarget, setQuickVerbsTarget] = useState<WinePrefixInfo | null>(null);
  const [installingVerb, setInstallingVerb] = useState<string | null>(null);

  const [activeDropdownPrefixId, setActiveDropdownPrefixId] = useState<string | null>(null);
  const [activeFolderDropdownId, setActiveFolderDropdownId] = useState<string | null>(null);

  const fetchPrefixes = useCallback(async () => {
    setLoadingPrefixes(true);
    try {
      const list = await invoke<WinePrefixInfo[]>("list_wine_prefixes");
      setPrefixes(list);
    } catch (err) {
      console.error("Failed to list prefixes:", err);
    } finally {
      setLoadingPrefixes(false);
    }
  }, []);

  useEffect(() => {
    if (
      activeSubtab === "prefixes" ||
      (activeSubtab === "runners" && runnerViewMode === "settings")
    ) {
      fetchPrefixes();
    }
  }, [activeSubtab, runnerViewMode, fetchPrefixes]);

  const handleSetDefaultPrefix = useCallback(
    async (path: string | null) => {
      const next = { ...settings, defaultPrefix: path };
      // Keep the shared store in sync before persisting. `replaceSettings`
      // only updates local state — the explicit invoke below does the save.
      replaceSettings(next);
      try {
        await invoke("set_compatibility_settings", { settings: next });
        if (path) {
          await invoke("register_custom_prefix", { path }).catch(() => {});
        }
        showToast(t("compatibility.defaultPrefixUpdated"), "success");
      } catch (err) {
        showToast(t("compatibility.saveFailed", { error: String(err) }), "error");
      }
      fetchPrefixes();
    },
    [settings, showToast, t, fetchPrefixes, replaceSettings],
  );

  const handleBrowseDefaultPrefix = useCallback(async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: t("compatibility.selectPrefixDir"),
      });
      if (selected && typeof selected === "string") {
        await handleSetDefaultPrefix(selected);
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  }, [handleSetDefaultPrefix, showToast, t]);

  const totalPrefixStorage = useMemo(() => {
    return prefixes.reduce((acc, p) => acc + (p.sizeBytes || 0), 0);
  }, [prefixes]);

  const healthyPrefixCount = useMemo(() => {
    return prefixes.filter((p) => p.isValid).length;
  }, [prefixes]);

  const win64Count = useMemo(() => {
    return prefixes.filter((p) => p.arch === "win64").length;
  }, [prefixes]);

  const win32Count = useMemo(() => {
    return prefixes.filter((p) => p.arch === "win32").length;
  }, [prefixes]);

  const deferredPrefixSearch = useDeferredValue(prefixSearch);

  const filteredPrefixes = useMemo(() => {
    const q = deferredPrefixSearch.trim().toLowerCase();
    const list = prefixes.filter((p) => {
      if (prefixFilter === "games" && p.associatedGames.length === 0) return false;
      if (prefixFilter === "standalone" && p.associatedGames.length > 0) return false;
      if (prefixFilter === "win64" && p.arch !== "win64") return false;
      if (prefixFilter === "win32" && p.arch !== "win32") return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.path.toLowerCase().includes(q) ||
        p.associatedGames.some((g) => g.title.toLowerCase().includes(q))
      );
    });

    return list.sort((a, b) => {
      if (prefixSort === "size") {
        return (b.sizeBytes || 0) - (a.sizeBytes || 0);
      }
      if (prefixSort === "date") {
        return (b.lastModified || 0) - (a.lastModified || 0);
      }
      if (prefixSort === "games") {
        return b.associatedGames.length - a.associatedGames.length;
      }
      return a.name.localeCompare(b.name);
    });
  }, [prefixes, deferredPrefixSearch, prefixFilter, prefixSort]);

  const handleCreatePrefix = async () => {
    const name = newPrefixName.trim();
    if (!name) return;
    setCreatingPrefix(true);
    try {
      await invoke("create_wine_prefix", {
        name,
        customPath: newPrefixCustomPath && newPrefixPath.trim() ? newPrefixPath.trim() : null,
        arch: newPrefixArch,
        runnerPath: newPrefixRunner || null,
      });
      showToast(t("compatibility.createPrefixSuccess", { name }), "success");
      setCreatePrefixOpen(false);
      setNewPrefixName("");
      setNewPrefixPath("");
      setNewPrefixCustomPath(false);
      fetchPrefixes();
    } catch (err) {
      showToast(t("compatibility.createPrefixError", { error: String(err) }), "error");
    } finally {
      setCreatingPrefix(false);
    }
  };

  const handleDuplicatePrefix = async () => {
    if (!duplicateTarget) return;
    const name = duplicateName.trim();
    if (!name) return;
    setDuplicatingPrefix(true);
    try {
      // `clone_wine_prefix` is the clone spelling of `duplicate_wine_prefix`;
      // both run the same handler (independent copy, no games linked).
      await invoke("clone_wine_prefix", {
        sourcePath: duplicateTarget.path,
        newName: name,
        targetPath: null,
      });
      showToast(t("compatibility.duplicateSuccess", { name }), "success");
      setDuplicateTarget(null);
      setDuplicateName("");
      fetchPrefixes();
    } catch (err) {
      showToast(t("compatibility.duplicateError", { error: String(err) }), "error");
    } finally {
      setDuplicatingPrefix(false);
    }
  };

  const handleDeletePrefix = async () => {
    if (!deleteTarget) return;
    setDeletingPrefix(true);
    try {
      const removedDefault = settings.defaultPrefix === deleteTarget.path;
      await invoke("delete_wine_prefix", { path: deleteTarget.path });
      showToast(t("compatibility.deleteSuccess"), "success");
      setDeleteTarget(null);
      if (removedDefault) {
        await handleSetDefaultPrefix(null);
      } else {
        fetchPrefixes();
      }
    } catch (err) {
      showToast(t("compatibility.deleteError", { error: String(err) }), "error");
    } finally {
      setDeletingPrefix(false);
    }
  };

  const fetchOrphanPrefixes = useCallback(async () => {
    setLoadingOrphans(true);
    try {
      const list = await invoke<WinePrefixInfo[]>("list_orphan_wine_prefixes");
      setOrphanPrefixes(list);
      setOrphanScanDone(true);
    } catch (err) {
      showToast(t("compatibility.orphanListError", { error: String(err) }), "error");
    } finally {
      setLoadingOrphans(false);
    }
  }, [showToast, t]);

  const orphanTotalBytes = useMemo(() => {
    return orphanPrefixes.reduce((acc, p) => acc + (p.sizeBytes || 0), 0);
  }, [orphanPrefixes]);

  const handleDeleteOrphanPrefix = async () => {
    if (!orphanDeleteTarget) return;
    setDeletingOrphan(true);
    try {
      // The backend re-checks game associations immediately before removal
      // and refuses if a game now uses this prefix.
      await invoke("delete_orphan_wine_prefix", { path: orphanDeleteTarget.path });
      showToast(t("compatibility.deleteSuccess"), "success");
      setOrphanDeleteTarget(null);
      fetchPrefixes();
      await fetchOrphanPrefixes();
    } catch (err) {
      showToast(t("compatibility.deleteError", { error: String(err) }), "error");
      // The backend may have refused (a game now uses it) — resync the list.
      fetchOrphanPrefixes();
    } finally {
      setDeletingOrphan(false);
    }
  };

  const handleClearPrefix = async () => {
    if (!clearTarget) return;
    setClearingPrefix(true);
    try {
      await invoke("clear_wine_prefix", {
        path: clearTarget.path,
        runnerPath: settings.defaultRunnerPath || null,
        arch: clearTarget.arch || "win64",
      });
      showToast(t("compatibility.clearSuccess"), "success");
      setClearTarget(null);
      fetchPrefixes();
    } catch (err) {
      showToast(t("compatibility.clearError", { error: String(err) }), "error");
    } finally {
      setClearingPrefix(false);
    }
  };

  const handleOpenPrefixFolder = async (prefixPath: string, subdir: string) => {
    try {
      await invoke("open_prefix_directory", { prefixPath, targetSubdir: subdir });
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setActiveFolderDropdownId(null);
    }
  };

  const handleRunToolOnPrefix = async (prefixPath: string, tool: string) => {
    setActiveDropdownPrefixId(null);
    try {
      await invoke("run_wine_tool", {
        runnerPath: settings.defaultRunnerPath || null,
        prefixPath,
        gameId: null,
        tool,
        args: null,
      });
      showToast(t("compatibility.toolLaunched", { tool }), "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleInstallVerb = async (prefixPath: string, verb: string) => {
    setInstallingVerb(verb);
    try {
      await invoke("install_winetricks_verb", {
        prefixPath,
        verb,
        runnerPath: settings.defaultRunnerPath || null,
      });
      showToast(t("compatibility.verbInstalled", { verb }), "success");
    } catch (err) {
      showToast(t("compatibility.verbInstallError", { verb, error: String(err) }), "error");
    } finally {
      setInstallingVerb(null);
    }
  };

  const handleImportPrefix = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: t("compatibility.importPrefixTitle"),
      });
      if (selected && typeof selected === "string") {
        await invoke("register_custom_prefix", { path: selected });
        showToast(t("compatibility.importPrefixSuccess"), "success");
        fetchPrefixes();
      }
    } catch (err) {
      showToast(t("compatibility.importPrefixError", { error: String(err) }), "error");
    }
  };

  return {
    // state
    prefixes,
    loadingPrefixes,
    prefixSearch,
    prefixFilter,
    prefixSort,
    createPrefixOpen,
    newPrefixName,
    newPrefixCustomPath,
    newPrefixPath,
    newPrefixArch,
    newPrefixRunner,
    creatingPrefix,
    duplicateTarget,
    duplicateName,
    duplicatingPrefix,
    deleteTarget,
    deletingPrefix,
    clearTarget,
    clearingPrefix,
    orphanPrefixes,
    loadingOrphans,
    orphanScanDone,
    orphanDeleteTarget,
    deletingOrphan,
    quickVerbsTarget,
    installingVerb,
    activeDropdownPrefixId,
    activeFolderDropdownId,
    // derived
    totalPrefixStorage,
    healthyPrefixCount,
    win64Count,
    win32Count,
    filteredPrefixes,
    orphanTotalBytes,
    // setters
    setPrefixSearch,
    setPrefixFilter,
    setPrefixSort,
    setCreatePrefixOpen,
    setNewPrefixName,
    setNewPrefixCustomPath,
    setNewPrefixPath,
    setNewPrefixArch,
    setNewPrefixRunner,
    setDuplicateTarget,
    setDuplicateName,
    setDeleteTarget,
    setClearTarget,
    setOrphanDeleteTarget,
    setQuickVerbsTarget,
    setActiveDropdownPrefixId,
    setActiveFolderDropdownId,
    // handlers
    fetchPrefixes,
    fetchOrphanPrefixes,
    handleSetDefaultPrefix,
    handleBrowseDefaultPrefix,
    handleCreatePrefix,
    handleDuplicatePrefix,
    handleDeletePrefix,
    handleDeleteOrphanPrefix,
    handleClearPrefix,
    handleOpenPrefixFolder,
    handleRunToolOnPrefix,
    handleInstallVerb,
    handleImportPrefix,
  };
}

export type PrefixManager = ReturnType<typeof usePrefixManager>;
