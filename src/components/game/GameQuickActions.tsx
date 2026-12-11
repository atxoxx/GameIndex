import { memo, useCallback, useEffect, useRef, useState } from "react";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { AppWindow, EyeOff, Heart, Pin, RefreshCw, Bookmark } from "lucide-react";
import { useToast } from "../../context/ToastContext";
import { useLanguage } from "../../context/LanguageContext";
import { useGames } from "../../context/GameContext";
import { useWishlistStatus } from "../../context/WishlistContext";
import { useSettings } from "../../context/SettingsContext";
import { gameDisplayName, slugify, type Game, type StoreGameSummary } from "../../types/game";
import { loadPinnedIds, savePinnedIds } from "../sidebar/utils";
import { openGameDetailWindow } from "../../utils/gameDetailWindow";
import { EDIT_GAME_TABS, type EditGameTab } from "./editGameTabs";
import {
  IconBookOpen,
  IconClock,
  IconMore,
  IconShield,
  IconSteam,
} from "./icons";

export interface GameQuickActionsProps {
  game?: Game;
  gameName: string;
  steamAppId?: number | null;
  executablePath?: string | null;
  /** Opens the edit modal on the given tab. */
  onEditTab?: (tab: EditGameTab) => void;
  onRemove?: () => void;
  onToggleTrack?: () => void;
  isStoreMode?: boolean;
  onOpenWineLogs?: () => void;
}

function GameQuickActions({
  game,
  gameName,
  steamAppId,
  executablePath,
  onEditTab,
  onRemove,
  onToggleTrack,
  isStoreMode,
  onOpenWineLogs,
}: GameQuickActionsProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const wishlistStatus = useWishlistStatus();
  const { showToast } = useToast();
  const { t } = useLanguage();
  const { isGameUntracked, toggleGameTracking, updateGame, enrichGameMetadata } = useGames();
  const { showDeckVerified, showFullLinuxUi } = useSettings();

  const isUntracked = game ? (game.untracked ?? isGameUntracked(game.id)) : false;

  const [isPinned, setIsPinned] = useState<boolean>(() =>
    game ? loadPinnedIds().has(game.id) : false
  );
  useEffect(() => {
    if (!game) return;
    const reload = () => setIsPinned(loadPinnedIds().has(game.id));
    reload();
    window.addEventListener("gamelib:pinned-changed", reload);
    return () => window.removeEventListener("gamelib:pinned-changed", reload);
  }, [game?.id]);

  // Same handlers as GameContextMenu (favourite/hide/pin/refresh/new window).
  const handleToggleFavorite = useCallback(() => {
    if (!game) return;
    const next = !game.favorite;
    updateGame(game.id, { favorite: next });
    showToast(
      next ? t("commandPalette.addedToFavorites") : t("commandPalette.removedFromFavorites"),
      "info"
    );
    setOpen(false);
  }, [game, updateGame, showToast, t]);

  const handleToggleHidden = useCallback(() => {
    if (!game) return;
    const next = !game.hidden;
    updateGame(game.id, { hidden: next });
    showToast(
      t(next ? "library.hidden.hiddenToast" : "library.hidden.unhiddenToast", {
        name: gameDisplayName(game),
      }),
      "info"
    );
    setOpen(false);
  }, [game, updateGame, showToast, t]);

  const handleTogglePin = useCallback(() => {
    if (!game) return;
    const next = new Set(loadPinnedIds());
    if (next.has(game.id)) next.delete(game.id);
    else next.add(game.id);
    savePinnedIds(next);
    setIsPinned(next.has(game.id));
    window.dispatchEvent(new CustomEvent("gamelib:pinned-changed"));
    setOpen(false);
  }, [game]);

  const handleRefreshMetadata = useCallback(() => {
    if (!game) return;
    setOpen(false);
    showToast(t("sidebar.refreshingMetadata", { name: gameDisplayName(game) }), "info");
    void enrichGameMetadata(game.id, game.name, game.steamAppId)
      .then(() =>
        showToast(t("sidebar.metadataRefreshed", { name: gameDisplayName(game) }), "success")
      )
      .catch((err) =>
        showToast(
          t("sidebar.metadataRefreshFailed", {
            name: gameDisplayName(game),
            error: String(err),
          }),
          "error",
        ),
      );
  }, [game, enrichGameMetadata, showToast, t]);

  const hasStoreId = Boolean(
    game && (game.steamAppId || game.igdbId || game.gogGameId || game.epicNamespace),
  );
  const wishlistSlug = game ? slugify(gameDisplayName(game) || gameName) : "";
  const isWishlisted = Boolean(
    wishlistStatus && wishlistSlug && wishlistStatus.isWishlisted(wishlistSlug),
  );

  const handleToggleWishlist = useCallback(() => {
    if (!game || !wishlistStatus) return;
    const summary: StoreGameSummary = {
      id: game.igdbId ?? game.steamAppId ?? 0,
      name: gameDisplayName(game) || gameName,
      slug: wishlistSlug,
      summary: game.description ?? null,
      rating: game.igdbRating ?? null,
      aggregatedRating: game.criticRating ?? null,
      coverUrl: game.coverArtUrl ?? game.coverSourceUrl ?? null,
      logoUrl: game.logoUrl ?? game.logoSourceUrl ?? null,
      genres: game.genres ?? [],
      platforms: game.platform ? [game.platform] : [],
      firstReleaseDate: game.releaseDate ?? null,
      totalRatingCount: 0,
      hypes: 0,
      websites: game.websites ?? [],
    };
    const wasWishlisted = isWishlisted;
    wishlistStatus.toggle(summary);
    showToast(
      wasWishlisted
        ? t("gamePage.wishlistRemove")
        : t("gamePage.wishlistAdd"),
      wasWishlisted ? "info" : "success",
    );
    setOpen(false);
  }, [game, gameName, isWishlisted, t, showToast, wishlistSlug, wishlistStatus]);

  const handleOpenInNewWindow = useCallback(() => {
    if (!game) return;
    setOpen(false);
    openGameDetailWindow(`/library/${game.id}`, gameDisplayName(game));
  }, [game]);

  const handleToggleTracking = () => {
    if (!game) return;
    if (onToggleTrack) {
      onToggleTrack();
    } else {
      const nextUntracked = !isUntracked;
      toggleGameTracking(game.id, nextUntracked);
      showToast(
        nextUntracked
          ? t("gamePage.trackingDisabledToast", { name: gameDisplayName(game) || gameName })
          : t("gamePage.trackingEnabledToast", { name: gameDisplayName(game) || gameName }),
        "info"
      );
    }
    setOpen(false);
  };

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  // Arrow-key navigation (mirrors the ui/ContextMenu roving pattern):
  // Up/Down cycle the enabled menu items, Home/End jump to the ends.
  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const root = menuRef.current;
    if (!root) return;
    const items = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'),
    );
    if (items.length === 0) return;
    e.preventDefault();
    const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex = activeIndex;
    if (e.key === "ArrowDown") nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
    else if (e.key === "ArrowUp") nextIndex = activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = items.length - 1;
    items[nextIndex]?.focus();
  };

  // Focus the first item when the menu opens (menu keyboard contract);
  // closing via Escape/outside returns focus to the trigger above.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not([disabled])',
      );
      first?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(t("common.copiedToClipboard", { label }), "success");
      setOpen(false);
    } catch {
      showToast(t("common.copyFailed"), "error");
    }
  };

  const handleOpenFolder = async () => {
    if (!executablePath) return;
    try {
      const trimmed = executablePath.replace(/[\\/]+$/, "");
      const lastSep = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
      const folder = lastSep > 0 ? trimmed.slice(0, lastSep) : trimmed;
      await openPath(folder);
      setOpen(false);
    } catch (err) {
      showToast(t("gameInfo.openFolderFailed", { error: String(err) }), "error");
    }
  };

  const handleOpenExternal = async (url: string) => {
    try {
      await openUrl(url);
      setOpen(false);
    } catch {
      window.open(url, "_blank");
      setOpen(false);
    }
  };

  return (
    <div className="game-quick-actions" ref={menuRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`game-quick-actions__trigger ui-btn ui-btn--ghost ${open ? "active" : ""}`}
        onClick={() => setOpen((prev) => !prev)}
        title={t("gamePage.quickActions")}
        aria-label={t("gamePage.quickActions")}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <IconMore size={15} />
      </button>

      {open && (
        <div className="game-quick-actions__menu" role="menu" onKeyDown={handleMenuKeyDown}>
          {/* Header */}
          <div className="game-quick-actions__header">
            <span className="game-quick-actions__game-title">{game ? gameDisplayName(game) : gameName}</span>
            {steamAppId && <span className="game-quick-actions__appid">AppID: {steamAppId}</span>}
          </div>

          <div className="game-quick-actions__divider" />

          {/* Quick External Links Section */}
          <div className="game-quick-actions__section-title">{t("gamePage.externalLinks")}</div>

          {steamAppId && (
            <>
              <button
                type="button"
                className="game-quick-actions__item"
                role="menuitem"
                onClick={() => handleOpenExternal(`https://store.steampowered.com/app/${steamAppId}`)}
              >
                <IconSteam size={15} />
                <span>{t("gamePage.steamStorePage")}</span>
                <span className="game-quick-actions__shortcut">↗</span>
              </button>

              {showDeckVerified && (
                <button
                  type="button"
                  className="game-quick-actions__item"
                  role="menuitem"
                  onClick={() => handleOpenExternal(`https://www.protondb.com/app/${steamAppId}`)}
                >
                  <IconShield size={15} />
                  <span>{t("gamePage.protonDbReports")}</span>
                  <span className="game-quick-actions__shortcut">↗</span>
                </button>
              )}

              <button
                type="button"
                className="game-quick-actions__item"
                role="menuitem"
                onClick={() => handleOpenExternal(`https://www.pcgamingwiki.com/api/appid.php?appid=${steamAppId}`)}
              >
                <IconBookOpen size={15} />
                <span>{t("gamePage.pcGamingWiki")}</span>
                <span className="game-quick-actions__shortcut">↗</span>
              </button>
            </>
          )}

          <button
            type="button"
            className="game-quick-actions__item"
            role="menuitem"
            onClick={() => handleOpenExternal(`https://howlongtobeat.com/?q=${encodeURIComponent(gameName)}`)}
          >
            <IconClock size={15} />
            <span>{t("gamePage.howLongToBeat")}</span>
            <span className="game-quick-actions__shortcut">↗</span>
          </button>

          <button
            type="button"
            className="game-quick-actions__item"
            role="menuitem"
            onClick={() => handleOpenExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(gameName + " gameplay trailer")}`)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22.54 6.42a2.78 2.78 0 0 0-1.94-2C18.88 4 12 4 12 4s-6.88 0-8.6.46a2.78 2.78 0 0 0-1.94 2A29 29 0 0 0 1 11.75a29 29 0 0 0 .46 5.33A2.78 2.78 0 0 0 3.4 19.1c1.72.46 8.6.46 8.6.46s6.88 0 8.6-.46a2.78 2.78 0 0 0 1.94-2 29 29 0 0 0 .46-5.25 29 29 0 0 0-.46-5.43z" />
              <polygon points="9.75 15.02 15.5 11.75 9.75 8.48 9.75 15.02" />
            </svg>
            <span>{t("gamePage.youtubeTrailers")}</span>
            <span className="game-quick-actions__shortcut">↗</span>
          </button>

          <div className="game-quick-actions__divider" />

          {/* Local Utilities Section */}
          <div className="game-quick-actions__section-title">{t("gamePage.utilities")}</div>

          {executablePath && (
            <button
              type="button"
              className="game-quick-actions__item"
              role="menuitem"
              onClick={handleOpenFolder}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
              <span>{t("gameInfo.openContainingFolder")}</span>
            </button>
          )}

          <button
            type="button"
            className="game-quick-actions__item"
            role="menuitem"
            onClick={() => copyToClipboard(gameName, t("gamePage.gameTitle"))}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
            <span>{t("gamePage.copyTitle")}</span>
          </button>

          {steamAppId && (
            <button
              type="button"
              className="game-quick-actions__item"
              role="menuitem"
              onClick={() => copyToClipboard(String(steamAppId), "Steam AppID")}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              <span>{t("gamePage.copyAppId")}</span>
            </button>
          )}

          {showFullLinuxUi && onOpenWineLogs && (
            <button
              type="button"
              className="game-quick-actions__item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenWineLogs();
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
                <polyline points="10 9 9 9 8 9" />
              </svg>
              <span>{t("wineLogs.button")}</span>
            </button>
          )}

          {/* Edit / Untrack / Remove actions in Library Mode */}
          {!isStoreMode && (onEditTab || onRemove || game) && (
            <>
              <div className="game-quick-actions__divider" />
              {game && (
                <>
                  <button type="button" className="game-quick-actions__item" role="menuitem" onClick={handleToggleFavorite}>
                    <Heart size={15} fill={game.favorite ? "currentColor" : "none"} />
                    <span>{game.favorite ? t("gameMenu.unfavorite") : t("gameMenu.favorite")}</span>
                  </button>
                  {hasStoreId && wishlistStatus && (
                    <button
                      type="button"
                      className="game-quick-actions__item"
                      role="menuitem"
                      onClick={handleToggleWishlist}
                      aria-pressed={isWishlisted}
                    >
                      <Bookmark size={15} fill={isWishlisted ? "currentColor" : "none"} />
                      <span>{isWishlisted ? t("gamePage.wishlistRemove") : t("gamePage.wishlistAdd")}</span>
                    </button>
                  )}
                  <button type="button" className="game-quick-actions__item" role="menuitem" onClick={handleToggleHidden}>
                    <EyeOff size={15} />
                    <span>{game.hidden ? t("gameMenu.unhideGame") : t("gameMenu.hideGame")}</span>
                  </button>
                  <button type="button" className="game-quick-actions__item" role="menuitem" onClick={handleTogglePin} aria-pressed={isPinned}>
                    <Pin size={15} fill={isPinned ? "currentColor" : "none"} />
                    <span>{isPinned ? t("sidebar.unpin") : t("sidebar.pinToTop")}</span>
                  </button>
                  <button type="button" className="game-quick-actions__item" role="menuitem" onClick={handleRefreshMetadata}>
                    <RefreshCw size={15} />
                    <span>{t("sidebar.refreshMetadata")}</span>
                  </button>
                  <button type="button" className="game-quick-actions__item" role="menuitem" onClick={handleOpenInNewWindow}>
                    <AppWindow size={15} />
                    <span>{t("gameMenu.openInNewWindow")}</span>
                  </button>
                </>
              )}
              {game && (
                <button
                  type="button"
                  className="game-quick-actions__item"
                  role="menuitem"
                  onClick={handleToggleTracking}
                >
                  {isUntracked ? (
                    <>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <polyline points="12 6 12 12 16 14" />
                      </svg>
                      <span>{t("gamePage.enableTracking")}</span>
                    </>
                  ) : (
                    <>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 2a10 10 0 1 0 10 10" />
                        <path d="M12 6v6l4 2" />
                        <line x1="2" y1="2" x2="22" y2="22" />
                      </svg>
                      <span>{t("gamePage.disableTracking")}</span>
                    </>
                  )}
                </button>
              )}
              {onEditTab && (
                <>
                  <div className="game-quick-actions__section-title">
                    {t("library.context.editGame")}
                  </div>
                  {EDIT_GAME_TABS.filter(
                    (tab) => tab.key !== "compatibility" || showFullLinuxUi
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      className="game-quick-actions__item"
                      role="menuitem"
                      onClick={() => {
                        setOpen(false);
                        onEditTab(tab.key);
                      }}
                    >
                      {tab.icon}
                      <span>{t(tab.labelKey)}</span>
                    </button>
                  ))}
                </>
              )}
              {onRemove && (
                <button
                  type="button"
                  className="game-quick-actions__item game-quick-actions__item--danger"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onRemove();
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                  <span>{t("common.remove")}</span>
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(GameQuickActions);
