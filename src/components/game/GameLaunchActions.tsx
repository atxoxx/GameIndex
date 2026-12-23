import { lazy, memo, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useClosingIds, useGameActions, useLaunchingIds, useLiveElapsedFor, useRunningIds } from "../../context/GameContext";
import { useGameUpdateCheck } from "../../hooks/useGameUpdateCheck";
import { useToast } from "../../context/ToastContext";
import { IconPlay } from "./icons";
import DownloadButton from "../DownloadButton";
import AsyncSurface from "../AsyncSurface";
import StoreInstallAction from "../store/StoreInstallAction";
import { ConfirmModal } from "../ui";
import { formatPlayTime, gameDisplayName, type Game } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";

/**
 * The executable chooser parses only when first opened (then stays mounted
 * so its per-exe version cache survives reopening), following the editor's
 * lazy pattern rather than riding along with every launch cluster.
 */
const GameExecutablePickerModal = lazy(
  () => import("./GameExecutablePickerModal"),
);

/**
 * GameLaunchActions
 *
 *  The button cluster on the hero overlay:
 *   - Store install state (StoreInstallAction): a live progress button while
 *     Steam / Epic is transferring this game, otherwise the Steam hand-off
 *   - "Launch Game" (disabled + pulsing dot when running)
 *   - The shared DownloadButton (magnet / direct / debrid flow)
 *
 *  Owns no local state; reads `isRunning` from the GameContext and
 *  calls `launchGame` to start the process.
 */

interface GameLaunchActionsProps {
  game: Game;
  onLaunch: () => void;
  size?: "sm" | "md";
  /** Opens the Edit modal at the Launch section ("Launch options…"). */
  onLaunchOptions?: () => void;
}

function GameLaunchActions({
  game,
  onLaunch,
  size = "md",
  onLaunchOptions,
}: GameLaunchActionsProps) {
  const runningGameIds = useRunningIds();
  const closingGameIds = useClosingIds();
  const launchingGameIds = useLaunchingIds();
  const { forceCloseGame, launchGame } = useGameActions();
  const liveElapsedSeconds = useLiveElapsedFor(game.id);
  const { t } = useLanguage();
  const { showToast } = useToast();
  // For installed games, a background check surfaces a "Update
  // available" label on the DownloadButton when the sources carry a
  // newer version than the installed exe.
  const { status: updateStatus } = useGameUpdateCheck(game, { auto: false });
  const isRunning = runningGameIds.includes(game.id);
  // Watcher-reported grace period (process gone, but may be a launcher
  // hand-off) — show "Closing…" instead of "Running" during the window.
  const watcherClosing = closingGameIds.includes(game.id);
  // In-flight flag for the destructive action. Set when the user
  // clicks "Force Close" and held until the running indicator
  // clears (which happens via the `game-exited` event arriving on
  // the next render tick). Lets us:
  //   1. Disable the button so a frantic spam-click doesn't fire
  //      N parallel `force_close_game` IPCs that each try to grab
  //      the watcher mutex.
  //   2. Surface a "Closing…" status so the user has feedback the
  //      click registered before the underlying OS process dies.
  const [isClosing, setIsClosing] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Open state for the executables picker (per-exe hero launch).
  const [pickerOpen, setPickerOpen] = useState(false);
  // Flipped on first open so the lazy chunk mounts once and stays mounted
  // (its exe-version cache must survive close/reopen).
  const [pickerMounted, setPickerMounted] = useState(false);
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  const optionsMenuRef = useRef<HTMLDivElement | null>(null);
  const chevronRef = useRef<HTMLButtonElement | null>(null);
  const [exeVersions, setExeVersions] = useState<Map<string, string | null>>(() => new Map());
  const exeVersionRequestedRef = useRef<Set<string>>(new Set());
  const isLaunching = launchingGameIds.includes(game.id);

  // Reset the in-flight flag once the running indicator has cleared.
  // Listening to `isRunning` (not the click) means we never race the
  //    game-exited event. If the process is still running 10s after the
  //    kill was requested, the flag resets and the user is told — the
  //    re-enabled button doubles as the Retry affordance instead of
  //    leaving a permanently disabled control.
  useEffect(() => {
    if (!isRunning) {
      setIsClosing(false);
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    }
  }, [isRunning]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  function handleForceClose() {
    if (!isRunning || isClosing) return;
    setCloseConfirmOpen(false);
    setIsClosing(true);
    void forceCloseGame(game);
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setIsClosing(false);
      showToast(
        t("gameContext.closeTimeout", { name: gameDisplayName(game) }),
        "error",
      );
    }, 10_000);
  }

  function handleLaunchClick() {
    // Visible double-click guard: the button disables + spins from the
    // shared launching state while prep runs.
    if (isLaunching || isRunning) return;
    onLaunch();
  }

  function handleLaunchOptionsClick() {
    setOptionsMenuOpen(false);
    if (onLaunchOptions) {
      onLaunchOptions();
      return;
    }
    // Fallback for hosts that have not wired the prop yet: the edit modal
    // accepts `initialTab="launch"`; GamePage can listen for this event.
    window.dispatchEvent(
      new CustomEvent("gamelib:open-game-edit", {
        detail: { tab: "launch", gameId: game.id },
      }),
    );
  }

  // Close the chevron menu on outside click / Escape, returning focus to
  // the chevron trigger when closed via keyboard.
  useEffect(() => {
    if (!optionsMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        optionsMenuRef.current &&
        !optionsMenuRef.current.contains(e.target as Node)
      ) {
        setOptionsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOptionsMenuOpen(false);
        chevronRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [optionsMenuOpen]);

  // Lazily probe each extra exe's file version when the chevron menu opens.
  // The menu renders immediately; items gain their version detail as each
  // lookup lands. Results (including null/error) are cached per path for
  // this component's lifetime, so reopening the menu doesn't re-probe.
  const extraExePathSignature = (game.extraExecutables ?? []).map((exe) => exe.path).join("\n");
  useEffect(() => {
    if (!optionsMenuOpen) return;
    const targets = Array.from(
      new Set(
        (extraExePathSignature ? extraExePathSignature.split("\n") : []).filter(
          (path) => path && path.trim() && !/^[a-z][a-z0-9+.-]*:\/\//i.test(path)
        )
      )
    ).filter((path) => !exeVersionRequestedRef.current.has(path));
    if (targets.length === 0) return;
    targets.forEach((path) => exeVersionRequestedRef.current.add(path));
    let cancelled = false;
    const completed = new Set<string>();
    const applyVersion = (path: string, version: string | null) => {
      completed.add(path);
      if (cancelled) return;
      setExeVersions((prev) => {
        const next = new Map(prev);
        next.set(path, version);
        return next;
      });
    };
    targets.forEach((path) => {
      void invoke<string | null>("get_exe_file_version", { path })
        .then((version) => applyVersion(path, version?.trim() || null))
        .catch(() => applyVersion(path, null));
    });
    return () => {
      cancelled = true;
      // Lookups that never applied (menu closed/unmounted first) become
      // eligible again on the next open; applied ones stay cached.
      targets.forEach((path) => {
        if (!completed.has(path)) exeVersionRequestedRef.current.delete(path);
      });
    };
  }, [optionsMenuOpen, extraExePathSignature]);

  const liveMinutes = liveElapsedSeconds ? Math.floor(liveElapsedSeconds / 60) : 0;
  const hasExtras = Boolean(game.extraExecutables && game.extraExecutables.length > 0);
  const runningLabel = watcherClosing
    ? t("game.closing")
    : liveMinutes > 0
      ? t("game.runningTime", { time: formatPlayTime(liveMinutes) })
      : t("game.running");

  return (
    <div className={`game-launch-actions game-launch-actions--${size}`}>
      <StoreInstallAction game={game} />
      {isRunning ? (
        // Running state — surfaces both a passive status pill and a
        // destructive action button. Splitting them keeps "Running…" as
        // pure informational feedback (still disabled + pulsing dot)
        // while the adjacent "Force Close" carries the click affordance.
        // The force-close action terminates the process and records the
        // session via the same `game-exited` path as a natural exit.
        <>
          <button type="button" className="game-launch-btn running" disabled>
            <span className="running-dot-pulse" />
            {runningLabel}
          </button>
          <button
            type="button"
            className="game-launch-btn game-launch-btn--force-close"
            onClick={() => setCloseConfirmOpen(true)}
            disabled={isClosing}
            title={isClosing ? t("launch.closingTitle", { name: gameDisplayName(game) }) : t("launch.forceCloseTitle", { name: gameDisplayName(game) })}
            aria-label={t("launch.forceCloseTitle", { name: gameDisplayName(game) })}
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="6" y="6" width="12" height="12" rx="1.5" />
            </svg>
            {isClosing ? t("game.closing") : t("game.forceClose")}
          </button>
        </>
      ) : (
        // Split layout: play stays the default launch target; the attached
        // chevron opens a small menu (executable chooser when the game has
        // extras, plus "Launch options…" into Edit → Launch).
        <div className="game-launch-split" ref={optionsMenuRef} style={{ position: "relative" }}>
          <button
            type="button"
            className="game-launch-btn game-launch-btn--main"
            onClick={handleLaunchClick}
            disabled={isLaunching}
            aria-busy={isLaunching || undefined}
          >
            {isLaunching ? (
              <span className="running-dot-pulse" aria-hidden="true" />
            ) : (
              <IconPlay size={16} />
            )}
            {t("launch.launchGame")}
          </button>
          <button
            ref={chevronRef}
            type="button"
            className="game-launch-btn game-launch-btn--chevron"
            onClick={() => setOptionsMenuOpen((open) => !open)}
            title={t("gameContext.launchOptions")}
            aria-label={t("gameContext.launchOptions")}
            aria-haspopup="menu"
            aria-expanded={optionsMenuOpen}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
          {optionsMenuOpen && (
            <div className="game-quick-actions__menu" role="menu" aria-label={t("gameContext.launchOptions")}>
              {/* Every configured alternative executable, launched directly.
                  The picker stays reachable below for managing the list. */}
              {(game.extraExecutables ?? []).map((exe, index) => {
                const fileName = exe.path.split(/[/\\]/).pop() || exe.path;
                const label = exe.label?.trim() || fileName;
                const version = exeVersions.get(exe.path) || null;
                const detail = [
                  version && version !== label ? version : null,
                  label !== fileName ? fileName : null,
                  exe.runAsAdmin ? t("game.execExtras.adminBadge") : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <button
                    key={`${exe.path}-${index}`}
                    type="button"
                    className="game-quick-actions__item"
                    role="menuitem"
                    title={exe.path}
                    onClick={() => {
                      setOptionsMenuOpen(false);
                      launchGame(game, exe);
                    }}
                  >
                    <IconPlay size={14} />
                    <span>{label}</span>
                    {detail && <span className="game-quick-actions__shortcut">{detail}</span>}
                  </button>
                );
              })}
              {hasExtras && (
                <>
                  <div className="game-quick-actions__divider" />
                  <button
                    type="button"
                    className="game-quick-actions__item"
                    role="menuitem"
                    onClick={() => {
                      setOptionsMenuOpen(false);
                      setPickerMounted(true);
                      setPickerOpen(true);
                    }}
                  >
                    <span>{t("game.execExtras.chooserTitle")}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="game-quick-actions__item"
                role="menuitem"
                onClick={handleLaunchOptionsClick}
              >
                <span>{t("gameContext.launchOptions")}</span>
              </button>
            </div>
          )}
        </div>
      )}
      <DownloadButton
        gameName={game.name}
        gameId={game.id}
        gamePoster={game.coverSourceUrl ?? game.bannerUrl ?? game.coverArtUrl}
        steamAppId={game.steamAppId}
        updateAvailable={updateStatus === "update-available"}
        upToDate={updateStatus === "up-to-date"}
      />
      {pickerMounted && (
        <AsyncSurface mode="overlay" timeoutMs={8_000} active={pickerOpen}>
          <GameExecutablePickerModal
            game={game}
            open={pickerOpen}
            onClose={() => setPickerOpen(false)}
            onLaunch={(exe) => launchGame(game, exe)}
            launchGame={launchGame}
          />
        </AsyncSurface>
      )}
      <ConfirmModal
        open={closeConfirmOpen}
        title={t("gameContext.forceCloseConfirmTitle", { name: gameDisplayName(game) })}
        message={t("gameContext.forceCloseConfirmBody")}
        confirmLabel={t("game.forceClose")}
        confirmVariant="danger"
        onConfirm={handleForceClose}
        onCancel={() => setCloseConfirmOpen(false)}
      />
    </div>
  );
}

export default memo(GameLaunchActions);
