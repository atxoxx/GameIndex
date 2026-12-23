import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link2 } from "lucide-react";
import { useBigScreen } from "../../context/BigScreenContext";
import { useLanguage } from "../../context/LanguageContext";
import { Button } from "../ui";
import {
  GameTabChips,
  GameTabSearch,
  GameTabShell,
  GameTabToolbar,
  useGameTabState,
} from "../game/tabs";
import { CloseIcon } from "./WebLinksIcons";
import WebLinksSourceMenu from "./WebLinksSourceMenu";
import WebLinksSteamSections from "./WebLinksSteamSections";
import WebLinksAddressBar from "./WebLinksAddressBar";
import WebLinksWebview from "./WebLinksWebview";
import MyLinksManager from "./MyLinksManager";
import WebLinksBigScreen from "./WebLinksBigScreen";
import WebLinksHub from "./WebLinksHub";
import { useWebLinksBrowser } from "./useWebLinksBrowser";
import { readLastSource, writeLastSource } from "./weblinksStorage";
import "../../styles/weblinks.css";
import {
  FIXED_SOURCES,
  MY_LINKS_KEY,
  SOURCE_CATEGORIES,
  resolveInitialSourceKey,
} from "./sources";
import type { SourceCategoryKey, WebLinksTabProps } from "./types";

interface WebLinksTabState {
  category: SourceCategoryKey;
}

const DEFAULT_STATE: WebLinksTabState = {
  category: "all",
};

/**
 * Web Links — the game's web destinations, opened straight into the existing
 * native preview browser.
 *
 * The tab lands on the last source opened for this game (or Steam), and the
 * grouped source menu switches between stores, wikis, community sites, modding
 * tools and the reader's own links. The old hub is still reachable from the
 * menu footer and the address bar's grid button.
 */
export default function WebLinksTab({
  game,
  visible = true,
  active = true,
  onWebsitesChange,
}: WebLinksTabProps) {
  const { t } = useLanguage();
  const { isBigScreen } = useBigScreen();
  const [lastSourceKey, setLastSourceKey] = useState<string | null>(() =>
    readLastSource(game.id),
  );
  const browser = useWebLinksBrowser({
    game,
    visible,
    onWebsitesChange,
    initialSourceKey: resolveInitialSourceKey(lastSourceKey, FIXED_SOURCES),
  });
  const { setActiveSourceKey } = browser;
  const [state, setState] = useGameTabState<WebLinksTabState>({
    prefix: "wl",
    defaults: DEFAULT_STATE,
    allowed: {
      category: SOURCE_CATEGORIES.map((category) => category.key),
    },
  });
  const [mode, setMode] = useState<"hub" | "browser">("browser");
  const [hubSearch, setHubSearch] = useState("");

  useEffect(() => {
    const stored = readLastSource(game.id);
    setLastSourceKey(stored);
    setActiveSourceKey(resolveInitialSourceKey(stored, FIXED_SOURCES));
  }, [game.id, setActiveSourceKey]);

  const openSource = (sourceKey: string) => {
    browser.setActiveSourceKey(sourceKey);
    setMode("browser");
    if (sourceKey !== MY_LINKS_KEY && !/^https?:\/\//i.test(sourceKey)) {
      writeLastSource(game.id, sourceKey);
      setLastSourceKey(sourceKey);
    }
  };

  const openManager = () => {
    browser.setActiveSourceKey(MY_LINKS_KEY);
    setMode("browser");
  };

  const openHub = () => {
    if (browser.expanded) browser.toggleExpanded();
    setMode("hub");
  };

  const lastSource = useMemo(
    () => FIXED_SOURCES.find((source) => source.key === lastSourceKey) ?? null,
    [lastSourceKey],
  );

  if (isBigScreen) {
    return <WebLinksBigScreen game={game} />;
  }

  if (mode === "hub") {
    const categoryItems = SOURCE_CATEGORIES.filter(
      (category) => category.key !== "all",
    ).map((category) => ({
      id: category.key,
      label: t(category.i18nKey),
    }));

    return (
      <GameTabShell
        eyebrow={t("weblinks.hub.eyebrow")}
        title={t("game.tab.weblinks")}
        description={t("weblinks.hub.summary", {
          game: game.name,
          sources: FIXED_SOURCES.length,
          links: browser.customLinks.length,
        })}
        icon={<Link2 size={20} />}
        actions={
          browser.editable ? (
            <Button variant="secondary" size="sm" onClick={openManager}>
              {t("weblinks.hub.manage")}
            </Button>
          ) : undefined
        }
        toolbar={
          <GameTabToolbar
            search={
              <GameTabSearch
                value={hubSearch}
                onChange={setHubSearch}
                placeholder={t("weblinks.hub.searchPlaceholder")}
                label={t("weblinks.hub.searchPlaceholder")}
                clearLabel={t("weblinks.hub.clearSearch")}
              />
            }
            filters={
              <GameTabChips
                items={[
                  { id: "all" as SourceCategoryKey, label: t("weblinks.categories.all") },
                  ...categoryItems,
                ]}
                value={state.category}
                onChange={(category) => {
                  setState({ category });
                  browser.handleSelectCategory(category);
                }}
                ariaLabel={t("weblinks.filterByCategory")}
              />
            }
          />
        }
      >
        <WebLinksHub
          game={game}
          sources={FIXED_SOURCES}
          customLinks={browser.parsedCustomLinks}
          activeCategory={state.category}
          query={hubSearch}
          lastSource={lastSource}
          appId={browser.appId}
          editable={browser.editable}
          onOpenSource={(source) => openSource(source.key)}
          onOpenCustom={(link) => openSource(link.url)}
          onOpenExternal={(url) => void browser.openExternal(url)}
          onManageLinks={openManager}
        />
      </GameTabShell>
    );
  }

  const addressBar = (
    <WebLinksAddressBar
      currentUrl={browser.displayUrl}
      activeSourceDef={browser.activeSourceDef}
      navState={browser.navState}
      onGoBack={browser.goBack}
      onGoForward={browser.goForward}
      onReload={browser.reload}
      onHome={browser.home}
      onOpenHub={openHub}
      onDismissCookies={browser.dismissCookies}
      onNavigate={browser.navigate}
      onOpenExternal={browser.openExternal}
      onPinCustomLink={browser.editable ? browser.pinCustomLink : undefined}
      isPinned={browser.isCurrentUrlPinned}
      zoomLevel={browser.zoomLevel}
      onZoomIn={browser.zoomIn}
      onZoomOut={browser.zoomOut}
      onZoomReset={browser.zoomReset}
      expanded={browser.expanded}
      onToggleExpand={browser.toggleExpanded}
    />
  );

  return (
    <div className="wl-tab">
      <WebLinksSourceMenu
        sources={browser.allSources}
        activeSourceKey={browser.activeSourceKey}
        activeSourceDef={browser.activeSourceDef}
        onSelectSource={openSource}
        onOpenHub={openHub}
        onMenuOpenChange={browser.setCategoryMenuOpen}
      />

      {browser.isSteamActive && (
        <WebLinksSteamSections
          activeSection={browser.steamSection}
          onSelectSection={browser.setSteamSection}
          appId={browser.appId}
          onAttachAppId={browser.setAppIdOverride}
        />
      )}

      {browser.isMyLinksManagerActive && (
        <MyLinksManager
          game={game}
          customLinks={browser.customLinks}
          activePreviewUrl={browser.displayUrl}
          editable={browser.editable}
          onSelectPreviewUrl={browser.selectPreviewUrl}
          onOpenExternal={browser.openExternal}
          onWebsitesChange={onWebsitesChange}
        />
      )}

      {addressBar}

      {!browser.hasPreviewableUrl && (
        <div
          className="wl-empty-preview"
          role="status"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "var(--space-sm)",
            padding: "var(--space-xl)",
            textAlign: "center",
          }}
        >
          <p>{t("weblinks.nothingToPreview")}</p>
          <Button
            variant="secondary"
            size="sm"
            disabled={!browser.displayUrl && !browser.activeSourceDef.url}
            onClick={() =>
              void browser.openExternal(browser.displayUrl || browser.activeSourceDef.url)
            }
          >
            {t("weblinks.openSource")}
          </Button>
        </div>
      )}

      {browser.hasPreviewableUrl && (
        <WebLinksWebview
          url={browser.webviewUrl}
          game={game}
          visible={visible}
          active={active}
          activeSourceDef={browser.activeSourceDef}
          activeSteamSection={
            browser.isSteamActive
              ? {
                  key: browser.steamSection,
                  label: browser.steamSection,
                  i18nKey: `weblinks.steam.${browser.steamSection}`,
                  icon: browser.activeSourceDef.icon,
                }
              : undefined
          }
          steamSubDisabled={browser.steamSubDisabled}
          isSteamSearchFallback={browser.isSteamSearchFallback}
          reloadNonce={browser.reloadNonce}
          zoomLevel={browser.zoomLevel}
          expanded={browser.expanded}
          expandedFrameRef={browser.expandedFrameRef}
          onWebviewReadyChange={browser.setModalWebviewReady}
          onUrlChange={browser.setCurrentNavUrl}
          onNavStateChange={browser.setNavState}
          onWebviewLabelChange={browser.setActiveWebviewLabel}
          onOpenExternal={browser.openExternal}
          menuOpen={browser.categoryMenuOpen}
        />
      )}

      <div className="wl-footnote">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
        <span>{t("weblinks.footnote")}</span>
        <button type="button" className="wl-footnote__hub" onClick={openHub}>
          {t("weblinks.hub.back")}
        </button>
      </div>

      {browser.expanded &&
        browser.hasPreviewableUrl &&
        createPortal(
          <div
            className="wl-expand-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={t("weblinks.expandView")}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) browser.toggleExpanded();
            }}
          >
            <div className="wl-expand-modal">
              <div className="wl-expand-toolbar">
                {addressBar}
                <button
                  className="wl-expand-close"
                  onClick={browser.toggleExpanded}
                  type="button"
                  title={t("weblinks.closeExpand")}
                  aria-label={t("weblinks.closeExpand")}
                >
                  <CloseIcon />
                </button>
              </div>
              <div ref={browser.expandedFrameRef} className="wl-expand-frame">
                {!browser.modalWebviewReady && (
                  <div className="wl-webview-loader" aria-hidden>
                    <div className="wl-webview-spinner" />
                    <span>
                      {t("weblinks.loading", { source: browser.activeSourceDef.label })}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
