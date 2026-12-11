import { lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { open, save } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import {
  Copy,
  Compass,
  Download,
  Eye,
  FolderOpen,
  Heart,
  LayoutGrid,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldQuestionMark,
  Trash2,
  Upload,
} from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useSettings } from "../context/SettingsContext";
import { useToast } from "../context/ToastContext";
import { useGames, useGameActions } from "../context/GameContext";
import { useContextMenu } from "../hooks/useContextMenu";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import ContextMenu, { type ContextMenuItem } from "../components/ui/ContextMenu";
import type { Game } from "../types/game";
import {
  argumentsTemplateForHost,
  knownEmulatorByKey,
  type Emulator,
  type KnownEmulator,
  type DiscoveredEmulator,
  type BiosCheckResult,
} from "../types/emulator";
import { Button, ConfirmModal, PageHeader, Skeleton, StatBand, SubTabs } from "../components/ui";
import { DocsHelpButton } from "../components/docs/DocsHelp";
import PageWidget from "../components/PageWidget";
import AsyncSurface from "../components/AsyncSurface";
import { formatBytesShort } from "../types/download";
import { startTask } from "../state/taskStore";
import { preloadEmulatorEditorModal } from "../utils/preloads";
import "../styles/page-emulators.css";
import "../styles/page-emulators-workbench.css";

import EmulatorSystemsRail from "../components/emulators/EmulatorSystemsRail";
import EmulatorSystemHeader from "../components/emulators/EmulatorSystemHeader";
import EmulatorRomBrowser from "../components/emulators/EmulatorRomBrowser";
import EmulatorRomInspector from "../components/emulators/EmulatorRomInspector";
import EmulatorFirmwareTab from "../components/emulators/EmulatorFirmwareTab";
import EmulatorHealthTab from "../components/emulators/EmulatorHealthTab";
import {
  buildRomSizePatches,
  mergeScannedRomRows,
} from "../components/emulators/romBatchUpdates";
// The full emulator editor (paths, BIOS, launch rules) and the downloader
// only mount from their explicit actions.
const EmulatorEditorModal = lazy(() => import("./EmulatorEditorModal"));
const DownloadEmulatorModal = lazy(
  () => import("../components/emulators/DownloadEmulatorModal"),
);
const EmulatorRomDetailModal = lazy(
  () => import("../components/emulators/EmulatorRomDetailModal"),
);
const EmulatorAddModal = lazy(
  () => import("../components/emulators/EmulatorAddModal"),
);
import {
  computeEmulatorKpis,
  emulatorVisual,
  groupMultiDiscRoms,
  isEmulatorReady,
  type EmuStatusFilter,
  type SetupStepKey,
} from "../components/emulators/emulatorUi";

type WorkbenchTab = "library" | "firmware" | "health";

const TABS: WorkbenchTab[] = ["library", "firmware", "health"];

export default function EmulatorsPage() {
  const { t } = useLanguage();
  const { hostPlatform } = useSettings();
  const { showToast } = useToast();
  const { games, runningGameIds } = useGames();
  const {
    addGame,
    updateGame,
    removeGames,
    launchGame,
    mergeGames,
    patchGames,
  } = useGameActions();
  const navigate = useNavigate();
  const { emulatorId } = useParams<{ emulatorId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const romMenu = useContextMenu<Game>();
  const copy = useCopyToClipboard();

  const [emulators, setEmulators] = useState<Emulator[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [showDownload, setShowDownload] = useState(false);
  const [editing, setEditing] = useState<Emulator | null>(null);
  const [presetKnown, setPresetKnown] = useState<KnownEmulator | null>(null);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [lastScanned, setLastScanned] = useState<Record<string, number>>({});
  const [confirmDelete, setConfirmDelete] = useState<Emulator | null>(null);
  const [renameGame, setRenameGame] = useState<Game | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteRom, setConfirmDeleteRom] = useState<Game | null>(null);
  const [recalcId, setRecalcId] = useState<string | null>(null);
  const [inspectRom, setInspectRom] = useState<Game | null>(null);
  const [selectedRomId, setSelectedRomId] = useState<string | null>(null);
  const [biosResult, setBiosResult] = useState<BiosCheckResult | null>(null);
  const [romFolderCandidates, setRomFolderCandidates] = useState<string[]>([]);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<EmuStatusFilter>("all");
  // The rail updates this immediately while the URL catches up, so selection
  // never depends on a successful navigation (or on a route remount).
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const [selectedOverride, setSelectedOverride] = useState<Emulator | null>(null);

  const tabParam = searchParams.get("tab");
  const tab: WorkbenchTab = TABS.includes(tabParam as WorkbenchTab)
    ? (tabParam as WorkbenchTab)
    : "library";

  const overflowRef = useRef<HTMLButtonElement | null>(null);
  const [overflowMenu, setOverflowMenu] = useState<{ x: number; y: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await invoke<Emulator[]>("list_emulators");
      setEmulators(list);
      setLoadError(null);
    } catch (err) {
      // Failure is distinct from an empty library: keep the previous list
      // (if any) and surface an inline error instead of the welcome screen.
      setLoadError(String(err));
      showToast(String(err), "error");
    } finally {
      setLoaded(true);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Config edited on disk elsewhere: reload when the window regains focus.
  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);


  const romStats = useMemo(() => {
    const counts: Record<string, number> = {};
    const sizes: Record<string, number> = {};
    for (const g of games) {
      if (g.emulatorId) {
        counts[g.emulatorId] = (counts[g.emulatorId] ?? 0) + 1;
        sizes[g.emulatorId] = (sizes[g.emulatorId] ?? 0) + (g.sizeBytes ?? 0);
      }
    }
    return { counts, sizes };
  }, [games]);

  const kpis = useMemo(() => {
    const totalSize = Object.values(romStats.sizes).reduce((sum, n) => sum + n, 0);
    return computeEmulatorKpis(emulators, romStats.counts, totalSize);
  }, [emulators, romStats]);

  // Cached id indexes (exact + case-insensitive, first row wins for the
  // latter) so selection lookups are O(1) instead of rescanning the list.
  const emulatorById = useMemo(() => {
    const byId = new Map<string, Emulator>();
    const byLowerId = new Map<string, Emulator>();
    for (const emu of emulators) {
      byId.set(emu.id, emu);
      const lowerId = emu.id.trim().toLowerCase();
      if (!byLowerId.has(lowerId)) byLowerId.set(lowerId, emu);
    }
    return { byId, byLowerId };
  }, [emulators]);

  const selectedEmulator = useMemo<Emulator | null>(() => {
    const preferredId = localSelectedId ?? emulatorId;
    if (preferredId) {
      const hit =
        emulatorById.byId.get(preferredId) ??
        emulatorById.byLowerId.get(preferredId.trim().toLowerCase());
      if (hit) return hit;
      // Clicking a row switches immediately, even before the route/list settle.
      if (selectedOverride && selectedOverride.id === preferredId) return selectedOverride;
    }
    if (emulators.length === 0) return null;
    // A deep link to a system that no longer exists should not silently keep
    // the previously remembered one: start from the first configured system.
    if (preferredId) return emulators[0];
    let remembered: string | null = null;
    try {
      remembered = localStorage.getItem("gamelib-last-emulator");
    } catch {
      /* ignore */
    }
    return emulators.find((e) => e.id === remembered) ?? emulators[0];
  }, [emulatorId, localSelectedId, selectedOverride, emulators, emulatorById]);

  // Keep the local selection in sync with deep links and back/forward.
  // The inspected ROM belongs to the previous system, so drop it too —
  // the rail's click handler already clears it, this covers URL-driven
  // switches (otherwise the old selection resurrects on the way back).
  useEffect(() => {
    if (emulatorId) setLocalSelectedId(emulatorId);
    setSelectedRomId(null);
  }, [emulatorId]);

  // BIOS status is rechecked whenever the selected system changes (rail
  // selection / deep link), not only when the BIOS modal first opens.
  useEffect(() => {
    if (!selectedEmulator) return undefined;
    let cancelled = false;
    void invoke<BiosCheckResult>("check_bios_status", { emulatorId: selectedEmulator.id })
      .then((result) => {
        if (cancelled) return;
        // Refresh an already-open BIOS modal; selection change alone should
        // not pop the modal open (the header button still fetches + opens).
        setBiosResult((prev) => (prev && prev.platform === result.platform ? result : prev));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedEmulator]);

  // Drop a stale :emulatorId from the URL once the list has loaded.
  useEffect(() => {
    if (!loaded) return;
    if (emulators.length === 0) {
      if (emulatorId) navigate("/emulators", { replace: true });
      return;
    }
    if (emulatorId && !emulators.some((e) => e.id === emulatorId)) {
      navigate("/emulators", { replace: true });
    }
  }, [loaded, emulators, emulatorId, navigate]);

  useEffect(() => {
    if (selectedEmulator) {
      try {
        localStorage.setItem("gamelib-last-emulator", selectedEmulator.id);
      } catch {
        /* ignore */
      }
    }
  }, [selectedEmulator]);

  const selectEmulator = useCallback(
    (id: string) => {
      setSelectedRomId(null);
      setLocalSelectedId(id);
      setSelectedOverride(emulatorById.byId.get(id) ?? null);
      navigate(`/emulators/${encodeURIComponent(id)}`);
    },
    [emulatorById, navigate]
  );

  const setTab = useCallback(
    (next: WorkbenchTab) => {
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev);
        if (next === "library") params.delete("tab");
        else params.set("tab", next);
        return params;
      }, { replace: true });
    },
    [setSearchParams]
  );

  const selectedVisual = useMemo(
    () => (selectedEmulator ? emulatorVisual(selectedEmulator) : null),
    [selectedEmulator]
  );

  const selectedGames = useMemo(() => {
    if (!selectedEmulator) return [];
    return games
      .filter((g) => g.emulatorId === selectedEmulator.id)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [games, selectedEmulator]);

  const groupedRoms = useMemo(() => groupMultiDiscRoms(selectedGames), [selectedGames]);

  const selectedRom = useMemo(
    () => (selectedRomId ? selectedGames.find((g) => g.id === selectedRomId) ?? null : null),
    [selectedGames, selectedRomId]
  );

  // Disc-set index built once per grouping so picking a ROM in the
  // inspector is a map lookup instead of scanning every disc set.
  const discsByGameId = useMemo(() => {
    const map = new Map<string, Game[]>();
    for (const discs of groupedRoms.groups.values()) {
      for (const disc of discs) {
        if (!map.has(disc.id)) map.set(disc.id, discs);
      }
    }
    return map;
  }, [groupedRoms]);

  const selectedDiscs = useMemo(
    () => (selectedRom ? discsByGameId.get(selectedRom.id) : undefined) ?? [],
    [discsByGameId, selectedRom]
  );

  const selectedRomCount = selectedEmulator
    ? romStats.counts[selectedEmulator.id] ?? 0
    : 0;
  const selectedSizeBytes = selectedEmulator
    ? romStats.sizes[selectedEmulator.id] ?? 0
    : 0;
  const selectedLastPlayed = useMemo(() => {
    let latest = 0;
    for (const g of selectedGames) {
      if ((g.lastPlayed ?? 0) > latest) latest = g.lastPlayed ?? 0;
    }
    return latest || undefined;
  }, [selectedGames]);

  // Latest-value refs (same pattern as the scan task refs below) keep the
  // scan/recalc/bulk-delete callbacks stable across unrelated re-renders,
  // so the memoized ROM browser does not churn on every library update.
  const gamesRef = useRef(games);
  gamesRef.current = games;
  const inspectRomRef = useRef(inspectRom);
  inspectRomRef.current = inspectRom;
  const selectedRomIdRef = useRef(selectedRomId);
  selectedRomIdRef.current = selectedRomId;

  const mergeScanned = useCallback(
    (scanned: Game[]) => {
      mergeGames(mergeScannedRomRows(gamesRef.current, scanned));
    },
    [mergeGames]
  );

  // Retry handlers live on the task rows; refs keep them stable without
  // widening the callbacks' dependency lists.
  const scanEmulatorRef = useRef<(emu: Emulator) => Promise<void>>(async () => {});
  const scanAllRef = useRef<() => Promise<void>>(async () => {});

  const handleScan = useCallback(
    async (emu: Emulator, { track = true }: { track?: boolean } = {}) => {
      if (!emu.executablePath) {
        showToast(t("emulators.launcherNotSet"), "error");
        return;
      }
      if (!emu.romFolder) {
        showToast(t("emulators.folderNotSet"), "error");
        return;
      }
      const task = track
        ? startTask({
            area: "emulators",
            title: t("tasks.scan"),
            detail: emu.name,
            total: 0,
            cancellable: false,
            link: { to: "/emulators", label: t("entryDetail.openEmulators") },
            onRetry: () => {
              void scanEmulatorRef.current(emu);
            },
          })
        : null;
      setScanningId(emu.id);
      try {
        const scanned = await invoke<Game[]>("scan_emulator_roms", { emulatorId: emu.id });
        mergeScanned(scanned);
        setLastScanned((prev) => ({ ...prev, [emu.id]: Date.now() }));
        const count = scanned.length;
        showToast(
          count === 1
            ? t("emulators.scanCompleteSingle", { count, name: emu.name })
            : t("emulators.scanComplete", { count, name: emu.name }),
          "success"
        );
        task?.complete();
      } catch (err) {
        task?.fail(String(err));
        showToast(String(err), "error");
      } finally {
        setScanningId(null);
      }
    },
    [mergeScanned, showToast, t]
  );
  scanEmulatorRef.current = handleScan;

  // Set by the task centre's Cancel action; the in-flight backend scan cannot
  // be interrupted, so the loop stops before the next emulator instead.
  const cancelScanAllRef = useRef(false);

  const handleScanAll = useCallback(async () => {
    const list = emulators;
    if (list.length === 0) return;
    cancelScanAllRef.current = false;
    const task = startTask({
      area: "emulators",
      title: t("tasks.scan"),
      total: list.length,
      cancellable: true,
      link: { to: "/emulators", label: t("entryDetail.openEmulators") },
      onCancel: () => {
        cancelScanAllRef.current = true;
      },
      onRetry: () => {
        void scanAllRef.current();
      },
    });
    let completed = 0;
    let cancelled = false;
    try {
      for (const emu of list) {
        if (cancelScanAllRef.current) {
          cancelled = true;
          break;
        }
        await handleScan(emu, { track: false });
        completed += 1;
        task.update({ completed, detail: emu.name });
      }
      if (cancelled) task.cancel();
      else task.complete();
    } catch (err) {
      task.fail(String(err));
    } finally {
      cancelScanAllRef.current = false;
    }
  }, [emulators, handleScan, t]);
  scanAllRef.current = handleScanAll;

  const emulatorsRef = useRef(emulators);
  useEffect(() => {
    emulatorsRef.current = emulators;
  }, [emulators]);

  useEffect(() => {
    let disposed = false;
    const unlisten = listen<{ emulatorId: string; folder: string; autoScan: boolean }>(
      "rom-folder-changed",
      (event) => {
        if (disposed) return;
        const { emulatorId: changedId, autoScan } = event.payload;
        const emu = emulatorsRef.current.find((e) => e.id === changedId);
        if (!emu) return;
        if (autoScan) void handleScan(emu);
        else showToast(t("emulators.watcher.changed", { name: emu.name }), "info");
      }
    );
    return () => {
      disposed = true;
      void unlisten.then((fn) => fn());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleScan, showToast, t]);

  const handleAddDiscovered = useCallback(
    async (d: DiscoveredEmulator) => {
      const known = knownEmulatorByKey(d.key);
      const now = Date.now();
      const emu: Emulator = {
        id: `emu-${now}-${Math.random().toString(36).slice(2, 8)}`,
        name: known?.name ?? d.name,
        platform: known?.platform ?? d.platform,
        executablePath: d.executablePath,
        argumentsTemplate: known ? argumentsTemplateForHost(known, hostPlatform) : '"%ROM%"',
        romFolder: "",
        iconUrl: known?.logo,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await invoke("save_emulator", { emulator: emu });
        await load();
        navigate(`/emulators/${emu.id}`);
        showToast(t("emulators.discovery.addDone") + " ✓", "success");
      } catch (err) {
        showToast(t("emulators.discovery.addError", { error: String(err) }), "error");
      }
    },
    [load, navigate, showToast, t, hostPlatform]
  );

  const handleCheckBios = useCallback(
    async (emu: Emulator) => {
      try {
        const result = await invoke<BiosCheckResult>("check_bios_status", { emulatorId: emu.id });
        setBiosResult(result);
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [showToast]
  );

  const handleFindRomFolders = useCallback(
    async (emu: Emulator) => {
      try {
        const folders = await invoke<string[]>("discover_rom_folders", { emulatorId: emu.id });
        setRomFolderCandidates(folders);
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [showToast]
  );

  const handleUseRomFolder = useCallback(
    async (emu: Emulator, folder: string) => {
      const updated = { ...emu, romFolder: folder, updatedAt: Date.now() };
      try {
        await invoke("save_emulator", { emulator: updated });
        await load();
        setRomFolderCandidates([]);
        await handleScan(updated);
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [load, handleScan, showToast]
  );

  const handleExportConfig = useCallback(async () => {
    try {
      const json = await invoke<string>("export_emulators_config");
      const target = await save({
        title: t("emulators.config.export"),
        defaultPath: "gameindex-emulators.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!target) return;
      await invoke("save_text_file", { filePath: target, contents: json });
      showToast(t("emulators.config.exportDone") + " ✓", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  }, [showToast, t]);

  const handleImportConfig = useCallback(async () => {
    try {
      const picked = await open({
        multiple: false,
        title: t("emulators.config.import"),
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!picked || typeof picked !== "string") return;
      const json = await invoke<string>("read_text_file", { filePath: picked });
      const count = await invoke<number>("import_emulators_config", { json });
      await load();
      showToast(t("emulators.config.importDone", { count }) + " ✓", "success");
    } catch (err) {
      showToast(t("emulators.config.importError", { error: String(err) }), "error");
    }
  }, [load, showToast, t]);

  const handleSaved = useCallback(
    async (emu: Emulator, scanAfter: boolean) => {
      setShowEditor(false);
      setEditing(null);
      setPresetKnown(null);
      await load();
      navigate(`/emulators/${emu.id}`);
      if (scanAfter) await handleScan(emu);
    },
    [load, navigate, handleScan]
  );

  const handleDownloadInstalled = useCallback(
    async (emu: Emulator) => {
      setShowDownload(false);
      await load();
      navigate(`/emulators/${emu.id}`);
      showToast(t("emulators.download.done") + " ✓", "success");
    },
    [load, navigate, showToast, t]
  );

  const handleOpenFolder = useCallback(
    async (folder: string) => {
      try {
        await openPath(folder);
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [showToast]
  );

  const handleLaunchExe = useCallback(
    async (emu: Emulator) => {
      if (!emu.executablePath) {
        showToast(t("emulators.launcherNotSet"), "error");
        return;
      }
      try {
        await openPath(emu.executablePath);
        showToast(t("emulators.launchExeSuccess", { name: emu.name }), "success");
      } catch (err) {
        showToast(t("emulators.launchExeError", { error: String(err) }), "error");
      }
    },
    [showToast, t]
  );

  const handleDelete = useCallback(
    async (emu: Emulator) => {
      try {
        await invoke("delete_emulator", { id: emu.id });
        removeGames((g) => g.emulatorId === emu.id);
        setEmulators((prev) => prev.filter((e) => e.id !== emu.id));
        setSelectedRomId(null);
        if (selectedEmulator?.id === emu.id) {
          setLocalSelectedId(null);
          setSelectedOverride(null);
        }
        showToast(t("emulators.delete") + " ✓", "success");
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        setConfirmDelete(null);
      }
    },
    [removeGames, selectedEmulator?.id, showToast, t]
  );

  const handleAddRom = useCallback(
    async (emu: Emulator) => {
      try {
        const picked = await open({
          multiple: false,
          title: t("emulators.games.addRomTitle"),
        });
        if (!picked || typeof picked !== "string") return;
        const added = await invoke<Game>("add_rom_file", { emulatorId: emu.id, path: picked });
        addGame(added);
        setSelectedRomId(added.id);
        showToast(t("emulators.games.addRom") + " ✓", "success");
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [addGame, showToast, t]
  );

  const handleOpenLocation = useCallback(
    async (path: string) => {
      try {
        await invoke("open_folder", { path });
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [showToast]
  );

  const handleUnlinkRom = useCallback(
    async (gameId: string) => {
      try {
        await invoke("unlink_rom_file", { gameId });
        removeGames((g) => g.id === gameId);
        if (selectedRomId === gameId) setSelectedRomId(null);
        if (inspectRom?.id === gameId) setInspectRom(null);
        showToast(t("emulators.health.unlinked"), "success");
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [inspectRom, removeGames, selectedRomId, showToast, t]
  );

  const handleRenameRom = useCallback(async () => {
    if (!renameGame) return;
    const trimmed = renameValue.trim();
    if (trimmed === (renameGame.name ?? "")) {
      showToast(t("emulators.games.renameSame"), "error");
      return;
    }
    try {
      const updated = await invoke<Game>("rename_rom_file", {
        gameId: renameGame.id,
        newName: trimmed,
      });
      removeGames((g) => g.id === renameGame.id);
      addGame(updated);
      setRenameGame(null);
      setRenameValue("");
      if (inspectRom?.id === renameGame.id) setInspectRom(updated);
      if (selectedRomId === renameGame.id) setSelectedRomId(updated.id);
      showToast(t("emulators.games.rename") + " ✓", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  }, [renameGame, renameValue, addGame, removeGames, inspectRom, selectedRomId, showToast, t]);

  const handleDeleteRom = useCallback(async () => {
    if (!confirmDeleteRom) return;
    try {
      await invoke("delete_rom_file", { gameId: confirmDeleteRom.id });
      removeGames((g) => g.id === confirmDeleteRom.id);
      if (inspectRom?.id === confirmDeleteRom.id) setInspectRom(null);
      if (selectedRomId === confirmDeleteRom.id) setSelectedRomId(null);
      setConfirmDeleteRom(null);
      showToast(t("emulators.games.deleteRom") + " ✓", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  }, [confirmDeleteRom, removeGames, inspectRom, selectedRomId, showToast, t]);

  const handleDeleteRoms = useCallback(
    async (ids: string[]) => {
      for (const id of ids) {
        try {
          await invoke("delete_rom_file", { gameId: id });
        } catch (err) {
          showToast(String(err), "error");
        }
      }
      // A Set keeps bulk removal O(library + deleted) instead of running
      // an Array.includes scan per game in the predicate.
      const idSet = new Set(ids);
      removeGames((g) => idSet.has(g.id));
      if (inspectRomRef.current && idSet.has(inspectRomRef.current.id)) setInspectRom(null);
      if (selectedRomIdRef.current && idSet.has(selectedRomIdRef.current)) setSelectedRomId(null);
      showToast(t("emulators.games.romDeleted") + " ✓", "success");
    },
    [removeGames, showToast, t]
  );

  const handleRecalcSizes = useCallback(
    async (emuId: string) => {
      setRecalcId(emuId);
      try {
        const updated = await invoke<Game[]>("recalc_rom_sizes", { emulatorId: emuId });
        patchGames(buildRomSizePatches(gamesRef.current, updated));
        showToast(t("emulators.games.recalcDone", { count: updated.length }), "success");
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        setRecalcId(null);
      }
    },
    [patchGames, showToast, t]
  );

  const openRename = useCallback((g: Game) => {
    setRenameGame(g);
    setRenameValue(g.name ?? "");
  }, []);

  const openAdd = useCallback(() => {
    setShowAdd(true);
    setOverflowMenu(null);
  }, []);

  const openAddKnown = useCallback((known: KnownEmulator) => {
    preloadEmulatorEditorModal();
    setShowAdd(false);
    setEditing(null);
    setPresetKnown(known);
    setShowEditor(true);
  }, []);

  const openCustom = useCallback(() => {
    preloadEmulatorEditorModal();
    setShowAdd(false);
    setEditing(null);
    setPresetKnown(null);
    setShowEditor(true);
  }, []);

  const openEdit = useCallback((emu: Emulator) => {
    preloadEmulatorEditorModal();
    setEditing(emu);
    setPresetKnown(null);
    setShowEditor(true);
  }, []);

  const openDownload = useCallback(() => {
    setShowAdd(false);
    setOverflowMenu(null);
    setShowDownload(true);
  }, []);

  // Stable wrappers for the memoized workbench children: recreating these
  // inline on every page render (rail search, rename typing, menus) would
  // defeat their memoization and re-render the whole ROM table/grid.
  const handleScanSelected = useCallback(() => {
    if (selectedEmulator) void handleScan(selectedEmulator);
  }, [selectedEmulator, handleScan]);
  const handleAddRomSelected = useCallback(() => {
    if (selectedEmulator) void handleAddRom(selectedEmulator);
  }, [selectedEmulator, handleAddRom]);
  const handleRecalcSelected = useCallback(() => {
    if (selectedEmulator) void handleRecalcSizes(selectedEmulator.id);
  }, [selectedEmulator, handleRecalcSizes]);
  const handleLaunchExeSelected = useCallback(() => {
    if (selectedEmulator) void handleLaunchExe(selectedEmulator);
  }, [selectedEmulator, handleLaunchExe]);
  const handleCheckBiosSelected = useCallback(() => {
    if (selectedEmulator) void handleCheckBios(selectedEmulator);
  }, [selectedEmulator, handleCheckBios]);
  const handleFindRomFoldersSelected = useCallback(() => {
    if (selectedEmulator) void handleFindRomFolders(selectedEmulator);
  }, [selectedEmulator, handleFindRomFolders]);
  const handleEditSelected = useCallback(() => {
    if (selectedEmulator) openEdit(selectedEmulator);
  }, [selectedEmulator, openEdit]);
  const handleDeleteSelected = useCallback(() => {
    if (selectedEmulator) setConfirmDelete(selectedEmulator);
  }, [selectedEmulator]);
  const handleDeleteRomRequest = useCallback((g: Game) => setConfirmDeleteRom(g), []);
  const handleInspectRomRequest = useCallback((g: Game) => setSelectedRomId(g.id), []);
  const handleOpenDetailsRequest = useCallback((g: Game) => setInspectRom(g), []);
  const handleToggleFavoriteRom = useCallback(
    (g: Game) => updateGame(g.id, { favorite: !g.favorite }),
    [updateGame]
  );
  const handleRomContextMenu = useCallback(
    (e: React.MouseEvent, g: Game) => romMenu.open(e, g),
    [romMenu.open]
  );

  const overflowItems: ContextMenuItem[] = useMemo(
    () => [
      {
        id: "discover",
        label: t("emulators.discovery.scan"),
        icon: <Compass size={15} />,
        onSelect: () => {
          setOverflowMenu(null);
          openAdd();
        },
      },
      {
        id: "download",
        label: t("emulators.download.title"),
        icon: <Download size={15} />,
        onSelect: openDownload,
      },
      { id: "sep-config", separator: true },
      {
        id: "export",
        label: t("emulators.config.export"),
        icon: <Upload size={15} />,
        onSelect: () => {
          setOverflowMenu(null);
          void handleExportConfig();
        },
      },
      {
        id: "import",
        label: t("emulators.config.import"),
        icon: <Download size={15} />,
        onSelect: () => {
          setOverflowMenu(null);
          void handleImportConfig();
        },
      },
    ],
    [t, openDownload, openAdd, handleExportConfig, handleImportConfig]
  );

  const handleFixSetup = useCallback(
    (key: SetupStepKey) => {
      if (!selectedEmulator) return;
      if (key === "scan") void handleScan(selectedEmulator);
      else openEdit(selectedEmulator);
    },
    [selectedEmulator, handleScan, openEdit]
  );

  const contextRom = romMenu.state?.target ?? null;
  const romMenuItems: ContextMenuItem[] = contextRom
    ? [
        {
          id: "launch",
          label: t("emulators.games.launch"),
          icon: <Play size={15} />,
          accent: true,
          onSelect: () => {
            romMenu.close();
            launchGame(contextRom);
          },
        },
        {
          id: "details",
          label: t("game.viewDetails"),
          icon: <Eye size={15} />,
          onSelect: () => {
            romMenu.close();
            setInspectRom(contextRom);
          },
        },
        {
          id: "favorite",
          label: contextRom.favorite ? t("emulators.roms.favoriteRemove") : t("emulators.roms.favoriteAdd"),
          icon: <Heart size={15} fill={contextRom.favorite ? "currentColor" : "none"} />,
          onSelect: () => {
            romMenu.close();
            updateGame(contextRom.id, { favorite: !contextRom.favorite });
          },
        },
        { id: "sep-1", separator: true },
        {
          id: "open-location",
          label: t("emulators.games.openLocation"),
          icon: <FolderOpen size={15} />,
          onSelect: () => {
            romMenu.close();
            void handleOpenLocation(contextRom.romPath ?? contextRom.path);
          },
        },
        {
          id: "rename",
          label: t("emulators.games.rename"),
          icon: <Pencil size={15} />,
          onSelect: () => {
            romMenu.close();
            openRename(contextRom);
          },
        },
        {
          id: "copy-path",
          label: t("sidebar.copyPath"),
          icon: <Copy size={15} />,
          onSelect: () => {
            romMenu.close();
            void copy(contextRom.romPath ?? contextRom.path);
          },
        },
        { id: "sep-2", separator: true },
        {
          id: "delete",
          label: t("emulators.games.deleteRom"),
          icon: <Trash2 size={15} />,
          danger: true,
          onSelect: () => {
            romMenu.close();
            setConfirmDeleteRom(contextRom);
          },
        },
      ]
    : [];

  const statItems = useMemo(
    () => [
      {
        id: "systems",
        label: t("emulators.kpi.systems"),
        value: kpis.systems,
        detail: t("emulators.kpi.systemsDetail", { ready: kpis.ready }),
        icon: <LayoutGrid size={15} />,
      },
      {
        id: "roms",
        label: t("emulators.kpi.roms"),
        value: kpis.games,
        detail: t("emulators.kpi.romsDetail", { count: selectedRomCount }),
        icon: <Play size={15} />,
      },
      {
        id: "size",
        label: t("emulators.kpi.size"),
        value: kpis.totalSizeBytes > 0 ? formatBytesShort(kpis.totalSizeBytes) : "—",
        detail: t("emulators.kpi.sizeDetail"),
      },
      {
        id: "firmware",
        label: t("emulators.kpi.firmware"),
        value: emulators.filter((e) => (e.biosFolder ?? "").trim().length > 0).length,
        detail: t("emulators.kpi.firmwareDetail", { count: emulators.length }),
        icon: <ShieldQuestionMark size={15} />,
        onClick: () => {
          setTab("firmware");
          setOverflowMenu(null);
        },
      },
    ],
    [kpis, emulators, selectedRomCount, t, setTab]
  );

  const tabs = useMemo(
    () => [
      {
        id: "library" as WorkbenchTab,
        label: t("emulators.tab.library"),
        icon: LayoutGrid,
        count: selectedRomCount,
      },
      {
        id: "firmware" as WorkbenchTab,
        label: t("emulators.tab.firmware"),
        icon: ShieldQuestionMark,
      },
      {
        id: "health" as WorkbenchTab,
        label: t("emulators.tab.health"),
        icon: RefreshCw,
      },
    ],
    [selectedRomCount, t]
  );

  const ready = selectedEmulator ? isEmulatorReady(selectedEmulator) : false;

  return (
    <div className="emulators-page emu-wb-page">
      <PageWidget page="emulators" widget="emuHeader">
        <div className="ui-item-emuHeader">
          <PageHeader
            eyebrow={t("emulators.eyebrow")}
            title={t("emulators.title")}
            description={t("emulators.subtitle")}
            actions={
              <div className="emu-header-actions">
                <DocsHelpButton articleId="emulators" />
                <Button variant="primary" onClick={openAdd} leftIcon={<Plus size={16} />}>
                  {t("emulators.addEmulator")}
                </Button>
                <Button variant="secondary" onClick={openAdd} leftIcon={<Compass size={15} />}>
                  {t("emulators.discovery.scan")}
                </Button>
                <Button variant="secondary" onClick={openDownload} leftIcon={<Download size={15} />}>
                  {t("emulators.download.title")}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => void handleExportConfig()}
                  leftIcon={<Upload size={15} />}
                >
                  {t("emulators.config.export")}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => void handleImportConfig()}
                  leftIcon={<Download size={15} />}
                >
                  {t("emulators.config.import")}
                </Button>
                {kpis.systems > 0 && (
                  <Button
                    variant="secondary"
                    onClick={() => void handleScanAll()}
                    disabled={scanningId !== null}
                    leftIcon={<RefreshCw size={16} />}
                  >
                    {t("emulators.scanAll")}
                  </Button>
                )}
                <Button
                  ref={overflowRef}
                  variant="ghost"
                  iconOnly
                  title={t("emulators.actions.more")}
                  aria-label={t("emulators.actions.more")}
                  leftIcon={<MoreHorizontal size={16} />}
                  onClick={() => {
                    const rect = overflowRef.current?.getBoundingClientRect();
                    if (rect) setOverflowMenu({ x: rect.right, y: rect.bottom + 4 });
                  }}
                />
              </div>
            }
          />
        </div>
      </PageWidget>

      {emulators.length > 0 && (
        <PageWidget page="emulators" widget="emuStats">
          <div className="ui-item-emuStats">
            <StatBand items={statItems} ariaLabel={t("emulators.kpi.label")} />
          </div>
        </PageWidget>
      )}

      {loadError && emulators.length > 0 && (
        <div className="emu-wb-load-error-banner" role="alert">
          <span>{t("emulators.refreshFailed", { error: loadError })}</span>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            {t("emulators.download.retry")}
          </Button>
        </div>
      )}

      {!loaded ? (
        <div className="emu-wb-loading" role="status" aria-label={t("common.loading")}>
          <Skeleton shape="rect" height="120px" />
          <Skeleton shape="rect" height="220px" />
          <Skeleton shape="rect" height="180px" />
        </div>
      ) : loadError && emulators.length === 0 ? (
        <div className="emu-wb-load-error" role="alert">
          <h2>{t("emulators.loadErrorTitle")}</h2>
          <p>{loadError}</p>
          <Button variant="primary" onClick={() => void load()}>
            {t("emulators.download.retry")}
          </Button>
        </div>
      ) : emulators.length === 0 ? (
        <div className="emu-wb-welcome ui-item-emuDetail" role="status">
          <div className="emu-wb-welcome-art" aria-hidden>🕹️</div>
          <h2>{t("emulators.empty.title")}</h2>
          <p>{t("emulators.empty.desc")}</p>
          <div className="emu-wb-welcome-actions">
            <Button variant="primary" leftIcon={<Plus size={16} />} onClick={openAdd}>
              {t("emulators.empty.cta")}
            </Button>
            <Button variant="secondary" leftIcon={<Download size={16} />} onClick={openDownload}>
              {t("emulators.download.title")}
            </Button>
          </div>
          <div className="emu-wb-welcome-steps">
            <span>{t("emulators.empty.step1")}</span>
            <span>{t("emulators.empty.step2")}</span>
            <span>{t("emulators.empty.step3")}</span>
          </div>
        </div>
      ) : (
        <div className="emu-wb-layout">
          <PageWidget page="emulators" widget="emuSidebar">
            <div className="ui-item-emuSidebar">
              <EmulatorSystemsRail
                emulators={emulators}
                romCounts={romStats.counts}
                selectedId={selectedEmulator?.id ?? null}
                onSelect={selectEmulator}
                search={search}
                onSearchChange={setSearch}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                onAddEmulator={openAdd}
                onEdit={openEdit}
              />
            </div>
          </PageWidget>

          <PageWidget page="emulators" widget="emuDetail">
            <section className="emu-wb-stage ui-item-emuDetail">
              {!selectedEmulator || !selectedVisual ? (
                <div className="emu-wb-stage-empty">
                  <p>{t("emulators.empty.select")}</p>
                </div>
              ) : (
                <>
                  <EmulatorSystemHeader
                    emulator={selectedEmulator}
                    known={selectedVisual.known}
                    visual={selectedVisual}
                    romCount={selectedRomCount}
                    totalSizeBytes={selectedSizeBytes}
                    lastPlayed={selectedLastPlayed}
                    lastScanned={lastScanned[selectedEmulator.id]}
                    scanning={scanningId === selectedEmulator.id}
                    ready={ready}
                    onLaunchExe={handleLaunchExeSelected}
                    onScan={handleScanSelected}
                    onEdit={handleEditSelected}
                    onDelete={handleDeleteSelected}
                    onOpenFolder={handleOpenFolder}
                    onCheckBios={handleCheckBiosSelected}
                    onFindRomFolders={handleFindRomFoldersSelected}
                    onOpenUrl={openUrl}
                    onFixSetup={handleFixSetup}
                  />

                  <SubTabs
                    items={tabs}
                    value={tab}
                    onChange={setTab}
                    ariaLabel={t("emulators.tabsAria")}
                    className="emu-wb-tabs"
                  />

                  {tab === "library" && (
                    <div className="emu-wb-library">
                      <EmulatorRomBrowser
                        emulator={selectedEmulator}
                        accentColor={selectedVisual.accent}
                        glyph={selectedVisual.glyph}
                        logo={selectedVisual.logo}
                        games={selectedGames}
                        runningGameIds={runningGameIds}
                        recalcId={recalcId}
                        scanning={scanningId === selectedEmulator.id}
                        onScan={handleScanSelected}
                        onAddRom={handleAddRomSelected}
                        onRecalcSizes={handleRecalcSelected}
                        onLaunch={launchGame}
                        onOpenLocation={handleOpenLocation}
                        onRename={openRename}
                        onDelete={handleDeleteRomRequest}
                        onInspect={handleInspectRomRequest}
                        onDeleteRoms={handleDeleteRoms}
                        onRomContextMenu={handleRomContextMenu}
                      />

                      <EmulatorRomInspector
                        game={selectedRom}
                        discs={selectedDiscs}
                        visual={selectedVisual}
                        accentColor={selectedVisual.accent}
                        isRunning={selectedRom ? runningGameIds.includes(selectedRom.id) : false}
                        ready={ready}
                        romCount={selectedRomCount}
                        onLaunch={launchGame}
                        onDetails={handleOpenDetailsRequest}
                        onOpenLocation={handleOpenLocation}
                        onRename={openRename}
                        onDelete={handleDeleteRomRequest}
                        onToggleFavorite={handleToggleFavoriteRom}
                        onSelectDisc={handleInspectRomRequest}
                        onScan={handleScanSelected}
                        onAddRom={handleAddRomSelected}
                      />
                    </div>
                  )}

                  {tab === "firmware" && (
                    <EmulatorFirmwareTab
                      emulator={selectedEmulator}
                      emulators={emulators}
                      onEdit={handleEditSelected}
                      onEditEmulator={openEdit}
                      onOpenFolder={handleOpenFolder}
                      onCheckBios={handleCheckBios}
                    />
                  )}

                  {tab === "health" && (
                    <EmulatorHealthTab
                      emulators={emulators}
                      selected={selectedEmulator}
                      onEditEmulator={openEdit}
                      onUnlinkRom={handleUnlinkRom}
                      onRecalcSizes={handleRecalcSizes}
                    />
                  )}
                </>
              )}
            </section>
          </PageWidget>
        </div>
      )}

      {/* ROM context menu */}
      {contextRom && romMenu.state && (
        <ContextMenu
          x={romMenu.state.x}
          y={romMenu.state.y}
          items={romMenuItems}
          onClose={romMenu.close}
          ariaLabel={contextRom.name}
          header={
            <>
              <span className="context-menu-title" title={contextRom.name}>
                {contextRom.name}
              </span>
              {contextRom.romRegion && <span className="ctx-badge">{contextRom.romRegion}</span>}
            </>
          }
        />
      )}

      {overflowMenu && (
        <ContextMenu
          x={overflowMenu.x}
          y={overflowMenu.y}
          items={overflowItems}
          onClose={() => setOverflowMenu(null)}
          ariaLabel={t("emulators.actions.more")}
        />
      )}

      {showAdd && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <EmulatorAddModal
            emulators={emulators}
            onClose={() => setShowAdd(false)}
            onAddDiscovered={handleAddDiscovered}
            onConfigureKnown={openAddKnown}
            onCustom={openCustom}
            onOpenDownload={openDownload}
          />
        </AsyncSurface>
      )}

      {showEditor && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <EmulatorEditorModal
            emulator={editing}
            presetKnown={presetKnown}
            onClose={() => {
              setShowEditor(false);
              setEditing(null);
              setPresetKnown(null);
            }}
            onSaved={handleSaved}
          />
        </AsyncSurface>
      )}

      {showDownload && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <DownloadEmulatorModal
            onClose={() => setShowDownload(false)}
            onInstalled={handleDownloadInstalled}
          />
        </AsyncSurface>
      )}

      {inspectRom && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <EmulatorRomDetailModal
            game={inspectRom}
            emulator={selectedEmulator ?? undefined}
            isRunning={runningGameIds.includes(inspectRom.id)}
            onClose={() => setInspectRom(null)}
            onLaunch={launchGame}
            onOpenLocation={handleOpenLocation}
            onRename={openRename}
            onDelete={(g) => setConfirmDeleteRom(g)}
            onGameUpdated={(updated) => {
              updateGame(updated.id, updated);
              setInspectRom(updated);
            }}
          />
        </AsyncSurface>
      )}

      <ConfirmModal
        open={confirmDelete !== null}
        title={`${t("emulators.delete")}?`}
        message={
          confirmDelete
            ? romStats.counts[confirmDelete.id]
              ? t("emulators.confirmDelete", {
                  name: confirmDelete.name,
                  count: romStats.counts[confirmDelete.id],
                })
              : t("emulators.confirmDeleteNoGames", { name: confirmDelete.name })
            : undefined
        }
        confirmLabel="emulators.delete"
        onConfirm={() => {
          if (confirmDelete) void handleDelete(confirmDelete);
        }}
        onCancel={() => setConfirmDelete(null)}
      />

      {renameGame &&
        createPortal(
          <div className="modal-overlay" onMouseDown={() => setRenameGame(null)}>
            <div
              className="modal emulators-modal"
              onMouseDown={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label={t("emulators.games.renameTitle")}
            >
              <div className="modal-header">
                <h2>{t("emulators.games.renameTitle")}</h2>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label={t("common.close")}
                  onClick={() => setRenameGame(null)}
                  className="modal-close"
                >
                  ×
                </Button>
              </div>
              <div className="modal-body emulators-editor-body">
                <label className="modal-label" htmlFor="rom-rename">
                  {t("emulators.games.renameLabel")}
                </label>
                <input
                  id="rom-rename"
                  className="modal-input"
                  type="text"
                  value={renameValue}
                  autoFocus
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleRenameRom();
                  }}
                />
              </div>
              <div className="modal-footer">
                <span className="modal-footer-count">&nbsp;</span>
                <div className="modal-footer-actions">
                  <Button variant="ghost" onClick={() => setRenameGame(null)}>
                    {t("common.cancel")}
                  </Button>
                  <Button variant="primary" onClick={() => void handleRenameRom()}>
                    {t("emulators.games.rename")}
                  </Button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      <ConfirmModal
        open={confirmDeleteRom !== null}
        title={`${t("emulators.games.deleteRom")}?`}
        message={
          confirmDeleteRom
            ? t("emulators.games.deleteConfirm", { name: confirmDeleteRom.name })
            : undefined
        }
        confirmLabel="emulators.games.deleteRom"
        onConfirm={() => {
          if (confirmDeleteRom) void handleDeleteRom();
        }}
        onCancel={() => setConfirmDeleteRom(null)}
      />

      {biosResult &&
        createPortal(
          <div className="modal-overlay emulators-modal-overlay" onMouseDown={() => setBiosResult(null)}>
            <div
              className="modal emulators-modal emu-bios-modal"
              role="dialog"
              aria-modal="true"
              aria-label={t("emulators.bios.title")}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <div className="modal-header-text">
                  <h2>
                    {t("emulators.bios.title")} — {biosResult.platform}
                  </h2>
                  <p className="modal-subtitle">
                    {biosResult.configured
                      ? `${t("emulators.bios.configured")}: ${biosResult.biosFolder}`
                      : t("emulators.bios.notConfigured")}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label={t("common.close")}
                  onClick={() => setBiosResult(null)}
                  className="modal-close"
                >
                  ×
                </Button>
              </div>
              <div className="modal-body emu-bios-body">
                {biosResult.requirements.length === 0 ? (
                  <p className="emu-panel-hint">{t("emulators.bios.noRequirements")}</p>
                ) : (
                  <>
                    <div className="emu-bios-summary">
                      {biosResult.missing.length === 0 ? (
                        <span className="emu-bios-ok">✓ {t("emulators.bios.ok")}</span>
                      ) : (
                        <span className="emu-bios-missing">
                          {t("emulators.bios.missing")}: {biosResult.missing.join(", ")}
                        </span>
                      )}
                    </div>
                    <div className="emu-bios-list">
                      {biosResult.requirements.map((req) => (
                        <div
                          key={req.name}
                          className={`emu-bios-entry${req.found ? " is-found" : " is-missing"}`}
                        >
                          <span className="emu-bios-state">{req.found ? "✓" : "✗"}</span>
                          <div className="emu-bios-entry-info">
                            <span className="emu-bios-name">{req.name}</span>
                            {req.description && (
                              <span className="emu-bios-sub">{req.description}</span>
                            )}
                            {req.hashOk === false && (
                              <span className="emu-bios-sub emu-bios-invalid">
                                {t("emulators.bios.invalid")}
                              </span>
                            )}
                          </div>
                          <span className="emu-bios-tag">
                            {req.found ? t("emulators.bios.found") : t("emulators.bios.missing")}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="modal-footer">
                <div className="modal-footer-actions">
                  <Button variant="ghost" onClick={() => setBiosResult(null)}>
                    {t("common.close")}
                  </Button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {romFolderCandidates.length > 0 &&
        selectedEmulator &&
        createPortal(
          <div
            className="modal-overlay emulators-modal-overlay"
            onMouseDown={() => setRomFolderCandidates([])}
          >
            <div
              className="modal emulators-modal emu-folder-modal"
              role="dialog"
              aria-modal="true"
              aria-label={t("emulators.discovery.romFolders")}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <div className="modal-header-text">
                  <h2>{t("emulators.discovery.romFolders")}</h2>
                  <p className="modal-subtitle">{selectedEmulator.name}</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label={t("common.close")}
                  onClick={() => setRomFolderCandidates([])}
                  className="modal-close"
                >
                  ×
                </Button>
              </div>
              <div className="modal-body emu-folder-body">
                {romFolderCandidates.map((folder) => (
                  <div key={folder} className="emu-discovery-entry">
                    <span className="emu-mono emu-discovery-path" title={folder}>
                      {folder}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleUseRomFolder(selectedEmulator, folder)}
                    >
                      {t("emulators.discovery.useFolder")}
                    </Button>
                  </div>
                ))}
              </div>
              <div className="modal-footer">
                <div className="modal-footer-actions">
                  <Button variant="ghost" onClick={() => setRomFolderCandidates([])}>
                    {t("common.close")}
                  </Button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

    </div>
  );
}
