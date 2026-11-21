import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Activity, CheckCheck, X } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { formatDateTime } from "../../utils/localeFormat";
import { playTabSound } from "../../utils/soundEffects";
import {
  clearFinishedTasks,
  requestTaskCancel,
  useRunningTaskCount,
  useTasks,
  type AppTask,
} from "../../state/taskStore";

/**
 * Activity button + dropdown for background tasks.
 *
 * Mounted beside the notification bell and modelled on
 * `NotificationCenter`: the panel is an absolutely positioned dropdown inside
 * the top nav, opening focuses the panel, Escape closes and returns focus to
 * the trigger, an outside click closes without stealing focus, and Tab stays
 * inside while open. Rows reuse the notification panel's shell classes so both
 * popovers stay visually identical.
 */
export default function TaskCenter() {
  const { t, language } = useLanguage();
  const tasks = useTasks();
  const runningCount = useRunningTaskCount();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  const toggle = () => {
    if (!open) playTabSound();
    setOpen((current) => !current);
  };

  useEffect(() => {
    if (!open) return;

    // Focus the panel itself rather than the first button: the user opens it
    // for information, and the first Tab still lands on the header action.
    panelRef.current?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeAndRestoreFocus();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;

      const focusable = panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey) {
        if (document.activeElement === first || document.activeElement === panel) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closeAndRestoreFocus]);

  const hasFinished = tasks.some((task) => isFinished(task.status));
  // Active work first, then history; both keep the store's newest-first order.
  const orderedTasks = [
    ...tasks.filter((task) => !isFinished(task.status)),
    ...tasks.filter((task) => isFinished(task.status)),
  ];

  return (
    <div ref={containerRef} className={`task-center${open ? " is-open" : ""}`}>
      <button
        ref={buttonRef}
        type="button"
        className="topnav-btn task-center__trigger"
        onClick={toggle}
        aria-label={t("tasks.open")}
        title={t("tasks.open")}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
      >
        <Activity aria-hidden="true" />
        {runningCount > 0 && (
          <span className="task-center__badge" aria-hidden="true">
            {runningCount > 99 ? "99+" : runningCount}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          className="notifications-panel"
          role="dialog"
          aria-label={t("tasks.title")}
          tabIndex={-1}
        >
          <div className="notifications-panel__header">
            <h2 className="notifications-panel__title">{t("tasks.title")}</h2>
            <button
              type="button"
              className="notifications-panel__clear"
              onClick={clearFinishedTasks}
              disabled={!hasFinished}
            >
              <CheckCheck size={13} aria-hidden="true" />
              {t("tasks.clearFinished")}
            </button>
          </div>

          {tasks.length === 0 ? (
            <p className="notifications-panel__empty">{t("tasks.empty")}</p>
          ) : (
            <ul className="notifications-panel__list">
              {orderedTasks.map((task) => (
                <TaskRow key={task.id} task={task} locale={language} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function isFinished(status: AppTask["status"]): boolean {
  return status === "done" || status === "failed" || status === "cancelled";
}

function TaskRow({ task, locale }: { task: AppTask; locale: string }) {
  const { t } = useLanguage();
  const active = !isFinished(task.status);
  const time = formatDateTime(task.finishedAt ?? task.startedAt, locale);

  return (
    <li
      className="notifications-panel__item task-row"
      data-status={task.status}
    >
      <span className="notifications-panel__tone" aria-hidden="true" />
      <div className="notifications-panel__body">
        <div className="task-row__head">
          <p className="notifications-panel__message task-row__title">{task.title}</p>
          {!active && (
            <span className="task-row__state">{statusLabel(task.status, t)}</span>
          )}
        </div>

        {task.detail && <p className="task-row__detail">{task.detail}</p>}

        {active && <TaskProgress task={task} />}

        {task.error && <p className="task-row__error">{task.error}</p>}

        <div className="task-row__footer">
          <time
            className="notifications-panel__time"
            dateTime={new Date(task.finishedAt ?? task.startedAt).toISOString()}
          >
            {time}
          </time>

          {active && task.total > 0 && (
            <span className="task-row__count">
              {Math.min(task.completed, task.total)} / {task.total}
            </span>
          )}

          {active && task.cancellable && (
            <button
              type="button"
              className="task-row__cancel"
              onClick={() => requestTaskCancel(task.id)}
              disabled={task.status === "cancelling"}
            >
              <X size={12} aria-hidden="true" />
              {task.status === "cancelling" ? t("tasks.cancelling") : t("tasks.cancel")}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function TaskProgress({ task }: { task: AppTask }) {
  const indeterminate = task.total <= 0;
  const percent = indeterminate
    ? 0
    : Math.round((Math.min(task.completed, task.total) / task.total) * 100);

  return (
    <div
      className="task-row__progress"
      data-indeterminate={indeterminate ? "" : undefined}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={indeterminate ? undefined : task.total}
      aria-valuenow={indeterminate ? undefined : Math.min(task.completed, task.total)}
    >
      <span
        className="task-row__progress-fill"
        style={
          indeterminate
            ? undefined
            : ({ width: `${percent}%` } as CSSProperties)
        }
      />
    </div>
  );
}

function statusLabel(status: AppTask["status"], t: (key: string) => string): string {
  switch (status) {
    case "done":
      return t("tasks.done");
    case "failed":
      return t("tasks.failed");
    default:
      return t("tasks.cancelled");
  }
}
