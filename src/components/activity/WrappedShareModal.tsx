import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Download, Share2, Sparkles, X } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import {
  formatPlayTime,
  gameDisplayName,
  type Game,
  type GameSession,
} from "../../types/game";
import {
  buildDayOfWeekDistribution,
  buildMilestoneLadders,
  buildRecords,
  buildTimeOfDayDistribution,
  type MilestoneKind,
} from "./insights";
import { GameThumbnail } from "./GameThumbnail";
import { Button } from "../ui";
import { copyTextToClipboard } from "../../utils/clipboard";
import { sanitizeFileName } from "../../utils/screenshot";
import {
  installComputedStyleColorGuard,
  prepareClonedDocumentForCanvasCapture,
  resolveColorForCapture,
} from "../../utils/color";
import { longestDayStreak, sessionDayKey } from "../../utils/activity/sessionTime";
import { useFocusProps } from "./focusable";
import "../../styles/activity-journal.css";

export interface ShareCardTopGame {
  gameId: string;
  gameName: string;
  minutes: number;
  sessions: number;
  sharePct: number;
  iconUrl?: string | null;
  coverArtUrl?: string | null;
  steamAppId?: number | null;
}

export interface ShareCardSummary {
  totalMinutes: number;
  sessionCount: number;
  gameCount: number;
  activeDays: number;
  longestStreak: number;
  avgSessionMinutes: number;
  topGames: ShareCardTopGame[];
  topGenre: string | null;
  favoriteWeekday: string | null;
  favoriteTimeLabelKey: string | null;
  keyRecord: { labelKey: string; value: string; sub?: string } | null;
  keyMilestone: { kind: MilestoneKind; count: number } | null;
}

const MILESTONE_KIND_KEYS: Record<MilestoneKind, string> = {
  hours: "activityInsights.milestone.kind.hours",
  sessions: "activityInsights.milestone.kind.sessions",
  games: "activityInsights.milestone.kind.games",
  streak: "activityInsights.milestone.kind.streak",
  longSession: "activityInsights.milestone.kind.longSession",
  days: "activityInsights.milestone.kind.days",
};

const MILESTONE_STEP_KEYS: Record<MilestoneKind, string> = {
  hours: "activityInsights.milestone.hours",
  sessions: "activityInsights.milestone.sessions",
  games: "activityInsights.milestone.games",
  streak: "activityInsights.milestone.streak",
  longSession: "activityInsights.milestone.longSession",
  days: "activityInsights.milestone.days",
};

/** Aggregate the range/year share-card figures from already-scoped sessions. */
export function buildShareCardSummary(
  sessions: GameSession[],
  games: Game[],
  language: string,
): ShareCardSummary {
  const gameById = new Map(games.map((game) => [game.id, game]));
  let totalMinutes = 0;
  let sessionCount = 0;
  const activeDays = new Set<string>();
  const byGame = new Map<
    string,
    {
      gameId: string;
      gameName: string;
      minutes: number;
      sessions: number;
      iconUrl?: string | null;
      coverArtUrl?: string | null;
      steamAppId?: number | null;
    }
  >();
  const genreMinutes = new Map<string, number>();

  for (const session of sessions) {
    const duration = Number.isFinite(session.durationMin)
      ? Math.max(0, session.durationMin)
      : 0;
    totalMinutes += duration;
    sessionCount += 1;
    activeDays.add(sessionDayKey(session));

    const game = gameById.get(session.gameId);
    const existing = byGame.get(session.gameId);
    if (existing) {
      existing.minutes += duration;
      existing.sessions += 1;
    } else {
      byGame.set(session.gameId, {
        gameId: session.gameId,
        gameName: game
          ? gameDisplayName(game)
          : session.gameName || session.gameId,
        minutes: duration,
        sessions: 1,
        iconUrl: game?.iconUrl ?? null,
        coverArtUrl: game?.coverArtUrl ?? null,
        steamAppId: game?.steamAppId ?? null,
      });
    }
    if (game?.genres && game.genres.length > 0) {
      for (const genre of game.genres) {
        genreMinutes.set(genre, (genreMinutes.get(genre) ?? 0) + duration);
      }
    }
  }

  const topGames: ShareCardTopGame[] = Array.from(byGame.values())
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 5)
    .map((entry) => ({
      ...entry,
      sharePct:
        totalMinutes > 0
          ? Math.round((entry.minutes / totalMinutes) * 1000) / 10
          : 0,
    }));

  const topGenre =
    Array.from(genreMinutes.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const favoriteWeekday =
    sessions.length > 0
      ? buildDayOfWeekDistribution(sessions, language).peakDay?.dayName ?? null
      : null;
  const favoriteTimeLabelKey =
    sessions.length > 0
      ? buildTimeOfDayDistribution(sessions).peakSlot?.labelKey ?? null
      : null;

  const records =
    sessions.length > 0
      ? buildRecords({ sessions, games, language, scope: "all" })
      : [];
  const record =
    records.find((item) => item.id === "longestSession") ??
    records.find((item) => item.id === "biggestDay") ??
    records[0] ??
    null;
  const keyRecord = record
    ? { labelKey: record.labelKey, value: record.value, sub: record.sub }
    : null;

  let keyMilestone: ShareCardSummary["keyMilestone"] = null;
  if (sessions.length > 0) {
    const ladders = buildMilestoneLadders(sessions, "all");
    const highestEarned = (
      ladder: (typeof ladders)[number],
    ): ShareCardSummary["keyMilestone"] => {
      const earned = ladder.steps.filter((step) => step.earned);
      if (earned.length === 0) return null;
      const step = earned[earned.length - 1];
      return {
        kind: ladder.kind,
        count:
          ladder.kind === "longSession"
            ? Math.round(step.target / 60)
            : step.target,
      };
    };
    const hoursLadder = ladders.find((ladder) => ladder.kind === "hours");
    if (hoursLadder) keyMilestone = highestEarned(hoursLadder);
    if (!keyMilestone) {
      for (const ladder of ladders) {
        keyMilestone = highestEarned(ladder);
        if (keyMilestone) break;
      }
    }
  }

  return {
    totalMinutes,
    sessionCount,
    gameCount: byGame.size,
    activeDays: activeDays.size,
    longestStreak: longestDayStreak(activeDays),
    avgSessionMinutes: sessionCount > 0 ? totalMinutes / sessionCount : 0,
    topGames,
    topGenre,
    favoriteWeekday,
    favoriteTimeLabelKey,
    keyRecord,
    keyMilestone,
  };
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

export function buildShareSummaryText(
  summary: ShareCardSummary,
  t: Translate,
  title: string,
  subtitle?: string,
  locale?: string,
): string {
  const lines: string[] = [`GameIndex — ${title}`];
  if (subtitle) lines.push(subtitle);
  lines.push(`${t("activity.totalPlaytime")}: ${formatPlayTime(summary.totalMinutes)}`);
  lines.push(
    `${t("activity.sessions")}: ${summary.sessionCount} · ${t("activityDash.games")}: ${summary.gameCount} · ${t("wrapped.share.activeDays")}: ${summary.activeDays} · ${t("wrapped.share.longestStreak")}: ${summary.longestStreak}`,
  );
  if (summary.topGames.length > 0) {
    lines.push(`${t("wrapped.topGames")}:`);
    for (const game of summary.topGames.slice(0, 3)) {
      lines.push(
        `- ${game.gameName}: ${formatPlayTime(game.minutes)} (${game.sharePct.toLocaleString(locale, { maximumFractionDigits: 1 })}%)`,
      );
    }
  }
  if (summary.topGenre) lines.push(`${t("wrapped.share.topGenre")}: ${summary.topGenre}`);
  const favorite = [
    summary.favoriteWeekday,
    summary.favoriteTimeLabelKey ? t(summary.favoriteTimeLabelKey) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  if (favorite) lines.push(`${t("wrapped.share.favoriteDay")}: ${favorite}`);
  if (summary.keyRecord) {
    const sub = summary.keyRecord.sub ? ` (${summary.keyRecord.sub})` : "";
    lines.push(
      `${t("wrapped.share.keyRecord")}: ${t(summary.keyRecord.labelKey)} — ${summary.keyRecord.value}${sub}`,
    );
  }
  if (summary.keyMilestone) {
    lines.push(
      `${t("wrapped.share.keyMilestone")}: ${t(MILESTONE_STEP_KEYS[summary.keyMilestone.kind], { count: summary.keyMilestone.count })}`,
    );
  }
  lines.push("", t("activityWs.recap.footer"));
  return lines.join("\n");
}

export interface WrappedShareModalProps {
  open: boolean;
  onClose: () => void;
  sessions: GameSession[];
  games: Game[];
  /** Card headline, e.g. "2026 in Review" or "Period recap". */
  title: string;
  /** Secondary line, e.g. the range label. */
  subtitle?: string;
  /** Base filename (without extension) for the PNG download. */
  filename: string;
}

/**
 * Share-ready recap card. Fixed poster layout captured with html2canvas at
 * explicit 2x pixel scale; exports a downloaded PNG and can copy a text
 * summary as a fallback.
 */
export function WrappedShareModal({
  open,
  onClose,
  sessions,
  games,
  title,
  subtitle,
  filename,
}: WrappedShareModalProps) {
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  // Keep the expensive summary derivation and portal DOM unmounted while the
  // share dialog is closed.
  if (!open) return null;

  return (
    <WrappedShareDialog
      onClose={onClose}
      sessions={sessions}
      games={games}
      title={title}
      subtitle={subtitle}
      filename={filename}
    />
  );
}

function WrappedShareDialog({
  onClose,
  sessions,
  games,
  title,
  subtitle,
  filename,
}: Omit<WrappedShareModalProps, "open">) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [exporting, setExporting] = useState(false);

  const summary = useMemo(
    () => buildShareCardSummary(sessions, games, language),
    [sessions, games, language],
  );
  const summaryText = useMemo(
    () => buildShareSummaryText(summary, t, title, subtitle, language),
    [summary, t, title, subtitle, language],
  );

  const handleCopy = async () => {
    const copied = await copyTextToClipboard(summaryText);
    showToast(
      copied ? t("wrapped.share.copied") : t("wrapped.share.copyFailed"),
      copied ? "success" : "error",
    );
  };

  const handleDownload = async () => {
    const element = cardRef.current;
    if (!element || exporting) return;
    setExporting(true);
    try {
      const { default: html2canvas } = await import("html2canvas");
      const restoreColorGuard = installComputedStyleColorGuard(document);
      let canvas: HTMLCanvasElement;
      try {
        const width = element.scrollWidth;
        const height = element.scrollHeight;
        canvas = await html2canvas(element, {
          backgroundColor: resolveColorForCapture(
            "var(--color-bg-secondary)",
            "#14161f",
          ),
          scale: 2,
          logging: false,
          useCORS: true,
          width,
          height,
          windowWidth: typeof window !== "undefined" ? window.innerWidth : width,
          windowHeight: typeof window !== "undefined" ? window.innerHeight : height,
          onclone: (clonedDoc) => {
            prepareClonedDocumentForCanvasCapture(clonedDoc);
          },
        });
      } finally {
        restoreColorGuard();
      }
      try {
        let blob: Blob | null = null;
        if (
          typeof canvas.toBlob === "function" &&
          typeof URL !== "undefined" &&
          typeof URL.createObjectURL === "function"
        ) {
          blob = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob(resolve, "image/png");
          });
        }
        let objectUrl: string | null = null;
        let href: string;
        if (blob) {
          objectUrl = URL.createObjectURL(blob);
          href = objectUrl;
        } else {
          href = canvas.toDataURL("image/png");
        }
        try {
          const link = document.createElement("a");
          link.href = href;
          link.download = `${sanitizeFileName(filename)}.png`;
          document.body.appendChild(link);
          link.click();
          link.remove();
        } finally {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        }
      } finally {
        // Free the 2x canvas bitmap instead of waiting for GC; it can be
        // several megabytes for the share card.
        canvas.width = 0;
        canvas.height = 0;
      }
      showToast(t("wrapped.share.saved"), "success");
    } catch (error) {
      console.error("Wrapped share export failed:", error);
      const copied = await copyTextToClipboard(summaryText);
      if (copied) {
        showToast(t("wrapped.share.failedCopied"), "warning");
      } else {
        showToast(
          t("wrapped.share.failed", { error: String(error) }),
          "error",
        );
      }
    } finally {
      setExporting(false);
    }
  };

  const closeFocus = useFocusProps(onClose);
  const downloadFocus = useFocusProps(() => {
    void handleDownload();
  });

  return createPortal(
    <div className="act-modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="act-modal act-modal--share"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="act-modal__header">
          <div className="act-modal__title-group">
            <div className="act-modal__icon-pill">
              <Share2 size={16} aria-hidden="true" />
            </div>
            <div>
              <h3 className="act-modal__title" id={titleId}>
                {t("wrapped.share.title")}
              </h3>
              <span className="act-modal__sub">{t("wrapped.share.subtitle")}</span>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            ref={closeFocus.ref}
            tabIndex={closeFocus.tabIndex}
            type="button"
            leftIcon={<X size={16} />}
            onClick={closeFocus.onClick}
            aria-label={t("common.close")}
          />
        </header>

        <div className="act-modal__body wrapped-share-modal__body">
          <div className="wrapped-share-preview">
            <div
              className="wrapped-share-card"
              ref={cardRef}
              role="img"
              aria-label={`${t("wrapped.share.cardAlt")}: ${title}`}
            >
              <div className="wrapped-share-card__glow" aria-hidden="true" />
              <header className="wrapped-share-card__head">
                <span className="wrapped-share-card__brand">
                  <Sparkles size={14} aria-hidden="true" />
                  GameIndex
                </span>
                {subtitle && (
                  <span className="wrapped-share-card__subtitle">{subtitle}</span>
                )}
              </header>

              <div className="wrapped-share-card__hero">
                <span className="wrapped-share-card__eyebrow">{title}</span>
                <span className="wrapped-share-card__value">
                  {formatPlayTime(summary.totalMinutes)}
                </span>
                <span className="wrapped-share-card__caption">
                  {t("activity.totalPlaytime")}
                </span>
                <div className="wrapped-share-card__chips">
                  <span>
                    <strong>{summary.sessionCount}</strong> {t("activity.sessions")}
                  </span>
                  <span>
                    <strong>{summary.gameCount}</strong> {t("activityDash.games")}
                  </span>
                  <span>
                    <strong>{summary.activeDays}</strong>{" "}
                    {t("wrapped.share.activeDays")}
                  </span>
                  <span>
                    <strong>{summary.longestStreak}</strong>{" "}
                    {t("wrapped.share.longestStreak")}
                  </span>
                </div>
              </div>

              {summary.topGames.length > 0 && (
                <section className="wrapped-share-card__section">
                  <span className="wrapped-share-card__section-title">
                    {t("wrapped.topGames")}
                  </span>
                  <ol className="wrapped-share-card__games">
                    {summary.topGames.map((game, index) => (
                      <li key={game.gameId} className="wrapped-share-card__game">
                        <span className="wrapped-share-card__rank">{index + 1}</span>
                        <span className="wrapped-share-card__thumb">
                          <GameThumbnail
                            iconUrl={game.iconUrl}
                            coverArtUrl={game.coverArtUrl}
                            steamAppId={game.steamAppId}
                            name={game.gameName}
                            className="wrapped-share-card__thumb-img"
                          />
                        </span>
                        <span className="wrapped-share-card__game-info">
                          <span className="wrapped-share-card__game-name">
                            {game.gameName}
                          </span>
                          <span className="wrapped-share-card__bar" aria-hidden="true">
                            <span
                              className="wrapped-share-card__bar-fill"
                              style={{
                                width: `${Math.max(2, Math.min(100, game.sharePct))}%`,
                              }}
                            />
                          </span>
                        </span>
                        <span className="wrapped-share-card__game-time">
                          {formatPlayTime(game.minutes)}
                          <span className="wrapped-share-card__game-share">
                            {game.sharePct.toLocaleString(language, {
                              maximumFractionDigits: 1,
                            })}
                            %
                          </span>
                        </span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              <section className="wrapped-share-card__facts">
                <div>
                  <span className="wrapped-share-card__fact-label">
                    {t("wrapped.share.topGenre")}
                  </span>
                  <span className="wrapped-share-card__fact-value">
                    {summary.topGenre ?? "—"}
                  </span>
                </div>
                <div>
                  <span className="wrapped-share-card__fact-label">
                    {t("wrapped.share.avgSession")}
                  </span>
                  <span className="wrapped-share-card__fact-value">
                    {formatPlayTime(Math.round(summary.avgSessionMinutes))}
                  </span>
                </div>
                <div>
                  <span className="wrapped-share-card__fact-label">
                    {t("wrapped.share.favoriteDay")}
                  </span>
                  <span className="wrapped-share-card__fact-value">
                    {summary.favoriteWeekday ?? "—"}
                  </span>
                </div>
                <div>
                  <span className="wrapped-share-card__fact-label">
                    {t("wrapped.share.favoriteTime")}
                  </span>
                  <span className="wrapped-share-card__fact-value">
                    {summary.favoriteTimeLabelKey
                      ? t(summary.favoriteTimeLabelKey)
                      : "—"}
                  </span>
                </div>
              </section>

              {(summary.keyRecord || summary.keyMilestone) && (
                <section className="wrapped-share-card__highlights">
                  {summary.keyRecord && (
                    <div className="wrapped-share-card__highlight">
                      <span className="wrapped-share-card__fact-label">
                        {t("wrapped.share.keyRecord")}
                      </span>
                      <span className="wrapped-share-card__highlight-value">
                        {t(summary.keyRecord.labelKey)}
                      </span>
                      <span className="wrapped-share-card__highlight-sub">
                        {summary.keyRecord.value}
                        {summary.keyRecord.sub ? ` · ${summary.keyRecord.sub}` : ""}
                      </span>
                    </div>
                  )}
                  {summary.keyMilestone && (
                    <div className="wrapped-share-card__highlight">
                      <span className="wrapped-share-card__fact-label">
                        {t("wrapped.share.keyMilestone")}
                      </span>
                      <span className="wrapped-share-card__highlight-value">
                        {t(MILESTONE_KIND_KEYS[summary.keyMilestone.kind])}
                      </span>
                      <span className="wrapped-share-card__highlight-sub">
                        {t(MILESTONE_STEP_KEYS[summary.keyMilestone.kind], {
                          count: summary.keyMilestone.count,
                        })}
                      </span>
                    </div>
                  )}
                </section>
              )}

              <footer className="wrapped-share-card__foot">
                <span>{t("activityWs.recap.footer")}</span>
                <span className="wrapped-share-card__foot-mark">GameIndex</span>
              </footer>
            </div>
          </div>
        </div>

        <div className="act-modal__actions">
          <Button
            variant="secondary"
            size="sm"
            type="button"
            leftIcon={<Copy size={14} />}
            onClick={() => void handleCopy()}
          >
            {t("wrapped.share.copySummary")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="button"
            leftIcon={<Download size={14} />}
            ref={downloadFocus.ref}
            tabIndex={downloadFocus.tabIndex}
            onClick={downloadFocus.onClick}
            disabled={exporting}
            isLoading={exporting}
          >
            {t("wrapped.share.savePng")}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default WrappedShareModal;
