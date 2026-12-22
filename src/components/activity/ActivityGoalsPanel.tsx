import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  CalendarCheck,
  Flame,
  Gamepad2,
  Pencil,
  Plus,
  Target,
  Trash2,
  Trophy,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import {
  useActivityGoals,
  recordGoalHistory as persistGoalHistory,
} from "../../state/activityGoals";
import type { Game, GameSession } from "../../types/game";
import { formatPlayTime, gameDisplayName } from "../../types/game";
import {
  achievementsFromProgress,
  buildGoalProgress,
  goalHistoryDedupeKey,
  weeklyProgressFromGoals,
  type GoalProgressCard,
  type GoalUnit,
  type StreakUnit,
} from "../../utils/activity/goals";
import { parseLocalDayKey } from "../../utils/activity/range";
import { Button } from "../ui";
import { ActivityGoalRing } from "./ActivityGoalRing";
import "./activity-extras.css";

export interface ActivityGoalsPanelProps {
  sessions: GameSession[];
  games: Game[];
  /** Accepted for layout compatibility; goals are anchored to week/month. */
  range?: { startDate: string; endDate: string };
  onOpenGame?: (gameId: string) => void;
}

type GoalKind = "weekly" | "perGame" | "monthlyCompleted" | "streak";

interface GoalFormState {
  mode: "add" | "edit";
  kind: GoalKind;
  editId?: string;
  gameId: string;
  hours: string;
  deadline: string;
  monthly: string;
  streakUnit: StreakUnit;
  streakTarget: string;
  streakUnitTouched: boolean;
}

function formatHours(minutes: number): string {
  return (minutes / 60).toFixed(2).replace(/\.?0+$/, "");
}

function formatDayLabel(day: string, language: string): string {
  const parsed = parseLocalDayKey(day);
  if (!parsed) return day;
  return parsed.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
}

function formatMonthLabel(monthKey: string, language: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  if (!year || !month) return monthKey;
  return new Date(year, month - 1, 1).toLocaleDateString(language, {
    month: "long",
    year: "numeric",
  });
}

function unitKey(unit: GoalUnit, target: number): string {
  if (unit === "minutes") return formatPlayTime(target);
  if (unit === "games") return String(target);
  return `${target} ${unit}`;
}

/**
 * Expanded goals panel: weekly target (reusing the existing ring), per-game
 * playtime goals with optional deadlines, monthly completed-games target, a
 * daily/weekly streak target and a bounded achievement history. All data lives
 * in the versioned localStorage store (`src/state/activityGoals.ts`).
 */
export function ActivityGoalsPanel({
  sessions,
  games,
  onOpenGame,
}: ActivityGoalsPanelProps) {
  const { t, language } = useLanguage();
  const {
    goals,
    setWeeklyTarget,
    addPerGameGoal,
    updatePerGameGoal,
    removePerGameGoal,
    setMonthlyCompletedTarget,
    setStreakTarget,
    clearGoalHistory,
  } = useActivityGoals();

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => {
      if (typeof document === "undefined" || !document.hidden) setNow(new Date());
    };
    const timer = window.setInterval(refresh, 60_000);
    if (typeof document === "undefined") {
      return () => window.clearInterval(timer);
    }
    const onVisibility = () => {
      if (!document.hidden) setNow(new Date());
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const cards = useMemo(
    () => buildGoalProgress(goals, sessions, games, now),
    [goals, sessions, games, now],
  );
  const weeklyCard = useMemo(
    () => cards.find((card) => card.kind === "weekly") ?? null,
    [cards],
  );
  const otherCards = useMemo(
    () => cards.filter((card) => card.kind !== "weekly"),
    [cards],
  );
  const weeklyProgress = useMemo(() => {
    if (!weeklyCard) return weeklyProgressFromGoals(goals, sessions, now);
    const minutes = weeklyCard.current;
    const target = weeklyCard.target;
    return {
      targetMin: target,
      minutes,
      remainingMin: Math.max(0, target - minutes),
      percent: weeklyCard.percent,
      reached: weeklyCard.reached,
    };
  }, [weeklyCard, goals, sessions, now]);
  const achievements = useMemo(() => achievementsFromProgress(cards), [cards]);
  const recordedHistoryKeys = useMemo(
    () => new Set(goals.history.map(goalHistoryDedupeKey)),
    [goals.history],
  );
  useEffect(() => {
    if (achievements.length === 0) return;
    // The minute ticker recomputes `cards` (and therefore `achievements`) with
    // fresh `achievedAt` timestamps; skip persistence when every reached goal
    // is already in the bounded history log.
    const hasPending = achievements.some(
      (achievement) => !recordedHistoryKeys.has(goalHistoryDedupeKey(achievement)),
    );
    if (!hasPending) return;
    persistGoalHistory(achievements);
  }, [achievements, recordedHistoryKeys]);

  const sortedGames = useMemo(
    () =>
      [...games].sort((a, b) =>
        gameDisplayName(a).localeCompare(gameDisplayName(b), language, { sensitivity: "base" }),
      ),
    [games, language],
  );
  const gameById = useMemo(() => new Map(games.map((game) => [game.id, game])), [games]);

  const [form, setForm] = useState<GoalFormState | null>(null);
  const [historyLimit, setHistoryLimit] = useState(6);
  const formId = useId();

  const openAddForm = () => {
    const preferred: GoalKind = sortedGames.length > 0 ? "perGame" : "weekly";
    setForm({
      mode: "add",
      kind: preferred,
      gameId: sortedGames[0]?.id ?? "",
      hours: preferred === "weekly" ? "10" : "10",
      deadline: "",
      monthly: "2",
      streakUnit: goals.streakTarget.unit,
      streakTarget: String(goals.streakTarget.target > 0 ? goals.streakTarget.target : 7),
      streakUnitTouched: false,
    });
  };

  const openEditForm = (card: GoalProgressCard) => {
    if (card.kind === "perGame") {
      const goal = goals.perGame.find((entry) => entry.id === card.goalId);
      if (!goal) return;
      setForm({
        mode: "edit",
        kind: "perGame",
        editId: goal.id,
        gameId: goal.gameId,
        hours: formatHours(goal.targetMinutes),
        deadline: goal.deadline ?? "",
        monthly: "2",
        streakUnit: goals.streakTarget.unit,
        streakTarget: "7",
        streakUnitTouched: false,
      });
    } else if (card.kind === "monthlyCompleted") {
      setForm({
        mode: "edit",
        kind: "monthlyCompleted",
        gameId: sortedGames[0]?.id ?? "",
        hours: "10",
        deadline: "",
        monthly: String(goals.monthlyCompletedTarget),
        streakUnit: goals.streakTarget.unit,
        streakTarget: "7",
        streakUnitTouched: false,
      });
    } else if (card.kind === "streak") {
      setForm({
        mode: "edit",
        kind: "streak",
        gameId: sortedGames[0]?.id ?? "",
        hours: "10",
        deadline: "",
        monthly: "2",
        streakUnit: goals.streakTarget.unit,
        streakTarget: String(goals.streakTarget.target),
        streakUnitTouched: false,
      });
    } else {
      setForm({
        mode: "edit",
        kind: "weekly",
        gameId: sortedGames[0]?.id ?? "",
        hours: formatHours(goals.weeklyTargetMin || 600),
        deadline: "",
        monthly: "2",
        streakUnit: goals.streakTarget.unit,
        streakTarget: "7",
        streakUnitTouched: false,
      });
    }
  };

  const canSubmit = (() => {
    if (!form) return false;
    if (form.kind === "weekly" || form.kind === "perGame") {
      const hours = Number(form.hours);
      if (!Number.isFinite(hours) || hours <= 0) return false;
      if (form.kind === "perGame" && !form.gameId) return false;
      return true;
    }
    if (form.kind === "monthlyCompleted") {
      const value = Number(form.monthly);
      return Number.isFinite(value) && value >= 1;
    }
    const value = Number(form.streakTarget);
    return Number.isFinite(value) && value >= 1;
  })();

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!form || !canSubmit) return;
    if (form.kind === "weekly") {
      setWeeklyTarget(Math.round(Number(form.hours) * 60));
    } else if (form.kind === "perGame") {
      const minutes = Math.round(Number(form.hours) * 60);
      const deadline = form.deadline || undefined;
      if (form.mode === "edit" && form.editId) {
        updatePerGameGoal(form.editId, {
          targetMinutes: minutes,
          deadline: deadline ?? null,
        });
      } else {
        const game = gameById.get(form.gameId);
        addPerGameGoal({
          gameId: form.gameId,
          gameName: game ? gameDisplayName(game) : undefined,
          targetMinutes: minutes,
          deadline,
        });
      }
    } else if (form.kind === "monthlyCompleted") {
      setMonthlyCompletedTarget(Math.round(Number(form.monthly)));
    } else {
      setStreakTarget(form.streakUnit, Math.round(Number(form.streakTarget)));
    }
    setForm(null);
  };

  const removeCard = (card: GoalProgressCard) => {
    if (card.kind === "perGame" && card.goalId) removePerGameGoal(card.goalId);
    else if (card.kind === "monthlyCompleted") setMonthlyCompletedTarget(0);
    else if (card.kind === "streak") setStreakTarget(goals.streakTarget.unit, 0);
    else if (card.kind === "weekly") setWeeklyTarget(0);
  };

  const visibleHistory = goals.history.slice(0, historyLimit);
  const activeCount = cards.length;

  return (
    <section className="activity-goals-panel" aria-labelledby="activity-goals-title">
      <header className="activity-goals-panel__head">
        <div className="activity-goals-panel__heading">
          <span className="activity-goals-panel__eyebrow">{t("activityGoals.eyebrow")}</span>
          <h2 className="activity-goals-panel__title" id="activity-goals-title">
            <Target size={17} aria-hidden="true" />
            {t("activityGoals.title")}
          </h2>
          <p className="activity-goals-panel__desc">{t("activityGoals.subtitle")}</p>
        </div>
        <Button
          variant="primary"
          size="sm"
          leftIcon={<Plus size={14} />}
          onClick={() => (form ? setForm(null) : openAddForm())}
          aria-expanded={form !== null}
        >
          {t("activityGoals.addGoal")}
        </Button>
      </header>

      {form && (
        <form className="activity-goals-form" onSubmit={handleSubmit} aria-label={t("activityGoals.formLabel")}>
          <div className="activity-goals-form__row">
            <label className="activity-goals-field" htmlFor={`${formId}-kind`}>
              <span>{t("activityGoals.form.kind")}</span>
              <select
                id={`${formId}-kind`}
                value={form.kind}
                onChange={(event) => {
                  const kind = event.target.value as GoalKind;
                  setForm((previous) =>
                    previous ? { ...previous, kind, editId: undefined, mode: "add" } : previous,
                  );
                }}
              >
                <option value="weekly">{t("activityGoals.kind.weekly")}</option>
                <option value="perGame">{t("activityGoals.kind.perGame")}</option>
                <option value="monthlyCompleted">{t("activityGoals.kind.monthlyCompleted")}</option>
                <option value="streak">{t("activityGoals.kind.streak")}</option>
              </select>
            </label>

            {form.kind === "weekly" && (
              <label className="activity-goals-field" htmlFor={`${formId}-hours`}>
                <span>{t("activityGoals.form.weeklyHours")}</span>
                <input
                  id={`${formId}-hours`}
                  type="number"
                  min={0.5}
                  max={168}
                  step={0.5}
                  value={form.hours}
                  onChange={(event) =>
                    setForm((previous) => (previous ? { ...previous, hours: event.target.value } : previous))
                  }
                  required
                />
              </label>
            )}

            {form.kind === "perGame" && (
              <>
                <label className="activity-goals-field" htmlFor={`${formId}-game`}>
                  <span>{t("activityGoals.form.game")}</span>
                  <select
                    id={`${formId}-game`}
                    value={form.gameId}
                    disabled={form.mode === "edit"}
                    onChange={(event) =>
                      setForm((previous) =>
                        previous ? { ...previous, gameId: event.target.value } : previous,
                      )
                    }
                    required
                  >
                    {form.mode === "add" && !form.gameId && (
                      <option value="">{t("activityGoals.form.selectGame")}</option>
                    )}
                    {form.mode === "edit" && form.gameId && !sortedGames.some((game) => game.id === form.gameId) && (
                      <option value={form.gameId}>
                        {goals.perGame.find((goal) => goal.id === form.editId)?.gameName ?? form.gameId}
                      </option>
                    )}
                    {sortedGames.map((game) => (
                      <option key={game.id} value={game.id}>
                        {gameDisplayName(game)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="activity-goals-field" htmlFor={`${formId}-hours`}>
                  <span>{t("activityGoals.form.targetHours")}</span>
                  <input
                    id={`${formId}-hours`}
                    type="number"
                    min={0.25}
                    max={1666}
                    step={0.25}
                    value={form.hours}
                    onChange={(event) =>
                      setForm((previous) => (previous ? { ...previous, hours: event.target.value } : previous))
                    }
                    required
                  />
                </label>
                <label className="activity-goals-field" htmlFor={`${formId}-deadline`}>
                  <span>{t("activityGoals.form.deadline")}</span>
                  <input
                    id={`${formId}-deadline`}
                    type="date"
                    value={form.deadline}
                    onChange={(event) =>
                      setForm((previous) =>
                        previous ? { ...previous, deadline: event.target.value } : previous,
                      )
                    }
                  />
                </label>
              </>
            )}

            {form.kind === "monthlyCompleted" && (
              <label className="activity-goals-field" htmlFor={`${formId}-count`}>
                <span>{t("activityGoals.form.monthlyCount")}</span>
                <input
                  id={`${formId}-count`}
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={form.monthly}
                  onChange={(event) =>
                    setForm((previous) => (previous ? { ...previous, monthly: event.target.value } : previous))
                  }
                  required
                />
              </label>
            )}

            {form.kind === "streak" && (
              <>
                <label className="activity-goals-field" htmlFor={`${formId}-unit`}>
                  <span>{t("activityGoals.form.streakUnit")}</span>
                  <select
                    id={`${formId}-unit`}
                    value={form.streakUnit}
                    onChange={(event) => {
                      const unit = event.target.value as StreakUnit;
                      setForm((previous) =>
                        previous
                          ? {
                              ...previous,
                              streakUnit: unit,
                              streakTarget: previous.streakUnitTouched
                                ? previous.streakTarget
                                : unit === "weekly"
                                  ? "4"
                                  : "7",
                              streakUnitTouched: true,
                            }
                          : previous,
                      );
                    }}
                  >
                    <option value="daily">{t("activityGoals.streak.daily")}</option>
                    <option value="weekly">{t("activityGoals.streak.weekly")}</option>
                  </select>
                </label>
                <label className="activity-goals-field" htmlFor={`${formId}-streak`}>
                  <span>
                    {form.streakUnit === "weekly"
                      ? t("activityGoals.form.streakWeeks")
                      : t("activityGoals.form.streakDays")}
                  </span>
                  <input
                    id={`${formId}-streak`}
                    type="number"
                    min={1}
                    max={365}
                    step={1}
                    value={form.streakTarget}
                    onChange={(event) =>
                      setForm((previous) =>
                        previous
                          ? { ...previous, streakTarget: event.target.value, streakUnitTouched: true }
                          : previous,
                      )
                    }
                    required
                  />
                </label>
              </>
            )}
          </div>
          {form.kind === "perGame" && form.mode === "add" && sortedGames.length === 0 && (
            <p className="activity-goals-form__hint">{t("activityGoals.form.noGames")}</p>
          )}
          {form.kind === "perGame" && (
            <p className="activity-goals-form__hint">{t("activityGoals.form.perGameHint")}</p>
          )}
          <div className="activity-goals-form__actions">
            <Button variant="ghost" size="sm" onClick={() => setForm(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" size="sm" type="submit" disabled={!canSubmit}>
              {form.mode === "edit" ? t("activityGoals.form.save") : t("activityGoals.form.add")}
            </Button>
          </div>
        </form>
      )}

      {activeCount === 0 && !form ? (
        <div className="activity-goals-empty">
          <span className="activity-goals-empty__icon" aria-hidden="true">
            <Trophy size={22} />
          </span>
          <h3 className="activity-goals-empty__title">{t("activityGoals.empty.title")}</h3>
          <p className="activity-goals-empty__hint">{t("activityGoals.empty.hint")}</p>
          <div className="activity-goals-empty__actions">
            <ActivityGoalRing
              progress={weeklyProgress}
              setTarget={setWeeklyTarget}
              clear={() => setWeeklyTarget(0)}
            />
            <Button variant="secondary" size="sm" leftIcon={<Plus size={14} />} onClick={openAddForm}>
              {t("activityGoals.addGoal")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="activity-goals-grid">
          <div className="activity-goals-card activity-goals-card--weekly">
            <div className="activity-goals-card__ring">
              <ActivityGoalRing
                progress={weeklyProgress}
                setTarget={setWeeklyTarget}
                clear={() => setWeeklyTarget(0)}
              />
            </div>
            {weeklyCard && (
              <div className="activity-goals-card__meta">
                <span className="activity-goals-card__tag">{t("activityGoals.kind.weekly")}</span>
                <span className="activity-goals-card__value">
                  {formatPlayTime(weeklyCard.current)} / {formatPlayTime(weeklyCard.target)}
                </span>
                <span className="activity-goals-card__hint">
                  {weeklyCard.reached
                    ? t("activityGoals.reached")
                    : t("activityGoals.weeklyHint", {
                        time: formatPlayTime(Math.max(0, weeklyCard.target - weeklyCard.current)),
                      })}
                </span>
              </div>
            )}
          </div>

          {otherCards.map((card) => {
            const title =
              card.kind === "perGame"
                ? card.gameName || gameById.get(card.gameId ?? "")?.name || card.gameId || ""
                : card.kind === "monthlyCompleted"
                  ? t("activityGoals.kind.monthlyCompleted")
                  : t("activityGoals.kind.streak");
            const icon =
              card.kind === "perGame" ? (
                <Gamepad2 size={16} aria-hidden="true" />
              ) : card.kind === "monthlyCompleted" ? (
                <CalendarCheck size={16} aria-hidden="true" />
              ) : (
                <Flame size={16} aria-hidden="true" />
              );
            const periodText =
              card.kind === "monthlyCompleted"
                ? formatMonthLabel(card.periodKey, language)
                : card.kind === "perGame" && card.deadline
                  ? t("activityGoals.deadline", { date: formatDayLabel(card.deadline, language) })
                  : card.kind === "streak"
                    ? card.unit === "weeks"
                      ? t("activityGoals.streak.weekly")
                      : t("activityGoals.streak.daily")
                    : null;
            return (
              <article
                key={card.id}
                className={`activity-goals-card${card.reached ? " is-reached" : ""}${card.overdue ? " is-overdue" : ""}`}
              >
                <header className="activity-goals-card__head">
                  <span className="activity-goals-card__icon" aria-hidden="true">
                    {icon}
                  </span>
                  <div className="activity-goals-card__titles">
                    {card.kind === "perGame" && card.gameId && onOpenGame ? (
                      <button
                        type="button"
                        className="activity-goals-card__title-btn"
                        onClick={() => onOpenGame(card.gameId!)}
                      >
                        {title}
                      </button>
                    ) : (
                      <h3 className="activity-goals-card__title">{title}</h3>
                    )}
                    {periodText && <span className="activity-goals-card__period">{periodText}</span>}
                  </div>
                  <div className="activity-goals-card__actions">
                    {card.kind !== "weekly" && (
                      <>
                        <button
                          type="button"
                          className="activity-goals-icon-btn"
                          aria-label={t("activityGoals.editGoal", { goal: title })}
                          title={t("common.edit")}
                          onClick={() => openEditForm(card)}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          className="activity-goals-icon-btn activity-goals-icon-btn--danger"
                          aria-label={t("activityGoals.removeGoal", { goal: title })}
                          title={t("activityGoals.remove")}
                          onClick={() => removeCard(card)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </header>

                <div className="activity-goals-card__progress">
                  <div
                    className="activity-goals-card__bar"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={card.percent}
                    aria-label={title}
                  >
                    <span
                      className="activity-goals-card__bar-fill"
                      style={{ width: `${card.percent}%` }}
                    />
                  </div>
                  <div className="activity-goals-card__figures">
                    <span className="activity-goals-card__value">
                      {card.unit === "minutes"
                        ? `${formatPlayTime(card.current)} / ${formatPlayTime(card.target)}`
                        : `${card.current} / ${unitKey(card.unit, card.target)}`}
                    </span>
                    <span className="activity-goals-card__percent">
                      {card.reached ? t("activityGoals.reached") : `${card.percent}%`}
                    </span>
                  </div>
                  {card.overdue ? (
                    <span className="activity-goals-card__overdue">
                      {t("activityGoals.overdue")}
                    </span>
                  ) : card.kind === "perGame" ? (
                    <span className="activity-goals-card__hint">
                      {t("activityGoals.perGameHint")}
                    </span>
                  ) : card.kind === "monthlyCompleted" ? (
                    <span className="activity-goals-card__hint">
                      {t("activityGoals.monthlyHint")}
                    </span>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="activity-goals-history">
        <header className="activity-goals-history__head">
          <h3 className="activity-goals-history__title">
            {t("activityGoals.history.title")}
            {goals.history.length > 0 && (
              <span className="activity-goals-history__count">{goals.history.length}</span>
            )}
          </h3>
          {goals.history.length > 0 && (
            <Button variant="ghost" size="sm" onClick={clearGoalHistory}>
              {t("activityGoals.history.clear")}
            </Button>
          )}
        </header>
        {goals.history.length === 0 ? (
          <p className="activity-goals-history__empty">{t("activityGoals.history.empty")}</p>
        ) : (
          <>
            <ol className="activity-goals-history__list">
              {visibleHistory.map((entry) => {
                let text: string;
                if (entry.kind === "weekly") {
                  text = t("activityGoals.history.weekly", {
                    target: formatPlayTime(entry.target),
                    achieved: formatPlayTime(entry.achieved),
                  });
                } else if (entry.kind === "perGame") {
                  text = t("activityGoals.history.perGame", {
                    game: entry.gameName || entry.gameId || "—",
                    target: formatPlayTime(entry.target),
                  });
                } else if (entry.kind === "monthlyCompleted") {
                  text = t("activityGoals.history.monthly", {
                    count: entry.target,
                    month: formatMonthLabel(entry.periodKey, language),
                  });
                } else {
                  text =
                    entry.unit === "weeks"
                      ? t("activityGoals.history.streakWeekly", { target: entry.target })
                      : t("activityGoals.history.streakDaily", { target: entry.target });
                }
                return (
                  <li key={entry.id} className="activity-goals-history__item">
                    <span className="activity-goals-history__badge" aria-hidden="true">
                      <Trophy size={12} />
                    </span>
                    <span className="activity-goals-history__text">{text}</span>
                    <time
                      className="activity-goals-history__time"
                      dateTime={new Date(entry.achievedAt).toISOString()}
                    >
                      {new Date(entry.achievedAt).toLocaleDateString(language, {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </time>
                  </li>
                );
              })}
            </ol>
            {goals.history.length > historyLimit && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setHistoryLimit((value) => value + 12)}
              >
                {t("activityGoals.history.showMore")}
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
