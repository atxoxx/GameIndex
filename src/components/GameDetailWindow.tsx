import { lazy, useCallback, useEffect, useState } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Game } from "../types/game";
import { ThemeProvider } from "../context/ThemeContext";
import AsyncSurface from "./AsyncSurface";
import { LanguageProvider, useLanguage } from "../context/LanguageContext";
import { ToastProvider } from "../context/ToastContext";
import { SplashProvider } from "../context/SplashContext";
import { GameProvider, useGameActions, useGamesHydrated } from "../context/GameContext";
import { ActivityProvider } from "../context/ActivityContext";
import { AchievementProvider } from "../context/AchievementContext";
import { DensityProvider } from "../context/DensityContext";
import { LibraryFilterProvider } from "../context/LibraryFilterContext";
import { ShelfProvider } from "../context/ShelfContext";
import { WishlistProvider } from "../context/WishlistContext";
import { NewsProvider } from "../context/NewsContext";
import { SourceProvider } from "../context/SourceContext";
import { DownloadProvider } from "../context/DownloadContext";
import { SavesProvider } from "../context/SavesContext";
import { SettingsProvider } from "../context/SettingsContext";
import { SessionNotesProvider } from "../context/SessionNotesContext";
import { SteamGridDbProvider } from "../context/SteamGridDbContext";
import { CrackWatchProvider } from "../context/CrackWatchContext";
import { PriceProvider } from "../context/PriceContext";
import { BigScreenProvider } from "../context/BigScreenContext";
import { PresenceProvider } from "../context/PresenceContext";
import { AdaptiveThemeSync } from "./AdaptiveThemeSync";
import { GameAccentSync } from "./GameAccentSync";
import GameDetailTitleBar from "./game/GameDetailTitleBar";
import ResizeHandlesGate from "./ResizeHandlesGate";
import { GamepadProvider } from "../hooks/GamepadProvider";
import LaunchSplashBridge from "./LaunchSplashBridge";
import { Skeleton } from "./ui/Skeleton";
import { isTauriRuntime } from "../utils/gameDetailWindow";
// The popout renders the same pages as the main shell, so it needs the same
// stylesheet barrel. Vite shares it with the App chunk instead of duplicating
// it; the alternative (hand-picking page styles) drifts as pages change.
import "../App.css";
import "../store.css";
import "../styles/sidebar-v2.css";
import "../styles/page.css";
import "../styles/game-detail-window.css";

const GamePage = lazy(() => import("../pages/GamePage"));
const StoreGameDetail = lazy(() => import("../pages/StoreGameDetail"));

const NAVIGATE_EVENT = "game-detail:navigate";

/** Route the backend put in the window URL (`?route=...`). */
function readInitialRoute(): string {
  const route = new URLSearchParams(window.location.search).get("route")?.trim();
  return route && route.startsWith("/") ? route : "/library";
}

const isDetailRoute = (route: string) =>
  route.startsWith("/library/") || route.startsWith("/store/");

interface NavigatePayload {
  route?: string;
}

/**
 * Applies `game-detail:navigate` from Rust: the reused window follows the
 * newest card the user asked for without being recreated.
 */
function DetailNavigator() {
  const navigate = useNavigate();

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<NavigatePayload>(NAVIGATE_EVENT, (event) => {
      const route = event.payload?.route?.trim();
      if (route && isDetailRoute(route)) navigate(route);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* browser-mode: no IPC */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [navigate]);

  return null;
}

function DetailWindowSkeleton() {
  return (
    <div className="game-detail-loading" aria-busy="true" role="status">
      <Skeleton shape="rect" width="100%" height="260px" />
      <Skeleton width="42%" height="2em" />
      <Skeleton width="70%" />
      <Skeleton width="58%" />
    </div>
  );
}

/** Payload of the backend's `game-changed` announcement (see libraryStore). */
interface GameChangedPayload {
  id?: string;
  /** Full updated record, or `null` when the row was deleted. */
  game?: Game | null;
}

/**
 * Cross-window sync: the main process announces every committed library
 * write as `game-changed` `{id, game}` (full record, `null` on delete).
 * A change to the open game refreshes it through the same `loadGameDetail`
 * the page itself uses; a deletion swaps in the removed notice. Window
 * focus re-checks as a belt-and-braces fallback. `listen` unwraps the
 * `gi:event` envelope in the preload bridge, so the handler reads
 * `event.payload` directly — same shape as `DetailNavigator` above.
 */
function DetailGameSync({
  onRemovedChange,
}: {
  onRemovedChange: (removed: boolean) => void;
}) {
  const { gameId } = useParams<{ gameId: string }>();
  const { loadGameDetail } = useGameActions();

  useEffect(() => {
    if (!gameId || !isTauriRuntime()) return;
    let disposed = false;
    // A successful reload clears any removed notice (e.g. the row was
    // re-added); a failed/`null` reload never sets it on its own — only an
    // explicit `{game: null}` announcement does, so a transient IPC hiccup
    // on focus can't blank the page.
    const refresh = () => {
      void loadGameDetail(gameId)
        .then((game) => {
          if (!disposed && game) onRemovedChange(false);
        })
        .catch(() => {
          /* guarded: stale detail is better than a crashed pop-out */
        });
    };
    let unlisten: (() => void) | undefined;
    void listen<GameChangedPayload>("game-changed", (event) => {
      const payload = event.payload;
      if (!payload || payload.id !== gameId) return;
      if (payload.game === null) {
        onRemovedChange(true);
        return;
      }
      refresh();
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* no runtime */
      });
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      window.removeEventListener("focus", refresh);
      unlisten?.();
    };
  }, [gameId, loadGameDetail, onRemovedChange]);

  return null;
}

function LibraryDetailRoute() {
  const { gameId } = useParams<{ gameId: string }>();
  const gamesHydrated = useGamesHydrated();
  const { t } = useLanguage();
  const [removedGameId, setRemovedGameId] = useState<string | null>(null);
  const handleRemovedChange = useCallback(
    (removed: boolean) => {
      setRemovedGameId(removed && gameId ? gameId : null);
    },
    [gameId],
  );
  const removed = Boolean(gameId && removedGameId === gameId);

  return (
    <>
      <DetailGameSync onRemovedChange={handleRemovedChange} />
      {removed ? (
        <div className="game-detail-empty">
          <p>This game was removed from your library.</p>
          <button
            type="button"
            style={{ marginTop: "0.75rem" }}
            onClick={() => {
              try {
                void getCurrentWindow().close();
              } catch {
                /* browser mode: no window to close */
              }
            }}
          >
            {t("common.close")}
          </button>
        </div>
      ) : gamesHydrated ? (
        <GamePage hideBackLink />
      ) : (
        <DetailWindowSkeleton />
      )}
    </>
  );
}

/**
 * In-popout links the detail pages emit for other sections (the hero's
 * `/library?genre=…` / `?platform=…`, `/store?genre=…`) cannot be served by
 * this MemoryRouter — and must not dead-end. Render a hand-off instead: the
 * button asks the backend to reveal the main window and route it there
 * (`popout_open_main_at` → `app:navigate`).
 */
function OpenInMainWindowRoute() {
  const location = useLocation();
  const { t } = useLanguage();
  const [failed, setFailed] = useState(false);
  const params = new URLSearchParams(location.search);
  const genre = params.get("genre")?.trim();
  const platform = params.get("platform")?.trim();
  const filterDesc = genre
    ? `genre “${genre}”`
    : platform
      ? `platform “${platform}”`
      : null;
  const libraryLabel = t("nav.library");
  const cta = filterDesc
    ? `Open ${libraryLabel} — ${filterDesc}`
    : `Open ${libraryLabel} in main window`;

  return (
    <div className="game-detail-empty">
      <p>
        {filterDesc
          ? `Browsing the ${libraryLabel} by ${filterDesc} happens in the main window.`
          : `This section lives in the main window.`}
      </p>
      <button
        type="button"
        disabled={!isTauriRuntime() || failed}
        style={{ marginTop: "0.75rem" }}
        onClick={() => {
          if (!isTauriRuntime()) return;
          void invoke("popout_open_main_at", {
            path: `${location.pathname}${location.search}`,
          }).catch(() => setFailed(true));
        }}
      >
        {cta}
      </button>
      {failed && <p>Could not open the main window.</p>}
    </div>
  );
}

function UnknownDetailRoute() {
  const location = useLocation();
  const { t } = useLanguage();
  const { pathname } = location;
  if (
    pathname === "/library" ||
    pathname.startsWith("/library/") ||
    pathname === "/store" ||
    pathname.startsWith("/store/")
  ) {
    return <OpenInMainWindowRoute />;
  }
  return <div className="game-detail-empty">{t("game.notFoundTitle")}</div>;
}

/**
 * GameDetailWindow - entry mounted by the `game-detail` webview.
 *
 * Mounts the providers the detail pages read from, but none of the shell-only
 * bridges (Discord presence, tray navigation, update checks, gamepad, launch
 * splash mirroring). That is what keeps a popout from behaving like a second
 * instance of the app while still rendering the page exactly as it looks in
 * the main window.
 *
 * `FriendsSyncProvider`/`StoreSyncProvider` (and the other shell providers in
 * `AppProviders`) are deliberately not mounted here: both start per-renderer
 * writers on mount — the friends engine opens relay sockets and publishes
 * snapshots, the store sync runs launch/interval sync passes that patch
 * games — so a second window would double-run them. No popout page consumes
 * them (friends sync has an inert fallback; store sync is Settings-only), so
 * their omission costs this window nothing but a little staleness elsewhere.
 */
export default function GameDetailWindow() {
  const initialRoute = readInitialRoute();

  useEffect(() => {
    document.body.classList.add("game-detail-window-body");
    return () => document.body.classList.remove("game-detail-window-body");
  }, []);

  return (
    <ThemeProvider>
      <LanguageProvider>
        <ToastProvider>
          <SplashProvider>
            <GameProvider>
              <ActivityProvider>
                <AchievementProvider>
                  <DensityProvider>
                    <LibraryFilterProvider>
                      <ShelfProvider>
                        <WishlistProvider>
                          <NewsProvider>
                          <SourceProvider>
                            <DownloadProvider>
                              <SavesProvider>
                                <SettingsProvider>
                                  <SessionNotesProvider>
                                    <SteamGridDbProvider>
                                      <CrackWatchProvider>
                                        <PriceProvider>
                                          <BigScreenProvider headless>
                                            <PresenceProvider>
                                              <GamepadProvider enabled={false}>
                                                <GameAccentSync />
                                                <LaunchSplashBridge />
                                                <MemoryRouter initialEntries={[initialRoute]}>
                                                  <AdaptiveThemeSync />
                                                  <div className="game-detail-window">
                                                    <GameDetailTitleBar />
                                                    <ResizeHandlesGate />
                                                    <main className="game-detail-window__body">
                                                      <DetailNavigator />
                                                      <AsyncSurface timeoutMs={10_000} fallback={<DetailWindowSkeleton />}>
                                                        <Routes>
                                                          <Route path="/library/:gameId" element={<LibraryDetailRoute />} />
                                                          <Route path="/store/:gameSlug" element={<StoreGameDetail hideBackLink />} />
                                                          <Route path="/library" element={<OpenInMainWindowRoute />} />
                                                          <Route path="/store" element={<OpenInMainWindowRoute />} />
                                                          <Route path="*" element={<UnknownDetailRoute />} />
                                                        </Routes>
                                                      </AsyncSurface>
                                                    </main>
                                                  </div>
                                                </MemoryRouter>
                                              </GamepadProvider>
                                            </PresenceProvider>
                                          </BigScreenProvider>
                                        </PriceProvider>
                                      </CrackWatchProvider>
                                    </SteamGridDbProvider>
                                  </SessionNotesProvider>
                                </SettingsProvider>
                              </SavesProvider>
                            </DownloadProvider>
                          </SourceProvider>
                          </NewsProvider>
                        </WishlistProvider>
                      </ShelfProvider>
                    </LibraryFilterProvider>
                  </DensityProvider>
                </AchievementProvider>
              </ActivityProvider>
            </GameProvider>
          </SplashProvider>
        </ToastProvider>
      </LanguageProvider>
    </ThemeProvider>
  );
}
