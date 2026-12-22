import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowRightLeft, X } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useSettings } from "../../context/SettingsContext";
import {
  formatCost,
  formatPlayTime,
  type Game,
  type GameSession,
} from "../../types/game";
import { formatTemp } from "../../utils/temp";
import { formatDateTime } from "../../utils/localeFormat";
import { buildActivityGameSummaries } from "../../utils/activity/scoping";
import {
  buildGameComparison,
  type GameComparisonMetrics,
} from "../../utils/activity/gameComparison";
import { Button } from "../ui";
import { useFocusProps, useFocusableNative } from "./focusable";
import { GameThumbnail } from "./GameThumbnail";
import "../../styles/activity-journal.css";

export interface GameComparisonModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Range + source scoped sessions; the comparison universe. */
  sessions: GameSession[];
  games: Game[];
  initialGameAId?: string;
  initialGameBId?: string;
  rangeLabel?: string;
}

interface ComparisonRow {
  id: string;
  label: string;
  a: ReactNode;
  b: ReactNode;
}

export function GameComparisonModal({
  isOpen,
  onClose,
  sessions,
  games,
  initialGameAId,
  initialGameBId,
  rangeLabel,
}: GameComparisonModalProps) {
  const { t, language } = useLanguage();
  const { tempUnit } = useSettings();
  const titleId = useId();
  const selectAId = useId();
  const selectBId = useId();

  const candidates = useMemo(
    () =>
      isOpen
        ? buildActivityGameSummaries(sessions, games, t("activityDash.unknownGame"))
        : [],
    [isOpen, sessions, games, t],
  );
  const candidateIds = useMemo(
    () => candidates.map((candidate) => candidate.id),
    [candidates],
  );

  const [gameAId, setGameAId] = useState("");
  const [gameBId, setGameBId] = useState("");
  const wasOpenRef = useRef(false);

  // The page keeps the modal mounted and toggles `isOpen`, so resync the
  // default top-two pair each time the dialog opens.
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!isOpen || wasOpen) return;
    const a =
      initialGameAId && candidateIds.includes(initialGameAId)
        ? initialGameAId
        : (candidateIds[0] ?? "");
    let b =
      initialGameBId && candidateIds.includes(initialGameBId)
        ? initialGameBId
        : (candidateIds[1] ?? candidateIds[0] ?? "");
    if (b === a && candidateIds.length > 1) {
      b = candidateIds.find((id) => id !== a) ?? b;
    }
    setGameAId(a);
    setGameBId(b);
  }, [isOpen, initialGameAId, initialGameBId, candidateIds]);

  const effectiveAId = candidateIds.includes(gameAId)
    ? gameAId
    : (candidateIds[0] ?? "");
  const effectiveBId = candidateIds.includes(gameBId)
    ? gameBId
    : (candidateIds[1] ?? candidateIds[0] ?? "");

  const comparison = useMemo(() => {
    if (!isOpen || !effectiveAId || !effectiveBId) return null;
    return buildGameComparison({
      sessions,
      games,
      gameAId: effectiveAId,
      gameBId: effectiveBId,
      language,
    });
  }, [isOpen, sessions, games, effectiveAId, effectiveBId, language]);

  const rows = useMemo<ComparisonRow[]>(() => {
    if (!isOpen || !comparison) return [];
    const { a, b } = comparison;
    const dash = (
      <span className="act-game-compare__empty" title={t("activityCompare.games.noData")}>
        —
      </span>
    );
    const valueCell = (value: string | number | null | undefined): ReactNode => {
      if (value == null || value === "") return dash;
      return String(value);
    };
    const dateCell = (iso: string | null): ReactNode => {
      if (!iso) return dash;
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return dash;
      return formatDateTime(date, language, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    };
    const hoursLabel = (hours: number): string =>
      `${hours.toLocaleString(language, { maximumFractionDigits: 1 })}h`;
    const shareCell = (metrics: GameComparisonMetrics): ReactNode => {
      const pct = Math.max(0, Math.min(100, metrics.sharePct));
      return (
        <div className="act-game-compare__share">
          <span>{`${metrics.sharePct.toLocaleString(language, { maximumFractionDigits: 1 })}%`}</span>
          <span className="act-game-compare__bar" aria-hidden="true">
            <span style={{ width: `${pct}%` }} />
          </span>
        </div>
      );
    };
    const temperatureCell = (value: number | null): ReactNode =>
      value != null ? formatTemp(value, tempUnit) : dash;

    return [
      {
        id: "totalPlaytime",
        label: t("activityCompare.games.totalPlaytime"),
        a: valueCell(formatPlayTime(a.totalMinutes)),
        b: valueCell(formatPlayTime(b.totalMinutes)),
      },
      {
        id: "share",
        label: t("activityCompare.games.share"),
        a: shareCell(a),
        b: shareCell(b),
      },
      {
        id: "sessions",
        label: t("activityCompare.games.sessions"),
        a: valueCell(a.sessionsCount),
        b: valueCell(b.sessionsCount),
      },
      {
        id: "avgSession",
        label: t("activityCompare.games.avgSession"),
        a: valueCell(formatPlayTime(Math.round(a.avgSessionMinutes))),
        b: valueCell(formatPlayTime(Math.round(b.avgSessionMinutes))),
      },
      {
        id: "longestSession",
        label: t("activityCompare.games.longestSession"),
        a: valueCell(formatPlayTime(a.longestSessionMinutes)),
        b: valueCell(formatPlayTime(b.longestSessionMinutes)),
      },
      {
        id: "lastPlayed",
        label: t("activityCompare.games.lastPlayed"),
        a: dateCell(a.lastPlayed),
        b: dateCell(b.lastPlayed),
      },
      {
        id: "activeDays",
        label: t("activityCompare.games.activeDays"),
        a: valueCell(a.activeDays),
        b: valueCell(b.activeDays),
      },
      {
        id: "longestStreak",
        label: t("activityCompare.games.longestStreak"),
        a: a.longestStreak > 0 ? `${a.longestStreak}d` : dash,
        b: b.longestStreak > 0 ? `${b.longestStreak}d` : dash,
      },
      {
        id: "favoriteWeekday",
        label: t("activityCompare.games.favoriteWeekday"),
        a: valueCell(a.favoriteWeekday),
        b: valueCell(b.favoriteWeekday),
      },
      {
        id: "favoriteTime",
        label: t("activityCompare.games.favoriteTime"),
        a: a.favoriteTimeLabelKey ? t(a.favoriteTimeLabelKey) : dash,
        b: b.favoriteTimeLabelKey ? t(b.favoriteTimeLabelKey) : dash,
      },
      {
        id: "status",
        label: t("activityCompare.games.status"),
        a: a.playStatusLabelKey ? t(a.playStatusLabelKey) : dash,
        b: b.playStatusLabelKey ? t(b.playStatusLabelKey) : dash,
      },
      {
        id: "timeToBeat",
        label: t("activityCompare.games.timeToBeat"),
        a:
          a.hasTimeToBeat && a.mainStoryHours != null
            ? hoursLabel(a.mainStoryHours)
            : dash,
        b:
          b.hasTimeToBeat && b.mainStoryHours != null
            ? hoursLabel(b.mainStoryHours)
            : dash,
      },
      {
        id: "remaining",
        label: t("activityCompare.games.remaining"),
        a:
          a.remainingMainStoryHours != null
            ? formatPlayTime(Math.round(a.remainingMainStoryHours * 60))
            : dash,
        b:
          b.remainingMainStoryHours != null
            ? formatPlayTime(Math.round(b.remainingMainStoryHours * 60))
            : dash,
      },
      {
        id: "completion",
        label: t("activityCompare.games.completion"),
        a:
          a.completionPct != null && a.mainStoryHours != null
            ? t("activityCompare.games.completionValue", {
                pct: a.completionPct,
                hours: hoursLabel(a.mainStoryHours),
              })
            : dash,
        b:
          b.completionPct != null && b.mainStoryHours != null
            ? t("activityCompare.games.completionValue", {
                pct: b.completionPct,
                hours: hoursLabel(b.mainStoryHours),
              })
            : dash,
      },
      {
        id: "avgFps",
        label: t("activityCompare.games.avgFps"),
        a: a.avgFps != null ? `${Math.round(a.avgFps)} FPS` : dash,
        b: b.avgFps != null ? `${Math.round(b.avgFps)} FPS` : dash,
      },
      {
        id: "avgCpu",
        label: t("activityCompare.games.avgCpu"),
        a: a.avgCpuUsage != null ? `${Math.round(a.avgCpuUsage)}%` : dash,
        b: b.avgCpuUsage != null ? `${Math.round(b.avgCpuUsage)}%` : dash,
      },
      {
        id: "avgCpuTemp",
        label: t("activityCompare.games.avgCpuTemp"),
        a: temperatureCell(a.avgCpuTemp),
        b: temperatureCell(b.avgCpuTemp),
      },
      {
        id: "avgGpuTemp",
        label: t("activityCompare.games.avgGpuTemp"),
        a: temperatureCell(a.avgGpuTemp),
        b: temperatureCell(b.avgGpuTemp),
      },
      {
        id: "purchaseCost",
        label: t("activityCompare.games.purchaseCost"),
        a:
          a.purchaseCost != null
            ? formatCost(a.purchaseCost, a.purchaseCurrency ?? undefined)
            : dash,
        b:
          b.purchaseCost != null
            ? formatCost(b.purchaseCost, b.purchaseCurrency ?? undefined)
            : dash,
      },
      {
        id: "costPerHour",
        label: t("activityCompare.games.costPerHour"),
        a:
          a.costPerHour != null
            ? formatCost(a.costPerHour, a.purchaseCurrency ?? undefined)
            : dash,
        b:
          b.costPerHour != null
            ? formatCost(b.costPerHour, b.purchaseCurrency ?? undefined)
            : dash,
      },
    ];
  }, [isOpen, comparison, t, tempUnit, language]);

  const closeFocus = useFocusProps(onClose);
  const doneFocus = useFocusProps(onClose);
  const selectAFocus = useFocusableNative<HTMLSelectElement>();
  const selectBFocus = useFocusableNative<HTMLSelectElement>();

  useEffect(() => {
    if (!isOpen) return;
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
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const hasEnoughGames = candidates.length >= 2 && comparison !== null;

  return createPortal(
    <div className="act-modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="act-modal act-modal--game-compare"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="act-modal__header">
          <div className="act-modal__title-group">
            <div className="act-modal__icon-pill">
              <ArrowRightLeft size={16} aria-hidden="true" />
            </div>
            <div>
              <h3 className="act-modal__title" id={titleId}>
                {t("activityCompare.games.title")}
              </h3>
              <span className="act-modal__sub">
                {rangeLabel
                  ? `${t("activityCompare.games.subtitle")} · ${rangeLabel}`
                  : t("activityCompare.games.subtitle")}
              </span>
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

        <div className="act-compare-body act-game-compare__body">
          <div className="act-compare-selectors">
            <div className="act-compare-select-col">
              <label className="act-compare-label" htmlFor={selectAId}>
                {t("activityCompare.games.gameA")}
              </label>
              <select
                id={selectAId}
                ref={selectAFocus.setRef}
                tabIndex={selectAFocus.tabIndex}
                className="act-toolbar__select act-compare-select"
                value={effectiveAId}
                onChange={(event) => setGameAId(event.target.value)}
                disabled={candidates.length === 0}
              >
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name} ({formatPlayTime(candidate.minutes)})
                  </option>
                ))}
              </select>
            </div>

            <div className="act-compare-vs-badge" aria-hidden="true">
              <ArrowRightLeft size={14} />
            </div>

            <div className="act-compare-select-col">
              <label className="act-compare-label" htmlFor={selectBId}>
                {t("activityCompare.games.gameB")}
              </label>
              <select
                id={selectBId}
                ref={selectBFocus.setRef}
                tabIndex={selectBFocus.tabIndex}
                className="act-toolbar__select act-compare-select"
                value={effectiveBId}
                onChange={(event) => setGameBId(event.target.value)}
                disabled={candidates.length === 0}
              >
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name} ({formatPlayTime(candidate.minutes)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!hasEnoughGames || !comparison ? (
            <div className="act-empty act-empty--compact">
              <div className="act-empty__title">
                {t("activityCompare.games.selectTwo")}
              </div>
            </div>
          ) : (
            <div className="act-compare-table-wrapper">
              <table
                className="act-compare-table act-game-compare__table"
                aria-label={t("activityCompare.games.title")}
              >
                <thead>
                  <tr>
                    <th scope="col">{t("activityCompare.games.metric")}</th>
                    <th scope="col">
                      <div className="act-game-compare__game-head">
                        <GameThumbnail
                          iconUrl={comparison.a.iconUrl}
                          coverArtUrl={comparison.a.coverArtUrl}
                          steamAppId={comparison.a.steamAppId}
                          name={comparison.a.gameName}
                          className="act-game-compare__thumb"
                        />
                        <span className="act-game-compare__game-name">
                          {comparison.a.gameName}
                        </span>
                      </div>
                    </th>
                    <th scope="col">
                      <div className="act-game-compare__game-head">
                        <GameThumbnail
                          iconUrl={comparison.b.iconUrl}
                          coverArtUrl={comparison.b.coverArtUrl}
                          steamAppId={comparison.b.steamAppId}
                          name={comparison.b.gameName}
                          className="act-game-compare__thumb"
                        />
                        <span className="act-game-compare__game-name">
                          {comparison.b.gameName}
                        </span>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <th scope="row" className="act-game-compare__row-label">
                        {row.label}
                      </th>
                      <td>{row.a}</td>
                      <td>{row.b}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="act-modal__actions">
          <Button
            variant="primary"
            size="md"
            ref={doneFocus.ref}
            tabIndex={doneFocus.tabIndex}
            type="button"
            onClick={doneFocus.onClick}
          >
            {t("common.done")}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default GameComparisonModal;
