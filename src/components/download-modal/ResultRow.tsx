import { memo, useState, useMemo } from "react";
import type { CacheCheckStatus, DisplayMatch, IsDownloaded } from "./types";
import { useLanguage } from "../../context/LanguageContext";
import {
  cacheStatusLabelKey,
  formatMatchPercent,
  matchTier,
  matchTierLabelKey,
} from "./statusLabels";
import {
  formatUploadDate,
  classifyUri,
  resolveSourceUri,
  webUrlFor,
  parseReleaseMetadata,
} from "./helpers";
import { highlightSegments, type ParsedQuery } from "./searchQuery";
import { ReliabilityBadge } from "./ReliabilityBadge";
import { hasReliabilitySample, type SourceReliability } from "./reliability";
import { accentForPlatform } from "../../types/emulator";
import {
  EntryFlag,
  EntryPlatformBadge,
  EntrySourceBadge,
  EntryTypeBadge,
  type EntryFlagTone,
  type EntryTypeKind,
} from "./EntryBadges";
import "../../styles/download-modal-entries.css";

/**
 * ResultRow — one source release, in two lines.
 *
 *   line 1  the release title, plus the state flags and the copy/compare actions
 *   line 2  one fixed fact line, ordered by how a download is chosen:
 *           source, kind, version, size, date, platform, language/region,
 *           group/edition, availability, confidence
 *
 * The source and the platform keep a tinted capsule; the download kind gets a
 * kind-coloured badge so a magnet, a torrent, a direct file and a web-only
 * page are distinguishable before reading the label. Everything else stays
 * quiet text on one line so the title remains the loudest element.
 */
interface ResultRowProps {
  match: DisplayMatch;
  selected: boolean;
  onSelect: (id: string) => void;
  isDownloaded: IsDownloaded;
  installedVersion?: string | null;
  highlightQuery?: ParsedQuery;
  reliability?: SourceReliability;
  recommended?: boolean;
  batchMode?: boolean;
  batchChecked?: boolean;
  onToggleBatch?: (id: string) => void;
  comparePinned?: boolean;
  onToggleCompare?: (id: string) => void;
  cacheStatus?: CacheCheckStatus;
  /** "table" renders the column-aligned row used by the grouped results
   *  table; "card" is the original two-line row. */
  layout?: "card" | "table";
  /** Every row shows its source capsule by default; grouped headers repeat it. */
  showSource?: boolean;
}

function ResultRowImpl({
  match,
  selected,
  onSelect,
  isDownloaded,
  installedVersion,
  highlightQuery,
  reliability,
  recommended = false,
  batchMode = false,
  batchChecked = false,
  onToggleBatch,
  comparePinned = false,
  onToggleCompare,
  cacheStatus,
  layout = "card",
  showSource = true,
}: ResultRowProps) {
  const { t, language } = useLanguage();
  const isPlugin = match.provider === "plugin";
  const platformAccent = match.platform ? accentForPlatform(match.platform) : null;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const score = match.matchScore;
  const tier = matchTier(score);
  const tierLabel = t(matchTierLabelKey(score));

  const uri = resolveSourceUri(match, 0);
  const { isMagnet, isTorrentFile, isDirect } = classifyUri(uri, match.torrentUrl);
  const isWeb = Boolean(webUrlFor(match));

  const entryType = useMemo<{ kind: EntryTypeKind; label: string } | null>(() => {
    if (isWeb) return { kind: "web", label: t("downloadModal.typeWeb") };
    if (isMagnet) return { kind: "magnet", label: t("downloadModal.typeMagnet") };
    if (isTorrentFile) return { kind: "torrent", label: t("downloadModal.typeTorrent") };
    if (isDirect) return { kind: "direct", label: t("downloadModal.typeDirect") };
    return null;
  }, [isWeb, isMagnet, isTorrentFile, isDirect, t]);

  const meta = useMemo(
    () => parseReleaseMetadata(match.title, installedVersion, match),
    [match, installedVersion],
  );
  const mirrorCount = match.uris ? match.uris.length : 0;

  // Plugins may supply a cleaner display name; `title` stays the source of
  // truth for copy actions, downloaded-state checks and library matching.
  const displayTitle = match.title?.trim() || match.matchTitle?.trim() || "";

  // The plugin-provided version wins over the title heuristic (the same
  // precedence parseReleaseMetadata applies, surfaced as one fact).
  const versionLabel = match.version?.trim() || meta.version;

  const languagesLabel = meta.languages?.length ? meta.languages.join(" · ") : null;
  const sizeLabel = match.fileSize || t("downloadModal.unknownSize");
  const matchPercent = formatMatchPercent(score);

  // Locale date formatting constructs an Intl formatter, so keep it out of
  // the render path when the row re-renders for selection/hover state.
  const uploadDateLabel = useMemo(
    () => (match.uploadDate ? formatUploadDate(match.uploadDate, language) : null),
    [match.uploadDate, language],
  );

  const titleSegments = useMemo(
    () =>
      highlightQuery ? highlightSegments(displayTitle, highlightQuery) : [{ text: displayTitle, highlight: false }],
    [displayTitle, highlightQuery],
  );

  // The accessible name carries the two facts that identify a row in a list
  // of near-identical releases: the title and the source it came from.
  const rowAriaLabel = useMemo(
    () =>
      [displayTitle, match.sourceName, entryType?.label]
        .filter((part): part is string => Boolean(part))
        .join(" — "),
    [displayTitle, match.sourceName, entryType],
  );

  const copyText = async (e: React.MouseEvent, text: string, label: string) => {
    e.stopPropagation();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(label);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === label ? null : curr));
      }, 1400);
    } catch {
      // Ignore clipboard failure
    }
  };

  const seeds = match.seeds ?? 0;
  const peers = match.peers ?? 0;
  const hasSwarm = match.seeds != null && match.peers != null;
  const swarmHealthy = seeds >= 5;
  // A magnet/torrent with a known zero seed count will almost certainly
  // stall; surface it as a warning flag beside the other row flags.
  const hasNoSeeds = (isMagnet || isTorrentFile) && match.seeds === 0;

  const downloaded = isDownloaded(match);
  const cacheChecked =
    cacheStatus === "cached" || cacheStatus === "uncached" || cacheStatus === "checking";
  const hasUpdate = meta.versionComparison === "newer";

  // A row can render before the probe runs; "checking" is the neutral fallback.
  const cacheLabel = t(cacheStatusLabelKey(cacheStatus ?? "idle", "short"));

  const cacheTone: EntryFlagTone =
    cacheStatus === "cached"
      ? "cache-cached"
      : cacheStatus === "uncached"
        ? "cache-uncached"
        : "cache-checking";

  if (layout === "table") {
    return (
      <div
        role="button"
        tabIndex={selected ? 0 : -1}
        data-dl-match-id={match.id}
        className={`dl-result-card dlm-entry dl-result-row-table${selected ? " selected" : ""}${
          batchChecked ? " is-batch-checked" : ""
        }`}
        style={platformAccent ? ({ "--dl-platform-accent": platformAccent } as React.CSSProperties) : undefined}
        onClick={() => onSelect(match.id)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(match.id);
          }
        }}
        aria-label={rowAriaLabel}
        aria-pressed={selected}
      >
        {batchMode && (
          <label className="dl-result-batch-check" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={batchChecked}
              onChange={() => onToggleBatch?.(match.id)}
              aria-label={t("downloadModal.checkboxAria")}
            />
            <span className="dl-result-batch-checkmark" aria-hidden>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </span>
          </label>
        )}

        <div className="dl-table-release">
          <span className={`dl-result-title${hasUpdate ? " is-update" : ""}`} title={displayTitle}>
            {recommended && (
              <span className="dl-result-star" title={t("downloadModal.recommended")} aria-label={t("downloadModal.recommended")}>
                <svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden>
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
              </span>
            )}
            {titleSegments.map((seg, i) =>
              seg.highlight ? (
                <mark key={i} className="dl-result-highlight">
                  {seg.text}
                </mark>
              ) : (
                <span key={i}>{seg.text}</span>
              ),
            )}
          </span>
          <span className="dl-table-subline">
            {showSource && (
              <EntrySourceBadge
                name={match.sourceName}
                isPlugin={isPlugin}
                pluginTitle={t("downloadModal.pluginBadgeTitle")}
              />
            )}
            {entryType && (
              <EntryTypeBadge
                kind={entryType.kind}
                label={entryType.label}
                title={
                  entryType.kind === "web"
                    ? t("downloadModal.webHint")
                    : `${t("downloadModal.detailType")}: ${entryType.label}`
                }
              />
            )}
            {versionLabel && (
              <span
                className={`dl-fact dl-fact--version dlm-entry-version${hasUpdate ? " is-newer" : ""}`}
                title={`${t("downloadModal.detailVersion")}: ${versionLabel}`}
              >
                {versionLabel}
              </span>
            )}
            {hasUpdate && (
              <EntryFlag
                tone="update"
                label={t("downloadModal.versionNewer")}
                title={t("downloadModal.rowStatusUpdateHint")}
                icon="up"
              />
            )}
            {downloaded && (
              <EntryFlag
                tone="done"
                label={t("downloads.alreadyDownloaded")}
                title={t("downloads.alreadyDownloaded")}
                icon="check"
              />
            )}
            {match.verified && (
              <EntryFlag
                tone="done"
                label={t("downloadModal.verified")}
                title={t("downloadModal.verified")}
                icon="check"
              />
            )}
            {cacheChecked && (
              <EntryFlag
                tone={cacheTone}
                label={cacheLabel}
                title={cacheLabel}
                icon={cacheStatus === "cached" ? "bolt" : undefined}
              />
            )}
            {hasNoSeeds && (
              <EntryFlag
                tone={noSeedsTone}
                label={t("downloadModal.noSeeds")}
                title={t("downloadModal.noSeeds")}
              />
            )}
            {reliability && hasReliabilitySample(reliability) && (
              <ReliabilityBadge reliability={reliability} compact />
            )}
          </span>
        </div>

        <span
          className="dl-table-size"
          title={`${t("downloadModal.detailSize")}: ${sizeLabel}`}
        >
          {sizeLabel}
        </span>

        <span
          className={`dl-table-seeds${hasSwarm ? (swarmHealthy ? " is-good" : " is-low") : ""}`}
          title={
            hasSwarm
              ? `${t("downloadModal.seeds", { count: seeds })} · ${t("downloadModal.peers", { count: peers })}`
              : undefined
          }
        >
          {match.seeds != null ? (
            <>
              <span className="dl-fact-dot" aria-hidden />
              {seeds}
              {hasSwarm && <span className="dl-table-peers">· {peers}</span>}
            </>
          ) : (
            "—"
          )}
        </span>

        <span
          className={`dl-table-match ${tier}`}
          title={`${t("downloadModal.detailConfidence")}: ${tierLabel}`}
        >
          {matchPercent}
        </span>

        <div className="dl-result-actions dl-table-actions" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={`dl-icon-btn dl-icon-btn--pin${comparePinned ? " is-active" : ""}`}
            title={comparePinned ? t("downloadModal.compareUnpin") : t("downloadModal.comparePin")}
            aria-label={comparePinned ? t("downloadModal.compareUnpin") : t("downloadModal.comparePin")}
            aria-pressed={comparePinned}
            onClick={(e) => {
              e.stopPropagation();
              onToggleCompare?.(match.id);
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <line x1="18" y1="10" x2="6" y2="10" />
              <line x1="12" y1="2" x2="12" y2="10" />
              <path d="M12 10l-3 6h6z" />
              <line x1="9" y1="20" x2="15" y2="20" />
            </svg>
          </button>
          {match.infohash && (
            <button
              type="button"
              className={`dl-icon-btn${copiedKey === "hash" ? " is-copied" : ""}`}
              title={`${t("downloadModal.infohash")}: ${match.infohash}`}
              onClick={(e) => void copyText(e, match.infohash!, "hash")}
              aria-label={t("downloadModal.copyHash")}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            </button>
          )}
          {match.magnet && (
            <button
              type="button"
              className={`dl-icon-btn${copiedKey === "magnet" ? " is-copied" : ""}`}
              title={t("downloadModal.copyMagnet")}
              onClick={(e) => void copyText(e, match.magnet!, "magnet")}
              aria-label={t("downloadModal.copyMagnet")}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M6 15a6 6 0 1 0 12 0c0-4.97-4-9-6-12-2 3-6 7.03-6 12z" />
                <path d="M9.5 15.5c0 1.38 1.12 2.5 2.5 2.5" />
              </svg>
            </button>
          )}
          {match.torrentUrl && (
            <button
              type="button"
              className={`dl-icon-btn${copiedKey === "torrent" ? " is-copied" : ""}`}
              title={t("downloadModal.copyTorrent")}
              onClick={(e) => void copyText(e, match.torrentUrl!, "torrent")}
              aria-label={t("downloadModal.copyTorrent")}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      data-dl-match-id={match.id}
      className={`dl-result-card dlm-entry${selected ? " selected" : ""}${
        batchChecked ? " is-batch-checked" : ""
      }`}
      style={platformAccent ? ({ "--dl-platform-accent": platformAccent } as React.CSSProperties) : undefined}
      onClick={() => onSelect(match.id)}
      onKeyDown={(e) => {
        // Ignore keys aimed at the copy/compare buttons or the batch checkbox;
        // only the row itself activates the selection.
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(match.id);
        }
      }}
      aria-label={rowAriaLabel}
      aria-pressed={selected}
    >
      <span className="dl-result-accent-bar" aria-hidden />

      {batchMode && (
        <label className="dl-result-batch-check" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={batchChecked}
            onChange={() => onToggleBatch?.(match.id)}
            aria-label={t("downloadModal.checkboxAria")}
          />
          <span className="dl-result-batch-checkmark" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </span>
        </label>
      )}

      <div className="dl-result-body">
        {/* Line 1 — the release itself, its state, and its actions. */}
        <div className="dl-result-head">
          <span className={`dl-result-title${hasUpdate ? " is-update" : ""}`} title={displayTitle}>
            {recommended && (
              <span className="dl-result-star" title={t("downloadModal.recommended")} aria-label={t("downloadModal.recommended")}>
                <svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden>
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
              </span>
            )}
            {titleSegments.map((seg, i) =>
              seg.highlight ? (
                <mark key={i} className="dl-result-highlight">
                  {seg.text}
                </mark>
              ) : (
                <span key={i}>{seg.text}</span>
              ),
            )}
          </span>

          <div className="dl-result-flags">
            {hasUpdate && (
              <EntryFlag
                tone="update"
                label={t("downloadModal.versionNewer")}
                title={t("downloadModal.rowStatusUpdateHint")}
                icon="up"
              />
            )}
            {match.isNew && (
              <EntryFlag tone="plain" label={t("downloads.newlyAddedSource")} icon="sparkle" />
            )}
            {downloaded && (
              <EntryFlag
                tone="done"
                label={t("downloads.alreadyDownloaded")}
                title={t("downloads.alreadyDownloaded")}
                icon="check"
              />
            )}
            {match.verified && (
              <EntryFlag
                tone="done"
                label={t("downloadModal.verified")}
                title={t("downloadModal.verified")}
                icon="check"
              />
            )}
            {cacheChecked && (
              <EntryFlag
                tone={cacheTone}
                label={cacheLabel}
                title={cacheLabel}
                icon={cacheStatus === "cached" ? "bolt" : undefined}
              />
            )}
            {hasNoSeeds && (
              <EntryFlag
                tone={noSeedsTone}
                label={t("downloadModal.noSeeds")}
                title={t("downloadModal.noSeeds")}
              />
            )}
          </div>

          <div className="dl-result-actions" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className={`dl-icon-btn dl-icon-btn--pin${comparePinned ? " is-active" : ""}`}
              title={comparePinned ? t("downloadModal.compareUnpin") : t("downloadModal.comparePin")}
              aria-label={comparePinned ? t("downloadModal.compareUnpin") : t("downloadModal.comparePin")}
              aria-pressed={comparePinned}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCompare?.(match.id);
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <line x1="18" y1="10" x2="6" y2="10" />
                <line x1="12" y1="2" x2="12" y2="10" />
                <path d="M12 10l-3 6h6z" />
                <line x1="9" y1="20" x2="15" y2="20" />
              </svg>
            </button>

            {match.infohash && (
              <button
                type="button"
                className={`dl-icon-btn${copiedKey === "hash" ? " is-copied" : ""}`}
                title={`${t("downloadModal.infohash")}: ${match.infohash}`}
                onClick={(e) => void copyText(e, match.infohash!, "hash")}
                aria-label={t("downloadModal.copyHash")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              </button>
            )}

            {match.magnet && (
              <button
                type="button"
                className={`dl-icon-btn${copiedKey === "magnet" ? " is-copied" : ""}`}
                title={t("downloadModal.copyMagnet")}
                onClick={(e) => void copyText(e, match.magnet!, "magnet")}
                aria-label={t("downloadModal.copyMagnet")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M6 15a6 6 0 1 0 12 0c0-4.97-4-9-6-12-2 3-6 7.03-6 12z" />
                  <path d="M9.5 15.5c0 1.38 1.12 2.5 2.5 2.5" />
                </svg>
              </button>
            )}

            {match.torrentUrl && (
              <button
                type="button"
                className={`dl-icon-btn${copiedKey === "torrent" ? " is-copied" : ""}`}
                title={t("downloadModal.copyTorrent")}
                onClick={(e) => void copyText(e, match.torrentUrl!, "torrent")}
                aria-label={t("downloadModal.copyTorrent")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* Line 2 — one fixed fact line, ordered by decision weight. */}
        <div className="dl-result-facts dlm-entry-meta">
          <EntrySourceBadge
            name={match.sourceName}
            isPlugin={isPlugin}
            pluginTitle={t("downloadModal.pluginBadgeTitle")}
          />

          {entryType && (
            <EntryTypeBadge
              kind={entryType.kind}
              label={entryType.label}
              title={
                entryType.kind === "web"
                  ? t("downloadModal.webHint")
                  : `${t("downloadModal.detailType")}: ${entryType.label}`
              }
            />
          )}

          {versionLabel && (
            <span
              className={`dl-fact dl-fact--version dlm-entry-version${hasUpdate ? " is-newer" : ""}`}
              title={`${t("downloadModal.detailVersion")}: ${versionLabel}`}
            >
              {versionLabel}
            </span>
          )}

          <span
            className="dl-fact dl-fact--size dlm-entry-size"
            title={`${t("downloadModal.detailSize")}: ${sizeLabel}`}
          >
            {sizeLabel}
          </span>

          {match.uploadDate && (
            <span
              className="dl-fact dl-fact--date dlm-entry-date"
              title={`${t("downloadModal.detailUploaded")}: ${uploadDateLabel}`}
            >
              {uploadDateLabel}
            </span>
          )}

          {match.platform && (
            <EntryPlatformBadge
              platform={match.platform}
              title={`${t("downloadModal.detailPlatform")}: ${match.platform}`}
            />
          )}

          {languagesLabel && (
            <span className="dl-fact dl-fact--lang dlm-entry-lang" title={languagesLabel}>
              {languagesLabel}
            </span>
          )}

          {match.region && (
            <span
              className="dl-fact dl-fact--region dlm-entry-region"
              title={`${t("downloadModal.detailRegion")}: ${match.region}`}
            >
              {match.region}
            </span>
          )}

          {meta.group && (
            <span
              className="dl-fact dl-fact--group dlm-entry-group"
              title={`${t("downloadModal.detailReleaseGroup")}: ${meta.group}`}
            >
              {meta.group}
            </span>
          )}

          {hasSwarm && (
            <span
              className={`dl-fact dl-fact--health dlm-entry-availability ${swarmHealthy ? "is-good" : "is-low"}`}
              title={`${t("downloadModal.seeds", { count: seeds })} · ${t("downloadModal.peers", { count: peers })}`}
            >
              <span className="dl-fact-dot" aria-hidden />
              {t("downloadModal.seeds", { count: seeds })}
            </span>
          )}

          {reliability && hasReliabilitySample(reliability) && (
            <span className="dl-fact dl-fact--reliability dlm-entry-optional">
              <ReliabilityBadge reliability={reliability} compact />
            </span>
          )}

          <span
            className={`dl-fact dl-fact--match dlm-entry-match ${tier}`}
            title={`${t("downloadModal.detailConfidence")}: ${tierLabel}`}
          >
            <span className="dl-fact-dot" aria-hidden />
            {matchPercent}
          </span>

          {meta.edition && (
            <span
              className="dl-fact dlm-entry-edition dlm-entry-optional"
              title={`${t("downloadModal.detailEdition")}: ${meta.edition}`}
            >
              {meta.edition}
            </span>
          )}

          {meta.isMultiPart && (
            <span className="dl-fact dlm-entry-optional">
              {meta.partCount ? `${meta.partCount} ${t("downloadModal.partsShort")}` : t("downloadModal.multiPartPackage")}
            </span>
          )}

          {mirrorCount > 1 && (
            <span className="dl-fact dlm-entry-optional" title={t("downloadModal.mirrorsCount", { count: mirrorCount })}>
              {t("downloadModal.mirrorsCount", { count: mirrorCount })}
            </span>
          )}

          {match.provenance && (
            <span className="dl-fact dl-fact--provenance dlm-entry-optional" title={t("downloadModal.provenanceTitle")}>
              {match.provenance}
            </span>
          )}
        </div>
      </div>

      <div className="dl-result-indicator" aria-hidden>
        <div className={`dl-selection-indicator${selected ? " active" : ""}`}>
          {selected ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <div className="dl-selection-ring" />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Equality for the memoized row. Streaming publishes clone every match
 * object (`{ ...m, id }`), so reference equality on `match` alone would
 * re-render the whole list on each 200ms publish. Compare the fields this
 * row actually renders — traced through the helpers it calls
 * (`resolveSourceUri`/`extractMirrors`: uris/magnet/torrentUrl,
 * `webUrlFor`: detailUrl, `parseReleaseMetadata`: title/version/
 * releaseGroup, `isDownloaded`: title/matchTitle/infohash) — plus the
 * shallow props. Callbacks are compared by reference: callers pass
 * `useCallback`-stable functions, so a changed reference means changed
 * behaviour and must re-render. Language still re-renders memoized rows
 * because the row consumes the language context directly.
 *
 * When the row starts reading a new match field, add it here.
 */
function resultRowPropsEqual(prev: ResultRowProps, next: ResultRowProps): boolean {
  if (prev === next) return true;
  if (prev.match !== next.match) {
    const a = prev.match;
    const b = next.match;
    if (
      a.id !== b.id ||
      a.provider !== b.provider ||
      a.platform !== b.platform ||
      a.title !== b.title ||
      a.matchTitle !== b.matchTitle ||
      a.version !== b.version ||
      a.releaseGroup !== b.releaseGroup ||
      a.fileSize !== b.fileSize ||
      a.uploadDate !== b.uploadDate ||
      a.sourceName !== b.sourceName ||
      a.detailUrl !== b.detailUrl ||
      a.magnet !== b.magnet ||
      a.torrentUrl !== b.torrentUrl ||
      a.infohash !== b.infohash ||
      a.seeds !== b.seeds ||
      a.peers !== b.peers ||
      a.verified !== b.verified ||
      a.isNew !== b.isNew ||
      a.region !== b.region ||
      a.provenance !== b.provenance ||
      a.matchScore !== b.matchScore
    ) {
      return false;
    }
    const aUris = a.uris ?? [];
    const bUris = b.uris ?? [];
    if (aUris.length !== bUris.length) return false;
    for (let i = 0; i < aUris.length; i += 1) {
      if (aUris[i] !== bUris[i]) return false;
    }
  }
  if (prev.reliability !== next.reliability) {
    const ra = prev.reliability;
    const rb = next.reliability;
    if (!ra || !rb) return false;
    if (
      ra.total !== rb.total ||
      ra.completed !== rb.completed ||
      ra.successRate !== rb.successRate
    ) {
      return false;
    }
  }
  return (
    prev.selected === next.selected &&
    prev.onSelect === next.onSelect &&
    prev.isDownloaded === next.isDownloaded &&
    prev.installedVersion === next.installedVersion &&
    prev.highlightQuery === next.highlightQuery &&
    prev.recommended === next.recommended &&
    prev.batchMode === next.batchMode &&
    prev.batchChecked === next.batchChecked &&
    prev.onToggleBatch === next.onToggleBatch &&
    prev.comparePinned === next.comparePinned &&
    prev.onToggleCompare === next.onToggleCompare &&
    prev.cacheStatus === next.cacheStatus &&
    prev.layout === next.layout &&
    prev.showSource === next.showSource
  );
}

/**
 * Memoized row: selection changes, cache-probe ticks and streaming
 * re-publishes of unchanged rows bail out instead of re-rendering every
 * result. The `FC` annotation keeps `ComponentProps<typeof ResultRow>`
 * resolving to `ResultRowProps` for callers/tests.
 */
export const ResultRow: React.FC<ResultRowProps> = memo(ResultRowImpl, resultRowPropsEqual);
