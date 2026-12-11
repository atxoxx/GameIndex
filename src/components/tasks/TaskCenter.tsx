import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import {
  Activity,
  CheckCheck,
  Copy,
  Eraser,
  ExternalLink,
  List,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatDateTime } from "../../utils/localeFormat";
import { playTabSound } from "../../utils/soundEffects";
import {
  areaLabel,
  taskCopyText,
  taskFacts,
  taskStatusLabel,
  taskStatusTone,
  taskTimeline,
} from "../../utils/entryDetail";
import {
  clearFinishedTasks,
  clearTaskHistory,
  removeTask,
  requestTaskCancel,
  retryTask,
  useRunningTaskCount,
  useTasks,
  type AppTask,
} from "../../state/taskStore";
import {
  EntryLedgerModal,
  type EntryLedgerAction,
  type EntryLedgerEntry,
} from "../notifications/EntryLedgerModal";

const EMPTY_TASKS: AppTask[] = [];
const EMPTY_LEDGER_ENTRIES: EntryLedgerEntry[] = [];

/**
 * Activity button + dropdown for background tasks.
 *
 * Mounted beside the notification bell and modelled on
 * `NotificationCenter`: the panel is an absolutely positioned dropdown inside
 * the top nav, opening focuses the panel, Escape closes and returns focus to
 * the trigger, an outside click closes without stealing focus, and Tab stays
 * inside while open. Rows reuse the notification panel's shell classes so both
 * popovers stay visually identical.
 *
 * The header's global "Details" button opens the ledger dialog: every task
 * with its facts, error, lifecycle timeline and actions (retry, dismiss, …).
 */
export default function TaskCenter() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const copyToClipboard = useCopyToClipboard();
  const navigate = useNavigate();
  const tasks = useTasks();
  const runningCount = useRunningTaskCount();
  const [open, setOpen] = useState(false);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // The ledger is portaled outside the panel; its clicks are not "outside".
  const ledgerOpenRef = useRef(false);
  ledgerOpenRef.current = ledgerOpen;

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    setLedgerOpen(false);
    buttonRef.current?.focus();
  }, []);

  const toggle = () => {
    if (!open) playTabSound();
    else setLedgerOpen(false);
    setOpen((current) => !current);
  };

  useEffect(() => {
    if (!open) return;

    // Focus the panel itself rather than the first button: the user opens it
    // for information, and the first Tab still lands on the header action.
    panelRef.current?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (ledgerOpenRef.current) return;
      // The ledger backdrop closes the ledger on mousedown itself, which
      // flips the ref before this listener runs — its clicks still are not
      // "outside" clicks for the panel.
      if ((event.target as Element | null)?.closest?.(".ui-drawer")) return;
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

  const hasFinished = useMemo(() => tasks.some((task) => isFinished(task.status)), [tasks]);
  // Active work first, then history; both keep the store's newest-first order.
  // Only materialized while a panel that renders the list is open: task
  // progress ticks re-render this centre constantly, and ordering the whole
  // list for a closed dropdown (and its closed ledger) is pure waste.
  const orderedTasks = useMemo<AppTask[]>(
    () =>
      open || ledgerOpen
        ? [
            ...tasks.filter((task) => !isFinished(task.status)),
            ...tasks.filter((task) => isFinished(task.status)),
          ]
        : EMPTY_TASKS,
    [tasks, open, ledgerOpen],
  );

  // One list for the whole activity feed; the dropdown rows stay compact.
  // Built only while the ledger is open (see EMPTY_TASKS rationale above).
  const ledgerEntries: EntryLedgerEntry[] = useMemo(() => {
    if (!ledgerOpen) return EMPTY_LEDGER_ENTRIES;
    return orderedTasks.map((task) => {
    const link = task.link;
    const actions: EntryLedgerAction[] = [
      {
        key: "copy",
        label: t("entryDetail.copy"),
        icon: <Copy size={12} aria-hidden="true" />,
        onClick: () => {
          void copyToClipboard(taskCopyText(task, t, language));
        },
      },
    ];

    if (link) {
      actions.push({
        key: "open",
        label: link.label,
        icon: <ExternalLink size={12} aria-hidden="true" />,
        onClick: () => {
          setLedgerOpen(false);
          navigate(link.to);
        },
      });
    }

    if (task.status === "failed" && task.retryable) {
      actions.push({
        key: "retry",
        label: t("entryDetail.retry"),
        icon: <RotateCcw size={12} aria-hidden="true" />,
        variant: "primary",
        onClick: () => {
          if (!retryTask(task.id)) {
            showToast(t("entryDetail.retryFailed"), "error");
          }
        },
      });
    }

    actions.push(
      {
        key: "clear-history",
        label: t("entryDetail.clearHistory"),
        icon: <Eraser size={12} aria-hidden="true" />,
        onClick: () => {
          clearTaskHistory(task.id);
          showToast(t("entryDetail.historyCleared"), "success");
        },
        disabled: (task.events?.length ?? 0) === 0,
      },
      {
        key: "dismiss",
        label: t("entryDetail.dismiss"),
        icon: <Trash2 size={12} aria-hidden="true" />,
        variant: "danger",
        onClick: () => removeTask(task.id),
        // Active work must stay visible and cancellable from the dropdown.
        disabled: !isFinished(task.status),
      },
    );

    return {
      id: task.id,
      eyebrow: areaLabel(task.area, t),
      title: task.title,
      description: task.detail,
      tone: taskStatusTone(task.status),
      toneLabel: taskStatusLabel(task.status, t),
      facts: taskFacts(task, t, language),
      timeline: taskTimeline(task, t),
      error: task.error,
      actions,
    };
    });
  }, [ledgerOpen, orderedTasks, t, language, copyToClipboard, navigate, showToast]);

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
            <div className="notifications-panel__header-actions">
              <button
                type="button"
                className="notifications-panel__clear"
                onClick={() => setLedgerOpen(true)}
                disabled={tasks.length === 0}
              >
                <List size={13} aria-hidden="true" />
                {t("entryDetail.details")}
              </button>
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

      <EntryLedgerModal
        open={ledgerOpen}
        onClose={() => setLedgerOpen(false)}
        title={t("entryDetail.taskTitle")}
        entries={ledgerEntries}
        emptyLabel={t("tasks.empty")}
      />
    </div>
  );
}

function isFinished(status: AppTask["status"]): boolean {
  return status === "done" || status === "failed" || status === "cancelled";
}

function TaskRowBase({ task, locale }: { task: AppTask; locale: string }) {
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

const TaskRow = memo(TaskRowBase);

function TaskProgressBase({ task }: { task: AppTask }) {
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

const TaskProgress = memo(TaskProgressBase);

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
