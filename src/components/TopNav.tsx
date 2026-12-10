import { useCallback, useId, useRef, useState, useEffect, useMemo, lazy } from "react";
import type { MouseEvent, WheelEvent } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChartColumn,
  ChevronDown,
  CircuitBoard,
  Download,
  Gamepad2,
  HardDrive,
  Heart,
  Home,
  Monitor,
  MonitorPlay,
  Puzzle,
  Rss,
  Save,
  Search,
  Settings,
  Store,
  Tag,
  Trophy,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useActiveDownloadCount } from "../context/DownloadContext";
import { useGameById, useRunningIds } from "../context/GameContext";
import { useAppVersion } from "../hooks/useAppVersion";
import { useBigScreen } from "../context/BigScreenContext";
import {
  getUnseenCommunityItems,
  clearUnseenCommunityItems,
  subscribeUnseenCommunity,
} from "../pages/unseenCommunity";
import WindowControls from "./WindowControls";
import AsyncSurface from "./AsyncSurface";
import NotificationCenter from "./notifications/NotificationCenter";
import TaskCenter from "./tasks/TaskCenter";
// The command palette (~1.6k lines + the DownloadModal it can open) and the
// downloads popover only ever render a portal/overlay while open. They are
// lazy-loaded so their module graphs stay out of the entry chunk: the
// Suspense boundary commits nothing for them (both render null when closed),
// so first paint no longer waits for their parse. Behavior is unchanged —
// they stay mounted once loaded, so internal state and effects keep
// working exactly as before.
const CommandPalette = lazy(() => import("./CommandPalette"));
const DownloadPopover = lazy(() => import("./DownloadPopover"));
import { useLanguage } from "../context/LanguageContext";
import { useLayoutSettings, useNavbarSettings, type InterfaceItemKey } from "../context/SettingsContext";
import { useSaves } from "../context/SavesContext";
import { playTabSound } from "../utils/soundEffects";
import { preloadRoute } from "../utils/routePreload";
import { useIdlePrefetch, usePrefetchOnIntent } from "../utils/preload";
import { preloadCommandPalette, preloadDownloadPopover } from "../utils/preloads";

/**
 * Mouse-event guard: an interactive element is anything the user
 * would EXPECT to receive their own click without the title-bar
 * doing something else. Buttons, links (NavLinks render `<a>`),
 * elements that are tagged as buttons via ARIA, and form fields
 * all qualify. If a double-click lands inside one of these we
 * don't toggle maximize — the user is interacting with that
 * control, not the empty drag region.
 */
function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest(
      'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [contenteditable="true"], input, select, textarea'
    ) !== null
  );
}

interface Tab {
  path: string;
  labelKey: string;
  icon: LucideIcon;
}

// Number of tabs pinned directly to the bar in compact navbar mode; the
// remainder collapse into the 'More' dropdown. Which tabs land in either
// group follows the user's arrangement (Settings → Interface → Navbar
// Tabs), so promoting a page is just a matter of moving it to the top.
const COMPACT_INLINE_TAB_COUNT = 6;

// Maps each tab path to its Interface-tab visibility key so hidden tabs
// disappear from both the flat bar and the 'More' dropdown.
const TAB_VISIBILITY_KEY: Record<string, InterfaceItemKey> = {
  "/home": "navHome",
  "/store": "navStore",
  "/library": "navLibrary",
  "/wishlist": "navWishlist",
  "/deals": "navDeals",
  "/news": "navNews",
  "/emulators": "navEmulators",
  "/ports": "navPorts",
  "/mods": "navMods",
  "/activity": "navActivity",
  "/achievements": "navAchievements",
  "/storage": "navStorage",
  "/downloads": "navDownloads",
  "/saves": "navSaves",
  "/community": "navCommunity",
  "/friends": "navFriends",
};

// All pages live as flat tabs in full navbar mode, sorted at render time
// by the user's persisted navbar order. Exported as the single nav-item
// source AppContextMenu aligns its destination list to.
export const allNavTabs: Tab[] = [
  { path: "/home", labelKey: "nav.home", icon: Home },
  { path: "/store", labelKey: "nav.store", icon: Store },
  { path: "/library", labelKey: "nav.library", icon: Monitor },
  { path: "/wishlist", labelKey: "nav.wishlist", icon: Heart },
  { path: "/deals", labelKey: "nav.deals", icon: Tag },
  { path: "/news", labelKey: "nav.news", icon: Rss },
  { path: "/emulators", labelKey: "nav.emulators", icon: Gamepad2 },
  { path: "/ports", labelKey: "nav.ports", icon: CircuitBoard },
  { path: "/mods", labelKey: "nav.mods", icon: Puzzle },
  { path: "/activity", labelKey: "nav.activity", icon: Activity },
  { path: "/achievements", labelKey: "nav.achievements", icon: Trophy },
  { path: "/storage", labelKey: "nav.storage", icon: HardDrive },
  { path: "/downloads", labelKey: "nav.downloads", icon: Download },
  { path: "/saves", labelKey: "nav.saves", icon: Save },
  { path: "/community", labelKey: "nav.community", icon: ChartColumn },
  { path: "/friends", labelKey: "nav.friends", icon: Users },
];

export default function TopNav() {
  const { t } = useLanguage();
  const runningIds = useRunningIds();
  const runningGame = useGameById(runningIds[0] ?? "");
  const location = useLocation();
  const navigate = useNavigate();
  const activeDownloads = useActiveDownloadCount();
  const version = useAppVersion();
  const { isBigScreen, setBigScreen } = useBigScreen();
  const { enabled: savesEnabled } = useSaves();
  const { navbarMode, showNavbarNowPlaying } = useNavbarSettings();
  const {
    interfaceVisibility,
    navbarTabOrder,
    navbarButtonOrder,
  } = useLayoutSettings();
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const [unseenCommunity, setUnseenCommunity] = useState<number>(() => getUnseenCommunityItems());
  const [moreOpen, setMoreOpen] = useState(false);
  const [historyIdx, setHistoryIdx] = useState<number>(() =>
    typeof window !== "undefined"
      ? ((window.history.state?.idx as number | undefined) ?? 0)
      : 0
  );
  const maxHistoryIdxRef = useRef(historyIdx);
  useEffect(() => {
    const next =
      typeof window !== "undefined"
        ? ((window.history.state?.idx as number | undefined) ?? 0)
        : 0;
    maxHistoryIdxRef.current = Math.max(maxHistoryIdxRef.current, next);
    setHistoryIdx(next);
  }, [location.key]);

  const downloadBtnRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  // Find currently running game for live HUD indicator (narrow selector)
  useEffect(() => {
    return subscribeUnseenCommunity((count) => {
      setUnseenCommunity(count);
    });
  }, []);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    if (!moreOpen) return;
    const handleClickOutside = (e: MouseEvent | globalThis.MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [moreOpen]);

  // TopNav is the single global Ctrl+K / Cmd+K owner. Capture phase makes it
  // deterministic even when Store/Settings register bubble handlers later.
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // Start the chunk load now so it overlaps the state update; opening
        // is not delayed and the helper dedupes with earlier warm-ups.
        preloadCommandPalette();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown, true);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown, true);
  }, []);

  // Let other surfaces (e.g. the app context menu) open the palette.
  useEffect(() => {
    const openPalette = () => {
      preloadCommandPalette();
      setPaletteOpen(true);
    };
    window.addEventListener("gamelib:open-command-palette", openPalette);
    return () => window.removeEventListener("gamelib:open-command-palette", openPalette);
  }, []);

  // Warm the command-palette chunk on the first real intent so the first
  // Ctrl/Cmd+K opens instantly. The component itself is only mounted while the
  // palette is open (see the render below): keeping it resident meant its item
  // list was rebuilt on every library/download/wishlist/route change even
  // though it rendered nothing.
  useEffect(() => {
    const preload = () => {
      window.removeEventListener("pointerdown", preload);
      window.removeEventListener("pointermove", preload);
      window.removeEventListener("keydown", preload);
      preloadCommandPalette();
    };
    window.addEventListener("pointerdown", preload, { passive: true });
    window.addEventListener("pointermove", preload, { passive: true });
    window.addEventListener("keydown", preload);
    return () => {
      window.removeEventListener("pointerdown", preload);
      window.removeEventListener("pointermove", preload);
      window.removeEventListener("keydown", preload);
    };
  }, []);

  // The palette's command catalogue statically pulls the docs content pack and
  // the settings catalog (~350 KB of chunks), so warm it just after the shell
  // settles instead of during boot. `preloadOnce` dedupes this with the
  // first-input warm-up above and with App's prefetch schedule.
  useIdlePrefetch(preloadCommandPalette, 2000);

  // Opening the palette from the trigger should not wait on the chunk either.
  const paletteIntent = usePrefetchOnIntent(preloadCommandPalette);

  // Translate vertical mouse-wheel input into horizontal tab scrolling.
  const handleTabsWheel = useCallback((e: WheelEvent<HTMLDivElement>) => {
    const tabs = tabsRef.current;
    if (!tabs || tabs.scrollWidth <= tabs.clientWidth) return;
    const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (delta === 0) return;
    e.preventDefault();
    tabs.scrollLeft += delta;
  }, []);

  // Scroll active tab into view
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>(".topnav-tab.active");
    active?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [location.pathname]);

  // Handle double click to maximize
  const handleDoubleClick = useCallback(async (e: MouseEvent<HTMLElement>) => {
    if (isInteractiveTarget(e.target)) return;
    const win = getCurrentWindow();
    const isMax = await win.isMaximized();
    if (isMax) {
      await win.unmaximize();
    } else {
      await win.maximize();
    }
  }, []);

  // Responsive Navbar style selection. Tabs hidden via the Interface
  // settings are dropped from the bar AND the overflow menu entirely, and
  // the remaining tabs follow the user's saved order. Compact mode pins
  // the first `COMPACT_INLINE_TAB_COUNT` visible tabs to the bar.
  const isCompactNavbar = navbarMode === "compact";
  const tabVisible = (path: string) => interfaceVisibility[TAB_VISIBILITY_KEY[path]];
  const orderedTabs = useMemo(() => {
    const rank = new Map(navbarTabOrder.map((key, index) => [key, index]));
    return [...allNavTabs].sort(
      (a, b) =>
        (rank.get(TAB_VISIBILITY_KEY[a.path]) ?? Number.MAX_SAFE_INTEGER) -
        (rank.get(TAB_VISIBILITY_KEY[b.path]) ?? Number.MAX_SAFE_INTEGER),
    );
  }, [navbarTabOrder]);
  const visibleTabs = orderedTabs.filter(
    (tab) => tabVisible(tab.path) && (tab.path !== "/saves" || savesEnabled),
  );
  const displayedTabs = isCompactNavbar
    ? visibleTabs.slice(0, COMPACT_INLINE_TAB_COUNT)
    : visibleTabs;
  // Overflow includes tabs hidden in Interface settings too: hiding a tab
  // removes it from the bar, but it stays reachable inside "More".
  const overflowTabs = isCompactNavbar
    ? orderedTabs.filter(
        (tab) =>
          (tab.path !== "/saves" || savesEnabled) && !displayedTabs.includes(tab)
      )
    : [];
  const overflowBadgeCount = unseenCommunity + activeDownloads;
  const isOverflowActive = overflowTabs.some((tab) =>
    location.pathname.startsWith(tab.path),
  );
  const preloadOverflowTabs = () => {
    overflowTabs.forEach((tab) => preloadRoute(tab.path));
  };

  return (
    <>
      <header
        className="topnav"
        onDoubleClick={handleDoubleClick}
        data-tauri-drag-region
      >
        {/* Left cluster: app brand identity + nav items */}
        <div className="topnav-left" data-tauri-drag-region="false">
          <button
            type="button"
            className="topnav-btn topnav-history-btn"
            onClick={() => navigate(-1)}
            disabled={historyIdx <= 0}
            aria-label={t("appMenu.back")}
            title={t("appMenu.back")}
          >
            <ArrowLeft size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="topnav-btn topnav-history-btn"
            onClick={() => navigate(1)}
            disabled={historyIdx >= maxHistoryIdxRef.current}
            aria-label={t("appMenu.forward")}
            title={t("appMenu.forward")}
          >
            <ArrowRight size={15} aria-hidden="true" />
          </button>

          <NavLink
            to="/home"
            className="topnav-logo"
            aria-label={t("nav.home")}
            title={t("nav.home")}
            onMouseEnter={() => preloadRoute("/home")}
            onFocus={() => preloadRoute("/home")}
            onPointerDown={() => preloadRoute("/home")}
            onTouchStart={() => preloadRoute("/home")}
          >
            <svg
              className="topnav-logo__mark"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <defs>
                <radialGradient id="topnav-logo-glow" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.8" />
                  <stop offset="60%" stopColor="var(--color-accent)" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0" />
                </radialGradient>
              </defs>
              <circle cx="9" cy="9.5" r="5.4" stroke="var(--color-accent)" strokeWidth="2" />
              <circle cx="15" cy="9.5" r="5.4" stroke="var(--color-accent)" strokeWidth="2" />
              <circle cx="12" cy="15" r="5.4" stroke="var(--color-accent)" strokeWidth="2" />
              <circle cx="12" cy="11.5" r="3.4" fill="url(#topnav-logo-glow)" />
              <circle
                cx="12"
                cy="11.5"
                r="1.9"
                fill="var(--color-text-primary)"
                stroke="var(--color-accent)"
                strokeWidth="0.6"
              />
            </svg>
            <span className="topnav-logo__word">GameIndex</span>
            {version && (
              <span className="topnav-logo__version" title={`v${version}`}>
                v{version}
              </span>
            )}
          </NavLink>

          <button
            type="button"
            className="topnav-search-trigger"
            {...paletteIntent}
            onClick={() => {
              playTabSound();
              setPaletteOpen(true);
            }}
            title={`${t("topnav.searchPlaceholder")} (Ctrl+K) — ${t("topnav.focusLibrarySearchHint")}`}
            aria-label={t("topnav.searchPlaceholder")}
          >
            <Search className="topnav-search-trigger__icon" aria-hidden="true" />
            <span className="topnav-search-trigger__text">{t("topnav.searchPlaceholder")}</span>
            <kbd className="topnav-search-trigger__kbd">Ctrl K</kbd>
            <kbd className="topnav-search-trigger__kbd" title={t("topnav.focusLibrarySearchHint")}>/</kbd>
          </button>

          <span className="topnav-divider" aria-hidden="true" />

          <div ref={tabsRef} className="topnav-tabs" onWheel={handleTabsWheel}>
            {displayedTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = location.pathname.startsWith(tab.path);
              const isFriends = tab.path === "/friends";
              const isDownloads = tab.path === "/downloads";
              const showBadge = (isFriends && unseenCommunity > 0) || (isDownloads && activeDownloads > 0);
              const badgeCount = isFriends ? unseenCommunity : activeDownloads;
              const badgeLabel = isFriends
                ? t("topnav.newCommunityItems", { count: unseenCommunity, plural: unseenCommunity !== 1 ? "s" : "" })
                : t("topnav.activeDownloads", { count: activeDownloads });
              return (
                <NavLink
                  key={tab.path}
                  to={tab.path}
                  className={`topnav-tab${isActive ? " active" : ""}`}
                  aria-current={isActive ? "page" : undefined}
                  onMouseEnter={() => preloadRoute(tab.path)}
                  onFocus={() => preloadRoute(tab.path)}
                  onPointerDown={() => preloadRoute(tab.path)}
                  onTouchStart={() => preloadRoute(tab.path)}
                  onClick={() => {
                    playTabSound();
                    if (isFriends) clearUnseenCommunityItems();
                  }}
                >
                  <Icon className="topnav-tab-icon" strokeWidth={2} aria-hidden="true" />
                  {t(tab.labelKey)}
                  {showBadge && (
                    <span
                      className="topnav-tab-badge"
                      role="status"
                      aria-label={badgeLabel}
                    >
                      {badgeCount > 99 ? "99+" : badgeCount}
                    </span>
                  )}
                </NavLink>
              );
            })}
          </div>

          {/* Compact Mode: 'More' Dropdown Menu */}
          {isCompactNavbar && overflowTabs.length > 0 && (
            <div ref={moreRef} className="topnav-more-container">
              <button
                type="button"
                className={`topnav-tab topnav-more-btn${isOverflowActive ? " active" : ""}${moreOpen ? " is-open" : ""}`}
                onClick={() => {
                  playTabSound();
                  setMoreOpen((prev) => !prev);
                }}
                onMouseEnter={preloadOverflowTabs}
                onFocus={preloadOverflowTabs}
                onPointerDown={preloadOverflowTabs}
                onTouchStart={preloadOverflowTabs}
                aria-expanded={moreOpen}
                aria-haspopup="menu"
                title={t("nav.more")}
              >
                <span className="topnav-more-btn-label">{t("nav.more")}</span>
                <ChevronDown
                  className={`topnav-more-chevron${moreOpen ? " is-open" : ""}`}
                  size={13}
                  aria-hidden="true"
                />
                {overflowBadgeCount > 0 && !isOverflowActive && (
                  <span
                    className="topnav-tab-badge"
                    role="status"
                    aria-label={`${t("topnav.newCommunityItems", { count: unseenCommunity, plural: unseenCommunity !== 1 ? "s" : "" })} ${t("topnav.activeDownloads", { count: activeDownloads })}`}
                  >
                    {overflowBadgeCount > 99 ? "99+" : overflowBadgeCount}
                  </span>
                )}
              </button>

              {moreOpen && (
                <div className="topnav-more-dropdown" role="menu">
                  {overflowTabs.map((tab) => {
                    const Icon = tab.icon;
                    const isActive = location.pathname.startsWith(tab.path);
                    const showBadge =
                      (tab.path === "/friends" && unseenCommunity > 0) ||
                      (tab.path === "/downloads" && activeDownloads > 0);
                    const badgeCount =
                      tab.path === "/friends" ? unseenCommunity : activeDownloads;
                    return (
                      <NavLink
                        key={tab.path}
                        to={tab.path}
                        className={`topnav-more-item${isActive ? " active" : ""}`}
                        role="menuitem"
                        onMouseEnter={() => preloadRoute(tab.path)}
                        onFocus={() => preloadRoute(tab.path)}
                        onPointerDown={() => preloadRoute(tab.path)}
                        onTouchStart={() => preloadRoute(tab.path)}
                        onClick={() => {
                          playTabSound();
                          setMoreOpen(false);
                          if (tab.path === "/friends") clearUnseenCommunityItems();
                        }}
                      >
                        <Icon className="topnav-more-item-icon" size={15} aria-hidden="true" />
                        <span className="topnav-more-item-label">{t(tab.labelKey)}</span>
                        {showBadge && (
                          <span className="topnav-tab-badge">
                            {badgeCount > 99 ? "99+" : badgeCount}
                          </span>
                        )}
                      </NavLink>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right cluster: page actions (downloads, settings, docs,
         * big-screen) + window controls. */}
        <div className="topnav-right-cluster" data-tauri-drag-region="false">
          <div className="topnav-right" data-tauri-drag-region="false">
            {/* Live "Now Playing" HUD Chip */}
            {runningGame && showNavbarNowPlaying && (
              <button
                type="button"
                className="topnav-now-playing-chip"
                data-game-detail-route={`/library/${runningGame.id}`}
                data-game-detail-title={runningGame.name}
                onClick={() => {
                  playTabSound();
                  navigate(`/library/${runningGame.id}`);
                }}
                title={`${t("topnav.nowPlaying")}: ${runningGame.name}`}
                aria-label={`${t("topnav.nowPlaying")}: ${runningGame.name}`}
              >
                <span className="topnav-now-playing-pulse" aria-hidden="true" />
                <Gamepad2 className="topnav-now-playing-chip-icon" aria-hidden="true" />
                <span className="topnav-now-playing-chip-name">{runningGame.name}</span>
              </button>
            )}

            {/* Notification history and background activity sit in the
             *  page-action cluster, immediately left of the Download button,
             *  rather than beside the global search field. */}
            <NotificationCenter />
            <TaskCenter />

            {/* Action buttons follow the user's arrangement
             *  (Layout Studio → Global → Header buttons). Hidden keys are
             *  dropped here so both the button and its aria surface go away
             *  together. */}
            {navbarButtonOrder.map((key) => {
              if (!interfaceVisibility[key]) return null;
              switch (key) {
                case "btnDownloads":
                  return (
                    <button
                      key={key}
                      ref={downloadBtnRef}
                      type="button"
                      className={`topnav-btn topnav-btn-downloads${downloadsOpen || location.pathname.startsWith("/downloads") ? " active" : ""}${activeDownloads > 0 ? " is-downloading" : ""}`}
                      onClick={() => setDownloadsOpen((o) => !o)}
                      onMouseEnter={() => {
                        preloadRoute("/downloads");
                        preloadDownloadPopover();
                      }}
                      onFocus={() => {
                        preloadRoute("/downloads");
                        preloadDownloadPopover();
                      }}
                      onPointerEnter={preloadDownloadPopover}
                      onPointerDown={() => preloadRoute("/downloads")}
                      onTouchStart={() => preloadRoute("/downloads")}
                      aria-label={activeDownloads > 0 ? t("topnav.downloadsActive", { count: activeDownloads }) : t("nav.downloads")}
                      aria-expanded={downloadsOpen}
                      aria-haspopup="dialog"
                      aria-controls={popoverId}
                      title={t("nav.downloads")}
                    >
                      <Download />
                      {activeDownloads > 0 && (
                        <span
                          className="topnav-btn-badge"
                          role="status"
                          aria-label={t("topnav.activeDownloads", { count: activeDownloads })}
                        >
                          {activeDownloads}
                        </span>
                      )}
                    </button>
                  );
                case "btnSettings":
                  return (
                    <NavLink
                      key={key}
                      to="/settings"
                      className={({ isActive }) =>
                        `topnav-btn topnav-btn-settings${isActive ? " active" : ""}`
                      }
                      onMouseEnter={() => preloadRoute("/settings")}
                      onFocus={() => preloadRoute("/settings")}
                      onPointerDown={() => preloadRoute("/settings")}
                      onTouchStart={() => preloadRoute("/settings")}
                      aria-label={t("nav.settings")}
                      title={t("nav.settings")}
                    >
                      <Settings />
                    </NavLink>
                  );
                case "btnDocs":
                  return (
                    <NavLink
                      key={key}
                      to="/docs"
                      className={({ isActive }) =>
                        `topnav-btn topnav-btn-docs${isActive ? " active" : ""}`
                      }
                      onMouseEnter={() => preloadRoute("/docs")}
                      onFocus={() => preloadRoute("/docs")}
                      onPointerDown={() => preloadRoute("/docs")}
                      onTouchStart={() => preloadRoute("/docs")}
                      aria-label={t("nav.docs")}
                      title={t("nav.docs")}
                    >
                      <BookOpen />
                    </NavLink>
                  );
                case "btnBigScreen":
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`topnav-btn topnav-btn-bigscreen${isBigScreen ? " active" : ""}`}
                      onClick={() => setBigScreen(!isBigScreen)}
                      aria-label={isBigScreen ? t("topnav.exitBigScreen") : t("topnav.enterBigScreen")}
                      title={isBigScreen ? t("topnav.exitBigScreen") : t("topnav.enterBigScreen")}
                    >
                      <MonitorPlay />
                    </button>
                  );
                default:
                  return null;
              }
            })}
            {/* Only mount the popover while its trigger is visible — a hidden
             *  downloads button means the popover is unreachable, so its
             *  (lazy) chunk should never be requested. */}
            {interfaceVisibility.btnDownloads && (
              // Mounted even while closed so the chunk warms once. `active`
              // keeps the recovery panel (timeout or failed chunk) dormant
              // until the user actually opens it — a background prefetch
              // failure must never throw a full-screen overlay over the app.
              <AsyncSurface mode="overlay" timeoutMs={8_000} active={downloadsOpen}>
                <DownloadPopover
                  open={downloadsOpen}
                  onClose={() => {
                    setDownloadsOpen(false);
                    downloadBtnRef.current?.focus();
                  }}
                  anchorRef={downloadBtnRef}
                  id={popoverId}
                />
              </AsyncSurface>
            )}
          </div>
          <WindowControls />
        </div>
      </header>
      {paletteOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <CommandPalette isOpen onClose={closePalette} />
        </AsyncSurface>
      )}
    </>
  );
}
