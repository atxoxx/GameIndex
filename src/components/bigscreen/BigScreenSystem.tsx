// BigScreenSystem — the System hub. `/settings` is a tile landing built
// from SYSTEM_SECTIONS; the hub routes (/downloads, /storage,
// /achievements, /settings/:tab) render their view inside the same
// chrome with a back affordance to the tiles. Mods, Emulators and Docs
// are full routes of their own and unmount the hub.
//
// Bumper scope: the landing grid and the views form one tablist, so
// LB/RB reads TABS in the footer legend while this hub is mounted.

import { useMemo, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useLanguage } from "../../context/LanguageContext";
import { useGamepadActions } from "../../hooks/GamepadProvider";
import { useBumperScopeDeclaration } from "./bigscreenLegend";
import {
  SYSTEM_SECTIONS,
  normalizePath,
  type HubView,
} from "../../bigscreen/sections";
import BigScreenBackHeader from "./BigScreenBackHeader";
import SystemTile from "./system/SystemTile";
import DownloadsView from "./system/DownloadsView";
import StorageView from "./system/StorageView";
import AchievementsView from "./system/AchievementsView";
import SettingsView from "./system/SettingsView";

/**
 * Where a tile lands. Preferences opens the first settings tab, because
 * `/settings` is the landing itself — a tile pointing there would only
 * re-render the grid.
 */
function tileTarget(path: string): string {
  return path === "/settings" ? "/settings/general" : path;
}

/**
 * Resolve a hub view from the one section table. Tiles that carry a
 * `view` own an in-hub view; tiles without one (Saves, Mods, Ports,
 * Emulators, Docs) are full routes that unmount the hub.
 */
function viewForPath(pathname: string): HubView | null {
  const path = normalizePath(pathname);
  // `/settings` itself is the tile landing, not the preferences view.
  if (path === "/settings") return null;
  for (const section of SYSTEM_SECTIONS) {
    if (
      section.view &&
      (path === section.path || path.startsWith(`${section.path}/`))
    ) {
      return section.view;
    }
  }
  return null;
}

export default function BigScreenSystem() {
  const { t } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const gamepad = useGamepadActions();

  useBumperScopeDeclaration("tabs");

  const view = viewForPath(location.pathname);

  // The tile the current view belongs to, so Back and the cycler agree
  // on where the hub "is".
  const activeIndex = useMemo(() => {
    if (!view) return -1;
    return SYSTEM_SECTIONS.findIndex((section) => section.view === view);
  }, [view]);

  const activeLabel =
    activeIndex >= 0 ? t(SYSTEM_SECTIONS[activeIndex].labelKey) : "";

  // LB/RB cycles the hub's tiles. From the landing, forward starts at
  // the first tile and back at the last one rather than doing nothing.
  useEffect(() => {
    return gamepad.registerTabCycler((direction) => {
      const step = direction === "forward" ? 1 : -1;
      const count = SYSTEM_SECTIONS.length;
      const next =
        activeIndex < 0
          ? step > 0
            ? 0
            : count - 1
          : (activeIndex + step + count) % count;
      navigate(tileTarget(SYSTEM_SECTIONS[next].path));
    });
  }, [gamepad.registerTabCycler, activeIndex, navigate]);

  if (!view) {
    return (
      <div className="bigscreen-system-hub">
        <div className="bigscreen-system-landing">
          <h1 className="bigscreen-system-title">
            {t("bigscreen.system.title")}
          </h1>
          <div className="bigscreen-system-tiles">
            {SYSTEM_SECTIONS.map((section) => (
              <SystemTile
                key={section.path}
                path={tileTarget(section.path)}
                label={t(section.labelKey)}
                icon={section.icon}
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bigscreen-system-hub">
      <BigScreenBackHeader
        title={activeLabel}
        subtitle={t("bigscreen.system.title")}
        onBack={() => navigate("/settings")}
      />
      <div className="bigscreen-system-view">
        {view === "downloads" && <DownloadsView />}
        {view === "storage" && <StorageView />}
        {view === "achievements" && <AchievementsView />}
        {view === "settings" && <SettingsView />}
      </div>
    </div>
  );
}
