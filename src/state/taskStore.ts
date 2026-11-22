import { useSyncExternalStore } from "react";

/**
 * App-wide background task centre.
 *
 * Some work has no page of its own: store library syncs run on a timer, and
 * metadata/import jobs may outlive the view that started them. This module
 * keeps one in-memory list of those operations so the top nav can show what is
 * running, how far along it is, and whether it finished or failed — without
 * every producer growing its own progress UI.
 *
 * Tasks are deliberately *not* persisted. A task describes something this
 * process is doing right now; after a restart it is stale by definition, and a
 * resurrected "running" row with no producer would be impossible to clear.
 * Finished rows are capped so a long session cannot grow the list forever.
 *
 * The store is module-level, shared through `useSyncExternalStore` (same
 * pattern as `notificationStore`) — callers need no Provider. Producers hold a
 * `TaskHandle` and drive it; the UI reads snapshots and can request a cancel
 * through `requestTaskCancel`.
 */

export type TaskStatus = "running" | "cancelling" | "done" | "failed" | "cancelled";

/** A lifecycle beat recorded for the detail modal's timeline. */
export type TaskEventKind =
  | "started"
  | "progress"
  | "completed"
  | "failed"
  | "cancelled"
  | "cancel-requested"
  | "retry";

export interface TaskEvent {
  /** Unix milliseconds. */
  at: number;
  kind: TaskEventKind;
  /** Current item / phase at that moment, when there was one. */
  detail?: string;
  completed?: number;
  total?: number;
}

/** Optional in-app destination the detail modal can jump to. */
export interface TaskLink {
  /** Router path, e.g. "/emulators". */
  to: string;
  /** Already localized button label. */
  label: string;
}

export interface AppTask {
  id: string;
  /** Feature bucket: "store-sync" | "metadata" | "import" | "emulators" | … */
  area: string;
  /** Already localized by the caller. */
  title: string;
  /** Current item / phase. */
  detail?: string;
  completed: number;
  /** 0 = indeterminate. */
  total: number;
  status: TaskStatus;
  cancellable: boolean;
  startedAt: number;
  finishedAt?: number;
  error?: string;
  /** Optional destination offered by the detail modal. */
  link?: TaskLink;
  /** True when the producer registered a way to run the work again. */
  retryable?: boolean;
  /** Bounded lifecycle timeline, oldest first. */
  events?: TaskEvent[];
}

export interface TaskHandle {
  readonly id: string;
  update(patch: Partial<Pick<AppTask, "title" | "detail" | "completed" | "total">>): void;
  complete(detail?: string): void;
  fail(error: string): void;
  cancel(detail?: string): void;
}

export interface StartTaskInput {
  area: string;
  title: string;
  detail?: string;
  /** 0 (or omitted) means the task has no measurable total. */
  total?: number;
  cancellable?: boolean;
  onCancel?: () => void;
  /** Restarts the same work after a failure; enables the modal's Retry. */
  onRetry?: () => void;
  /** Optional destination offered by the detail modal. */
  link?: TaskLink;
}

/** How many terminal rows stay available in the panel. */
export const MAX_FINISHED_TASKS = 30;

/**
 * Timeline cap per task. Progress ticks are plentiful, so the store records
 * them on meaningful changes only and keeps a bounded tail.
 */
export const MAX_TASK_EVENTS = 40;

const MAX_AREA_LENGTH = 64;
const MAX_TITLE_LENGTH = 160;
const MAX_DETAIL_LENGTH = 240;
const MAX_ERROR_LENGTH = 500;
const MAX_LINK_ROUTE_LENGTH = 512;
const MAX_LINK_LABEL_LENGTH = 64;

/** Stable empty snapshot for the server/initial render. */
const EMPTY_TASKS: AppTask[] = [];

/**
 * Newest-started first. Terminal tasks stay where they were inserted; the
 * panel partitions running rows above finished ones when it renders.
 */
let tasks: AppTask[] = [];
let nextId = 1;

const listeners = new Set<() => void>();
/** Cancel callbacks live beside (not inside) the task so snapshots stay data. */
const cancelHandlers = new Map<string, () => void>();
/** Retry callbacks are kept the same way; only failed rows can use them. */
const retryHandlers = new Map<string, () => void>();

function isTerminal(status: TaskStatus): boolean {
  return status !== "running" && status !== "cancelling";
}

function isActive(task: AppTask): boolean {
  return !isTerminal(task.status);
}

function notify(): void {
  // Copy first: a listener that unsubscribes (or starts a task) during the
  // notification must not skip the listeners after it.
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AppTask[] {
  return tasks;
}

function getEmptySnapshot(): AppTask[] {
  return EMPTY_TASKS;
}

/** Trim and bound a user-facing string; blank becomes `undefined`. */
function normalizeText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
}

/** Numbers arrive from progress events and callers, so reject garbage. */
function normalizeCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}

/** Keep the bar honest: a task never reports more done than its total. */
function clampCompleted(completed: number, total: number): number {
  return total > 0 ? Math.min(completed, total) : completed;
}

/** Validate an optional navigation target; anything unusable is dropped. */
function normalizeLink(value: unknown): TaskLink | null {
  if (!value || typeof value !== "object") return null;
  const { to, label } = value as { to?: unknown; label?: unknown };
  if (typeof to !== "string" || typeof label !== "string") return null;
  const route = to.trim();
  const text = label.trim();
  if (!route.startsWith("/") || !text) return null;
  return {
    to: route.slice(0, MAX_LINK_ROUTE_LENGTH),
    label: text.slice(0, MAX_LINK_LABEL_LENGTH),
  };
}

/** Append to a bounded, oldest-first timeline. */
function appendEvent(events: TaskEvent[] | undefined, event: TaskEvent): TaskEvent[] {
  return [...(events ?? []), event].slice(-MAX_TASK_EVENTS);
}

/** Ten coarse buckets: enough story for the modal without a row per tick. */
function progressBucket(completed: number, total: number): number {
  if (total <= 0) return -1;
  return Math.floor((Math.min(completed, total) / total) * 10);
}

/**
 * Progress events arrive per item (hundreds of times for a library sync).
 * Record one only when the task crosses a 10% step: the current-item detail at
 * that point is what makes the timeline readable, and the bounded tail never
 * turns into a log per file.
 */
function shouldRecordProgress(
  task: AppTask,
  next: { completed: number; total: number; detail?: string },
): boolean {
  const last = [...(task.events ?? [])].reverse().find((event) => event.kind === "progress");
  if (!last) return true;
  return (
    progressBucket(last.completed ?? 0, last.total ?? 0) !==
    progressBucket(next.completed, next.total)
  );
}

/** Bound the finished history without ever dropping an active task. */
function pruneFinished(): void {
  const finished = tasks
    .filter((task) => isTerminal(task.status))
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  if (finished.length <= MAX_FINISHED_TASKS) return;

  const keep = new Set(finished.slice(0, MAX_FINISHED_TASKS).map((task) => task.id));
  const keptIds = new Set(
    tasks.filter((task) => isActive(task) || keep.has(task.id)).map((task) => task.id),
  );
  for (const id of [...retryHandlers.keys()]) {
    if (!keptIds.has(id)) retryHandlers.delete(id);
  }
  tasks = tasks.filter((task) => keptIds.has(task.id));
}

function createHandle(id: string): TaskHandle {
  return {
    id,
    update(patch) {
      updateTask(id, patch);
    },
    complete(detail) {
      finishTask(id, "done", detail);
    },
    fail(error) {
      finishTask(id, "failed", undefined, error);
    },
    cancel(detail) {
      finishTask(id, "cancelled", detail);
    },
  };
}

function updateTask(
  id: string,
  patch: Partial<Pick<AppTask, "title" | "detail" | "completed" | "total">>,
): void {
  const index = tasks.findIndex((task) => task.id === id);
  if (index === -1) return;
  const task = tasks[index];
  // A finished task's row is history; late progress events must not reopen it.
  if (isTerminal(task.status)) return;

  let total = task.total;
  let completed = task.completed;
  if (patch.total !== undefined) {
    const value = normalizeCount(patch.total);
    if (value !== null) total = value;
  }
  if (patch.completed !== undefined) {
    const value = normalizeCount(patch.completed);
    if (value !== null) completed = value;
  }

  const next: AppTask = {
    ...task,
    title:
      "title" in patch
        ? normalizeText(patch.title, MAX_TITLE_LENGTH) ?? task.title
        : task.title,
    completed: clampCompleted(completed, total),
    total,
  };

  if ("detail" in patch) {
    const detail = normalizeText(patch.detail, MAX_DETAIL_LENGTH);
    if (detail) next.detail = detail;
    else delete next.detail;
  }

  if (shouldRecordProgress(task, next)) {
    next.events = appendEvent(next.events, {
      at: Date.now(),
      kind: "progress",
      completed: next.completed,
      total: next.total,
      ...(next.detail ? { detail: next.detail } : {}),
    });
  }

  // Producers report per item (a library sync emits hundreds of ticks), and
  // every write here notifies the whole activity centre — including the nav
  // badge's O(n) recount. Skip the store write and the notification when
  // nothing the row displays actually changed.
  if (
    next.title === task.title &&
    next.completed === task.completed &&
    next.total === task.total &&
    next.detail === task.detail &&
    next.events === task.events
  ) {
    return;
  }

  tasks = tasks.map((item, itemIndex) => (itemIndex === index ? next : item));
  notify();
}

function finishTask(
  id: string,
  status: Extract<TaskStatus, "done" | "failed" | "cancelled">,
  detail?: string,
  error?: string,
): void {
  const index = tasks.findIndex((task) => task.id === id);
  if (index === -1) return;
  const task = tasks[index];
  // Only the first terminal transition wins; late `fail`/`cancel` calls are
  // routine when a producer unwinds after the user already cancelled.
  if (isTerminal(task.status)) return;

  const detailText = normalizeText(detail, MAX_DETAIL_LENGTH);
  const errorText = normalizeText(error, MAX_ERROR_LENGTH);

  const next: AppTask = {
    ...task,
    status,
    // A completed job is fully done even if progress events lagged behind.
    completed: status === "done" && task.total > 0 ? task.total : task.completed,
    finishedAt: Date.now(),
  };

  if (detailText) next.detail = detailText;
  if (status === "failed") {
    if (errorText) next.error = errorText;
    else delete next.error;
  }

  next.events = appendEvent(next.events, {
    at: next.finishedAt ?? Date.now(),
    kind: status === "done" ? "completed" : status,
    ...(detailText ? { detail: detailText } : {}),
    completed: next.completed,
    total: next.total,
  });

  tasks = tasks.map((item, itemIndex) => (itemIndex === index ? next : item));
  cancelHandlers.delete(id);
  // Retry is only meaningful for a failed run; a finished one has none.
  if (status !== "failed") retryHandlers.delete(id);
  pruneFinished();
  notify();
}

/** Register a background task and return the handle that drives it. */
export function startTask(input: StartTaskInput): TaskHandle {
  const area = normalizeText(input.area, MAX_AREA_LENGTH) ?? "general";
  const title = normalizeText(input.title, MAX_TITLE_LENGTH) ?? area;
  const detail = normalizeText(input.detail, MAX_DETAIL_LENGTH);
  const total = normalizeCount(input.total) ?? 0;
  const startedAt = Date.now();
  const id = `task-${startedAt.toString(36)}-${nextId++}`;

  const task: AppTask = {
    id,
    area,
    title,
    completed: 0,
    total,
    status: "running",
    cancellable: input.cancellable === true,
    startedAt,
    events: [{ at: startedAt, kind: "started", ...(detail ? { detail } : {}) }],
  };
  if (detail) task.detail = detail;
  const link = normalizeLink(input.link);
  if (link) task.link = link;

  const retry = typeof input.onRetry === "function" ? input.onRetry : null;
  if (retry) {
    task.retryable = true;
    retryHandlers.set(id, retry);
  }

  // Only cancellable tasks can receive a cancel request. A cancellable task
  // without a callback still flips to "cancelling"; the producer may notice
  // through its own state and call `handle.cancel()`.
  if (task.cancellable && typeof input.onCancel === "function") {
    cancelHandlers.set(id, input.onCancel);
  }

  tasks = [task, ...tasks];
  notify();
  return createHandle(id);
}

/**
 * Ask a running, cancellable task to stop.
 *
 * This only flips the row to "cancelling" and runs the producer's callback:
 * the producer owns the actual teardown and calls `handle.cancel()` once it
 * has stopped. Repeated requests, non-cancellable tasks and terminal tasks are
 * no-ops.
 */
export function requestTaskCancel(id: string): void {
  const index = tasks.findIndex((task) => task.id === id);
  if (index === -1) return;
  const task = tasks[index];
  if (task.status !== "running" || !task.cancellable) return;

  tasks = tasks.map((item, itemIndex) =>
    itemIndex === index
      ? {
          ...item,
          status: "cancelling" as TaskStatus,
          events: appendEvent(item.events, {
            at: Date.now(),
            kind: "cancel-requested",
            ...(item.detail ? { detail: item.detail } : {}),
          }),
        }
      : item,
  );
  notify();

  const handler = cancelHandlers.get(id);
  if (!handler) return;
  try {
    handler();
  } catch (err) {
    // A broken cancel callback must not take down the panel; the task stays
    // "cancelling" and the producer can still finish it.
    console.warn(`[tasks] cancel handler for ${id} failed:`, err);
  }
}

/**
 * Run a failed task again through the callback its producer registered.
 *
 * The task row itself stays as history (the producer starts a fresh run, which
 * appears as its own row); the retry beat is recorded on the old row so the
 * detail modal shows it was attempted.
 *
 * Returns false when the row is not failed or has no retry callback.
 */
export function retryTask(id: string): boolean {
  const task = tasks.find((item) => item.id === id);
  if (!task || task.status !== "failed") return false;
  const handler = retryHandlers.get(id);
  if (!handler) return false;

  tasks = tasks.map((item) =>
    item.id === id
      ? {
          ...item,
          events: appendEvent(item.events, {
            at: Date.now(),
            kind: "retry",
            ...(item.detail ? { detail: item.detail } : {}),
          }),
        }
      : item,
  );
  notify();

  try {
    handler();
  } catch (err) {
    console.warn(`[tasks] retry handler for ${id} failed:`, err);
    return false;
  }

  // A retry is a one-shot: the new run owns its own row and retry handler, and
  // the old row no longer offers the action.
  retryHandlers.delete(id);
  tasks = tasks.map((item) =>
    item.id === id ? { ...item, retryable: false } : item,
  );
  notify();
  return true;
}

/** Drop one terminal row (the detail modal's "Dismiss"). */
export function removeTask(id: string): void {
  const task = tasks.find((item) => item.id === id);
  // Active work must stay visible and cancellable; finish it first.
  if (!task || !isTerminal(task.status)) return;
  tasks = tasks.filter((item) => item.id !== id);
  cancelHandlers.delete(id);
  retryHandlers.delete(id);
  notify();
}

/** Drop one row's timeline while keeping the row itself. */
export function clearTaskHistory(id: string): void {
  const task = tasks.find((item) => item.id === id);
  if (!task || (task.events?.length ?? 0) === 0) return;
  tasks = tasks.map((item) => (item.id === id ? { ...item, events: [] } : item));
  notify();
}

/** Drop every finished row, keeping active work visible. */
export function clearFinishedTasks(): void {
  const remaining = tasks.filter(isActive);
  if (remaining.length === tasks.length) return;
  const keptIds = new Set(remaining.map((task) => task.id));
  for (const id of [...retryHandlers.keys()]) {
    if (!keptIds.has(id)) retryHandlers.delete(id);
  }
  tasks = remaining;
  notify();
}

/** Test hook: wipe all tasks, handles and callbacks. */
export function resetTasksForTest(): void {
  tasks = [];
  nextId = 1;
  cancelHandlers.clear();
  retryHandlers.clear();
  notify();
}

/** Current list, newest first (also used by tests and non-hook callers). */
export function getTasksSnapshot(): AppTask[] {
  return tasks;
}

/** Live task list; re-renders only this consumer on change. */
export function useTasks(): AppTask[] {
  return useSyncExternalStore(subscribe, getSnapshot, getEmptySnapshot);
}

/** Number of tasks still running or winding down (the nav badge count). */
export function useRunningTaskCount(): number {
  return useSyncExternalStore(subscribe, getRunningTaskCount, getRunningTaskCount);
}

function getRunningTaskCount(): number {
  return tasks.reduce((count, task) => (isActive(task) ? count + 1 : count), 0);
}
