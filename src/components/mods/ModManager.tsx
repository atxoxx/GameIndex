// Dual-pane mod manager, shared by the game page "Mods" tab and the main Mods
// page. The UI is a single command bar (ModCommandBar) over a list + detail
// split; all backend behavior lives in useGameMods / useMo2.

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Boxes, Copy, ExternalLink, FolderOpen, Power, Trash2 } from "lucide-react";
import type { Game } from "../../types/game";
import type { Mo2Mod } from "../../types/mo2";
import type {
  GameMod,
  ModConflict,
  ModFilterTab,
  ModSortOption,
  ModWorkspaceStats,
} from "../../types/mods";
import { useGameMods } from "../../hooks/useGameMods";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useContextMenu } from "../../hooks/useContextMenu";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { usePersistedState } from "../../hooks/usePersistedState";
import { formatNumber } from "../../utils/localeFormat";
import { Button, ConfirmModal } from "../ui";
import ContextMenu, { type ContextMenuItem } from "../ui/ContextMenu";
import ModCommandBar from "./ModCommandBar";
import ModList from "./ModList";
import ModDetailPane from "./ModDetailPane";
import ModPresetsModal, { type ModPreset } from "./ModPresetsModal";
import ModExportModal from "./ModExportModal";
import ModInstallModal from "./ModInstallModal";
import { exportModName, modDisplayName, workshopItemId } from "./modNames";
import { useWorkshopTitles } from "../../hooks/useWorkshopTitles";
import { Mo2ManagerWithController } from "./Mo2Manager";
import { useDemandMo2 } from "./useDemandMo2";
import "../../styles/page-mods.css";

interface ModManagerProps {
  game: Game;
  /** Fired after any mutation so parent overview rails can refresh counts. */
  onChanged?: () => void;
  /** Fired whenever the total on-disk mods footprint changes. */
  onModsSized?: (info: { totalBytes: number; folder?: string }) => void;
  /** Fired with a compact summary so the workspace header can show status. */
  onStats?: (stats: ModWorkspaceStats) => void;
  /** The Mods page exposes MO2 as its own tab, so hide the inline switcher. */
  hideMo2Switcher?: boolean;
  /** Shared workspace mods state; when present the manager does not fetch its own list. */
  sharedMods?: ReturnType<typeof useGameMods>;
}

const EMPTY_MODS: GameMod[] = [];
const EMPTY_ENGINES: string[] = [];

function ModManager({
  game,
  onChanged,
  onModsSized,
  onStats,
  hideMo2Switcher = false,
  sharedMods,
}: ModManagerProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const ownMods = useGameMods(game, !sharedMods);
  const {
    payload,
    conflicts,
    loading,
    scanning,
    checkingUpdates,
    error,
    scanProgress,
    scan,
    cancelScan,
    undoLast,
    setEnabled,
    reorder,
    remove,
    checkUpdates,
    setCustomRoot,
  } = sharedMods ?? ownMods;

  const [managerMode, setManagerMode] = usePersistedState<"standard" | "mo2">(
    "gamelib.mods.manager_mode_v1",
    "standard",
    ["standard", "mo2"],
  );
  const mo2Configured = Boolean(game.mo2InstancePath || game.mo2LaunchEnabled);
  const mo2 = useDemandMo2(
    game,
    mo2Configured || (!hideMo2Switcher && managerMode === "mo2"),
  );

  const [search, setSearch] = useState("");
  const [filterTab, setFilterTab] = useState<ModFilterTab>("all");
  const [selectedEngine, setSelectedEngine] = useState<string | null>(null);
  const [modSort, setModSort] = useState<ModSortOption>("order");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);

  // Modals & Drawers state
  const [deleteTarget, setDeleteTarget] = useState<GameMod | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [showPresetsModal, setShowPresetsModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const modMenu = useContextMenu<GameMod>();
  const copy = useCopyToClipboard();

  const rootRef = useRef<HTMLDivElement>(null);
  const rawMods = payload?.mods ?? EMPTY_MODS;
  // Detection lists every instance on the machine now, so relevance decides
  // whether this game actually has an MO2 library worth merging.
  const isMo2Detected =
    Boolean(game.mo2InstancePath) || (mo2.selectedInstance?.relevance ?? 0) > 0;

  // Build lookup maps from active MO2 profile mods and plugins
  const mo2StatusMap = useMemo(() => {
    if (!isMo2Detected || !mo2.details) return null;
    const map = new Map<string, boolean>();
    for (const m of mo2.details.mods) {
      if (!m.isSeparator) {
        const lower = m.name.toLowerCase().trim();
        map.set(lower, m.enabled);
        map.set(lower.replace(/\.(zip|7z|rar|tar|gz|pak)$/, ""), m.enabled);
      }
    }
    for (const p of mo2.details.plugins) {
      const lower = p.name.toLowerCase().trim();
      map.set(lower, p.enabled);
      map.set(lower.replace(/\.(esp|esm|esl)$/, ""), p.enabled);
    }
    return map;
  }, [isMo2Detected, mo2.details]);

  // Sync standard mods with MO2 active profile enabled/disabled status
  const mods = useMemo<GameMod[]>(() => {
    if (!isMo2Detected || !mo2StatusMap) {
      return rawMods;
    }

    const matchMo2State = (m: GameMod): boolean | undefined => {
      const lowerName = m.name.toLowerCase().trim();
      if (mo2StatusMap.has(lowerName)) return mo2StatusMap.get(lowerName);
      const withoutExt = lowerName.replace(/\.(zip|7z|rar|tar|gz|pak|esp|esm|esl)$/, "");
      if (mo2StatusMap.has(withoutExt)) return mo2StatusMap.get(withoutExt);
      const fname = m.path ? m.path.split(/[\\/]/).pop()?.toLowerCase().trim() : null;
      if (fname && mo2StatusMap.has(fname)) return mo2StatusMap.get(fname);
      return undefined;
    };

    const existingNames = new Set<string>();
    const syncedRawMods = rawMods.map((m) => {
      existingNames.add(m.name.toLowerCase().trim());
      const mo2State = matchMo2State(m);
      if (mo2State !== undefined && mo2State !== m.enabled) {
        return { ...m, enabled: mo2State };
      }
      return m;
    });

    // If MO2 has mods, merge any not already in standard mods
    if (mo2.details?.mods) {
      const additionalMo2Mods: GameMod[] = [];
      for (const mo2Mod of mo2.details.mods) {
        if (mo2Mod.isSeparator) continue;
        const lower = mo2Mod.name.toLowerCase().trim();
        const withoutExt = lower.replace(/\.(zip|7z|rar|tar|gz|pak)$/, "");
        if (!existingNames.has(lower) && !existingNames.has(withoutExt)) {
          additionalMo2Mods.push({
            id: `mo2-${mo2Mod.name.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}`,
            gameId: game.id,
            name: mo2Mod.name,
            version: mo2Mod.version,
            author: mo2Mod.author,
            engine: "mo2",
            kind: mo2Mod.isUnmanaged ? "unmanaged" : "archive",
            path: mo2Mod.path,
            enabled: mo2Mod.enabled,
            loadOrder: mo2Mod.priority,
            sizeBytes: mo2Mod.sizeBytes,
            fileCount: mo2Mod.fileCount,
            nexusModId: mo2Mod.nexusModId,
            nexusDomain: mo2Mod.nexusDomain,
            updateAvailable: false,
            detectedAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
      }
      return [...syncedRawMods, ...additionalMo2Mods];
    }

    return syncedRawMods;
  }, [rawMods, isMo2Detected, mo2StatusMap, mo2.details?.mods, game.id]);

  // Workshop rows scanned without a local manifest only know their item id;
  // resolve the public Steam titles once for the list, detail pane and export.
  const { titles: workshopTitles, resolving: resolvingWorkshopTitles } =
    useWorkshopTitles(mods);

  const engines = payload?.engines ?? EMPTY_ENGINES;
  const supportsReorder = payload?.supportsReorder ?? false;
  const canScan = !!game.path || game.steamAppId != null;

  // Single-pass counts/size for the merged list, shared by the size effect,
  // the stats effect and the command-bar badges (was three filter/reduce
  // scans of a hundreds-long list on every render).
  const modCounts = useMemo(() => {
    let enabled = 0;
    let updates = 0;
    let sizeBytes = 0;
    for (const m of mods) {
      if (m.enabled) enabled += 1;
      if (m.updateAvailable) updates += 1;
      sizeBytes += m.sizeBytes ?? 0;
    }
    return { total: mods.length, enabled, disabled: mods.length - enabled, updates, sizeBytes };
  }, [mods]);

  // Persist total footprint. Sum the merged list (DB rows + MO2-only mods),
  // not just the DB payload, so MO2-managed games report their real size.
  const onModsSizedRef = useRef(onModsSized);
  onModsSizedRef.current = onModsSized;
  useEffect(() => {
    // Payload not loaded yet: reporting a zero footprint would erase the
    // game's persisted mods size until the load lands.
    if (!payload) return;
    if (!onModsSizedRef.current) return;
    const folder =
      payload?.settings?.modsRoot ?? payload?.settings?.customRoot ?? undefined;
    onModsSizedRef.current({ totalBytes: modCounts.sizeBytes, folder });
  }, [mods, payload]);

  // Report a compact summary for the workspace header.
  const onStatsRef = useRef(onStats);
  onStatsRef.current = onStats;
  useEffect(() => {
    // Stats are unknown until the payload arrives; firing total=0 here made
    // the page overlay replace the correct DB count with zero.
    if (!payload) return;
    if (!onStatsRef.current) return;
    onStatsRef.current({
      total: modCounts.total,
      enabled: modCounts.enabled,
      updates: modCounts.updates,
      sizeBytes: modCounts.sizeBytes,
    });
  }, [mods, payload]);

  // Conflict indexing
  const conflictsByMod = useMemo(() => {
    const map = new Map<string, ModConflict[]>();
    for (const c of conflicts) {
      for (const id of c.modIds) {
        const list = map.get(id) ?? [];
        list.push(c);
        map.set(id, list);
      }
    }
    return map;
  }, [conflicts]);

  const conflictCount = useMemo(() => {
    const conflictingModIds = new Set<string>();
    for (const c of conflicts) {
      for (const id of c.modIds) conflictingModIds.add(id);
    }
    return conflictingModIds.size;
  }, [conflicts]);

  const countsForBar = useMemo(
    () => ({
      total: modCounts.total,
      enabled: modCounts.enabled,
      disabled: modCounts.disabled,
      updates: modCounts.updates,
      conflicts: conflictCount,
    }),
    [modCounts, conflictCount]
  );

  // Deferred so typing in the search box paints immediately; the
  // filter/sort pipeline over hundreds of mods lags one frame behind.
  const deferredSearch = useDeferredValue(search);

  // Filter pipeline
  const filtered = useMemo(() => {
    let result = mods;

    // Filter by status tab
    switch (filterTab) {
      case "enabled":
        result = result.filter((m) => m.enabled);
        break;
      case "disabled":
        result = result.filter((m) => !m.enabled);
        break;
      case "updates":
        result = result.filter((m) => m.updateAvailable);
        break;
      case "conflicts":
        result = result.filter((m) => conflictsByMod.has(m.id));
        break;
      case "all":
      default:
        break;
    }

    // Filter by engine
    if (selectedEngine) {
      result = result.filter((m) => m.engine === selectedEngine);
    }

    // Search query
    const q = deferredSearch.trim().toLowerCase();
    if (q) {
      result = result.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          modDisplayName(m, workshopTitles).toLowerCase().includes(q) ||
          (m.author ?? "").toLowerCase().includes(q) ||
          m.engine.toLowerCase().includes(q)
      );
    }

    return result;
  }, [mods, filterTab, selectedEngine, deferredSearch, conflictsByMod, workshopTitles]);

  // Sort pipeline
  const sortedMods = useMemo(() => {
    const list = [...filtered];
    switch (modSort) {
      case "name":
        list.sort((a, b) =>
          modDisplayName(a, workshopTitles).localeCompare(modDisplayName(b, workshopTitles)),
        );
        break;
      case "size:desc":
        list.sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
        break;
      case "size:asc":
        list.sort((a, b) => (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0));
        break;
      case "order":
      default:
        break;
    }
    return list;
  }, [filtered, modSort, workshopTitles]);

  // Selected item synchronization
  const selected = useMemo(
    () => mods.find((m) => m.id === selectedId) ?? null,
    [mods, selectedId]
  );

  useEffect(() => {
    if (sortedMods.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !sortedMods.some((m) => m.id === selectedId)) {
      setSelectedId(sortedMods[0]?.id ?? null);
    }
  }, [sortedMods, selectedId]);

  // Handlers
  const handleScan = useCallback(async () => {
    try {
      const p = await scan();
      if (p) {
        showToast(t("mods.scanComplete", { count: String(p.mods.length) }), "success");
      }
      onChanged?.();
    } catch (e) {
      showToast(String(e), "error");
    }
  }, [scan, showToast, t, onChanged]);

  const handleToggle = useCallback(async (mod: GameMod) => {
    try {
      const nextState = !mod.enabled;
      if (isMo2Detected && mo2.details) {
        const lowerName = mod.name.toLowerCase().trim();
        const withoutExt = lowerName.replace(/\.(zip|7z|rar|tar|gz|pak|esp|esm|esl)$/, "");

        const matchingMo2Mod = mo2.details.mods.find(
          (m) => m.name.toLowerCase().trim() === lowerName || m.name.toLowerCase().trim() === withoutExt
        );
        if (matchingMo2Mod) {
          await mo2.setModEnabled(matchingMo2Mod.name, nextState);
        }

        const matchingPlugin = mo2.details.plugins.find(
          (p) =>
            p.name.toLowerCase().trim() === lowerName ||
            p.name.toLowerCase().trim().replace(/\.(esp|esm|esl)$/, "") === withoutExt
        );
        if (matchingPlugin) {
          await mo2.setPluginEnabled(matchingPlugin.name, nextState);
        }
      }

      if (!mod.id.startsWith("mo2-")) {
        await setEnabled(mod.id, nextState);
      }
      onChanged?.();
    } catch (e) {
      showToast(String(e), "error");
    }
  }, [isMo2Detected, mo2.details, mo2.setModEnabled, mo2.setPluginEnabled, setEnabled, onChanged, showToast]);

  const handleCheckUpdates = useCallback(async () => {
    try {
      const p = await checkUpdates();
      const n = p?.mods.filter((m) => m.updateAvailable).length ?? 0;
      showToast(
        n > 0 ? t("mods.updatesFound", { count: String(n) }) : t("mods.noUpdates"),
        n > 0 ? "info" : "success"
      );
      onChanged?.();
    } catch (e) {
      showToast(String(e), "error");
    }
  }, [checkUpdates, showToast, t, onChanged]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await remove(deleteTarget.id);
      showToast(t("mods.deleted", { name: modDisplayName(deleteTarget, workshopTitles) }), "success");
      setDeleteTarget(null);
      onChanged?.();
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setDeleting(false);
    }
  };

  const toggleSelectMod = useCallback(
    (id: string, shiftKey: boolean) => {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastClickedId && sortedMods.some((m) => m.id === lastClickedId)) {
          const idx1 = sortedMods.findIndex((m) => m.id === lastClickedId);
          const idx2 = sortedMods.findIndex((m) => m.id === id);
          const start = Math.min(idx1, idx2);
          const end = Math.max(idx1, idx2);
          for (let i = start; i <= end; i++) {
            next.add(sortedMods[i].id);
          }
        } else {
          if (next.has(id)) {
            next.delete(id);
          } else {
            next.add(id);
          }
        }
        return next;
      });
      setLastClickedId(id);
    },
    [lastClickedId, sortedMods]
  );

  const allSelected = useMemo(() => {
    if (sortedMods.length === 0) return false;
    return sortedMods.every((m) => selectedIds.has(m.id));
  }, [sortedMods, selectedIds]);

  const handleToggleSelectAll = useCallback(() => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(sortedMods.map((m) => m.id)));
    }
  }, [allSelected, sortedMods]);

  const runBulkToggle = useCallback(async (targetEnabled: boolean) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkProcessing(true);

    try {
      if (isMo2Detected && mo2.details) {
        const updates: Record<string, boolean> = {};
        // Lookup indexes built once for the bulk pass (was a linear find in
        // both lists per selected id — quadratic on a full-library select).
        // Built from the full merged list, not the filtered view: selected
        // ids can be hidden by the current filter/search, and the standard
        // pass below still toggles those, so the MO2 pass must reach them too.
        const modsById = new Map(mods.map((m) => [m.id, m]));
        const mo2ModByLowerName = new Map<string, Mo2Mod>();
        for (const m of mo2.details.mods) {
          const key = m.name.toLowerCase().trim();
          if (!mo2ModByLowerName.has(key)) mo2ModByLowerName.set(key, m);
        }
        for (const id of ids) {
          const mod = modsById.get(id);
          if (mod) {
            const lowerName = mod.name.toLowerCase().trim();
            const withoutExt = lowerName.replace(/\.(zip|7z|rar|tar|gz|pak|esp|esm|esl)$/, "");
            const matchingMo2Mod =
              mo2ModByLowerName.get(lowerName) ?? mo2ModByLowerName.get(withoutExt);
            if (matchingMo2Mod) {
              updates[matchingMo2Mod.name] = targetEnabled;
            }
          }
        }
        if (Object.keys(updates).length > 0) {
          await mo2.setModsEnabled(updates);
        }
      }

      const standardIds = ids.filter((id) => !id.startsWith("mo2-"));
      if (standardIds.length > 0) {
        const results = await Promise.allSettled(
          standardIds.map((id) => setEnabled(id, targetEnabled))
        );
        const success = results.filter((r) => r.status === "fulfilled").length;
        const firstError =
          (results.find(
            (r): r is PromiseRejectedResult => r.status === "rejected"
          )?.reason as unknown) ?? null;
        const suffix = firstError !== null ? ` — ${String(firstError)}` : "";
        if (success === 0 && standardIds.length > 0) {
          showToast(`${t("mods.bulkFailed", { count: String(standardIds.length) })}${suffix}`, "error");
        } else if (success < standardIds.length) {
          showToast(
            `${t(targetEnabled ? "mods.bulkEnabledPartial" : "mods.bulkDisabledPartial", {
              success: String(success),
              total: String(standardIds.length),
            })}${suffix}`,
            "warning"
          );
        } else {
          showToast(
            t(targetEnabled ? "mods.bulkEnabled" : "mods.bulkDisabled", {
              count: String(ids.length),
            }),
            "success"
          );
        }
      } else {
        showToast(
          t(targetEnabled ? "mods.bulkEnabled" : "mods.bulkDisabled", {
            count: String(ids.length),
          }),
          "success"
        );
      }
      onChanged?.();
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setBulkProcessing(false);
    }
  }, [selectedIds, isMo2Detected, mo2.details, mo2.setModsEnabled, mods, setEnabled, showToast, t, onChanged]);

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkProcessing(true);
    const results = await Promise.allSettled(ids.map((id) => remove(id)));
    const success = results.filter((r) => r.status === "fulfilled").length;
    const firstError =
      (results.find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      )?.reason as unknown) ?? null;
    setBulkProcessing(false);
    setSelectedIds(new Set());
    setShowBulkDeleteModal(false);
    const suffix = firstError !== null ? ` — ${String(firstError)}` : "";
    if (success === 0) {
      showToast(`${t("mods.bulkDeleteFailed", { count: String(ids.length) })}${suffix}`, "error");
    } else if (success < ids.length) {
      showToast(
        `${t("mods.bulkDeletedPartial", {
          success: String(success),
          total: String(ids.length),
        })}${suffix}`,
        "warning"
      );
    } else {
      showToast(t("mods.bulkDeleted", { count: String(success) }), "success");
    }
    onChanged?.();
  };

  const handleOpenFolder = useCallback((path?: string) => {
    const target = path ?? payload?.settings?.modsRoot;
    if (!target) return;
    invoke("open_folder", { path: target }).catch((e) => showToast(String(e), "error"));
  }, [payload?.settings?.modsRoot, showToast]);

  const handlePickFolder = useCallback(async () => {
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: t("mods.setFolder"),
        defaultPath:
          payload?.settings?.customRoot ??
          payload?.settings?.modsRoot ??
          game.path?.replace(/[\\/][^\\/]+$/, ""),
      });
      if (typeof picked !== "string" || !picked) return;
      await setCustomRoot(picked);
      showToast(t("mods.folderSaved"), "success");
      await handleScan();
    } catch (e) {
      showToast(String(e), "error");
    }
  }, [t, payload?.settings?.customRoot, payload?.settings?.modsRoot, game.path, setCustomRoot, showToast, handleScan]);

  const handleApplyPreset = useCallback(async (preset: ModPreset) => {
    const knownIds = new Set(mods.map((m) => m.id));
    const modsById = new Map(mods.map((m) => [m.id, m]));
    const missingIds = Object.keys(preset.modStates).filter((id) => !knownIds.has(id));
    if (missingIds.length > 0) {
      showToast(t("mods.profileMissingMods", { count: String(missingIds.length) }), "warning");
    }

    if (isMo2Detected && mo2.details) {
      const mo2Updates: Record<string, boolean> = {};
      for (const [modId, state] of Object.entries(preset.modStates)) {
        const current = modsById.get(modId);
        if (current) {
          const lower = current.name.toLowerCase().trim();
          const withoutExt = lower.replace(/\.(zip|7z|rar|tar|gz|pak|esp|esm|esl)$/, "");
          const matchingMo2Mod = mo2.details.mods.find(
            (m) => m.name.toLowerCase().trim() === lower || m.name.toLowerCase().trim() === withoutExt
          );
          if (matchingMo2Mod) {
            mo2Updates[matchingMo2Mod.name] = state;
          }
        }
      }
      if (Object.keys(mo2Updates).length > 0) {
        await mo2.setModsEnabled(mo2Updates);
      }
    }

    for (const [modId, state] of Object.entries(preset.modStates)) {
      const current = modsById.get(modId);
      if (current && current.enabled !== state && !modId.startsWith("mo2-")) {
        await setEnabled(modId, state);
      }
    }
    if (preset.order && supportsReorder) {
      const validOrdered = preset.order.filter((id) => knownIds.has(id));
      const validSet = new Set(validOrdered);
      const remaining = mods.filter((m) => !validSet.has(m.id)).sort((a, b) => a.loadOrder - b.loadOrder).map((m) => m.id);
      const completeOrder = [...validOrdered, ...remaining];
      if (completeOrder.length === mods.length) {
        await reorder(completeOrder);
      }
    }
    onChanged?.();
  }, [mods, isMo2Detected, mo2.details, mo2.setModsEnabled, setEnabled, supportsReorder, reorder, showToast, t, onChanged]);

  // Stable callbacks for the memoised children below: inline lambdas here
  // would change identity on every manager render (search typing, scan
  // progress ticks, modal toggles) and defeat their memo.
  const handleScanClick = useCallback(() => { void handleScan(); }, [handleScan]);
  const handleCancelScanClick = useCallback(() => { void cancelScan(); }, [cancelScan]);
  const handleCheckUpdatesClick = useCallback(() => { void handleCheckUpdates(); }, [handleCheckUpdates]);
  const handlePickFolderClick = useCallback(() => { void handlePickFolder(); }, [handlePickFolder]);
  const openPresetsModal = useCallback(() => setShowPresetsModal(true), []);
  const closePresetsModal = useCallback(() => setShowPresetsModal(false), []);
  const openExportModal = useCallback(() => setShowExportModal(true), []);
  const closeExportModal = useCallback(() => setShowExportModal(false), []);
  const openInstallModal = useCallback(() => setShowInstallModal(true), []);
  const closeInstallModal = useCallback(() => setShowInstallModal(false), []);
  const openBulkDeleteModal = useCallback(() => setShowBulkDeleteModal(true), []);
  const handleBulkEnableClick = useCallback(() => { void runBulkToggle(true); }, [runBulkToggle]);
  const handleBulkDisableClick = useCallback(() => { void runBulkToggle(false); }, [runBulkToggle]);
  const handleClearSelection = useCallback(() => setSelectedIds(new Set()), []);
  const handleClearFilters = useCallback(() => {
    setSearch("");
    setFilterTab("all");
    setSelectedEngine(null);
  }, []);
  const handleReorderMods = useCallback(async (orderedIds: string[]) => {
    await reorder(orderedIds);
    onChanged?.();
  }, [reorder, onChanged]);
  const handleModContextMenu = useCallback(
    (e: React.MouseEvent, mod: GameMod) => modMenu.open(e, mod),
    [modMenu.open]
  );
  const handleOpenNexusSettings = useCallback(() => {
    navigate("/settings/integrations?section=section-mods");
  }, [navigate]);
  const handleUndoClick = useCallback(() => { void undoLast(); }, [undoLast]);

  const dragEnabled =
    supportsReorder &&
    deferredSearch.trim() === "" &&
    filterTab === "all" &&
    selectedEngine === null &&
    modSort === "order";

  // Draggable split resizer — left pane width in px when the user has
  // dragged the handle; `null` falls back to the CSS default ratio.
  const splitRef = useRef<HTMLDivElement | null>(null);
  const [leftWidth, setLeftWidth] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);

  const handleResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const split = splitRef.current;
    const listPane = split?.querySelector<HTMLElement>(".mods-list-pane");
    if (!split || !listPane) return;
    const startX = e.clientX;
    const startW = listPane.getBoundingClientRect().width;
    // Keep the detail pane usable: never squeeze it below ~430px.
    const maxW = Math.max(360, split.getBoundingClientRect().width - 430);
    const minW = 300;

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(maxW, Math.max(minW, startW + (ev.clientX - startX)));
      setLeftWidth(next);
      setResizing(true);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setResizing(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    setResizing(true);
  }, []);

  const handleResizerKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const split = splitRef.current;
    const listPane = split?.querySelector<HTMLElement>(".mods-list-pane");
    const current =
      leftWidth ?? listPane?.getBoundingClientRect().width ?? 420;
    setLeftWidth(Math.max(300, Math.round(current + (e.key === "ArrowRight" ? 24 : -24))));
  }, [leftWidth]);

  const contextMod = modMenu.state?.target ?? null;

  const getWorkshopItemId = workshopItemId;

  const modMenuItems: ContextMenuItem[] = contextMod
    ? [
        {
          id: "toggle",
          label: contextMod.enabled ? t("mods.disable") : t("mods.enable"),
          icon: <Power size={15} />,
          accent: !contextMod.enabled,
          onSelect: () => {
            modMenu.close();
            void handleToggle(contextMod);
          },
        },
        {
          id: "open-folder",
          label: t("mods.openLocation"),
          icon: <FolderOpen size={15} />,
          onSelect: () => {
            modMenu.close();
            handleOpenFolder(
              contextMod.kind === "folder"
                ? contextMod.path
                : contextMod.path.replace(/[\\/][^\\/]+$/, "")
            );
          },
        },
        ...(contextMod.nexusModId &&
        (contextMod.nexusDomain ?? payload?.settings?.nexusDomain)
          ? [
              {
                id: "open-nexus",
                label: t("mods.viewOnNexus"),
                icon: <ExternalLink size={15} />,
                onSelect: () => {
                  modMenu.close();
                  void openUrl(
                    `https://www.nexusmods.com/${
                      contextMod.nexusDomain ?? payload?.settings?.nexusDomain
                    }/mods/${contextMod.nexusModId}`
                  );
                },
              } as ContextMenuItem,
            ]
          : []),
        ...(getWorkshopItemId(contextMod)
          ? [
              {
                id: "open-workshop",
                label: t("mods.viewOnWorkshop"),
                icon: <ExternalLink size={15} />,
                onSelect: () => {
                  modMenu.close();
                  void openUrl(
                    `https://steamcommunity.com/sharedfiles/filedetails/?id=${getWorkshopItemId(contextMod)}`
                  );
                },
              } as ContextMenuItem,
            ]
          : []),
        { id: "sep-1", separator: true },
        {
          id: "copy-path",
          label: t("sidebar.copyPath"),
          icon: <Copy size={15} />,
          onSelect: () => {
            modMenu.close();
            void copy(contextMod.path);
          },
        },
        {
          id: "copy-name",
          label: t("gameMenu.copyName"),
          icon: <Copy size={15} />,
          onSelect: () => {
            modMenu.close();
            void copy(modDisplayName(contextMod, workshopTitles));
          },
        },
        { id: "sep-2", separator: true },
        {
          id: "delete",
          label: t("mods.delete"),
          icon: <Trash2 size={15} />,
          danger: true,
          onSelect: () => {
            modMenu.close();
            setDeleteTarget(contextMod);
          },
        },
      ]
    : [];

  const showModeSwitcher = isMo2Detected && !hideMo2Switcher;
  const effectiveMode = showModeSwitcher ? managerMode : "standard";

  useEffect(() => {
    if (!showModeSwitcher && managerMode !== "standard") {
      setManagerMode("standard");
    }
  }, [showModeSwitcher, managerMode, setManagerMode]);

  return (
    <div
      className="mods-manager"
      ref={rootRef}
      onPointerDownCapture={mo2.request}
      onFocusCapture={mo2.request}
    >
      {showModeSwitcher && (
        <div className="mods-manager__mode" role="tablist" aria-label={t("mods.nativeManager")}>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveMode === "standard"}
            className={`mods-manager__mode-btn${effectiveMode === "standard" ? " is-active" : ""}`}
            onClick={() => setManagerMode("standard")}
          >
            <Boxes size={14} />
            {t("mods.nativeManager")}
            {mods.length > 0 && <span className="mods-manager__mode-count">{mods.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveMode === "mo2"}
            className={`mods-manager__mode-btn${effectiveMode === "mo2" ? " is-active" : ""}`}
            onClick={() => setManagerMode("mo2")}
          >
            <span className="mods-manager__mode-tag">MO2</span>
            {t("mods.mo2.title")}
            {mo2.instances.length > 0 && (
              <span className="mods-manager__mode-count">
                {mo2.details?.totalModCount ?? mo2.instances.length}
              </span>
            )}
          </button>
        </div>
      )}

      {effectiveMode === "mo2" ? (
        <Mo2ManagerWithController
          game={game}
          controller={mo2}
          onOpenPresets={openPresetsModal}
        />
      ) : (
        <>
          <ModCommandBar
            search={search}
            onSearchChange={setSearch}
            filterTab={filterTab}
            onFilterTabChange={setFilterTab}
            modSort={modSort}
            onSortChange={setModSort}
            selectedEngine={selectedEngine}
            onEngineChange={setSelectedEngine}
            availableEngines={engines}
            counts={countsForBar}
            canScan={canScan}
            scanning={scanning}
            checkingUpdates={checkingUpdates}
            onScan={handleScanClick}
            onCancelScan={handleCancelScanClick}
            onInstallMod={openInstallModal}
            onCheckUpdates={handleCheckUpdatesClick}
            onOpenPresets={openPresetsModal}
            onOpenExport={openExportModal}
            onOpenFolder={payload?.settings?.modsRoot ? handleOpenFolder : undefined}
            onPickFolder={handlePickFolderClick}
            hasModsRoot={!!payload?.settings?.modsRoot}
            customRootTitle={payload?.settings?.customRoot ?? undefined}
            onOpenNexusSettings={handleOpenNexusSettings}
            onUndo={handleUndoClick}
          />

          {scanning && (
            <div className="mods-scan-progress" role="status" aria-live="polite">
              {scanProgress.phase || t("mods.scanning")} ·{" "}
              {t("mods.scanProgress", {
                files: formatNumber(scanProgress.filesExamined, language),
                mods: formatNumber(scanProgress.modsFound, language),
              })}
            </div>
          )}

          {error && (
            <div className="mods-error" role="alert">
              <Boxes size={18} />
              {error}
            </div>
          )}

          {loading && mods.length === 0 ? (
            <div className="mods-loading" role="status" aria-live="polite">
              <div className="mods-loading-stats">
                <span className="mods-loading-block mods-loading-block--stat" aria-hidden />
                <span className="mods-loading-block mods-loading-block--stat" aria-hidden />
                <span className="mods-loading-block mods-loading-block--stat" aria-hidden />
                <span className="mods-loading-block mods-loading-block--stat" aria-hidden />
              </div>
              <div className="mods-loading-split">
                <div className="mods-loading-list">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div className="mods-loading-row" key={i}>
                      <span className="mods-loading-block mods-loading-block--checkbox" aria-hidden />
                      <span className="mods-loading-block mods-loading-block--toggle" aria-hidden />
                      <span className="mods-loading-block mods-loading-block--name" aria-hidden />
                      <span className="mods-loading-block mods-loading-block--badge" aria-hidden />
                    </div>
                  ))}
                </div>
                <div className="mods-loading-detail">
                  <span className="mods-loading-block mods-loading-block--title" aria-hidden />
                  <span className="mods-loading-block mods-loading-block--line" aria-hidden />
                  <span className="mods-loading-block mods-loading-block--line mods-loading-block--line-sm" aria-hidden />
                </div>
              </div>
              <p className="mods-loading-text">{t("common.loading")}</p>
            </div>
          ) : mods.length === 0 ? (
            <div className="mods-empty">
              <div className="mods-empty-glyph">
                <Boxes size={44} strokeWidth={1.5} />
              </div>
              <h3>{t("mods.emptyTitle")}</h3>
              <p>{t("mods.emptySubtitle")}</p>
              <div className="mods-empty-actions">
                <span className="mods-scan-wrap" title={!canScan ? t("mods.scanDisabledHint") : undefined}>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleScan()}
                    disabled={!canScan || scanning}
                  >
                    {scanning ? t("mods.scanning") : t("mods.scan")}
                  </Button>
                </span>
                <Button variant="ghost" size="sm" onClick={() => void handlePickFolder()}>
                  {t("mods.setFolder")}
                </Button>
              </div>
            </div>
          ) : (
            <div
              className={`mods-split${resizing ? " is-resizing" : ""}`}
              ref={splitRef}
              style={leftWidth != null ? ({ "--mods-left": `${leftWidth}px` } as React.CSSProperties) : undefined}
            >
              <ModList
                mods={mods}
                sortedMods={sortedMods}
                workshopTitles={workshopTitles}
                selectedId={selectedId}
                onSelectMod={setSelectedId}
                selectedIds={selectedIds}
                onToggleSelectMod={toggleSelectMod}
                onToggleSelectAll={handleToggleSelectAll}
                allSelected={allSelected}
                onToggleEnabled={handleToggle}
                onReorder={handleReorderMods}
                conflictsByMod={conflictsByMod}
                engines={engines}
                supportsReorder={supportsReorder}
                dragEnabled={dragEnabled}
                bulkProcessing={bulkProcessing}
                onBulkEnable={handleBulkEnableClick}
                onBulkDisable={handleBulkDisableClick}
                onBulkDelete={openBulkDeleteModal}
                onClearSelection={handleClearSelection}
                onClearFilters={handleClearFilters}
                onModContextMenu={handleModContextMenu}
                resetKey={`${filterTab}\u0000${selectedEngine ?? ""}\u0000${deferredSearch}\u0000${modSort}`}
              />

              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={t("mods.resizePane")}
                tabIndex={0}
                className="mods-resizer"
                onPointerDown={handleResizeStart}
                onKeyDown={handleResizerKeyDown}
              >
                <span className="mods-resizer__grip" aria-hidden="true">
                  <i /><i /><i />
                </span>
              </div>

              <div className="mods-detail-slot">
                <ModDetailPane
                  selected={selected}
                  mods={mods}
                  workshopTitles={workshopTitles}
                  conflicts={conflicts}
                  nexusDomain={payload?.settings?.nexusDomain}
                  onToggleEnabled={handleToggle}
                  onDeleteRequest={setDeleteTarget}
                  onOpenFolder={handleOpenFolder}
                />
              </div>
            </div>
          )}
        </>
      )}

      {/* Mod context menu */}
      {contextMod && modMenu.state && (
        <ContextMenu
          x={modMenu.state.x}
          y={modMenu.state.y}
          items={modMenuItems}
          onClose={modMenu.close}
          ariaLabel={modDisplayName(contextMod, workshopTitles)}
          header={
            <>
              <span
                className="context-menu-title"
                title={exportModName(contextMod, workshopTitles)}
              >
                {modDisplayName(contextMod, workshopTitles)}
              </span>
              <span className="ctx-badge">{contextMod.engine}</span>
            </>
          }
        />
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        open={deleteTarget !== null}
        title={t("mods.deleteConfirmTitle", {
          name: deleteTarget ? modDisplayName(deleteTarget, workshopTitles) : "",
        })}
        message={t("mods.deleteConfirmMessage")}
        busy={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Bulk Delete Modal */}
      <ConfirmModal
        open={showBulkDeleteModal}
        title={t("mods.bulkDeleteConfirmTitle", { count: String(selectedIds.size) })}
        message={t("mods.bulkDeleteConfirmMessage", { count: String(selectedIds.size) })}
        busy={bulkProcessing}
        onConfirm={() => void handleBulkDelete()}
        onCancel={() => setShowBulkDeleteModal(false)}
      />

      {/* Presets Manager Modal — shared by standard and MO2 modes */}
      <ModPresetsModal
        game={game}
        mods={mods}
        isOpen={showPresetsModal}
        onClose={closePresetsModal}
        onApplyPreset={handleApplyPreset}
        mo2={mo2}
      />

      {/* Export Load Order Modal */}
      <ModExportModal
        game={game}
        mods={sortedMods}
        workshopTitles={workshopTitles}
        resolvingTitles={resolvingWorkshopTitles}
        isOpen={showExportModal}
        onClose={closeExportModal}
      />

      {/* Install Mod Modal */}
      <ModInstallModal
        game={game}
        modsRoot={payload?.settings?.modsRoot ?? payload?.settings?.customRoot ?? undefined}
        isOpen={showInstallModal}
        onClose={closeInstallModal}
        onScan={scan}
      />
    </div>
  );
}

export default memo(ModManager);
