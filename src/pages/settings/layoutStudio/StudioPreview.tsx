import { lazy, Suspense, useEffect, type ReactNode } from "react";
import {
  BadgeCheck,
  Clock,
  EyeOff,
  Gamepad2,
  GripVertical,
  HardDrive,
  Layers,
  LayoutGrid,
  Library,
  type LucideIcon,
  MousePointerClick,
  PanelLeft,
  PanelRight,
  Scale,
  Search,
  ShieldAlert,
  Sparkles,
  Star,
  Store,
  Wallpaper,
} from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import {
  SIDEBAR_SECTIONS,
  interfacePageDef,
  type DetailTabScope,
  type InterfacePageKey,
} from "../../../context/interfaceLayout";
import {
  BADGE_ITEMS,
  MASTER_GATED_BADGES,
  WIDGET_ITEMS,
} from "../interfaceItems";
import { useOrderDrag } from "../useOrderDrag";
// Only one page mock is ever on screen, so each loads as its own chunk on
// first visit (same pattern as LayoutStudio → StudioPreview above it).
// Opening the studio no longer parses all sixteen mocks up front.
const DetailPagePreview = lazy(() =>
  import("./DetailPagePreview").then((m) => ({ default: m.DetailPagePreview })),
);
const HomePagePreview = lazy(() =>
  import("./HomePagePreview").then((m) => ({ default: m.HomePagePreview })),
);
const LibraryPagePreview = lazy(() =>
  import("./LibraryPagePreview").then((m) => ({ default: m.LibraryPagePreview })),
);
const StorePagePreview = lazy(() =>
  import("./StorePagePreview").then((m) => ({ default: m.StorePagePreview })),
);
const WishlistPagePreview = lazy(() =>
  import("./WishlistPagePreview").then((m) => ({ default: m.WishlistPagePreview })),
);
const DealsPagePreview = lazy(() =>
  import("./DealsPagePreview").then((m) => ({ default: m.DealsPagePreview })),
);
const NewsPagePreview = lazy(() =>
  import("./NewsPagePreview").then((m) => ({ default: m.NewsPagePreview })),
);
const ActivityPagePreview = lazy(() =>
  import("./ActivityPagePreview").then((m) => ({ default: m.ActivityPagePreview })),
);
const AchievementsPagePreview = lazy(() =>
  import("./AchievementsPagePreview").then((m) => ({ default: m.AchievementsPagePreview })),
);
const DownloadsPagePreview = lazy(() =>
  import("./DownloadsPagePreview").then((m) => ({ default: m.DownloadsPagePreview })),
);
const StoragePagePreview = lazy(() =>
  import("./StoragePagePreview").then((m) => ({ default: m.StoragePagePreview })),
);
const CommunityPagePreview = lazy(() =>
  import("./CommunityPagePreview").then((m) => ({ default: m.CommunityPagePreview })),
);
const FriendsPagePreview = lazy(() =>
  import("./FriendsPagePreview").then((m) => ({ default: m.FriendsPagePreview })),
);
const EmulatorsPagePreview = lazy(() =>
  import("./EmulatorsPagePreview").then((m) => ({ default: m.EmulatorsPagePreview })),
);
const ModsPagePreview = lazy(() =>
  import("./ModsPagePreview").then((m) => ({ default: m.ModsPagePreview })),
);
const SavesPagePreview = lazy(() =>
  import("./SavesPagePreview").then((m) => ({ default: m.SavesPagePreview })),
);
import { WIDGET_ICON, WIDGET_KEY_BY_ITEM } from "./widgetIcons";
import type { OrderListItem, ViewportPreset } from "./types";

/** Compact icon for each card-badge toggle in the preview's badge tuner. */
const BADGE_ICON: Record<string, LucideIcon> = {
  badgePlatform: Store,
  badgePlaytime: Clock,
  badgeInstall: HardDrive,
  badgeRating: Star,
  badgeCrackwatch: ShieldAlert,
  badgeCompare: Scale,
};

const SIDEBAR_LABEL_KEY: Record<string, string> = Object.fromEntries(
  SIDEBAR_SECTIONS.map((section) => [section.key, section.labelKey]),
);

/** Card-badge key → label key, for the clickable badges drawn on the mock cards. */
const BADGE_LABEL_KEY: Record<string, string> = Object.fromEntries(
  BADGE_ITEMS.map((badge) => [badge.key, badge.labelKey]),
);

interface ToggleChipProps {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  disabled?: boolean;
  lit?: boolean;
  inspectMode?: boolean;
  onInspect?: (id: string) => void;
  onToggle: () => void;
}

/**
 * ToggleChip — a compact on/off pill used by the preview's global tuners
 * (widget masters, card badges). Rendered inside `.studio-preview`, so its
 * styles carry the extra `.studio-preview` prefix to beat the shared
 * `button` reset in LayoutStudio.css.
 */
function ToggleChip({
  id,
  label,
  icon: Icon,
  active,
  disabled,
  lit,
  inspectMode,
  onInspect,
  onToggle,
}: ToggleChipProps) {
  const { t } = useLanguage();
  const title =
    inspectMode && onInspect
      ? `${label} — ${t("settings.interface.inspectElementHint")}`
      : `${label} — ${t(
          active ? "settings.interface.studioHide" : "settings.interface.studioShow",
        )}`;
  return (
    <button
      type="button"
      className={`studio-chip${active ? "" : " is-off"}${
        lit ? " is-preview-lit" : ""
      }`}
      aria-pressed={active}
      title={title}
      disabled={disabled}
      onClick={() => {
        if (inspectMode && onInspect) onInspect(id);
        else onToggle();
      }}
    >
      <Icon size={11} aria-hidden="true" />
      <span className="studio-chip__label">{label}</span>
    </button>
  );
}

export interface StudioPreviewProps {
  navTabs: OrderListItem[];
  navButtons: OrderListItem[];
  sidebarPosition: "left" | "right";
  sidebarVisible: Record<string, boolean>;
  page: InterfacePageKey;
  pageItems: OrderListItem[];
  /** The full `interfaceVisibility` map (nav items, card badges, widget masters). */
  globalVisibility?: Record<string, boolean>;
  showNowPlaying?: boolean;
  showCardBadgesMaster?: boolean;
  highlightedId?: string | null;
  viewport?: ViewportPreset;
  inspectMode?: boolean;
  /** Detail-page mocks rendered in the main area (game + store only). */
  detailTabItems: OrderListItem[];
  detailTopBarItems: OrderListItem[];
  heroElementItems: OrderListItem[];
  detailScope: DetailTabScope | null;
  onReorderNavTabs: (from: number, to: number) => void;
  onReorderNavButtons: (from: number, to: number) => void;
  onReorderPageItems: (from: number, to: number) => void;
  onToggleNavTab: (id: string) => void;
  onToggleNavButton: (id: string) => void;
  onTogglePageItem: (id: string) => void;
  onToggleSidebarSection: (id: string) => void;
  onInspectElement?: (id: string) => void;
  onReorderDetailTabs: (from: number, to: number) => void;
  onToggleDetailTab: (id: string, hidden: boolean) => void;
  onReorderDetailTopBar: (from: number, to: number) => void;
  onToggleDetailTopBar: (id: string, hidden: boolean) => void;
  onReorderHeroElements: (from: number, to: number) => void;
  onToggleHeroElement: (id: string, hidden: boolean) => void;
  /** Toggle a global `interfaceVisibility` item — card badges and widget masters. */
  onToggleGlobalItem: (id: string) => void;
  /** Toggle the "Show Card Badges" master switch. */
  onToggleCardBadgesMaster: () => void;
  /** Toggle the navbar now-playing indicator. */
  onToggleNowPlaying: () => void;
  /** Dock the app sidebar left or right. */
  onSetSidebarPosition: (side: "left" | "right") => void;
  showHeroTilt?: boolean;
  onToggleHeroTilt?: () => void;
  showHeroBackdropControls?: boolean;
  onToggleHeroBackdropControls?: () => void;
  showHeroInteractiveControls?: boolean;
  onToggleHeroInteractiveControls?: () => void;
  /** Smart Shelves feature master — off hides the sidebar section and Home rails. */
  showSmartShelves?: boolean;
  onToggleSmartShelves?: () => void;
  /** Simple UI mode — swaps the Home hero for the first-run welcome header. */
  simpleUi?: boolean;
}

export function StudioPreview({
  navTabs,
  navButtons,
  sidebarPosition,
  sidebarVisible,
  page,
  pageItems,
  globalVisibility = {},
  showNowPlaying = true,
  showCardBadgesMaster = true,
  highlightedId,
  viewport = "desktop",
  inspectMode = false,
  detailTabItems,
  detailTopBarItems,
  heroElementItems,
  detailScope,
  onReorderNavTabs,
  onReorderNavButtons,
  onReorderPageItems,
  onToggleNavTab,
  onToggleNavButton,
  onTogglePageItem,
  onToggleSidebarSection,
  onInspectElement,
  onReorderDetailTabs,
  onToggleDetailTab,
  onReorderDetailTopBar,
  onToggleDetailTopBar,
  onReorderHeroElements,
  onToggleHeroElement,
  onToggleGlobalItem,
  onToggleCardBadgesMaster,
  onToggleNowPlaying,
  onSetSidebarPosition,
  showHeroTilt = true,
  onToggleHeroTilt,
  showHeroBackdropControls = true,
  onToggleHeroBackdropControls,
  showHeroInteractiveControls = true,
  onToggleHeroInteractiveControls,
  showSmartShelves = true,
  onToggleSmartShelves,
  simpleUi = false,
}: StudioPreviewProps) {
  const { t } = useLanguage();
  const isGlobal = page === "global";
  const pageDef = interfacePageDef(page);
  // The detail shell + its bespoke mocks belong to the two detail pages only;
  // the store listing tab renders its plain widget list.
  const showDetailMocks = detailScope !== null && (page === "game" || page === "storeGame");

  const tabsDrag = useOrderDrag(onReorderNavTabs);
  const buttonsDrag = useOrderDrag(onReorderNavButtons);
  const itemsDrag = useOrderDrag(onReorderPageItems);

  const isTabActive = (tabId: string) => {
    const pageFromId = tabId.replace(/^nav/, "").toLowerCase();
    return (
      page.toLowerCase() === pageFromId ||
      (page === "game" && pageFromId === "library") ||
      (page === "storeGame" && pageFromId === "store")
    );
  };

  useEffect(() => {
    if (!tabsDrag.containerRef.current) return;
    const activeEl = tabsDrag.containerRef.current.querySelector<HTMLElement>(
      ".studio-preview__tab.is-active",
    );
    if (activeEl) {
      activeEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }, [page]);

  const rowClass = (
    base: string,
    drag: ReturnType<typeof useOrderDrag>,
    index: number,
    hidden: boolean,
    id?: string,
    isActive?: boolean,
  ) => {
    const isTarget =
      drag.overIndex === index &&
      drag.dragIndex !== null &&
      drag.dragIndex !== index;
    const isLit = id && highlightedId === id;
    return `${base}${hidden ? " is-off" : ""}${
      drag.dragIndex === index ? " is-dragging" : ""
    }${isTarget ? " is-drop-target" : ""}${isLit ? " is-preview-lit" : ""}${
      isActive ? " is-active" : ""
    }`;
  };

  const handleItemInteraction = (
    drag: ReturnType<typeof useOrderDrag>,
    id: string,
    toggleAction: () => void,
  ) => {
    if (drag.movedRef.current) return;
    if (inspectMode && onInspectElement) {
      onInspectElement(id);
    } else {
      toggleAction();
    }
  };

  const startRowDrag =
    (drag: ReturnType<typeof useOrderDrag>, index: number) =>
    (e: React.PointerEvent) => {
      if (e.button !== 0 || inspectMode) return;
      drag.startDrag(index, { x: e.clientX, y: e.clientY });
    };

  const toggleTitle = (label: string, hidden: boolean, _id?: string) => {
    if (inspectMode) {
      return `${label} — ${t("settings.interface.inspectElementHint")}`;
    }
    return `${label} — ${t(
      hidden ? "settings.interface.studioShow" : "settings.interface.studioHide",
    )}`;
  };

  // A clickable badge drawn on the mock cards. Clicking toggles that badge,
  // mirroring the minimised version of the real card badges.
  const renderCardBadge = (id: string, variant: string, content: ReactNode) => {
    const label = t(BADGE_LABEL_KEY[id] ?? id);
    return (
      <button
        type="button"
        className={`studio-preview__mini-badge studio-preview__mini-badge--${variant}`}
        aria-pressed={true}
        title={toggleTitle(label, false)}
        onClick={(e) => {
          e.stopPropagation();
          if (inspectMode && onInspectElement) onInspectElement(id);
          else onToggleGlobalItem(id);
        }}
      >
        {content}
      </button>
    );
  };

  // Flat, orderable list of the active page's widgets — the whole body for
  // every page that doesn't have a bespoke detail mock.
  const renderPageItemsList = () => (
    <div className="studio-preview__items" ref={itemsDrag.containerRef}>
      {pageItems.map((item, index) => (
        <button
          key={item.id}
          type="button"
          data-order-index={index}
          className={rowClass("studio-preview__item", itemsDrag, index, item.hidden, item.id)}
          aria-pressed={!item.hidden}
          title={toggleTitle(item.label, item.hidden, item.id)}
          onPointerDown={startRowDrag(itemsDrag, index)}
          onClick={() =>
            handleItemInteraction(itemsDrag, item.id, () => onTogglePageItem(item.id))
          }
        >
          <span
            className="studio-preview__grip"
            title={t("settings.interface.studioDragHandle")}
            aria-hidden="true"
            onClick={(e) => e.stopPropagation()}
          >
            <GripVertical size={12} />
          </span>
          <item.icon size={13} className="studio-preview__item-icon" aria-hidden="true" />
          <span className="studio-preview__item-label">{item.label}</span>
          {item.hidden && (
            <EyeOff size={12} className="studio-preview__item-off-icon" aria-hidden="true" />
          )}
        </button>
      ))}

      {pageItems.length === 0 && (
        <div className="studio-preview__item is-empty">
          <span>{t("settings.interface.studioPageItemsEmpty")}</span>
        </div>
      )}
    </div>
  );

  return (
    <div className="studio-preview-container">
      {/* Frame wrapper for aspect ratio simulation */}
      <div className={`studio-preview-frame studio-preview-frame--${viewport}`}>
        <div
          className={`studio-preview${sidebarPosition === "right" ? " is-sidebar-right" : ""}${
            inspectMode ? " is-inspect-cursor" : ""
          }`}
          role="group"
          aria-label={t("settings.interface.studioPreview")}
        >
          {/* Topnav Header */}
          <div className="studio-preview__topnav">
            <span
              className={`studio-preview__logo${highlightedId === "header-brand" ? " is-preview-lit" : ""}`}
              aria-hidden="true"
              title="GameIndex App Brand"
            />

            <div
              className="studio-preview__tabs"
              ref={tabsDrag.containerRef}
              onWheel={(e) => {
                if (e.deltaY !== 0) {
                  e.currentTarget.scrollLeft += e.deltaY;
                }
              }}
            >
              {navTabs.map((tab, index) => (
                <button
                  key={tab.id}
                  type="button"
                  data-order-index={index}
                  className={rowClass(
                    "studio-preview__tab",
                    tabsDrag,
                    index,
                    tab.hidden,
                    tab.id,
                    isTabActive(tab.id),
                  )}
                  aria-pressed={!tab.hidden}
                  title={toggleTitle(tab.label, tab.hidden, tab.id)}
                  onPointerDown={startRowDrag(tabsDrag, index)}
                  onClick={() =>
                    handleItemInteraction(tabsDrag, tab.id, () => onToggleNavTab(tab.id))
                  }
                >
                  <span
                    className="studio-preview__grip"
                    title={t("settings.interface.studioDragHandle")}
                    aria-hidden="true"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <GripVertical size={11} />
                  </span>
                  <tab.icon size={11} className="studio-preview__tab-icon" aria-hidden="true" />
                  <span className="studio-preview__tab-label">{tab.label}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`studio-preview__now-playing${
                showNowPlaying ? "" : " is-off"
              }${highlightedId === "now-playing" ? " is-preview-lit" : ""}`}
              aria-pressed={showNowPlaying}
              title={toggleTitle(
                t("settings.appearance.navbarNowPlayingTitle"),
                !showNowPlaying,
                "now-playing",
              )}
              onClick={() =>
                inspectMode && onInspectElement
                  ? onInspectElement("now-playing")
                  : onToggleNowPlaying()
              }
            >
              <span className="studio-preview__now-playing-pulse" aria-hidden="true" />
              <Gamepad2 size={10} aria-hidden="true" />
              <span>Playing</span>
            </button>

            <div className="studio-preview__actions" ref={buttonsDrag.containerRef}>
              {navButtons.map((button, index) => (
                <button
                  key={button.id}
                  type="button"
                  data-order-index={index}
                  className={rowClass(
                    "studio-preview__action",
                    buttonsDrag,
                    index,
                    button.hidden,
                    button.id,
                  )}
                  aria-pressed={!button.hidden}
                  title={toggleTitle(button.label, button.hidden, button.id)}
                  onPointerDown={startRowDrag(buttonsDrag, index)}
                  onClick={() =>
                    handleItemInteraction(buttonsDrag, button.id, () =>
                      onToggleNavButton(button.id),
                    )
                  }
                >
                  <button.icon size={12} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>

          {/* Main Body with Sidebar + Content */}
          <div className="studio-preview__body">
            {/* Sidebar */}
            <div
              className={`studio-preview__sidebar${
                highlightedId === "studio-group-sidebar" ? " is-preview-lit" : ""
              }`}
            >
              {/* Sidebar side control — docks the whole sidebar left/right. */}
              <div
                className="studio-preview__sidebar-dock"
                role="group"
                aria-label={t("settings.interface.studioSidebarPosition")}
              >
                <button
                  type="button"
                  className={`studio-preview__sidebar-side${
                    sidebarPosition === "left" ? " is-active" : ""
                  }`}
                  aria-pressed={sidebarPosition === "left"}
                  aria-label={t("settings.interface.studioSidebarLeft")}
                  title={t("settings.interface.studioSidebarLeft")}
                  onClick={() => onSetSidebarPosition("left")}
                >
                  <PanelLeft size={11} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`studio-preview__sidebar-side${
                    sidebarPosition === "right" ? " is-active" : ""
                  }`}
                  aria-pressed={sidebarPosition === "right"}
                  aria-label={t("settings.interface.studioSidebarRight")}
                  title={t("settings.interface.studioSidebarRight")}
                  onClick={() => onSetSidebarPosition("right")}
                >
                  <PanelRight size={11} aria-hidden="true" />
                </button>
              </div>

              {(["search", "activeFilters", "gameList", "statsFooter"] as const).map(
                (sectionKey) => {
                  const label = t(SIDEBAR_LABEL_KEY[sectionKey]);
                  const isOff = !sidebarVisible[sectionKey];
                  const isLit = highlightedId === sectionKey;
                  return (
                    <button
                      key={sectionKey}
                      type="button"
                      className={`studio-preview__section studio-preview__section--${sectionKey}${
                        isOff ? " is-off" : ""
                      }${isLit ? " is-preview-lit" : ""}`}
                      aria-pressed={!isOff}
                      aria-label={label}
                      title={toggleTitle(label, isOff, sectionKey)}
                      onClick={() =>
                        inspectMode && onInspectElement
                          ? onInspectElement(sectionKey)
                          : onToggleSidebarSection(sectionKey)
                      }
                    >
                      {sectionKey === "search" && (
                        <span className="studio-preview__search-bar">
                          <Search size={9} aria-hidden="true" />
                          <span>Search library...</span>
                        </span>
                      )}
                      {sectionKey === "activeFilters" && (
                        <span className="studio-preview__chips">
                          <i>All</i>
                          <i>Installed</i>
                        </span>
                      )}
                      {sectionKey === "gameList" && (
                        <div className="studio-preview__game-list">
                          {Array.from({ length: 5 }, (_, i) => (
                            <span key={i} className="studio-preview__game-item">
                              <span className="studio-preview__game-dot" />
                              <span className="studio-preview__game-bar" />
                            </span>
                          ))}
                        </div>
                      )}
                      {sectionKey === "statsFooter" && (
                        <span className="studio-preview__stats-inner">
                          <span>148 Games</span>
                          <span>3.2 TB</span>
                        </span>
                      )}
                    </button>
                  );
                },
              )}

              {/* A-Z scrubber rail */}
              <button
                type="button"
                className={`studio-preview__section studio-preview__rail${
                  sidebarVisible.alphabetRail ? "" : " is-off"
                }${highlightedId === "alphabetRail" ? " is-preview-lit" : ""}`}
                aria-pressed={sidebarVisible.alphabetRail}
                aria-label={t(SIDEBAR_LABEL_KEY.alphabetRail)}
                title={toggleTitle(
                  t(SIDEBAR_LABEL_KEY.alphabetRail),
                  !sidebarVisible.alphabetRail,
                  "alphabetRail",
                )}
                onClick={() =>
                  inspectMode && onInspectElement
                    ? onInspectElement("alphabetRail")
                    : onToggleSidebarSection("alphabetRail")
                }
              />
            </div>

            {/* Main Content Area */}
            <div className="studio-preview__main">
              {!isGlobal && (
                <div className="studio-preview__main-head">
                  <span className="studio-preview__main-title">
                    {t(pageDef?.labelKey ?? "settings.interface.studioPreview")}
                  </span>
                  <span className="studio-preview__main-pill" />
                </div>
              )}

              {/* Page items or realistic library mockup */}
              {isGlobal ? (
                <div className="studio-preview__generic">
                  {/* Widget masters — "hide everywhere" counterparts of the
                   *  per-page widget toggles on each page tab. */}
                  <div
                    className="studio-preview__tuner"
                    role="group"
                    aria-label={t("settings.interface.studioWidgetsAllPages")}
                  >
                    <span className="studio-preview__tuner-label">
                      <LayoutGrid size={11} aria-hidden="true" />
                      {t("settings.interface.studioWidgetsAllPages")}
                    </span>
                    <div className="studio-preview__tuner-chips">
                      {WIDGET_ITEMS.map((item) => (
                        <ToggleChip
                          key={item.key}
                          id={item.key}
                          label={t(item.labelKey)}
                          icon={WIDGET_ICON[WIDGET_KEY_BY_ITEM[item.key]]}
                          active={globalVisibility[item.key] !== false}
                          lit={highlightedId === item.key}
                          inspectMode={inspectMode}
                          onInspect={onInspectElement}
                          onToggle={() => onToggleGlobalItem(item.key)}
                        />
                      ))}
                    </div>
                  </div>

                  <div
                    className={`studio-preview__mock-hero${
                      globalVisibility.widgetHero === false ? " is-off" : ""
                    }${highlightedId === "widgetHero" ? " is-preview-lit" : ""}`}
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>Hero Spotlight Banner</span>
                  </div>

                  <div className="studio-preview__card-grid">
                    {Array.from({ length: 4 }, (_, i) => (
                      <div key={i} className="studio-preview__mock-card">
                        <div className="studio-preview__mock-card-cover">
                          {showCardBadgesMaster &&
                            globalVisibility.badgePlatform !== false &&
                            renderCardBadge("badgePlatform", "plat", "Steam")}
                          {showCardBadgesMaster &&
                            globalVisibility.badgeRating !== false &&
                            renderCardBadge(
                              "badgeRating",
                              "rating",
                              <>
                                <Star size={7} fill="currentColor" /> 95%
                              </>,
                            )}
                          {showCardBadgesMaster &&
                            globalVisibility.badgeInstall !== false &&
                            renderCardBadge("badgeInstall", "installed", "Ready")}
                        </div>
                        <div className="studio-preview__mock-card-meta">
                          <span className="studio-preview__mock-card-title" />
                          {showCardBadgesMaster && globalVisibility.badgePlaytime !== false && (
                            <span className="studio-preview__mock-card-time">
                              <Clock size={7} /> 28h
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Card badges — master switch + every badge, attached to
                   *  the card mock above so edits have an obvious home. */}
                  <div
                    className="studio-preview__tuner"
                    role="group"
                    aria-label={t("settings.interface.subtabBadges")}
                  >
                    <div className="studio-preview__tuner-head">
                      <span className="studio-preview__tuner-label">
                        <BadgeCheck size={11} aria-hidden="true" />
                        {t("settings.interface.subtabBadges")}
                      </span>
                      <ToggleChip
                        id="show-card-badges"
                        label={t("settings.appearance.cardBadgesTitle")}
                        icon={BadgeCheck}
                        active={showCardBadgesMaster}
                        inspectMode={inspectMode}
                        onInspect={onInspectElement}
                        onToggle={onToggleCardBadgesMaster}
                      />
                    </div>
                    <div className="studio-preview__tuner-chips">
                      {BADGE_ITEMS.map((item) => (
                        <ToggleChip
                          key={item.key}
                          id={item.key}
                          label={t(item.labelKey)}
                          icon={BADGE_ICON[item.key] ?? BadgeCheck}
                          active={globalVisibility[item.key] !== false}
                          disabled={
                            MASTER_GATED_BADGES.has(item.key) && !showCardBadgesMaster
                          }
                          lit={highlightedId === item.key}
                          inspectMode={inspectMode}
                          onInspect={onInspectElement}
                          onToggle={() => onToggleGlobalItem(item.key)}
                        />
                      ))}
                    </div>
                  </div>

                  {/* Hero features & controls — 3D tilt, wallpaper controls, interactive links */}
                  <div
                    className="studio-preview__tuner"
                    role="group"
                    aria-label={t("settings.interface.subtabHeroFeatures")}
                  >
                    <div className="studio-preview__tuner-head">
                      <span className="studio-preview__tuner-label">
                        <Sparkles size={11} aria-hidden="true" />
                        {t("settings.interface.subtabHeroFeatures")}
                      </span>
                    </div>
                    <div className="studio-preview__tuner-chips">
                      <ToggleChip
                        id="hero-tilt"
                        label={t("settings.interface.heroTiltChip")}
                        icon={Layers}
                        active={showHeroTilt !== false}
                        inspectMode={inspectMode}
                        onInspect={onInspectElement}
                        onToggle={onToggleHeroTilt ?? (() => {})}
                      />
                      <ToggleChip
                        id="hero-backdrop-controls"
                        label={t("settings.interface.heroBackdropControlsChip")}
                        icon={Wallpaper}
                        active={showHeroBackdropControls !== false}
                        inspectMode={inspectMode}
                        onInspect={onInspectElement}
                        onToggle={onToggleHeroBackdropControls ?? (() => {})}
                      />
                      <ToggleChip
                        id="hero-interactive-controls"
                        label={t("settings.interface.heroInteractiveControlsChip")}
                        icon={MousePointerClick}
                        active={showHeroInteractiveControls !== false}
                        inspectMode={inspectMode}
                        onInspect={onInspectElement}
                        onToggle={onToggleHeroInteractiveControls ?? (() => {})}
                      />
                    </div>
                  </div>

                  {/* Smart Shelves feature master — the sidebar section + Home rails. */}
                  <div
                    className="studio-preview__tuner"
                    role="group"
                    aria-label={t("shelves.title")}
                  >
                    <span className="studio-preview__tuner-label">
                      <Library size={11} aria-hidden="true" />
                      {t("shelves.title")}
                    </span>
                    <div className="studio-preview__tuner-chips">
                      <ToggleChip
                        id="smart-shelves"
                        label={t("settings.interface.smartShelvesTitle")}
                        icon={Library}
                        active={showSmartShelves !== false}
                        inspectMode={inspectMode}
                        onInspect={onInspectElement}
                        onToggle={onToggleSmartShelves ?? (() => {})}
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <Suspense
                  fallback={
                    <div className="studio-detail-scroll" aria-busy="true" role="status" />
                  }
                >
                  {showDetailMocks && detailScope ? (
                <div className="studio-detail-scroll">
                  <DetailPagePreview
                    scope={detailScope}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    widgetItems={pageItems}
                    heroElementItems={heroElementItems}
                    detailTabItems={detailTabItems}
                    detailTopBarItems={detailTopBarItems}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onReorderHeroElements={onReorderHeroElements}
                    onToggleHeroElement={onToggleHeroElement}
                    onReorderDetailTabs={onReorderDetailTabs}
                    onToggleDetailTab={onToggleDetailTab}
                    onReorderDetailTopBar={onReorderDetailTopBar}
                    onToggleDetailTopBar={onToggleDetailTopBar}
                    onInspectElement={onInspectElement}
                    showHeroTilt={showHeroTilt}
                    onToggleHeroTilt={onToggleHeroTilt}
                    showHeroBackdropControls={showHeroBackdropControls}
                    onToggleHeroBackdropControls={onToggleHeroBackdropControls}
                    showHeroInteractiveControls={showHeroInteractiveControls}
                    onToggleHeroInteractiveControls={onToggleHeroInteractiveControls}
                  />
                </div>
              ) : page === "home" ? (
                <div className="studio-detail-scroll">
                  <HomePagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    simpleUi={simpleUi}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "library" ? (
                <div className="studio-detail-scroll">
                  <LibraryPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "store" ? (
                <div className="studio-detail-scroll">
                  <StorePagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "wishlist" ? (
                <div className="studio-detail-scroll">
                  <WishlistPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "deals" ? (
                <div className="studio-detail-scroll">
                  <DealsPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "news" ? (
                <div className="studio-detail-scroll">
                  <NewsPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "activity" ? (
                <div className="studio-detail-scroll">
                  <ActivityPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "achievements" ? (
                <div className="studio-detail-scroll">
                  <AchievementsPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "downloads" ? (
                <div className="studio-detail-scroll">
                  <DownloadsPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "storage" ? (
                <div className="studio-detail-scroll">
                  <StoragePagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "community" ? (
                <div className="studio-detail-scroll">
                  <CommunityPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "friends" ? (
                <div className="studio-detail-scroll">
                  <FriendsPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "emulators" ? (
                <div className="studio-detail-scroll">
                  <EmulatorsPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "mods" ? (
                <div className="studio-detail-scroll">
                  <ModsPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : page === "saves" ? (
                <div className="studio-detail-scroll">
                  <SavesPagePreview
                    widgetItems={pageItems}
                    inspectMode={inspectMode}
                    highlightedId={highlightedId}
                    onReorderWidgets={onReorderPageItems}
                    onToggleWidget={onTogglePageItem}
                    onInspectElement={onInspectElement}
                  />
                </div>
              ) : (
                renderPageItemsList()
              )}
                </Suspense>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
