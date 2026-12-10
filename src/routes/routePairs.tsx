// Big Screen route-pair table.
//
// Neutral (outside `bigscreen/`) so both shells can read it: every route
// is declared once as a { desktop, bigscreen? } pair. App.tsx maps over
// that table inside <ShellSwitch>, which renders the bigscreen variant
// when Big Screen Mode is active and the desktop factory otherwise.
// Route paths stay identical to the desktop table: this file wires
// variants, it never changes the desktop route surface.

import { lazy, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { ensureDocsLoaded, getActiveLocale } from "../i18n";

// The in-app guide strings (`docs.*`) ship in a per-locale pack, not the
// base dictionary. Both Docs routes await that pack inside their lazy
// factory so the route's Suspense skeleton covers it — the page then mounts
// fully translated instead of flashing raw keys.
const loadGuideStrings = () =>
  ensureDocsLoaded(getActiveLocale()).catch(() => {
    /* translate() falls back to English */
  });

// Desktop pages — each becomes its own Vite chunk via React.lazy.
const HomePage = lazy(() => import("../pages/HomePage"));
const LibraryPage = lazy(() => import("../pages/LibraryPage"));
const GamePage = lazy(() => import("../pages/GamePage"));
const StorePage = lazy(() => import("../pages/StorePage"));
const StoreGameDetail = lazy(() => import("../pages/StoreGameDetail"));
const CommunityPage = lazy(() => import("../pages/CommunityPage"));
const SettingsPage = lazy(() => import("../pages/SettingsPage"));
const DocsPage = lazy(async () => {
  const [mod] = await Promise.all([import("../pages/DocsPage"), loadGuideStrings()]);
  return mod;
});
const FriendsPage = lazy(() => import("../pages/friends/FriendsPage"));
const ActivityPage = lazy(() => import("../pages/ActivityPage"));
const StoragePage = lazy(() => import("../pages/StoragePage"));
const WishlistPage = lazy(() => import("../pages/WishlistPage"));
const NewsPage = lazy(() => import("../pages/news/NewsPage"));
const DealsPage = lazy(() => import("../pages/deals/DealsPage"));
const ItchGamePage = lazy(() => import("../pages/itch/ItchGamePage"));
const WebGamePage = lazy(() => import("../pages/webgames/WebGamePage"));
const DownloadsPage = lazy(() => import("../pages/DownloadsPage"));
const SavesPage = lazy(() => import("../pages/saves/SavesPage"));
const AchievementsPage = lazy(() => import("../pages/AchievementsPage"));
const EmulatorsPage = lazy(() => import("../pages/EmulatorsPage"));
const PortsPage = lazy(() => import("../pages/ports/PortsPage"));
const ModsPage = lazy(() => import("../pages/mods/ModsPage"));
const ModsDiscoverPage = lazy(() => import("../pages/mods/ModsDiscoverPage"));
const ReelsPage = lazy(() => import("../pages/ReelsPage"));

// Big Screen variants — bundled into the `bigscreen` chunk via
// vite.config.ts manualChunks, but still lazy so desktop never pays
// for their code until Big Screen Mode is active.
const BigScreenHome = lazy(() => import("../components/bigscreen/BigScreenHome"));
const BigScreenDiscover = lazy(
  () => import("../components/bigscreen/BigScreenDiscover"),
);
const BigScreenNews = lazy(() => import("../components/bigscreen/BigScreenNews"));
const BigScreenDeals = lazy(() => import("../components/bigscreen/BigScreenDeals"));
const BigScreenStore = lazy(() => import("../components/store/BigScreenStore"));
const BigScreenStoreGamePage = lazy(
  () => import("../components/store/BigScreenStoreGamePage"),
);
const BigScreenCommunity = lazy(
  () => import("../components/bigscreen/BigScreenCommunity"),
);
const BigScreenSystem = lazy(() => import("../components/bigscreen/BigScreenSystem"));
const BigScreenFriends = lazy(() => import("../components/bigscreen/BigScreenFriends"));
const BigScreenModsPage = lazy(
  () => import("../components/bigscreen/BigScreenModsPage"),
);
const BigScreenEmulatorsPage = lazy(
  () => import("../components/bigscreen/BigScreenEmulatorsPage"),
);
const BigScreenDocsPage = lazy(async () => {
  const [mod] = await Promise.all([
    import("../components/bigscreen/BigScreenDocsPage"),
    loadGuideStrings(),
  ]);
  return mod;
});
const BigScreenLibrary = lazy(
  () => import("../components/library/BigScreenLibrary"),
);
const BigScreenGamePage = lazy(
  () => import("../components/game/BigScreenGamePage"),
);
// Minimal summary variants for the itch/web-game detail routes (shared
// fetch + primary action only; deeper parity stays desktop-side).
const BigScreenItchGamePage = lazy(
  () => import("../components/bigscreen/BigScreenItchGamePage"),
);
const BigScreenWebGamePage = lazy(
  () => import("../components/bigscreen/BigScreenWebGamePage"),
);
// Controller-safe chrome for routes without a dedicated variant yet.
const BigScreenDesktopFallback = lazy(
  () => import("../components/bigscreen/BigScreenDesktopFallback"),
);

export interface RoutePair {
  /** Route path (no leading slash — React Router child route). */
  path: string;
  /** Factory for the desktop page. */
  desktop: () => ReactNode;
  /** Factory for the controller-first variant (optional). */
  bigscreen?: () => ReactNode;
}

/**
 * Single source of truth for the route table. Kept in the same order
 * as the historical App.tsx table, with the Discover hub added.
 */
export const BIGSCREEN_ROUTE_PAIRS: RoutePair[] = [
  { path: "home", desktop: () => <HomePage />, bigscreen: () => <BigScreenHome /> },
  { path: "library", desktop: () => <LibraryPage />, bigscreen: () => <BigScreenLibrary /> },
  { path: "library/:gameId", desktop: () => <GamePage />, bigscreen: () => <BigScreenGamePage /> },
  { path: "wishlist", desktop: () => <WishlistPage />, bigscreen: () => <BigScreenStore /> },
  // Discover hub: the desktop app keeps Deals/News/Community as their
  // own pages, so the canonical desktop target is Deals.
  { path: "discover", desktop: () => <Navigate to="/deals" replace />, bigscreen: () => <BigScreenDiscover /> },
  { path: "news", desktop: () => <NewsPage />, bigscreen: () => <BigScreenNews /> },
  { path: "deals", desktop: () => <DealsPage />, bigscreen: () => <BigScreenDeals /> },
  { path: "itch/:author/:game", desktop: () => <ItchGamePage />, bigscreen: () => <BigScreenItchGamePage /> },
  { path: "webgames/:source/:id", desktop: () => <WebGamePage />, bigscreen: () => <BigScreenWebGamePage /> },
  { path: "activity", desktop: () => <ActivityPage />, bigscreen: () => <BigScreenHome /> },
  { path: "achievements", desktop: () => <AchievementsPage />, bigscreen: () => <BigScreenSystem /> },
  { path: "downloads", desktop: () => <DownloadsPage />, bigscreen: () => <BigScreenSystem /> },
  { path: "storage", desktop: () => <StoragePage />, bigscreen: () => <BigScreenSystem /> },
  { path: "saves", desktop: () => <SavesPage />, bigscreen: () => <BigScreenDesktopFallback titleKey="nav.saves"><SavesPage /></BigScreenDesktopFallback> },
  { path: "store", desktop: () => <StorePage />, bigscreen: () => <BigScreenStore /> },
  { path: "store/:gameSlug", desktop: () => <StoreGameDetail />, bigscreen: () => <BigScreenStoreGamePage /> },
  { path: "community", desktop: () => <CommunityPage />, bigscreen: () => <BigScreenCommunity /> },
  { path: "friends", desktop: () => <FriendsPage />, bigscreen: () => <BigScreenFriends /> },
  { path: "emulators", desktop: () => <EmulatorsPage />, bigscreen: () => <BigScreenEmulatorsPage /> },
  { path: "emulators/:emulatorId", desktop: () => <EmulatorsPage />, bigscreen: () => <BigScreenEmulatorsPage /> },
  { path: "ports", desktop: () => <PortsPage />, bigscreen: () => <BigScreenDesktopFallback titleKey="nav.ports" subtitleKey="ports.subtitle"><PortsPage /></BigScreenDesktopFallback> },
  { path: "mods", desktop: () => <ModsPage />, bigscreen: () => <BigScreenModsPage /> },
  { path: "mods/discover", desktop: () => <ModsDiscoverPage />, bigscreen: () => <BigScreenDesktopFallback titleKey="mods.discover.title" subtitleKey="mods.discover.subtitle"><ModsDiscoverPage /></BigScreenDesktopFallback> },
  { path: "reels", desktop: () => <ReelsPage />, bigscreen: () => <BigScreenDesktopFallback titleKey="reels.title" subtitleKey="reels.subtitle"><ReelsPage /></BigScreenDesktopFallback> },
  { path: "settings", desktop: () => <SettingsPage />, bigscreen: () => <BigScreenSystem /> },
  { path: "settings/:tab", desktop: () => <SettingsPage />, bigscreen: () => <BigScreenSystem /> },
  { path: "docs", desktop: () => <DocsPage />, bigscreen: () => <BigScreenDocsPage /> },
];
