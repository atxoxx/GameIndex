import type { ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  Gamepad2,
  Glasses,
  Globe,
  HardDrive,
  Info,
  Languages,
  Monitor,
  Network,
  Save,
  Volume2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui";
import {
  PcgwBlocks,
  PcgwFeatureGrid,
  PcgwGuides,
  PcgwInlineBadge,
  PcgwStatusCell,
  PcgwText,
} from "./PcgwBlocks";
import type {
  PcgwAvailabilityRow,
  PcgwCredit,
  PcgwExtraSection,
  PcgwFeatureNotes,
  PcgwFeatureSection,
  PcgwGameData,
  PcgwGameDataSection,
  PcgwGuideSection,
  PcgwIssue,
  PcgwInputSection,
  PcgwLocalizationSection,
  PcgwNetworkSection,
  PcgwOtherInformation,
  PcgwPathEntry,
  PcgwRequirementsSection,
} from "../../types/pcgamingwiki";

function openExternal(url: string): void {
  void invoke("open_url", { url }).catch(() => undefined);
}

export function PcgwSectionCard({
  id,
  title,
  icon,
  count,
  children,
}: {
  id?: string;
  title: ReactNode;
  icon?: ReactNode;
  count?: number | string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="pcgw-section">
      <header className="pcgw-section__head">
        {icon && (
          <span className="pcgw-section__icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <h3 className="pcgw-section__title">{title}</h3>
        {count !== undefined && count !== "" && (
          <span className="pcgw-section__count">{count}</span>
        )}
      </header>
      <div className="pcgw-section__body">{children}</div>
    </section>
  );
}

function Subheading({
  icon,
  children,
  count,
}: {
  icon?: ReactNode;
  children: ReactNode;
  count?: number | string;
}) {
  return (
    <h4 className="pcgw-subheading">
      {icon && (
        <span className="pcgw-subheading__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span>{children}</span>
      {count !== undefined && count !== "" && (
        <span className="pcgw-subheading__count">{count}</span>
      )}
    </h4>
  );
}

function CreditRow({ label, credits }: { label: string; credits: PcgwCredit[] }) {
  if (credits.length === 0) return null;
  return (
    <div className="pcgw-fact">
      <span className="pcgw-fact__label">{label}</span>
      <span className="pcgw-fact__value">
        {credits
          .map((credit) => (credit.note ? `${credit.name} (${credit.note})` : credit.name))
          .join(", ")}
      </span>
    </div>
  );
}

function receptionUrl(source: string, slug?: string): string | undefined {
  if (!slug) return undefined;
  const lower = source.toLowerCase();
  const encodedSlug = slug
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  if (lower.includes("metacritic")) {
    return `https://www.metacritic.com/game/${encodedSlug}/`;
  }
  if (lower.includes("opencritic")) {
    return `https://opencritic.com/game/${encodedSlug}`;
  }
  if (lower.includes("igdb")) {
    return `https://www.igdb.com/games/${encodedSlug}`;
  }
  return undefined;
}

export function PcgwOverviewSection({ id, data }: { id?: string; data: PcgwGameData }) {
  const { t } = useLanguage();
  const infobox = data.infobox;
  const hasCredits =
    infobox.developers.length > 0 ||
    infobox.publishers.length > 0 ||
    infobox.engines.length > 0;
  const hasIntro = Boolean(
    data.introduction?.introduction ||
      data.introduction?.releaseHistory ||
      data.introduction?.currentState,
  );

  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.overview")}
      icon={<BookOpen size={17} />}
    >
      <div className="pcgw-overview">
        {infobox.coverUrl && (
          <div className="pcgw-overview__cover">
            <img
              src={infobox.coverUrl}
              alt={data.title}
              loading="lazy"
              onError={(event) => {
                event.currentTarget.style.display = "none";
              }}
            />
          </div>
        )}
        <div className="pcgw-overview__main">
          {hasCredits && (
            <div className="pcgw-facts">
              <CreditRow label={t("pcgw.overview.developers")} credits={infobox.developers} />
              <CreditRow label={t("pcgw.overview.publishers")} credits={infobox.publishers} />
              <CreditRow label={t("pcgw.overview.engines")} credits={infobox.engines} />
            </div>
          )}

          {infobox.releases.length > 0 && (
            <div className="pcgw-overview__block">
              <Subheading>{t("pcgw.overview.releaseDates")}</Subheading>
              <div className="pcgw-chip-row">
                {infobox.releases.map((release, index) => (
                  <span key={`${release.platform}-${index}`} className="pcgw-release-chip">
                    <span className="pcgw-release-chip__platform">{release.platform}</span>
                    <span className="pcgw-release-chip__date">{release.date}</span>
                    {release.note && (
                      <span className="pcgw-release-chip__note">{release.note}</span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}

          {infobox.reception.length > 0 && (
            <div className="pcgw-overview__block">
              <Subheading>{t("pcgw.overview.reception")}</Subheading>
              <div className="pcgw-reception">
                {infobox.reception.map((item, index) => {
                  const url = receptionUrl(item.source, item.slug);
                  const content = (
                    <>
                      <span className="pcgw-reception__source">{item.source}</span>
                      <span className="pcgw-reception__score">{item.score}</span>
                    </>
                  );
                  return url ? (
                    <button
                      key={`${item.source}-${index}`}
                      type="button"
                      className="pcgw-reception__item pcgw-reception__item--link"
                      onClick={() => openExternal(url)}
                    >
                      {content}
                    </button>
                  ) : (
                    <span key={`${item.source}-${index}`} className="pcgw-reception__item">
                      {content}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {infobox.taxonomy.length > 0 && (
            <div className="pcgw-overview__block">
              <Subheading>{t("pcgw.overview.taxonomy")}</Subheading>
              <div className="pcgw-taxonomy">
                {infobox.taxonomy.map((item) => (
                  <div key={item.key} className="pcgw-taxonomy__row">
                    <span className="pcgw-taxonomy__label">{item.label}</span>
                    <div className="pcgw-taxonomy__values">
                      {item.values.map((value, index) => (
                        <PcgwInlineBadge key={`${value}-${index}`}>{value}</PcgwInlineBadge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(infobox.identifiers.length > 0 ||
            infobox.license ||
            infobox.realAiLevel) && (
            <div className="pcgw-overview__block">
              <Subheading>{t("pcgw.overview.identifiers")}</Subheading>
              <div className="pcgw-identifiers">
                {infobox.identifiers.map((identifier, index) =>
                  identifier.url ? (
                    <button
                      key={`${identifier.key}-${index}`}
                      type="button"
                      className="pcgw-identifier pcgw-identifier--link"
                      onClick={() => openExternal(identifier.url ?? "")}
                    >
                      <span className="pcgw-identifier__label">{identifier.label}</span>
                      <span className="pcgw-identifier__value">{identifier.value}</span>
                      <ExternalLink size={12} aria-hidden="true" />
                    </button>
                  ) : (
                    <span key={`${identifier.key}-${index}`} className="pcgw-identifier">
                      <span className="pcgw-identifier__label">{identifier.label}</span>
                      <span className="pcgw-identifier__value">{identifier.value}</span>
                    </span>
                  ),
                )}
                {infobox.license && (
                  <span className="pcgw-identifier">
                    <span className="pcgw-identifier__label">{t("pcgw.overview.license")}</span>
                    <span className="pcgw-identifier__value">{infobox.license}</span>
                  </span>
                )}
                {infobox.realAiLevel && (
                  <span className="pcgw-identifier">
                    <span className="pcgw-identifier__label">{t("pcgw.overview.realAiLevel")}</span>
                    <span className="pcgw-identifier__value">{infobox.realAiLevel}</span>
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {hasIntro && (
        <div className="pcgw-overview__intro">
          {data.introduction?.introduction && (
            <p className="pcgw-block__paragraph">
              <PcgwText text={data.introduction.introduction} />
            </p>
          )}
          {data.introduction?.releaseHistory && (
            <div className="pcgw-overview__intro-row">
              <span className="pcgw-fact__label">{t("pcgw.overview.releaseHistory")}</span>
              <p className="pcgw-block__paragraph">
                <PcgwText text={data.introduction.releaseHistory} />
              </p>
            </div>
          )}
          {data.introduction?.currentState && (
            <div className="pcgw-overview__intro-row">
              <span className="pcgw-fact__label">{t("pcgw.overview.currentState")}</span>
              <p className="pcgw-block__paragraph">
                <PcgwText text={data.introduction.currentState} />
              </p>
            </div>
          )}
        </div>
      )}

      {data.lead.length > 0 && (
        <div className="pcgw-overview__lead">
          <PcgwBlocks blocks={data.lead} />
        </div>
      )}
    </PcgwSectionCard>
  );
}

function StoreCell({ row }: { row: PcgwAvailabilityRow }) {
  if (!row.storeUrl) return <span>{row.store}</span>;
  return (
    <button
      type="button"
      className="pcgw-link-button"
      onClick={() => openExternal(row.storeUrl ?? "")}
      title={row.storeUrl}
    >
      <span>{row.store}</span>
      <ExternalLink size={12} aria-hidden="true" />
    </button>
  );
}

export function PcgwAvailabilitySection({ id, data }: { id?: string; data: PcgwGameData }) {
  const { t } = useLanguage();
  const { rows, notes } = data.availability;
  const { groups, notes: monetizationNotes, guides } = data.monetization;
  const dlc = data.dlc;

  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.availability")}
      icon={<Globe size={17} />}
    >
      {rows.length > 0 && (
        <div className="pcgw-table-wrap">
          <table className="pcgw-table">
            <thead>
              <tr>
                <th>{t("pcgw.availability.store")}</th>
                <th>{t("pcgw.availability.drm")}</th>
                <th>{t("pcgw.availability.platforms")}</th>
                <th>{t("pcgw.availability.notes")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.store}-${index}`}>
                  <td>
                    <div className="pcgw-store-cell">
                      <StoreCell row={row} />
                      {row.id && <code className="pcgw-store-cell__id">{row.id}</code>}
                    </div>
                  </td>
                  <td>
                    {row.drm.length > 0 ? (
                      <div className="pcgw-pill-wrap">
                        {row.drm.map((value, drmIndex) => (
                          <PcgwInlineBadge key={`${value}-${drmIndex}`}>{value}</PcgwInlineBadge>
                        ))}
                      </div>
                    ) : (
                      <span className="pcgw-muted">—</span>
                    )}
                  </td>
                  <td>
                    {row.platforms.length > 0 ? (
                      <div className="pcgw-pill-wrap">
                        {row.platforms.map((value, platformIndex) => (
                          <PcgwInlineBadge key={`${value}-${platformIndex}`} tone="info">
                            {value}
                          </PcgwInlineBadge>
                        ))}
                      </div>
                    ) : (
                      <span className="pcgw-muted">—</span>
                    )}
                  </td>
                  <td>
                    {row.notes && (
                      <p className="pcgw-table__note">
                        <PcgwText text={row.notes} />
                      </p>
                    )}
                    {row.features.length > 0 && (
                      <div className="pcgw-pill-wrap">
                        {row.features.map((feature, featureIndex) => (
                          <PcgwInlineBadge key={`${feature}-${featureIndex}`} tone="accent">
                            {feature}
                          </PcgwInlineBadge>
                        ))}
                      </div>
                    )}
                    {!row.notes && row.features.length === 0 && (
                      <span className="pcgw-muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PcgwBlocks blocks={notes} />

      {groups.map((group) => {
        const title =
          group.title ??
          (group.id === "monetization"
            ? t("pcgw.monetization.monetization")
            : group.id === "microtransactions"
              ? t("pcgw.monetization.microtransactions")
              : t("pcgw.monetization.details"));
        return (
          <div key={group.id} className="pcgw-subsection">
            <Subheading icon={<Info size={15} />}>{title}</Subheading>
            <PcgwFeatureGrid features={group.items} columns={1} />
          </div>
        );
      })}
      <PcgwBlocks blocks={monetizationNotes} />
      <PcgwGuides guides={guides} />

      {(dlc.rows.length > 0 || dlc.notes.length > 0) && (
        <div className="pcgw-subsection">
          <Subheading
            icon={<Cloud size={15} />}
            count={dlc.rows.length || undefined}
          >
            {t("pcgw.section.dlc")}
          </Subheading>
          {dlc.rows.length > 0 && (
            <div className="pcgw-dlc-list">
              {dlc.rows.map((row, index) => (
                <div key={`${row.name}-${index}`} className="pcgw-dlc">
                  <div className="pcgw-dlc__head">
                    <span className="pcgw-dlc__name">{row.name}</span>
                    {row.status && (
                      <PcgwInlineBadge tone="muted">{row.status}</PcgwInlineBadge>
                    )}
                  </div>
                  {row.platforms.length > 0 && (
                    <div className="pcgw-pill-wrap">
                      {row.platforms.map((platform, platformIndex) => (
                        <PcgwInlineBadge key={`${platform}-${platformIndex}`} tone="info">
                          {platform}
                        </PcgwInlineBadge>
                      ))}
                    </div>
                  )}
                  {row.notes && (
                    <p className="pcgw-dlc__notes">
                      <PcgwText text={row.notes} />
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          <PcgwBlocks blocks={dlc.notes} />
        </div>
      )}
    </PcgwSectionCard>
  );
}

export function PcgwRequirementsSection({
  id,
  data,
}: {
  id?: string;
  data: PcgwRequirementsSection;
}) {
  const { t } = useLanguage();
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.requirements")}
      icon={<Monitor size={17} />}
    >
      <p className="pcgw-hint">{t("pcgw.requirements.hint")}</p>
      {data.groups.length > 0 && (
        <div className="pcgw-req-grid">
          {data.groups.map((group, index) => (
            <div key={`${group.os}-${index}`} className="pcgw-req-card">
              <div className="pcgw-req-card__os">{group.os}</div>
              <div className="pcgw-req-columns">
                {group.minimum.length > 0 && (
                  <div className="pcgw-req-col">
                    <h5 className="pcgw-req-col__title">{t("pcgw.requirements.minimum")}</h5>
                    <dl className="pcgw-req-list">
                      {group.minimum.map((spec, specIndex) => (
                        <div key={`${spec.label}-${specIndex}`} className="pcgw-req-row">
                          <dt>{spec.label}</dt>
                          <dd>{spec.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
                {group.recommended.length > 0 && (
                  <div className="pcgw-req-col">
                    <h5 className="pcgw-req-col__title">
                      {t("pcgw.requirements.recommended")}
                    </h5>
                    <dl className="pcgw-req-list">
                      {group.recommended.map((spec, specIndex) => (
                        <div key={`${spec.label}-${specIndex}`} className="pcgw-req-row">
                          <dt>{spec.label}</dt>
                          <dd>{spec.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
              </div>
              <PcgwBlocks blocks={group.notes} />
            </div>
          ))}
        </div>
      )}
      <PcgwBlocks blocks={data.notes} />
      <PcgwGuides guides={data.guides} />
    </PcgwSectionCard>
  );
}

function PathList({
  title,
  icon,
  entries,
}: {
  title: string;
  icon: ReactNode;
  entries: PcgwPathEntry[];
}) {
  const { t } = useLanguage();
  const copy = useCopyToClipboard();
  const { showToast } = useToast();

  const openEntry = async (entry: PcgwPathEntry) => {
    if (!entry.resolvedPath) return;
    try {
      if (entry.kind === "file") {
        await invoke("open_folder", { path: entry.resolvedPath });
      } else {
        await invoke("open_path", { path: entry.resolvedPath });
      }
    } catch (error) {
      showToast(
        t("pcgw.path.openFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
        "error",
      );
    }
  };

  return (
    <div className="pcgw-path-group">
      <Subheading icon={icon} count={entries.length}>
        {title}
      </Subheading>
      <div className="pcgw-path-list">
        {entries.map((entry, index) => (
          <div key={`${entry.platform}-${index}`} className="pcgw-path">
            <div className="pcgw-path__head">
              <span className="pcgw-path__platform">{entry.platform}</span>
              <span className="pcgw-path__kind">
                {entry.kind === "file" ? t("pcgw.path.file") : t("pcgw.path.folder")}
              </span>
            </div>
            <code className="pcgw-path__value">{entry.path}</code>
            {entry.notes && (
              <p className="pcgw-path__notes">
                <PcgwText text={entry.notes} />
              </p>
            )}
            <div className="pcgw-path__actions">
              <Button variant="ghost" size="sm" onClick={() => void copy(entry.path)}>
                <Copy size={13} aria-hidden="true" />
                <span>{t("pcgw.path.copy")}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!entry.resolvedPath}
                title={entry.resolvedPath ?? t("pcgw.path.openUnavailable")}
                onClick={() => void openEntry(entry)}
              >
                <FolderOpen size={13} aria-hidden="true" />
                <span>{t("pcgw.path.open")}</span>
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PcgwGameDataSection({
  id,
  data,
}: {
  id?: string;
  data: PcgwGameDataSection;
}) {
  const { t } = useLanguage();
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.gameData")}
      icon={<HardDrive size={17} />}
    >
      <p className="pcgw-hint">{t("pcgw.gameData.hint")}</p>
      {data.configPaths.length > 0 && (
        <PathList
          title={t("pcgw.gameData.configPaths")}
          icon={<FileText size={15} />}
          entries={data.configPaths}
        />
      )}
      {data.savePaths.length > 0 && (
        <PathList
          title={t("pcgw.gameData.savePaths")}
          icon={<Save size={15} />}
          entries={data.savePaths}
        />
      )}
      {data.xdg !== undefined && (
        <div className="pcgw-inline-fact">
          <span>{t("pcgw.gameData.xdg")}</span>
          <PcgwInlineBadge tone={data.xdg ? "success" : "muted"}>
            {data.xdg ? t("pcgw.status.yes") : t("pcgw.status.no")}
          </PcgwInlineBadge>
        </div>
      )}
      {data.cloudSync.length > 0 && (
        <div className="pcgw-subsection">
          <Subheading icon={<Cloud size={15} />}>
            {t("pcgw.gameData.cloudSync")}
          </Subheading>
          <PcgwFeatureGrid features={data.cloudSync} columns={2} />
        </div>
      )}
      <PcgwBlocks blocks={data.notes} />
      <PcgwGuides guides={data.guides} />
    </PcgwSectionCard>
  );
}

export function PcgwFeatureSectionCard({
  id,
  title,
  icon,
  section,
  columns = 2,
}: {
  id?: string;
  title: string;
  icon: ReactNode;
  section: PcgwFeatureSection;
  columns?: 1 | 2;
}) {
  const { t } = useLanguage();
  return (
    <PcgwSectionCard id={id} title={title} icon={icon} count={section.features.length || undefined}>
      {section.features.length > 0 && (
        <PcgwFeatureGrid features={section.features} columns={columns} />
      )}
      {section.links.length > 0 && (
        <div className="pcgw-links-row">
          <span className="pcgw-links-row__label">{t("pcgw.links.label")}</span>
          {section.links.map((link, index) => (
            <button
              key={`${link.url}-${index}`}
              type="button"
              className="pcgw-chip-button"
              onClick={() => openExternal(link.url)}
            >
              <ExternalLink size={12} aria-hidden="true" />
              <span>{link.label}</span>
            </button>
          ))}
        </div>
      )}
      <PcgwBlocks blocks={section.notes} />
      <PcgwGuides guides={section.guides} />
    </PcgwSectionCard>
  );
}

const INPUT_GROUP_KEYS: Record<string, string> = {
  "keyboard-mouse": "pcgw.input.group.keyboardMouse",
  controller: "pcgw.input.group.controller",
  playstation: "pcgw.input.group.playstation",
  nintendo: "pcgw.input.group.nintendo",
  "steam-input": "pcgw.input.group.steamInput",
  other: "pcgw.input.group.other",
};

const INPUT_GROUP_ICONS: Record<string, LucideIcon> = {
  "keyboard-mouse": Monitor,
  controller: Gamepad2,
  playstation: Gamepad2,
  nintendo: Gamepad2,
  "steam-input": Gamepad2,
  other: Gamepad2,
};

export function PcgwInputSection({
  id,
  data,
}: {
  id?: string;
  data: PcgwInputSection;
}) {
  const { t } = useLanguage();
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.input")}
      icon={<Gamepad2 size={17} />}
    >
      {data.groups.map((group) => {
        const labelKey = INPUT_GROUP_KEYS[group.id];
        const Icon = INPUT_GROUP_ICONS[group.id] ?? Gamepad2;
        const label = labelKey ? t(labelKey) : (group.title ?? group.id);
        return (
          <div key={group.id} className="pcgw-subsection">
            <Subheading icon={<Icon size={15} />} count={group.items.length}>
              {label}
            </Subheading>
            <PcgwFeatureGrid features={group.items} columns={2} />
          </div>
        );
      })}
      <PcgwBlocks blocks={data.notes} />
      <PcgwGuides guides={data.guides} />
    </PcgwSectionCard>
  );
}

export function PcgwLocalizationSection({
  id,
  data,
}: {
  id?: string;
  data: PcgwLocalizationSection;
}) {
  const { t } = useLanguage();
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.localization")}
      icon={<Languages size={17} />}
      count={data.rows.length || undefined}
    >
      {data.rows.length > 0 && (
        <div className="pcgw-table-wrap pcgw-table-wrap--tall">
          <table className="pcgw-table pcgw-loc-table">
            <thead>
              <tr>
                <th>{t("pcgw.localization.language")}</th>
                <th>{t("pcgw.localization.interface")}</th>
                <th>{t("pcgw.localization.audio")}</th>
                <th>{t("pcgw.localization.subtitles")}</th>
                <th>{t("pcgw.localization.notes")}</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row, index) => (
                <tr key={`${row.language}-${index}`}>
                  <td>
                    <div className="pcgw-loc-language">
                      <span>{row.language}</span>
                      {row.fan && (
                        <PcgwInlineBadge tone="warning">
                          {t("pcgw.localization.fan")}
                        </PcgwInlineBadge>
                      )}
                    </div>
                  </td>
                  <td>
                    <PcgwStatusCell
                      value={row.interface.value}
                      status={row.interface.status}
                    />
                  </td>
                  <td>
                    <PcgwStatusCell value={row.audio.value} status={row.audio.status} />
                  </td>
                  <td>
                    <PcgwStatusCell
                      value={row.subtitles.value}
                      status={row.subtitles.status}
                    />
                  </td>
                  <td>
                    {row.notes ? (
                      <span className="pcgw-table__note">
                        <PcgwText text={row.notes} />
                      </span>
                    ) : (
                      <span className="pcgw-muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PcgwBlocks blocks={data.notes} />
    </PcgwSectionCard>
  );
}

export function PcgwNetworkSection({
  id,
  data,
}: {
  id?: string;
  data: PcgwNetworkSection;
}) {
  const { t } = useLanguage();
  const groups: { id: string; titleKey: string; icon: ReactNode; features: PcgwNetworkSection["multiplayer"] }[] = [
    {
      id: "multiplayer",
      titleKey: "pcgw.network.multiplayer",
      icon: <Gamepad2 size={15} />,
      features: data.multiplayer,
    },
    {
      id: "connections",
      titleKey: "pcgw.network.connections",
      icon: <Network size={15} />,
      features: data.connections,
    },
    {
      id: "ports",
      titleKey: "pcgw.network.ports",
      icon: <Globe size={15} />,
      features: data.ports,
    },
  ];
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.network")}
      icon={<Network size={17} />}
    >
      {groups.map((group) =>
        group.features.length > 0 ? (
          <div key={group.id} className="pcgw-subsection">
            <Subheading icon={group.icon} count={group.features.length}>
              {t(group.titleKey)}
            </Subheading>
            <PcgwFeatureGrid features={group.features} columns={2} />
          </div>
        ) : null,
      )}
      <PcgwBlocks blocks={data.notes} />
      <PcgwGuides guides={data.guides} />
    </PcgwSectionCard>
  );
}

export function PcgwIssuesSection({
  id,
  fixed,
  unresolved,
}: {
  id?: string;
  fixed: PcgwIssue[];
  unresolved: PcgwIssue[];
}) {
  const { t } = useLanguage();
  const renderIssues = (title: string, issues: PcgwIssue[], tone: "success" | "warning") => {
    if (issues.length === 0) return null;
    return (
      <div className="pcgw-subsection">
        <Subheading
          icon={
            tone === "success" ? (
              <CheckCircle2 size={15} />
            ) : (
              <AlertTriangle size={15} />
            )
          }
          count={issues.length}
        >
          {title}
        </Subheading>
        <div className="pcgw-issues">
          {issues.map((issue, index) => (
            <details key={`${issue.title}-${index}`} className="pcgw-issue" open>
              <summary className="pcgw-issue__summary">{issue.title}</summary>
              <div className="pcgw-issue__body">
                <PcgwBlocks blocks={issue.blocks} />
              </div>
            </details>
          ))}
        </div>
      </div>
    );
  };
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.fixes")}
      icon={<Wrench size={17} />}
    >
      {renderIssues(t("pcgw.issues.fixed"), fixed, "success")}
      {renderIssues(t("pcgw.issues.unresolved"), unresolved, "warning")}
    </PcgwSectionCard>
  );
}

export function PcgwGuidesSection({
  id,
  data,
}: {
  id?: string;
  data: PcgwGuideSection;
}) {
  const { t } = useLanguage();
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.improvements")}
      icon={<BookOpen size={17} />}
    >
      <PcgwBlocks blocks={data.notes} />
      <PcgwGuides guides={data.guides} />
    </PcgwSectionCard>
  );
}

function FeatureNotesBlock({
  title,
  icon,
  data,
}: {
  title: string;
  icon: ReactNode;
  data: PcgwFeatureNotes;
}) {
  if (data.features.length === 0 && data.notes.length === 0) return null;
  return (
    <div className="pcgw-subsection">
      <Subheading icon={icon} count={data.features.length || undefined}>
        {title}
      </Subheading>
      {data.features.length > 0 && (
        <PcgwFeatureGrid features={data.features} columns={2} />
      )}
      <PcgwBlocks blocks={data.notes} />
    </div>
  );
}

export function PcgwOtherSection({
  id,
  data,
}: {
  id?: string;
  data: PcgwOtherInformation;
}) {
  const { t } = useLanguage();
  return (
    <PcgwSectionCard
      id={id}
      title={t("pcgw.section.other")}
      icon={<Info size={17} />}
    >
      <FeatureNotesBlock
        title={t("pcgw.other.api")}
        icon={<Globe size={15} />}
        data={data.api}
      />
      <FeatureNotesBlock
        title={t("pcgw.other.middleware")}
        icon={<Cloud size={15} />}
        data={data.middleware}
      />
      <FeatureNotesBlock
        title={t("pcgw.other.aiUsage")}
        icon={<BookOpen size={15} />}
        data={data.aiUsage}
      />
      <PcgwBlocks blocks={data.notes} />
      <PcgwGuides guides={data.guides} />
    </PcgwSectionCard>
  );
}

export function PcgwExtraSections({ data }: { data: PcgwExtraSection[] }) {
  if (data.length === 0) return null;
  return (
    <>
      {data.map((section, index) => (
        <PcgwSectionCard
          key={`${section.title}-${index}`}
          title={section.title}
          icon={<BookOpen size={17} />}
        >
          <PcgwBlocks blocks={section.notes} />
          <PcgwGuides guides={section.guides} />
        </PcgwSectionCard>
      ))}
    </>
  );
}

export const PCGW_SECTION_ICONS = {
  audio: Volume2,
  video: Monitor,
  vr: Glasses,
} as const;
