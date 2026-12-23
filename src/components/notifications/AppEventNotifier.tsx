import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { useLanguage } from "../../context/LanguageContext";
import { useDownloads } from "../../context/DownloadContext";
import { useGames } from "../../context/GameContext";
import { useUpdate } from "../../context/UpdateContext";
import { retryTask, useTasks, type AppTask } from "../../state/taskStore";
import { notify } from "../../state/notify";
import type { NotificationAction, NotificationLink } from "../../state/notificationStore";
import type { NotificationArea } from "../../state/notificationPreferences";
import { afterShellRevealed } from "../../utils/reveal";
import { deferAfterDelayToIdle } from "../../utils/idle";
import { readJson, writeJson } from "../../utils/persistedJson";
import { shouldSurfaceFailure, type WatchdogFailure } from "../watchdog/heal";
import type { PluginInfo } from "../../types/plugins";

type Translate = (key: string, vars?: Record<string, unknown>) => string;

const PLUGIN_ERRORS_KEY = "gamelib.notifications.pluginErrors.v1";
const EMULATOR_HEALTH_KEY = "gamelib.notifications.emulatorHealth.v1";
const UPDATE_SEEN_KEY = "gamelib.notifications.updateSeen.v1";
const UPDATE_READY_KEY = "gamelib.notifications.updateReady.v1";
/** Bound for remembered terminal task ids so a long session cannot grow forever. */
const MAX_HANDLED_TASKS = 500;

const TASK_AREA: Readonly<Record<string, NotificationArea>> = {
  import: "imports",
  metadata: "metadata",
  emulators: "emulators",
};

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function basename(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

/**
 * The Downloads feature has its own "toast on complete" preference and its
 * success toast already plays the notification chime; avoid a second chime
 * from the persistent log entry when that toast is enabled.
 */
function downloadCompletionToastEnabled(): boolean {
  try {
    return localStorage.getItem("gamelib-download-notify-complete") !== "false";
  } catch {
    return true;
  }
}

function retryAction(task: AppTask, t: Translate): NotificationAction[] | undefined {
  if (!task.retryable) return undefined;
  return [
    {
      id: `retry-${task.id}`.slice(0, 64),
      label: t("entryDetail.retry"),
      kind: "event",
      target: `task:retry:${task.id}`,
    },
  ];
}

function taskLink(area: NotificationArea, t: Translate): NotificationLink {
  switch (area) {
    case "metadata":
    case "imports":
      return { to: "/library", label: t("nav.library") };
    case "emulators":
      return { to: "/emulators", label: t("nav.emulators") };
    default:
      return { to: "/settings/notifications", label: t("notifications.title") };
  }
}

function notifyTaskTerminal(task: AppTask, t: Translate): void {
  const area = TASK_AREA[task.area];
  if (!area) return;
  const link = taskLink(area, t);
  const actions = task.status === "failed" ? retryAction(task, t) : undefined;
  const error = task.error ?? "";

  if (area === "imports") {
    if (task.status === "done") {
      const count = task.total > 0 ? task.total : task.completed;
      notify({
        message: t("notifications.producer.importCompleted", { count }),
        tone: "success",
        area,
        detail: task.detail,
        link,
      });
    } else if (task.status === "failed") {
      notify({
        message: t("notifications.producer.importFailed", { error }),
        tone: "error",
        area,
        detail: task.error,
        link,
        actions,
      });
    }
    return;
  }

  if (area === "metadata") {
    if (task.status === "done") {
      const count = task.total > 0 ? task.total : task.completed;
      notify({
        message: t("notifications.producer.metadataCompleted", { count }),
        tone: "success",
        area,
        detail: task.title,
        link,
      });
    } else if (task.status === "failed") {
      notify({
        message: t("notifications.producer.metadataFailed", { error }),
        tone: "error",
        area,
        detail: task.error,
        link,
        actions,
      });
    }
    return;
  }

  if (area === "emulators") {
    if (task.status === "done") {
      notify({
        message: t("notifications.producer.emulatorTaskCompleted"),
        tone: "success",
        area,
        detail: task.title,
        link,
      });
    } else if (task.status === "failed") {
      notify({
        message: t("notifications.producer.emulatorTaskFailed", { error }),
        tone: "error",
        area,
        detail: task.error,
        link,
        actions,
      });
    }
  }
}

interface PluginErrorRecord {
  [id: string]: string;
}

async function checkPluginHealth(t: Translate): Promise<void> {
  try {
    const list = await invoke<PluginInfo[]>("plugins_list");
    if (!Array.isArray(list)) return;
    const previous = readJson<PluginErrorRecord>(PLUGIN_ERRORS_KEY, {});
    const next: PluginErrorRecord = {};
    for (const plugin of list) {
      if (!plugin || typeof plugin !== "object") continue;
      const error = typeof plugin.lastError === "string" ? plugin.lastError.trim() : "";
      if (!error) continue;
      const id = typeof plugin.id === "string" && plugin.id ? plugin.id : plugin.name;
      if (!id) continue;
      next[id] = error;
      if (previous[id] === error) continue;
      notify({
        message: t("notifications.producer.pluginFailed", {
          name: plugin.name || id,
        }),
        tone: "warning",
        area: "plugins",
        detail: error,
        link: { to: "/settings/plugins", label: t("settings.nav.plugins") },
      });
    }
    const previousKeys = Object.keys(previous);
    const nextKeys = Object.keys(next);
    let changed = previousKeys.length !== nextKeys.length;
    if (!changed) {
      for (const key of nextKeys) {
        if (previous[key] !== next[key]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) writeJson(PLUGIN_ERRORS_KEY, next);
  } catch {
    /* plugins_list unavailable — nothing to report */
  }
}

interface EmulatorHealthPayload {
  errors?: unknown;
  warnings?: unknown;
  findings?: Array<{ severity?: unknown; message?: unknown }>;
}

interface EmulatorHealthRecord {
  day?: unknown;
  signature?: unknown;
}

async function checkEmulatorHealth(t: Translate): Promise<void> {
  const today = localDayKey(new Date());
  const previous = readJson<EmulatorHealthRecord>(EMULATOR_HEALTH_KEY, {});
  if (previous.day === today) return;
  try {
    const report = await invoke<EmulatorHealthPayload>("emulator_health_scan", {});
    if (!report || typeof report !== "object") return;
    const errors = Math.max(0, Math.floor(Number(report.errors) || 0));
    const warnings = Math.max(0, Math.floor(Number(report.warnings) || 0));
    const signature = `${errors}:${warnings}`;
    writeJson(EMULATOR_HEALTH_KEY, { day: today, signature });
    if (errors + warnings === 0) return;
    if (previous.signature === signature) return;
    const findings = Array.isArray(report.findings) ? report.findings : [];
    const detail =
      findings
        .slice(0, 2)
        .map((finding) =>
          finding && typeof finding.message === "string" ? finding.message.trim() : "",
        )
        .filter(Boolean)
        .join(" · ") || undefined;
    notify({
      message: t("notifications.producer.emulatorHealth", { errors, warnings }),
      tone: errors > 0 ? "warning" : "info",
      area: "emulators",
      detail,
      link: { to: "/emulators", label: t("nav.emulators") },
    });
  } catch {
    /* emulator health scan unavailable */
  }
}

/**
 * Watches app-level stores and backend events and turns meaningful terminal
 * outcomes into persistent notifications (bell / desktop / sound per area).
 *
 * Mounted once inside the provider tree; renders nothing.
 */
export default function AppEventNotifier() {
  const { t } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;

  const { downloads } = useDownloads();
  const tasks = useTasks();
  const { games } = useGames();
  const gamesRef = useRef(games);
  gamesRef.current = games;
  const { status: updateStatus, updateInfo } = useUpdate();

  // ── Downloads: start / completed / failed ───────────────────────────
  const mountedAtMsRef = useRef(Date.now());
  const downloadKindsRef = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const previous = downloadKindsRef.current;
    const next = new Map<string, string>();
    const translate = tRef.current;
    const link: NotificationLink = {
      to: "/downloads",
      label: translate("nav.downloads"),
    };

    if (previous === null) {
      for (const download of downloads) {
        next.set(download.id, download.status.kind);
      }
      downloadKindsRef.current = next;
      return;
    }

    for (const download of downloads) {
      const now = download.status.kind;
      next.set(download.id, now);
      const before = previous.get(download.id);
      const name = download.name || translate("notifications.producer.untitledDownload");
      const errorMessage =
        download.status.kind === "error" ? download.status.message : undefined;

      if (before === undefined) {
        // The queue hydrates from the engine after this component mounts, so
        // entries added before mount are history, not freshly started events.
        const historical =
          Number.isFinite(download.addedAt) &&
          download.addedAt > 0 &&
          download.addedAt * 1000 < mountedAtMsRef.current - 1000;
        if (historical) continue;
        if (now === "downloading" || now === "queued" || now === "fetchingMetadata") {
          notify({
            message: translate("notifications.producer.downloadStarted", { name }),
            tone: "info",
            area: "downloads",
            link,
          });
        } else if (now === "completed") {
          notify(
            {
              message: translate("notifications.producer.downloadCompleted", { name }),
              tone: "success",
              area: "downloads",
              link,
            },
            { sound: !downloadCompletionToastEnabled() },
          );
        } else if (now === "error") {
          notify({
            message: translate("notifications.producer.downloadFailed", { name }),
            tone: "error",
            area: "downloads",
            detail: errorMessage,
            link,
            actions: [
              {
                id: `retry-download-${download.id}`.slice(0, 64),
                label: translate("entryDetail.retry"),
                kind: "event",
                target: `downloads:retry:${download.id}`,
              },
            ],
          });
        }
        continue;
      }

      if (before === now) continue;
      if (now === "completed") {
        notify(
          {
            message: translate("notifications.producer.downloadCompleted", { name }),
            tone: "success",
            area: "downloads",
            link,
          },
          { sound: !downloadCompletionToastEnabled() },
        );
      } else if (now === "error") {
        notify({
          message: translate("notifications.producer.downloadFailed", { name }),
          tone: "error",
          area: "downloads",
          detail: errorMessage,
          link,
          actions: [
            {
              id: `retry-download-${download.id}`,
              label: translate("entryDetail.retry"),
              kind: "event",
              target: `downloads:retry:${download.id}`,
            },
          ],
        });
      }
    }
    downloadKindsRef.current = next;
  }, [downloads]);

  // ── Background tasks: imports / metadata / emulator scans ───────────
  const handledTasksRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (handledTasksRef.current === null) {
      const seeded = new Set<string>();
      for (const task of tasks) {
        if (
          task.status === "done" ||
          task.status === "failed" ||
          task.status === "cancelled"
        ) {
          seeded.add(task.id);
        }
      }
      handledTasksRef.current = seeded;
      return;
    }
    const handled = handledTasksRef.current;
    for (const task of tasks) {
      if (handled.has(task.id)) continue;
      if (task.status !== "done" && task.status !== "failed" && task.status !== "cancelled") {
        continue;
      }
      handled.add(task.id);
      if (task.status === "cancelled") continue;
      notifyTaskTerminal(task, tRef.current);
    }
    // Set iterates in insertion order, so trimming from the front forgets the
    // oldest completed ids first without ever re-notifying recent ones.
    while (handled.size > MAX_HANDLED_TASKS) {
      const oldest = handled.values().next().value as string | undefined;
      if (oldest === undefined) break;
      handled.delete(oldest);
    }
  }, [tasks]);

  // ── Notification quick actions → retry hooks ────────────────────────
  useEffect(() => {
    const onAction = (event: Event) => {
      const detail = (event as CustomEvent<{ target?: unknown }>).detail;
      const target = detail && typeof detail.target === "string" ? detail.target : "";
      if (target.startsWith("downloads:retry:")) {
        const id = target.slice("downloads:retry:".length);
        if (id) {
          void invoke("download_retry", { id }).catch(() => {
            /* download already gone or command unavailable */
          });
        }
      } else if (target.startsWith("task:retry:")) {
        const id = target.slice("task:retry:".length);
        if (id) retryTask(id);
      }
    };
    window.addEventListener("gameindex:notification-action", onAction);
    return () => window.removeEventListener("gameindex:notification-action", onAction);
  }, []);

  // ── Whole-app backup / restore progress ─────────────────────────────
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let mode: "backup" | "restore" = "backup";

    void listen<Record<string, unknown>>("backup-progress", (event) => {
      if (disposed) return;
      const payload = event.payload;
      if (!payload || typeof payload !== "object") return;
      const phase = typeof payload.phase === "string" ? payload.phase : "";
      const message = typeof payload.message === "string" ? payload.message : "";
      const lowerMessage = message.toLowerCase();
      const translate = tRef.current;
      const link: NotificationLink = {
        to: "/settings/backup",
        label: translate("settings.nav.backup"),
      };

      if (phase === "preparing" || phase === "restoring") {
        if (phase === "restoring" || lowerMessage.includes("restore")) mode = "restore";
        else if (lowerMessage.includes("backup")) mode = "backup";
        return;
      }
      if (phase === "complete") {
        const restoring = mode === "restore";
        mode = "backup";
        notify({
          message: translate(
            restoring
              ? "notifications.producer.restoreCompleted"
              : "notifications.producer.backupCompleted",
          ),
          tone: "success",
          area: "backup",
          detail: message || undefined,
          link,
        });
        return;
      }
      if (phase === "error") {
        const restoring = mode === "restore";
        mode = "backup";
        notify({
          message: translate(
            restoring
              ? "notifications.producer.restoreFailed"
              : "notifications.producer.backupFailed",
          ),
          tone: "error",
          area: "backup",
          detail: message || undefined,
          link,
        });
      }
    })
      .then((un) => {
        if (disposed) {
          try {
            un();
          } catch {
            /* already gone */
          }
        } else {
          unlisten = un;
        }
      })
      .catch(() => {
        /* event bridge unavailable */
      });

    return () => {
      disposed = true;
      try {
        unlisten?.();
      } catch {
        /* already gone */
      }
    };
  }, []);

  // ── Watchdog launch failures (`game-failed`) ────────────────────────
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<WatchdogFailure>("game-failed", (event) => {
      if (disposed) return;
      const failure = event.payload;
      if (
        !failure ||
        typeof failure !== "object" ||
        typeof failure.gameId !== "string" ||
        !shouldSurfaceFailure(failure, (id) =>
          gamesRef.current.some((game) => game.id === id),
        )
      ) {
        return;
      }
      const translate = tRef.current;
      const name =
        (typeof failure.gameName === "string" && failure.gameName.trim()) ||
        translate("notifications.producer.unknownGame");
      const detail = failure.attached
        ? translate("watchdog.crashed", { seconds: failure.elapsedSeconds })
        : translate("watchdog.notFound");
      notify({
        message: translate("notifications.producer.gameFailed", { name }),
        tone: "warning",
        area: "watchdog",
        detail,
        link: { to: "/library", label: translate("nav.library") },
      });
    })
      .then((un) => {
        if (disposed) {
          try {
            un();
          } catch {
            /* already gone */
          }
        } else {
          unlisten = un;
        }
      })
      .catch(() => {
        /* event bridge unavailable */
      });
    return () => {
      disposed = true;
      try {
        unlisten?.();
      } catch {
        /* already gone */
      }
    };
  }, []);

  // ── Screenshot / clip saved ─────────────────────────────────────────
  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];
    const track = (promise: Promise<() => void>) => {
      promise
        .then((un) => {
          if (disposed) {
            try {
              un();
            } catch {
              /* already gone */
            }
          } else {
            unlistens.push(un);
          }
        })
        .catch(() => {
          /* event bridge unavailable */
        });
    };

    track(
      listen<{ filePath?: unknown; fileName?: unknown; error?: unknown }>(
        "overlay:screenshot-captured",
        (event) => {
          if (disposed) return;
          const payload = event.payload;
          if (!payload || typeof payload !== "object") return;
          if (typeof payload.error === "string" && payload.error) return;
          if (typeof payload.filePath !== "string" || !payload.filePath) return;
          const name =
            typeof payload.fileName === "string" && payload.fileName
              ? payload.fileName
              : basename(payload.filePath);
          const translate = tRef.current;
          notify({
            message: translate("notifications.producer.screenshotSaved", { name }),
            tone: "success",
            area: "capture",
            detail: payload.filePath,
            link: {
              to: "/settings/overlay?section=overlay-capture",
              label: translate("settings.nav.overlay"),
            },
          });
        },
      ),
    );

    track(
      listen<{
        filePath?: unknown;
        fileName?: unknown;
        gameTitle?: unknown;
      }>("capture:clip-saved", (event) => {
        if (disposed) return;
        const payload = event.payload;
        if (
          !payload ||
          typeof payload !== "object" ||
          typeof payload.filePath !== "string" ||
          !payload.filePath
        ) {
          return;
        }
        const name =
          typeof payload.fileName === "string" && payload.fileName
            ? payload.fileName
            : basename(payload.filePath);
        const gameTitle =
          typeof payload.gameTitle === "string" ? payload.gameTitle.trim() : "";
        const translate = tRef.current;
        notify({
          message: translate("notifications.producer.clipSaved", { name }),
          tone: "success",
          area: "capture",
          detail: gameTitle
            ? `${gameTitle} — ${payload.filePath}`
            : payload.filePath,
          link: { to: "/reels", label: translate("nav.reels") },
        });
      }),
    );

    return () => {
      disposed = true;
      for (const un of unlistens.splice(0)) {
        try {
          un();
        } catch {
          /* already gone */
        }
      }
    };
  }, []);

  // ── Updates available / ready ───────────────────────────────────────
  const updateVersion = updateInfo?.version;
  useEffect(() => {
    const translate = tRef.current;
    const version = updateVersion;
    const link: NotificationLink = {
      to: "/settings/general?section=general-updates",
      label: translate("notifications.link.openUpdates"),
    };
    if (updateStatus === "available" && version) {
      const seen = readJson<string>(UPDATE_SEEN_KEY, "");
      if (seen !== version) {
        writeJson(UPDATE_SEEN_KEY, version);
        notify({
          message: translate("notifications.producer.updateAvailable", { version }),
          tone: "info",
          area: "updates",
          link,
        });
      }
    } else if (updateStatus === "ready" && version) {
      const seen = readJson<string>(UPDATE_READY_KEY, "");
      if (seen !== version) {
        writeJson(UPDATE_READY_KEY, version);
        notify({
          message: translate("notifications.producer.updateReady", { version }),
          tone: "success",
          area: "updates",
          link,
        });
      }
    }
  }, [updateStatus, updateVersion]);

  // ── Deferred health probes (plugins + emulators) ────────────────────
  // Stay off the shell-reveal / first-click window: plugins_list boots the
  // plugin runtime and emulator_health_scan walks ROM rows on disk, both of
  // which can otherwise collide with the user's first game-page open.
  useEffect(() => {
    let cancelProbe: (() => void) | null = null;
    const cancelReveal = afterShellRevealed(() => {
      cancelProbe = deferAfterDelayToIdle(() => {
        void checkPluginHealth(tRef.current);
        void checkEmulatorHealth(tRef.current);
      }, 10_000, 4_000);
    });
    return () => {
      cancelReveal();
      cancelProbe?.();
    };
  }, []);

  return null;
}
