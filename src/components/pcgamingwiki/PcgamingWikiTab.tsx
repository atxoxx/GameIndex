import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  BookOpen,
  ExternalLink,
  Glasses,
  HardDrive,
  Languages,
  Monitor,
  RefreshCw,
  Search,
  Volume2,
  Wrench,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { Button, type StatBandItem } from "../ui";
import {
  GameTabEmpty,
  GameTabShell,
  GameTabSkeleton,
} from "../game/tabs";
import { formatDateTime } from "../../utils/localeFormat";
import {
  PcgwAvailabilitySection,
  PcgwExtraSections,
  PcgwFeatureSectionCard,
  PcgwGameDataSection,
  PcgwGuidesSection,
  PcgwInputSection,
  PcgwIssuesSection,
  PcgwLocalizationSection,
  PcgwNetworkSection,
  PcgwOtherSection,
  PcgwOverviewSection,
  PcgwRequirementsSection,
} from "./PcgwSections";
import { usePcgwGame } from "./usePcgwGame";
import type {
  PcgwFeature,
  PcgwFeatureSection,
  PcgwGameData,
  PcgwMatchMethod,
} from "../../types/pcgamingwiki";
import "../../styles/pcgamingwiki.css";

export interface PcgamingWikiTabProps {
  steamAppId?: number | null;
  title?: string | null;
}

function openExternal(url: string): void {
  void invoke("open_url", { url }).catch(() => undefined);
}

function hasFeatureSection(section: PcgwFeatureSection): boolean {
  return (
    section.features.length > 0 ||
    section.links.length > 0 ||
    section.notes.length > 0 ||
    section.guides.length > 0
  );
}

function allFeatures(data: PcgwGameData): PcgwFeature[] {
  return [
    ...data.monetization.groups.flatMap((group) => group.items),
    ...data.video.features,
    ...data.input.groups.flatMap((group) => group.items),
    ...data.audio.features,
    ...data.gameData.cloudSync,
    ...data.network.multiplayer,
    ...data.network.connections,
    ...data.network.ports,
    ...data.vr.features,
    ...data.otherInformation.api.features,
    ...data.otherInformation.middleware.features,
    ...data.otherInformation.aiUsage.features,
  ];
}

function matchLabel(method: PcgwMatchMethod, t: (key: string) => string): string | null {
  switch (method) {
    case "steamAppId":
      return t("pcgw.match.steamAppId");
    case "title":
      return t("pcgw.match.title");
    case "page":
      return t("pcgw.match.page");
    default:
      return null;
  }
}

function buildStats(data: PcgwGameData, t: (key: string) => string): StatBandItem[] {
  const features = allFeatures(data);
  const hackable = features.filter((feature) => feature.status === "hackable").length;
  const issues = data.issuesFixed.length + data.issuesUnresolved.length;
  const paths = data.gameData.configPaths.length + data.gameData.savePaths.length;
  return [
    {
      id: "tracked",
      label: t("pcgw.stats.tracked"),
      value: features.length,
      icon: <BookOpen size={14} />,
    },
    {
      id: "hackable",
      label: t("pcgw.stats.hackable"),
      value: hackable,
      tone: "warning",
      icon: <Wrench size={14} />,
    },
    {
      id: "languages",
      label: t("pcgw.stats.languages"),
      value: data.localization.rows.length,
      icon: <Languages size={14} />,
    },
    {
      id: "paths",
      label: t("pcgw.stats.paths"),
      value: paths,
      icon: <HardDrive size={14} />,
    },
    {
      id: "issues",
      label: t("pcgw.stats.issues"),
      value: issues,
      tone: issues > 0 ? "danger" : "default",
      icon: <Wrench size={14} />,
    },
  ];
}

export default function PcgamingWikiTab({ steamAppId, title }: PcgamingWikiTabProps) {
  const { t } = useLanguage();
  const uid = useId().replace(/:/g, "");
  const identity = `${steamAppId ?? ""}|${title ?? ""}`;
  const [selection, setSelection] = useState<{ identity: string; pageTitle: string | null }>({
    identity,
    pageTitle: null,
  });
  const [alternativeState, setAlternativeState] = useState<{
    identity: string;
    titles: string[];
  }>({ identity, titles: [] });

  const selectedPage = selection.identity === identity ? selection.pageTitle : null;
  const state = usePcgwGame({ steamAppId, title, pageTitle: selectedPage });
  const response = state.response;
  const data = response?.found ? response.data : undefined;

  useEffect(() => {
    const titles = response?.alternatives;
    if (titles && titles.length > 0) {
      setAlternativeState({ identity, titles });
    }
  }, [response, identity]);

  const sectionId = (key: string) => `${uid}-${key}`;
  const canQuery = Boolean((steamAppId && steamAppId > 0) || title?.trim() || selectedPage);
  const displayTitle =
    data?.title ?? response?.pageTitle ?? title?.trim() ?? t("game.tab.pcgamingwiki");
  const wikiUrl = response?.wikiUrl;
  const searchUrl = title?.trim()
    ? `https://www.pcgamingwiki.com/w/index.php?search=${encodeURIComponent(title.trim())}`
    : undefined;

  const stats = useMemo(() => (data ? buildStats(data, t) : undefined), [data, t]);

  const navItems = useMemo(() => {
    if (!data) return [];
    const items: { id: string; label: string }[] = [
      { id: "overview", label: t("pcgw.nav.overview") },
    ];
    const hasAvailability =
      data.availability.rows.length > 0 ||
      data.availability.notes.length > 0 ||
      data.monetization.groups.length > 0 ||
      data.monetization.notes.length > 0 ||
      data.monetization.guides.length > 0 ||
      data.dlc.rows.length > 0 ||
      data.dlc.notes.length > 0;
    if (hasAvailability) items.push({ id: "availability", label: t("pcgw.nav.availability") });
    if (
      data.systemRequirements.groups.length > 0 ||
      data.systemRequirements.notes.length > 0 ||
      data.systemRequirements.guides.length > 0
    ) {
      items.push({ id: "requirements", label: t("pcgw.nav.requirements") });
    }
    if (
      data.gameData.configPaths.length > 0 ||
      data.gameData.savePaths.length > 0 ||
      data.gameData.cloudSync.length > 0 ||
      data.gameData.xdg !== undefined ||
      data.gameData.notes.length > 0 ||
      data.gameData.guides.length > 0
    ) {
      items.push({ id: "gameData", label: t("pcgw.nav.gameData") });
    }
    if (hasFeatureSection(data.video)) items.push({ id: "video", label: t("pcgw.nav.video") });
    if (
      data.input.groups.length > 0 ||
      data.input.notes.length > 0 ||
      data.input.guides.length > 0
    ) {
      items.push({ id: "input", label: t("pcgw.nav.input") });
    }
    if (hasFeatureSection(data.audio)) items.push({ id: "audio", label: t("pcgw.nav.audio") });
    if (data.localization.rows.length > 0 || data.localization.notes.length > 0) {
      items.push({ id: "localization", label: t("pcgw.nav.languages") });
    }
    if (
      data.network.multiplayer.length > 0 ||
      data.network.connections.length > 0 ||
      data.network.ports.length > 0 ||
      data.network.notes.length > 0 ||
      data.network.guides.length > 0
    ) {
      items.push({ id: "network", label: t("pcgw.nav.network") });
    }
    if (hasFeatureSection(data.vr)) items.push({ id: "vr", label: t("pcgw.nav.vr") });
    if (data.issuesFixed.length > 0 || data.issuesUnresolved.length > 0) {
      items.push({ id: "fixes", label: t("pcgw.nav.fixes") });
    }
    if (
      data.essentialImprovements.notes.length > 0 ||
      data.essentialImprovements.guides.length > 0
    ) {
      items.push({ id: "improvements", label: t("pcgw.nav.improvements") });
    }
    const other = data.otherInformation;
    if (
      other.api.features.length > 0 ||
      other.api.notes.length > 0 ||
      other.middleware.features.length > 0 ||
      other.middleware.notes.length > 0 ||
      other.aiUsage.features.length > 0 ||
      other.aiUsage.notes.length > 0 ||
      other.notes.length > 0 ||
      other.guides.length > 0
    ) {
      items.push({ id: "other", label: t("pcgw.nav.other") });
    }
    return items;
  }, [data, t]);

  const knownAlternatives =
    alternativeState.identity === identity ? alternativeState.titles : [];
  const currentPage = response?.pageTitle ?? selectedPage ?? "";
  const altCandidates =
    knownAlternatives.length > 1
      ? Array.from(
          new Set([currentPage, ...knownAlternatives].filter((value): value is string => Boolean(value))),
        ).slice(0, 6)
      : [];

  const actions = (
    <>
      {wikiUrl && (
        <Button variant="secondary" size="sm" onClick={() => openExternal(wikiUrl)}>
          <ExternalLink size={14} aria-hidden="true" />
          <span>{t("pcgw.action.openWiki")}</span>
        </Button>
      )}
      <Button
        variant="secondary"
        size="sm"
        onClick={state.refresh}
        disabled={!canQuery || state.refreshing || state.status === "loading"}
      >
        <RefreshCw
          size={14}
          aria-hidden="true"
          className={state.refreshing ? "pcgw-spin" : undefined}
        />
        <span>{t("pcgw.action.refresh")}</span>
      </Button>
    </>
  );

  const searchAction = searchUrl ? (
    <Button variant="ghost" size="sm" onClick={() => openExternal(searchUrl)}>
      <Search size={14} aria-hidden="true" />
      <span>{t("pcgw.action.openSearch")}</span>
    </Button>
  ) : null;

  let body: ReactNode;
  if (state.status === "loading" || (state.status !== "error" && !response && canQuery)) {
    body = <GameTabSkeleton count={4} height={190} />;
  } else if (state.status === "error" && !response) {
    body = (
      <GameTabEmpty
        variant="error"
        icon={<AlertTriangle size={24} />}
        title={t("pcgw.error.title")}
        description={
          <>
            <span>{t("pcgw.error.body")}</span>
            {state.error && <span className="pcgw-error-detail">{state.error}</span>}
          </>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={state.refresh}>
              {t("pcgw.action.retry")}
            </Button>
            {searchAction}
          </>
        }
      />
    );
  } else if (!response) {
    body = (
      <GameTabEmpty
        icon={<Search size={24} />}
        title={t("pcgw.notFound.title")}
        description={t("pcgw.notFound.noQuery")}
      />
    );
  } else if (!response.found || !data) {
    body = (
      <GameTabEmpty
        icon={<Search size={24} />}
        title={t("pcgw.notFound.title")}
        description={
          title?.trim()
            ? t("pcgw.notFound.body", { game: title.trim() })
            : t("pcgw.notFound.noQuery")
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={state.refresh}>
              {t("pcgw.action.retry")}
            </Button>
            {searchAction}
          </>
        }
      />
    );
  } else {
    const match = matchLabel(response.matchMethod, t);
    body = (
      <div className="pcgw-tab">
        <div className="pcgw-meta">
          <div className="pcgw-meta__row">
            {match && (
              <span className="pcgw-meta__pill">
                <span className="pcgw-meta__dot" aria-hidden="true" />
                {match}
              </span>
            )}
            {response.pageTitle && (
              <span className="pcgw-meta__page">{response.pageTitle}</span>
            )}
            <span className="pcgw-meta__updated">
              {t("pcgw.meta.updated", { when: formatDateTime(response.fetchedAt) })}
            </span>
          </div>
          {altCandidates.length > 1 && (
            <div className="pcgw-meta__alternatives">
              <span className="pcgw-meta__alt-label">
                {t("pcgw.match.alternatives")}
              </span>
              {altCandidates.map((pageTitle) => (
                <button
                  key={pageTitle}
                  type="button"
                  className={`pcgw-alt-chip${pageTitle === currentPage ? " is-active" : ""}`}
                  onClick={() => {
                    if (pageTitle !== currentPage) {
                      setSelection({ identity, pageTitle });
                    }
                  }}
                >
                  {pageTitle}
                </button>
              ))}
            </div>
          )}
          <p className="pcgw-meta__cache">{t("pcgw.meta.cacheHint")}</p>
        </div>

        {state.error && (
          <div className="pcgw-banner pcgw-banner--error" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>{t("pcgw.refresh.error", { error: state.error })}</span>
            <Button variant="ghost" size="sm" onClick={state.refresh}>
              {t("pcgw.action.retry")}
            </Button>
          </div>
        )}

        {navItems.length > 1 && (
          <nav className="pcgw-nav" aria-label={t("pcgw.nav.label")}>
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className="pcgw-nav__item"
                onClick={() => {
                  document
                    .getElementById(sectionId(item.id))
                    ?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              >
                {item.label}
              </button>
            ))}
          </nav>
        )}

        <div className="pcgw-sections">
          <PcgwOverviewSection id={sectionId("overview")} data={data} />

          {(data.availability.rows.length > 0 ||
            data.availability.notes.length > 0 ||
            data.monetization.groups.length > 0 ||
            data.monetization.notes.length > 0 ||
            data.monetization.guides.length > 0 ||
            data.dlc.rows.length > 0 ||
            data.dlc.notes.length > 0) && (
            <PcgwAvailabilitySection id={sectionId("availability")} data={data} />
          )}

          {(data.systemRequirements.groups.length > 0 ||
            data.systemRequirements.notes.length > 0 ||
            data.systemRequirements.guides.length > 0) && (
            <PcgwRequirementsSection
              id={sectionId("requirements")}
              data={data.systemRequirements}
            />
          )}

          {(data.gameData.configPaths.length > 0 ||
            data.gameData.savePaths.length > 0 ||
            data.gameData.cloudSync.length > 0 ||
            data.gameData.xdg !== undefined ||
            data.gameData.notes.length > 0 ||
            data.gameData.guides.length > 0) && (
            <PcgwGameDataSection id={sectionId("gameData")} data={data.gameData} />
          )}

          {hasFeatureSection(data.video) && (
            <PcgwFeatureSectionCard
              id={sectionId("video")}
              title={t("pcgw.section.video")}
              icon={<Monitor size={17} />}
              section={data.video}
            />
          )}

          {(data.input.groups.length > 0 ||
            data.input.notes.length > 0 ||
            data.input.guides.length > 0) && (
            <PcgwInputSection id={sectionId("input")} data={data.input} />
          )}

          {hasFeatureSection(data.audio) && (
            <PcgwFeatureSectionCard
              id={sectionId("audio")}
              title={t("pcgw.section.audio")}
              icon={<Volume2 size={17} />}
              section={data.audio}
            />
          )}

          {(data.localization.rows.length > 0 || data.localization.notes.length > 0) && (
            <PcgwLocalizationSection
              id={sectionId("localization")}
              data={data.localization}
            />
          )}

          {(data.network.multiplayer.length > 0 ||
            data.network.connections.length > 0 ||
            data.network.ports.length > 0 ||
            data.network.notes.length > 0 ||
            data.network.guides.length > 0) && (
            <PcgwNetworkSection id={sectionId("network")} data={data.network} />
          )}

          {hasFeatureSection(data.vr) && (
            <PcgwFeatureSectionCard
              id={sectionId("vr")}
              title={t("pcgw.section.vr")}
              icon={<Glasses size={17} />}
              section={data.vr}
            />
          )}

          {(data.issuesFixed.length > 0 || data.issuesUnresolved.length > 0) && (
            <PcgwIssuesSection
              id={sectionId("fixes")}
              fixed={data.issuesFixed}
              unresolved={data.issuesUnresolved}
            />
          )}

          {(data.essentialImprovements.notes.length > 0 ||
            data.essentialImprovements.guides.length > 0) && (
            <PcgwGuidesSection
              id={sectionId("improvements")}
              data={data.essentialImprovements}
            />
          )}

          {(data.otherInformation.api.features.length > 0 ||
            data.otherInformation.api.notes.length > 0 ||
            data.otherInformation.middleware.features.length > 0 ||
            data.otherInformation.middleware.notes.length > 0 ||
            data.otherInformation.aiUsage.features.length > 0 ||
            data.otherInformation.aiUsage.notes.length > 0 ||
            data.otherInformation.notes.length > 0 ||
            data.otherInformation.guides.length > 0) && (
            <PcgwOtherSection
              id={sectionId("other")}
              data={data.otherInformation}
            />
          )}

          <PcgwExtraSections data={data.extraSections} />
        </div>

        {data.lead.length === 0 &&
          data.availability.rows.length === 0 &&
          data.video.features.length === 0 &&
          data.input.groups.length === 0 &&
          data.audio.features.length === 0 &&
          data.localization.rows.length === 0 &&
          data.systemRequirements.groups.length === 0 &&
          data.gameData.configPaths.length === 0 &&
          data.gameData.savePaths.length === 0 &&
          data.issuesFixed.length === 0 &&
          data.issuesUnresolved.length === 0 &&
          data.essentialImprovements.guides.length === 0 &&
          data.extraSections.length === 0 && (
            <div className="pcgw-empty">
              <BookOpen size={18} aria-hidden="true" />
              <span>{t("pcgw.empty")}</span>
            </div>
          )}

        <div className="pcgw-footer">
          <span>{t("pcgw.footer.source")}</span>
          {wikiUrl && (
            <button
              type="button"
              className="pcgw-link"
              onClick={() => openExternal(wikiUrl)}
            >
              {wikiUrl}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <GameTabShell
      eyebrow={t("pcgw.eyebrow")}
      title={t("game.tab.pcgamingwiki")}
      description={t("pcgw.description", { game: displayTitle })}
      icon={<BookOpen size={20} />}
      actions={actions}
      stats={stats}
      statsLabel={t("pcgw.stats.label")}
    >
      {body}
    </GameTabShell>
  );
}
