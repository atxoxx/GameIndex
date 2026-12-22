import { lazy, useEffect } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useLanguage } from "../context/LanguageContext";
import { Button, PageHeader } from "../components/ui";
import "../styles/settings.css";
import "../styles/page-settings.css";
import "../styles/settings-ui.css";
import "../styles/settings-tabs-b.css";

import { useSettings } from "../context/SettingsContext";
import { useAppVersion } from "../hooks/useAppVersion";
import { useIdlePrefetch } from "../utils/preload";
import { preloadSettingsTab } from "../utils/preloads";
import { useIntegrations } from "./settings/useIntegrations";
import { isSettingsTab, useSettingsCatalog } from "./settings/settingsCatalog";
import { useSectionScroll } from "./settings/useSectionScroll";
import { SettingsUiProvider, useSettingsUi } from "./settings/SettingsUiContext";
import SettingsSidebar from "./settings/SettingsSidebar";
import SettingsOverviewTab from "./settings/SettingsOverviewTab";
import { IntegrationsIcon, SettingsGearIcon } from "./settings/settingsIcons";
import type { SettingsTab } from "./settings/types";
import { Skeleton } from "../components/ui/Skeleton";
import AsyncSurface from "../components/AsyncSurface";

// Every non-default tab is its own chunk: the settings surface is the
// largest page in the app (Compatibility alone is 144 KB of Linux tooling,
// Layout Studio previews another 170 KB) and only one tab is ever on
// screen. Opening Settings now parses just the catalog + the active tab,
// and each other tab loads on first click.
const GeneralTab = lazy(() => import("./settings/GeneralTab"));
const AppearanceTab = lazy(() => import("./settings/AppearanceTab"));
const InterfaceTab = lazy(() => import("./settings/InterfaceTab"));
const HardwareTab = lazy(() => import("./settings/HardwareTab"));
const IntegrationsTab = lazy(() => import("./settings/IntegrationsTab"));
const DiscordTab = lazy(() => import("./settings/DiscordTab"));
const DownloadsTab = lazy(() => import("./settings/DownloadsTab"));
const PluginsTab = lazy(() => import("./settings/PluginsTab"));
const LauncherTab = lazy(() => import("./settings/LauncherTab"));
const PrivacyTab = lazy(() => import("./settings/PrivacyTab"));
const BackupTab = lazy(() => import("./settings/BackupTab"));
const SavesTab = lazy(() => import("./settings/SavesTab"));
const DiagnosticsTab = lazy(() => import("./settings/DiagnosticsTab"));
const NotificationsTab = lazy(() => import("./settings/NotificationsTab"));
const OverlayTab = lazy(() => import("./settings/OverlayTab"));
const CompatibilityTab = lazy(() => import("./settings/CompatibilityTab"));

/** Shimmer shown for the few frames a tab chunk is being parsed. */
function TabFallback() {
  return (
    <div className="settings-tab-fallback" aria-busy="true" role="status">
      <Skeleton width="220px" height="1.6em" />
      <Skeleton shape="rect" width="100%" height="96px" />
      <Skeleton shape="rect" width="100%" height="160px" />
    </div>
  );
}

/**
 * SettingsPage — the routed settings shell. Each tab lives at its own URL
 * (`/settings/general`, `/settings/appearance`, …) so tabs survive
 * refresh/back/forward and every section can be deep-linked via
 * `?section=<id>`.
 *
 * Navigation is a single rail: six intent groups, every tab visible, no
 * second tab strip to discover. The rail also owns search, which resolves
 * individual controls (not just page names) and the Essentials filter that
 * hides expert-only sections until asked for.
 */
export default function SettingsPage() {
  return (
    <SettingsUiProvider>
      <SettingsShell />
    </SettingsUiProvider>
  );
}

function SettingsShell() {
  const { t } = useLanguage();
  const { tab } = useParams<{ tab?: string }>();
  const { showFullLinuxUi } = useSettings();
  const { showAdvanced, setShowAdvanced } = useSettingsUi();
  const [searchParams] = useSearchParams();
  const version = useAppVersion();

  const catalog = useSettingsCatalog(t, { showFullLinuxUi });
  const validTab = isSettingsTab(tab, { showFullLinuxUi });
  const activeTab: SettingsTab = validTab ? tab : "overview";
  const targetSectionParam = searchParams.get("section");
  const knownSectionIds = catalog.tabOrder.flatMap((tabId) =>
    catalog.meta[tabId].sections.map((s) => s.id),
  );
  const unknownSection = Boolean(
    targetSectionParam && !knownSectionIds.includes(targetSectionParam),
  );
  const displayTab: SettingsTab = unknownSection ? "overview" : activeTab;
  const integrationsActive =
    validTab && (activeTab === "overview" || activeTab === "integrations");
  const integrations = useIntegrations(integrationsActive);
  const meta = catalog.meta[displayTab];

  // The rail warms a tab on intent, but a deep link / arrow key can reach this
  // shell without that hover: warm the resolved tab explicitly. Unknown ids
  // (the redirect path) never get here as a valid tab, so nothing is fetched
  // for them.
  useEffect(() => {
    if (validTab) preloadSettingsTab(activeTab);
  }, [activeTab, validTab]);

  // After the page is interactive, warm only the catalog neighbours so moving
  // to the next/previous tab is instant without parsing the big expert chunks
  // (Interface, Compatibility) during the first paint.
  const activeTabIndex = catalog.tabOrder.indexOf(displayTab);
  const prevTab =
    activeTabIndex > 0 ? catalog.tabOrder[activeTabIndex - 1] : undefined;
  const nextTab =
    activeTabIndex >= 0 && activeTabIndex < catalog.tabOrder.length - 1
      ? catalog.tabOrder[activeTabIndex + 1]
      : undefined;

  useIdlePrefetch(
    () => {
      preloadSettingsTab(prevTab);
      preloadSettingsTab(nextTab);
    },
    4_000,
    validTab,
  );

  // Deep links / search: scroll the targeted section into view with a
  // brief flash on whatever tab is active.
  useSectionScroll(
    catalog.tabOrder.flatMap((tabId) =>
      catalog.meta[tabId].sections.map((s) => s.id),
    ),
  );

  // A deep link to an expert section must not land on nothing: reveal the
  // advanced layers once per navigated target, then let the user switch the
  // filter back off without this effect force-enabling it again.
  const targetSection = targetSectionParam;
  useEffect(() => {
    if (!targetSection) return;
    const section = meta.sections.find((s) => s.id === targetSection);
    if (section && section.essential === false) setShowAdvanced(true);
  }, [targetSection, setShowAdvanced, meta]);

  // Unknown or missing tab → canonical URL (covers `/settings`).
  if (!validTab) {
    return <Navigate to="/settings/overview" replace />;
  }

  const activeCategory = catalog.groups.find((group) =>
    group.items.some((item) => item.tab === displayTab),
  );

  const hiddenCount = meta.sections.filter(
    (section) => section.essential === false,
  ).length;

  return (
    <div className="settings-shell settings-shell--rail">
      <SettingsSidebar
        groups={catalog.groups}
        activeTab={displayTab}
        searchIndex={catalog.searchIndex}
        connectedIntegrations={integrations.connectedIntegrations}
        version={version}
        t={t}
      />

      <main className="settings-content">
        <PageHeader
          eyebrow={activeCategory?.label ?? t("settings.title")}
          title={t(meta.labelKey)}
          description={t(meta.descKey)}
          icon={meta.icon || <SettingsGearIcon />}
          actions={
            displayTab === "overview" ? (
              <span
                className="settings-header-summary"
                title={t("settingsPage.connected")}
              >
                <IntegrationsIcon />
                {integrations.connectedIntegrations > 0 && (
                  <span className="settings-header-summary-dot" aria-hidden />
                )}
                {t("settings.connectedCount", {
                  count: integrations.connectedIntegrations,
                })}
              </span>
            ) : hiddenCount > 0 && !showAdvanced ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowAdvanced(true)}
              >
                {t("settings.showAdvancedCount", { count: hiddenCount })}
              </Button>
            ) : null
          }
        />

        {unknownSection && (
          <div className="settings-overview-banner" role="status">
            <span>
              {t("settings.unknownSectionNotice", {
                section: targetSectionParam ?? "",
              })}
            </span>
          </div>
        )}

        <div className="settings-body">
          <div className="settings-body-main">
            <AsyncSurface timeoutMs={10_000} fallback={<TabFallback />}>
              {displayTab === "overview" && (
                <SettingsOverviewTab integrations={integrations} />
              )}
              {displayTab === "general" && <GeneralTab />}
              {displayTab === "notifications" && <NotificationsTab />}
              {displayTab === "appearance" && <AppearanceTab />}
              {displayTab === "interface" && <InterfaceTab />}
              {displayTab === "hardware" && <HardwareTab />}
              {displayTab === "integrations" && (
                <IntegrationsTab
                  integrations={integrations}
                  sectionIds={meta.sections.map((s) => s.id)}
                />
              )}
              {displayTab === "discord" && <DiscordTab />}
              {displayTab === "downloads" && <DownloadsTab />}
              {displayTab === "plugins" && <PluginsTab />}
              {displayTab === "launcher" && <LauncherTab />}
              {displayTab === "privacy" && <PrivacyTab />}
              {displayTab === "backup" && <BackupTab />}
              {displayTab === "saves" && <SavesTab />}
              {displayTab === "diagnostics" && <DiagnosticsTab />}
              {displayTab === "overlay" && <OverlayTab />}
              {displayTab === "compatibility" && showFullLinuxUi && (
                <CompatibilityTab />
              )}
            </AsyncSurface>
          </div>
        </div>
      </main>
    </div>
  );
}
