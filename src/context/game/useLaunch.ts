import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Game, GameExecutable } from "../../types/game";
import { gameDisplayName, resolveSteamAppId } from "../../types/game";
import type { Mo2Instance } from "../../types/mo2";
import type { GameMo2Config } from "../../utils/mo2Storage";
import type { RomLaunchPlan } from "../../types/emulator";
import { isSplashEnabled } from "../SplashContext";
import type { SplashContextType } from "../SplashContext";
import type { ToastType } from "../ToastContext";

// Windows-only: elevated launches error out on other platforms, so never
// forward a persisted `runAsAdmin` flag there (it can leak in from a
// library synced on Windows). Computed from the user agent instead of
// useSettings() because useLaunch runs under GameProvider, which sits
// above SettingsProvider in the tree.
const IS_WINDOWS_HOST = (() => {
  if (typeof navigator === "undefined") return true;
  const ua = (navigator.userAgent || "").toLowerCase();
  const plat = (navigator.platform || "").toLowerCase();
  return plat.includes("win") || ua.includes("windows");
})();

interface GameStartedEvent {
  gameId: string;
  gameName: string;
  detectedExe?: string;
}

/** How long the launch splash waits for the watcher's `game-started` event
 *  before closing anyway. Covers protocol launches (Steam/Uplay/UAC) that
 *  resolve the launch command before the real process appears — or never
 *  appear at all (e.g. the user cancelled a launcher dialog). */
const SPLASH_STARTED_FALLBACK_MS = 20000;

/**
 * Launch-only MO2 helpers.
 *
 * `useLaunch` sits in the eager GameContext graph, so a static import put the
 * storage and selection helpers (and their persisted-JSON dependency) in the
 * startup bundle even though most games never use Mod Organizer 2. They are
 * loaded on demand on the first MO2-capable launch and cached for the rest of
 * the session.
 *
 * The promise is intentionally cached as a module value: concurrent launches
 * share one chunk fetch, and a failed load clears the cache so the next
 * attempt can retry. A missing optional chunk must never break a normal
 * launch (it degrades to "no saved override"), but an explicit MO2 request
 * fails with a clear message instead of the misleading instance-missing path.
 */
interface Mo2LaunchDependencies {
  getGameMo2Config: (gameId: string) => GameMo2Config | null;
  resolveMo2Selection: typeof import("../../utils/mo2Selection").resolveMo2Selection;
}

/** Must match `STORAGE_PREFIX` in utils/mo2Storage.ts. */
const MO2_CONFIG_KEY_PREFIX = "gamelib_mo2_launch_";

let mo2LaunchDependenciesPromise: Promise<Mo2LaunchDependencies> | null = null;

/**
 * Whether this game can possibly use MO2 without loading the helper chunk:
 * an explicit flag or an existing saved config entry. Most launches have
 * neither, so they stay fully synchronous (and never fetch the chunk).
 */
function hasMo2LaunchCandidate(game: Game): boolean {
  if (game.mo2LaunchEnabled === false) return false;
  if (game.mo2LaunchEnabled === true) return true;
  try {
    return (
      typeof localStorage !== "undefined" &&
      localStorage.getItem(`${MO2_CONFIG_KEY_PREFIX}${game.id}`) !== null
    );
  } catch {
    return false;
  }
}

function loadMo2LaunchDependencies(): Promise<Mo2LaunchDependencies> {
  if (!mo2LaunchDependenciesPromise) {
    const promise = Promise.all([
      import("../../utils/mo2Storage"),
      import("../../utils/mo2Selection"),
    ]).then(([storage, selection]) => ({
      getGameMo2Config: storage.getGameMo2Config,
      resolveMo2Selection: selection.resolveMo2Selection,
    }));
    // Drop a failed load so a later launch can retry; the rejection still
    // reaches the caller through `promise`.
    promise.catch(() => {
      if (mo2LaunchDependenciesPromise === promise) {
        mo2LaunchDependenciesPromise = null;
      }
    });
    mo2LaunchDependenciesPromise = promise;
  }
  return mo2LaunchDependenciesPromise;
}

export function useLaunch(options: {
  setGames: React.Dispatch<React.SetStateAction<Game[]>>;
  runningGameIds: string[];
  setRunningGameIds: React.Dispatch<React.SetStateAction<string[]>>;
  splash: SplashContextType;
  showToast: (message: string, type: ToastType) => void;
  t: (key: string, params?: Record<string, unknown>) => string;
}) {
  const { setGames, runningGameIds, setRunningGameIds, splash, showToast, t } = options;

  // Latest splash state for the fallback timer, so the delayed "started"
  // flip always reads the current record instead of a stale closure.
  const splashRef = useRef(splash);
  splashRef.current = splash;
  const splashFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Stable self-reference so the splash's Retry action can re-invoke the
  // latest `launchGame` (defined below) for the same game after a failure.
  const launchGameRef = useRef<(game: Game, exeOverride?: GameExecutable) => void>(() => {});
  // The public launch wrapper awaits the lazy MO2 helper chunk before it
  // appends to `runningGameIds`. This set closes the double-click window that
  // await would otherwise open, so one game still starts exactly once.
  const launchInFlightRef = useRef<Set<string>>(new Set());
  // Reactive mirror of the in-flight set, so play buttons can disable +
  // spin while launch prep (MO2 chunk load, ROM plan, save-backup prompt)
  // is still running and double-clicks are visibly guarded.
  const [launchingGameIds, setLaunchingGameIds] = useState<string[]>([]);

  /** Flip a still-"launching" splash to "started" once the watcher confirms
   *  the game process is up. Ignored for passively-detected games whose
   *  splash isn't showing. */
  const markSplashStarted = useCallback((gameId: string) => {
    const rec = splashRef.current.record;
    if (!rec || rec.game.id !== gameId || rec.status !== "launching") return;
    if (splashFallbackTimerRef.current) {
      clearTimeout(splashFallbackTimerRef.current);
      splashFallbackTimerRef.current = null;
    }
    splashRef.current.updateStatus("started");
  }, []);

  /** Safety net: if the watcher never fires game-started (e.g. a Steam
   *  protocol launch the user cancelled), close the splash after a beat
   *  instead of leaving it stuck on "launching". */
  const armSplashFallback = useCallback((gameId: string) => {
    if (splashFallbackTimerRef.current) clearTimeout(splashFallbackTimerRef.current);
    splashFallbackTimerRef.current = setTimeout(() => {
      splashFallbackTimerRef.current = null;
      const rec = splashRef.current.record;
      if (rec && rec.game.id === gameId && rec.status === "launching") {
        splashRef.current.updateStatus("started");
      }
    }, SPLASH_STARTED_FALLBACK_MS);
  }, []);

  // Also flip splash on passive game-started so protocol launches that
  // didn't go through launchGame still show "started" correctly. This
  // complements the sessions hook's running-state handling.
  useEffect(() => {
    const unlisten = listen<GameStartedEvent>("game-started", (event) => {
      markSplashStarted(event.payload.gameId);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [markSplashStarted]);

  const forceCloseGame = useCallback(async (game: Game) => {
    try {
      const result = await invoke<{ pid: number; killed: boolean }>(
        "force_close_game",
        { gameId: game.id }
      );
      // Three distinct outcomes per the backend contract:
      //   - killed=true: process was actually terminated. Success toast.
      //   - killed=false with pid > 0: session cleared but the
      //     terminate call was refused (PID recycled, access denied).
      //     The session is no longer tracked so the running
      //     indicator WILL still clear via `game-exited`, but we
      //     surface the partial success so the user knows the game
      //     itself may still be running on disk.
      //   - pid == 0 (always killed=false): pending session (Steam
      //     protocol / UAC) — nothing to terminate. Treat as success.
      if (result.killed) {
        showToast(t("gameContext.forceClosed", { name: game.name }), "success");
      } else if (result.pid > 0) {
        showToast(
          t("gameContext.endedSession", { name: game.name }),
          "warning"
        );
      } else {
        showToast(t("gameContext.forceClosed", { name: game.name }), "success");
      }
    } catch (err) {
      showToast(t("gameContext.forceCloseFailed", { name: game.name, error: String(err) }), "error");
    }
  }, [showToast, t]);

  const launchGameInternal = useCallback(async (game: Game, exeOverride?: GameExecutable) => {
    if (runningGameIds.includes(game.id)) {
      showToast(t("gameContext.alreadyRunning", { name: game.name }), "info");
      return;
    }

    // Resolve the selected GPU from localStorage
    let gpuId: string | null = null;
    let gpuName: string | null = null;
    let gpuSelection: {
      pciId: string | null;
      pciSlot: string | null;
      vulkanUuid: string | null;
      vulkanIndex: number | null;
      vendor: string | null;
      nvidiaProvider: string | null;
    } | null = null;
    const savedGpu = localStorage.getItem("gamelib-gpus");
    const savedGpuId = localStorage.getItem("gamelib-selected-gpu");
    if (savedGpu && savedGpuId) {
      try {
        const gpus = JSON.parse(savedGpu);
        const selected = gpus.find((g: any) => g.id === savedGpuId);
        if (selected) {
          gpuId = selected.id;
          gpuName = selected.name;
          gpuSelection = {
            pciId: selected.pciId ?? null,
            pciSlot: selected.pciSlot ?? null,
            vulkanUuid: selected.vulkanUuid ?? null,
            vulkanIndex: selected.vulkanIndex ?? null,
            vendor: selected.vendor ?? null,
            nvidiaProvider: selected.nvidiaProvider ?? null,
          };
        }
      } catch (e) {
        console.error("Failed to parse selected GPU from storage", e);
      }
    }

    // Resolve MO2 launch settings. Both helpers are launch-only; a failed
    // chunk load degrades to "no saved override" and the launch continues.
    let mo2Deps: Mo2LaunchDependencies | null = null;
    let mo2Config: GameMo2Config | null = null;
    let mo2DepsFailed = false;
    if (hasMo2LaunchCandidate(game)) {
      try {
        mo2Deps = await loadMo2LaunchDependencies();
        mo2Config = mo2Deps.getGameMo2Config(game.id);
      } catch (e) {
        mo2DepsFailed = true;
        console.warn(
          "MO2 launch helpers could not be loaded; continuing without a saved MO2 override:",
          e,
        );
      }
    }
    const isMo2Enabled = game.mo2LaunchEnabled ?? mo2Config?.enabled ?? false;
    // An explicit "launch through MO2" request cannot be honoured without the
    // helpers. Abort before the splash/running state with a clear message -
    // falling through would report a missing instance even though we never
    // read the (possibly valid) saved selection.
    if (isMo2Enabled && mo2DepsFailed) {
      showToast(t("mods.mo2.configUnavailable"), "error");
      return;
    }
    const mo2Profile = game.mo2Profile || mo2Config?.profile;
    const mo2Executable = game.mo2Executable || mo2Config?.executable;
    const gameForSplash: Game = isMo2Enabled
      ? { ...game, mo2LaunchEnabled: true, mo2Profile, mo2Executable }
      : game;

    // Show the launch splash if the user has it enabled
    const splashOn = isSplashEnabled();
    if (splashOn) {
      splash.open({ game: gameForSplash }, { retry: () => launchGameRef.current(game, exeOverride) });
    }

    setRunningGameIds((prev) => [...prev, game.id]);

    // Stamp lastPlayed immediately so the game surfaces in the
    // "Continue Playing" rail even before the session ends. If the
    // backend later emits a game-exited event, the timestamp will be
    // refined to the actual finish time. Keep the previous value so a
    // failed spawn can roll the rail entry back.
    const previousLastPlayed = game.lastPlayed;
    setGames((prev) =>
      prev.map((g) =>
        g.id === game.id ? { ...g, lastPlayed: Date.now() } : g
      )
    );

    try {
      // ── Mod Organizer 2: launch with virtualized filesystem (USVFS) ──
      // An explicitly chosen executable stays under MO2's virtual filesystem,
      // but must be the binary MO2 launches rather than the default target.
      const mo2LaunchTarget = exeOverride?.path || undefined;
      if (isMo2Enabled) {
        const preferredInstancePath = game.mo2InstancePath || mo2Config?.instancePath;

        let list: Mo2Instance[] = [];
        try {
          list = await invoke<Mo2Instance[]>("mo2_detect_instances", {
            gamePath: game.path ?? "",
            gameName: gameDisplayName(game),
          });
        } catch (e) {
          console.warn("Failed to auto-detect MO2 instances during launch:", e);
          list = [];
        }

        // Detection only scans well-known locations; a manually located
        // instance still has to be honoured for this launch.
        if (
          preferredInstancePath &&
          !list.some(
            (i) => i.instancePath.toLowerCase() === preferredInstancePath.toLowerCase()
          )
        ) {
          try {
            const resolved = await invoke<Mo2Instance>("mo2_resolve_instance", {
              path: preferredInstancePath,
            });
            if (resolved?.instancePath) list = [resolved, ...list];
          } catch (e) {
            console.warn("Saved MO2 instance could not be resolved:", e);
          }
        }

        const selection = mo2Deps?.resolveMo2Selection(list, {
          instancePath: preferredInstancePath,
          profile: mo2Profile,
          executable: mo2Executable,
          gamePath: game.path,
          allowUnrelatedFallback: false,
        });

        // Never silently launch the vanilla game when MO2 was requested.
        if (!selection) {
          setRunningGameIds((prev) => prev.filter((id) => id !== game.id));
          setGames((prev) =>
            prev.map((g) =>
              g.id === game.id ? { ...g, lastPlayed: previousLastPlayed } : g
            )
          );
          const message = t("mods.mo2.instanceMissing");
          if (splashOn) splash.updateStatus("error", message);
          showToast(message, "error");
          return;
        }

        await invoke<string>("mo2_launch_game", {
          gameId: game.id,
          gameName: game.name,
          instancePath: selection.instance.instancePath,
          profileName: selection.profile || "Default",
          executable: mo2LaunchTarget || selection.executable || game.path || "",
          moExePath: selection.instance.moExePath ?? null,
          runAsAdmin: IS_WINDOWS_HOST
            ? (exeOverride?.runAsAdmin ?? (game.runAsAdmin || null))
            : null,
        });
        if (splashOn) armSplashFallback(game.id);
        showToast(
          t("gameContext.launchedMo2", {
            name: game.name,
            profile: selection.profile || "Default",
          }) || t("gameContext.launched", { name: game.name }),
          "success"
        );
        return;
      }

      // ── Rockstar: launch through the Rockstar Games Launcher ──
      // Playnite routes play via `Launcher.exe -launchTitleInFolder
      // "<installDir>"` so Rockstar's DRM / Social Club bootstrap
      // runs. We do the same when the game carries a `rockstarTitleId`.
      // A chosen executable is a real file: launching it through the DRM
      // client would start the default game instead. Same as Steam's bypass.
      if (game.rockstarTitleId && !exeOverride) {
        await invoke<string>("rockstar_launch_game", {
          gameId: game.id,
          gameName: game.name,
          gamePath: game.path || null,
          titleId: game.rockstarTitleId,
        });
        if (splashOn) armSplashFallback(game.id);
        showToast(t("gameContext.launched", { name: game.name }), "success");
        return;
      }

      // ── Ubisoft Connect: launch through the Ubisoft client ──
      // Playnite routes play via the `uplay://launch/<id>` protocol so
      // Ubisoft's DRM bootstrap runs. We do the same when the game
      // carries a `uplayGameId`.
      if (game.uplayGameId && !exeOverride) {
        await invoke<string>("uplay_launch_game", {
          gameId: game.id,
          gameName: game.name,
          gamePath: game.path || null,
          uplayId: game.uplayGameId,
        });
        if (splashOn) armSplashFallback(game.id);
        showToast(t("gameContext.launched", { name: game.name }), "success");
        return;
      }

      // ── ROMs: resolve the launch plan first ─────────────────────────
      // The backend merges the per-ROM profile's argument override,
      // extracts zip/7z archives into the managed cache, and reports
      // save-backup health. Abort with a warning when saves are
      // newer than the latest backup.
      let gamePath = exeOverride?.path || game.path || "";
      // An auxiliary executable gets only its own arguments. Inheriting the
      // main game's args (e.g. BeamNG's flags) into a companion app breaks it.
      let launchArgs = exeOverride
        ? exeOverride.arguments?.trim() || null
        : game.launchArguments || null;
      if (game.emulatorId && game.romPath) {
        const plan = await invoke<RomLaunchPlan>("rom_launch_plan", { gameId: game.id });
        gamePath = plan.executablePath;
        launchArgs = plan.arguments;
        if (plan.savesStatus?.outdated) {
          // App ConfirmModal via the promise bridge (lazily loaded so the
          // modal machinery stays out of the eager GameContext graph) —
          // never the blocking native window.confirm.
          const { requestConfirm } = await import("./confirmBridge");
          const proceed = await requestConfirm({
            title: t("emulators.saves.launchWarningTitle"),
            message: t("emulators.saves.launchWarning"),
            confirmLabel: t("emulators.saves.launchAnyway"),
            cancelLabel: t("common.cancel"),
            confirmVariant: "primary",
          });
          if (!proceed) {
            setRunningGameIds((prev) => prev.filter((id) => id !== game.id));
            // Mirror the other abort rollbacks: the optimistic lastPlayed
            // stamp must not survive a launch the user just cancelled.
            setGames((prev) =>
              prev.map((g) =>
                g.id === game.id ? { ...g, lastPlayed: previousLastPlayed } : g
              )
            );
            if (splashOn) splash.close();
            return;
          }
        }
      }

      // ── Unified launch: single Tauri command for all game types ─────
      // The Rust backend handles:
      //   * Direct exe spawn (Local games, Steam with known path)
      //   * steam:// protocol (Steam without local exe)
      //   * Process lifecycle tracking via GameWatcher background poll
      //   * Metrics collection (starts automatically when PID is known)
      await invoke<string>("launch_game", {
        gameId: game.id,
        gameName: game.name,
        gamePath,
        platform: game.platform,
        steamAppId: resolveSteamAppId(game),
        gpuId,
        gpuName,
        gpuSelection,
        launchArguments: launchArgs,
        runAsAdmin: IS_WINDOWS_HOST ? (exeOverride?.runAsAdmin ?? (game.runAsAdmin || null)) : null,
        // An extra executable is a real file, not a Steam app: the Steam
        // client would always start the default game instead. Same for a
        // custom default promoted through the executable picker.
        bypassSteam: Boolean(exeOverride) || game.steamBypass === true,
        showSteamLaunchSelection: game.showSteamLaunchSelection || null,
        preLaunchScript: game.preLaunchScript || null,
        preLaunchAdmin: game.preLaunchAdmin || null,
        postExitScript: game.postExitScript || null,
        postExitAdmin: game.postExitAdmin || null,
        companionApps: game.companionApps || null,
      });

      if (splashOn) armSplashFallback(game.id);
      showToast(t("gameContext.launched", { name: game.name }), "success");
    } catch (err: any) {
      setRunningGameIds((prev) => prev.filter((id) => id !== game.id));
      setGames((prev) =>
        prev.map((g) =>
          g.id === game.id ? { ...g, lastPlayed: previousLastPlayed } : g
        )
      );
      // The backend hides the main window before spawning when
      // minimize-on-launch is on, and a failed launch never registers a
      // session — so no `game-exited` will ever arrive to bring the app
      // back. Ask for it explicitly (a no-op when nothing was hidden).
      void invoke("restore_main_window").catch(() => {});
      if (splashOn) splash.updateStatus("error", String(err));
      showToast(t("gameContext.launchFailed", { error: String(err) }), "error");
    }
  }, [runningGameIds, showToast, splash, t, setGames, setRunningGameIds, armSplashFallback]);

  const launchGame = useCallback(
    async (game: Game, exeOverride?: GameExecutable) => {
      // One launch per game at a time. The MO2 helper chunk is awaited inside
      // `launchGameInternal` before the running list updates, so this guard
      // preserves the old "one click, one spawn" behavior.
      if (launchInFlightRef.current.has(game.id)) return;
      launchInFlightRef.current.add(game.id);
      setLaunchingGameIds((prev) =>
        prev.includes(game.id) ? prev : [...prev, game.id],
      );
      try {
        await launchGameInternal(game, exeOverride);
      } finally {
        launchInFlightRef.current.delete(game.id);
        setLaunchingGameIds((prev) => prev.filter((id) => id !== game.id));
      }
    },
    [launchGameInternal],
  );
  launchGameRef.current = launchGame;

  return {
    launchGame,
    launchingGameIds,
    forceCloseGame,
    markSplashStarted,
    armSplashFallback,
    launchGameRef,
    splashRef,
    splashFallbackTimerRef,
  };
}
