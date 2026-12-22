import { useEffect, useRef, useState } from "react";
import { Copy, NotebookPen, Pause, Play, Plus, Square, Trash2 } from "lucide-react";
import { useGameActions } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import type { Game } from "../../types/game";
import { formatPlayTime } from "../../types/game";
import { copyTextToClipboard } from "../../utils/clipboard";
import {
  addLiveNote,
  clearLiveNotesForLaunch,
  formatLiveNotesForCopy,
  liveNotesForLaunch,
  readLiveNotes,
} from "../../utils/activity/sessionMeta";
import { ConfirmModal, Popover } from "../ui";
import "./activity-extras.css";

const BREAK_REMINDER_SECONDS = 2 * 60 * 60;

export interface LiveBreakTimerState {
  paused: boolean;
  /** Total time spent on local breaks during this launch. */
  breakSeconds: number;
  /** Elapsed seconds minus local break time (display only). */
  effectiveSeconds: number | undefined;
  reminderVisible: boolean;
  togglePause: () => void;
  dismissReminder: () => void;
}

/**
 * Local break/pause timer. It never talks to the backend or changes what is
 * recorded: the real session keeps running, only this strip's displayed
 * elapsed time freezes while paused. State resets per game launch.
 */
export function useLiveBreakTimer(
  gameId: string,
  launchAt: number,
  elapsedSeconds: number | undefined,
): LiveBreakTimerState {
  const [paused, setPaused] = useState(false);
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const [accumulatedMs, setAccumulatedMs] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const [reminderDismissed, setReminderDismissed] = useState(false);
  const launchKeyRef = useRef(`${gameId}\u0000${launchAt}`);

  useEffect(() => {
    const key = `${gameId}\u0000${launchAt}`;
    if (key === launchKeyRef.current) return;
    launchKeyRef.current = key;
    setPaused(false);
    setPausedAt(null);
    setAccumulatedMs(0);
    setClock(Date.now());
    setReminderDismissed(false);
  }, [gameId, launchAt]);

  useEffect(() => {
    if (!paused) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [paused]);

  const currentBreakMs =
    paused && pausedAt !== null ? Math.max(0, clock - pausedAt) : 0;
  const totalBreakMs = accumulatedMs + currentBreakMs;
  const breakSeconds = Math.floor(totalBreakMs / 1000);
  const effectiveSeconds =
    elapsedSeconds === undefined
      ? undefined
      : Math.max(0, Math.floor((elapsedSeconds * 1000 - totalBreakMs) / 1000));
  const reminderVisible =
    !reminderDismissed &&
    !paused &&
    effectiveSeconds !== undefined &&
    effectiveSeconds >= BREAK_REMINDER_SECONDS;

  return {
    paused,
    breakSeconds,
    effectiveSeconds,
    reminderVisible,
    togglePause: () => {
      const now = Date.now();
      if (!paused) {
        setPausedAt(now);
        setClock(now);
        setPaused(true);
      } else {
        if (pausedAt !== null) {
          setAccumulatedMs((value) => value + Math.max(0, now - pausedAt));
        }
        setPausedAt(null);
        setPaused(false);
      }
    },
    dismissReminder: () => setReminderDismissed(true),
  };
}

export function formatBreakClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

const MAX_LIVE_NOTE_LENGTH = 500;

function LiveNotesPanel({
  gameId,
  gameName,
  launchAt,
  effectiveSeconds,
}: {
  gameId: string;
  gameName: string;
  launchAt: number;
  effectiveSeconds: number | undefined;
}) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const [notes, setNotes] = useState(() =>
    liveNotesForLaunch(readLiveNotes(), gameId, launchAt),
  );
  const [draft, setDraft] = useState("");
  const [copying, setCopying] = useState(false);
  const mountedRef = useRef(true);
  const launchKeyRef = useRef(`${gameId}\u0000${launchAt}`);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const key = `${gameId}\u0000${launchAt}`;
    if (key === launchKeyRef.current) return;
    launchKeyRef.current = key;
    setNotes(liveNotesForLaunch(readLiveNotes(), gameId, launchAt));
    setDraft("");
    setCopying(false);
  }, [gameId, launchAt]);

  const add = () => {
    const entry = addLiveNote({
      gameId,
      gameName,
      launchAt,
      elapsedSeconds: effectiveSeconds ?? 0,
      text: draft,
    });
    if (!entry) return;
    setNotes(liveNotesForLaunch(readLiveNotes(), gameId, launchAt));
    setDraft("");
  };

  const copyAll = async () => {
    if (notes.length === 0) return;
    setCopying(true);
    try {
      const ok = await copyTextToClipboard(
        formatLiveNotesForCopy(notes, language, gameName),
      );
      if (!mountedRef.current) return;
      showToast(
        ok ? t("activityLive.notesCopied") : t("activityLive.notesCopyFailed"),
        ok ? "success" : "error",
      );
    } finally {
      if (mountedRef.current) setCopying(false);
    }
  };

  const clearAll = () => {
    clearLiveNotesForLaunch(gameId, launchAt);
    setNotes([]);
  };

  return (
    <div className="activity-live-notes">
      <span className="activity-live-notes__title">
        <NotebookPen size={13} aria-hidden="true" />
        {t("activityLive.notesTitle", { game: gameName })}
      </span>
      <p className="activity-live-notes__hint">{t("activityLive.notesHint")}</p>
      <div className="activity-live-notes__input-row">
        <input
          type="text"
          className="activity-live-notes__input"
          value={draft}
          maxLength={MAX_LIVE_NOTE_LENGTH}
          placeholder={t("activityLive.notePlaceholder")}
          aria-label={t("activityLive.notePlaceholder")}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          className="activity-live__icon-btn"
          aria-label={t("activityLive.addNote")}
          title={t("activityLive.addNote")}
          disabled={!draft.trim()}
          onClick={add}
        >
          <Plus size={13} />
        </button>
      </div>
      {notes.length === 0 ? (
        <p className="activity-live-notes__empty">{t("activityLive.notesEmpty")}</p>
      ) : (
        <ul className="activity-live-notes__list">
          {notes.map((entry) => (
            <li key={entry.id} className="activity-live-notes__item">
              <span className="activity-live-notes__stamp">
                {entry.elapsedSeconds < 60
                  ? `${entry.elapsedSeconds}s`
                  : formatPlayTime(Math.round(entry.elapsedSeconds / 60))}
              </span>
              <span className="activity-live-notes__text">{entry.text}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="activity-live-notes__actions">
        <button
          type="button"
          className="activity-live-notes__action"
          disabled={notes.length === 0 || copying}
          onClick={() => void copyAll()}
        >
          <Copy size={12} aria-hidden="true" />
          {t("activityLive.copyNotes")}
        </button>
        <button
          type="button"
          className="activity-live-notes__action activity-live-notes__action--danger"
          disabled={notes.length === 0}
          onClick={clearAll}
        >
          <Trash2 size={12} aria-hidden="true" />
          {t("activityLive.clearNotes")}
        </button>
      </div>
    </div>
  );
}

export interface ActivityLiveControlsProps {
  gameId: string;
  game?: Game;
  gameName: string;
  launchAt: number;
  effectiveSeconds: number | undefined;
  paused: boolean;
  onToggleBreak: () => void;
}

/**
 * Unobtrusive per-game controls in the live strip: local break toggle, live
 * note queue, and (when the library knows the game) the existing force-close
 * action with confirmation.
 */
export function ActivityLiveControls({
  gameId,
  game,
  gameName,
  launchAt,
  effectiveSeconds,
  paused,
  onToggleBreak,
}: ActivityLiveControlsProps) {
  const { t } = useLanguage();
  const { forceCloseGame } = useGameActions();
  const [confirmStop, setConfirmStop] = useState(false);
  const [closing, setClosing] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stop = async () => {
    if (!game || closing) return;
    setClosing(true);
    try {
      await forceCloseGame(game);
    } finally {
      if (mountedRef.current) {
        setClosing(false);
        setConfirmStop(false);
      }
    }
  };

  return (
    <span className="activity-live__controls">
      <button
        type="button"
        className={`activity-live__icon-btn${paused ? " is-active" : ""}`}
        aria-pressed={paused}
        aria-label={paused ? t("activityLive.resumeTimer") : t("activityLive.pauseTimer")}
        title={paused ? t("activityLive.resumeTimer") : t("activityLive.pauseTimer")}
        onClick={onToggleBreak}
      >
        {paused ? <Play size={13} /> : <Pause size={13} />}
      </button>

      <Popover
        label={t("activityLive.notesTitle", { game: gameName })}
        align="end"
        width={310}
        role="dialog"
        trigger={(props) => (
          <button
            {...props}
            type="button"
            className="activity-live__icon-btn"
            aria-label={t("activityLive.addNote")}
            title={t("activityLive.addNote")}
          >
            <NotebookPen size={13} />
          </button>
        )}
      >
        {() => (
          <LiveNotesPanel
            gameId={gameId}
            gameName={gameName}
            launchAt={launchAt}
            effectiveSeconds={effectiveSeconds}
          />
        )}
      </Popover>

      {game && (
        <button
          type="button"
          className="activity-live__icon-btn activity-live__icon-btn--danger"
          aria-label={t("activityLive.stopGame", { name: gameName })}
          title={t("activityLive.stopGame", { name: gameName })}
          onClick={() => setConfirmStop(true)}
        >
          <Square size={12} />
        </button>
      )}

      {game && (
        <ConfirmModal
          open={confirmStop}
          title={t("activityLive.stopConfirmTitle", { name: gameName })}
          message={t("activityLive.stopConfirmBody", { name: gameName })}
          warning={t("activityLive.stopConfirmWarning")}
          confirmLabel={t("activityLive.stopConfirm")}
          busy={closing}
          onCancel={() => {
            if (!closing) setConfirmStop(false);
          }}
          onConfirm={() => void stop()}
        />
      )}
    </span>
  );
}
