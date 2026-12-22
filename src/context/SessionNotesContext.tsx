import {
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import {
  MAX_SESSION_NOTE_LENGTH,
  MAX_SESSION_SCREENSHOTS,
  isValidScreenshotDataUrl,
  sanitizeCompanions,
  sanitizeMood,
  sanitizeRating,
  sanitizeScreenshots,
  sanitizeTags,
  type SessionMood,
} from "../utils/activity/sessionMeta";

export interface SessionNote {
  tags: string[];
  note: string;
  /** Optional 1–5 star rating of the play session. */
  rating?: number;
  /** Fixed-vocabulary mood key (`SessionMood`). */
  mood?: SessionMood;
  /** Free-text companions, trimmed and length-limited. */
  companions?: string;
  /** Small downscaled data-URL thumbnails (bounded count + size). */
  screenshots?: string[];
}

interface SessionNotesContextType {
  getNote: (sessionId: string) => SessionNote;
  setTags: (sessionId: string, tags: string[]) => void;
  setNote: (sessionId: string, note: string) => void;
  setRating: (sessionId: string, rating: number | undefined) => void;
  setMood: (sessionId: string, mood: SessionMood | undefined) => void;
  setCompanions: (sessionId: string, companions: string) => void;
  addScreenshot: (sessionId: string, dataUrl: string) => boolean;
  removeScreenshot: (sessionId: string, index: number) => void;
  getAllNotes: () => Record<string, SessionNote>;
}

const STORAGE_KEY = "gamelib-session-notes";

/** Shared fallback for sessions without a note, so `getNote` returns a
 *  stable identity instead of minting a fresh `{tags: [], note: ""}` per call. */
const EMPTY_SESSION_NOTE: SessionNote = { tags: [], note: "" };

const SessionNotesContext = createPersistentContext<SessionNotesContextType | null>("__gamelib_session_notes_context__", null);

function sanitizeStoredNote(value: unknown): SessionNote | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const note =
    typeof raw.note === "string" ? raw.note.slice(0, MAX_SESSION_NOTE_LENGTH) : "";
  const clean: SessionNote = {
    tags: sanitizeTags(raw.tags),
    note,
  };
  const rating = sanitizeRating(raw.rating);
  if (rating !== undefined) clean.rating = rating;
  const mood = sanitizeMood(raw.mood);
  if (mood !== undefined) clean.mood = mood;
  const companions = sanitizeCompanions(raw.companions);
  if (companions !== undefined) clean.companions = companions;
  const screenshots = sanitizeScreenshots(raw.screenshots);
  if (screenshots !== undefined) clean.screenshots = screenshots;
  return clean;
}

function loadAll(): Record<string, SessionNote> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, SessionNote> = {};
    for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const clean = sanitizeStoredNote(value);
      if (sessionId && clean) out[sessionId] = clean;
    }
    return out;
  } catch {
    // ignore corrupt storage
  }
  return {};
}

function saveAll(all: Record<string, SessionNote>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // quota/private mode — keep the in-memory notes for this session
  }
}

/** Writes are only expensive once the map carries large screenshot payloads. */
const DEFERRED_SAVE_CHAR_THRESHOLD = 40_000;

function hasLargeNotePayload(all: Record<string, SessionNote>): boolean {
  let chars = 0;
  for (const note of Object.values(all)) {
    chars += note.note.length + 64;
    if (note.screenshots) {
      for (const shot of note.screenshots) chars += shot.length;
    }
    if (chars > DEFERRED_SAVE_CHAR_THRESHOLD) return true;
  }
  return false;
}

function withOptional<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
): T {
  const next = { ...target } as Record<string, unknown>;
  if (value === undefined) delete next[key as string];
  else next[key as string] = value;
  return next as T;
}

export function SessionNotesProvider({ children }: { children: ReactNode }) {
  const [notes, setNotes] = useState<Record<string, SessionNote>>(() => loadAll());

  // Latest notes behind a ref so `getNote` keeps a stable identity and
  // synchronous updates (e.g. `addScreenshot`'s return value) see prior edits
  // from the same handler before React re-renders.
  const notesRef = useRef(notes);
  const initialNotesRef = useRef(notes);
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<Record<string, SessionNote> | null>(null);

  const flushSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (pending) saveAll(pending);
  }, []);

  // Persisting the full notes map once it carries screenshot data URLs is
  // debounced; rapid edits coalesce into one JSON.stringify + localStorage
  // write, and unmount/pagehide flush the pending snapshot. Small text-only
  // maps are cheap and still persist immediately.
  useEffect(() => {
    if (notes === initialNotesRef.current) return;
    if (typeof window === "undefined" || !hasLargeNotePayload(notes)) {
      if (typeof window !== "undefined" && saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingSaveRef.current = null;
      saveAll(notes);
      return;
    }
    pendingSaveRef.current = notes;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const pending = pendingSaveRef.current;
      pendingSaveRef.current = null;
      if (pending) saveAll(pending);
    }, 250);
  }, [notes]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const onPageHide = () => flushSave();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
      flushSave();
    };
  }, [flushSave]);

  const updateNote = useCallback(
    (sessionId: string, updater: (current: SessionNote) => SessionNote): boolean => {
      const previous = notesRef.current;
      const current = previous[sessionId] ?? EMPTY_SESSION_NOTE;
      const updated = updater(current);
      if (updated === current) return false;
      const next = { ...previous, [sessionId]: updated };
      notesRef.current = next;
      setNotes(next);
      return true;
    },
    [],
  );

  const getNote = useCallback(
    (sessionId: string): SessionNote => {
      return notesRef.current[sessionId] ?? EMPTY_SESSION_NOTE;
    },
    []
  );

  const setTags = useCallback((sessionId: string, tags: string[]) => {
    const clean = sanitizeTags(tags);
    updateNote(sessionId, (current) => {
      const existing = current.tags;
      if (
        existing.length === clean.length &&
        existing.every((tag, index) => tag === clean[index])
      ) {
        return current;
      }
      return { ...current, tags: clean };
    });
  }, [updateNote]);

  const setNote = useCallback((sessionId: string, note: string) => {
    const clean = typeof note === "string" ? note.slice(0, MAX_SESSION_NOTE_LENGTH) : "";
    updateNote(sessionId, (current) =>
      current.note === clean ? current : { ...current, note: clean },
    );
  }, [updateNote]);

  const setRating = useCallback((sessionId: string, rating: number | undefined) => {
    const clean = sanitizeRating(rating);
    updateNote(sessionId, (current) =>
      current.rating === clean
        ? current
        : withOptional(current, "rating", clean),
    );
  }, [updateNote]);

  const setMood = useCallback((sessionId: string, mood: SessionMood | undefined) => {
    const clean = sanitizeMood(mood);
    updateNote(sessionId, (current) =>
      current.mood === clean
        ? current
        : withOptional(current, "mood", clean),
    );
  }, [updateNote]);

  const setCompanions = useCallback((sessionId: string, companions: string) => {
    const clean = sanitizeCompanions(companions);
    updateNote(sessionId, (current) =>
      current.companions === clean
        ? current
        : withOptional(current, "companions", clean),
    );
  }, [updateNote]);

  const addScreenshot = useCallback((sessionId: string, dataUrl: string): boolean => {
    if (!isValidScreenshotDataUrl(dataUrl)) return false;
    return updateNote(sessionId, (note) => {
      const existing = note.screenshots ?? [];
      if (existing.length >= MAX_SESSION_SCREENSHOTS) return note;
      if (existing.includes(dataUrl)) return note;
      const screenshots = sanitizeScreenshots([...existing, dataUrl]);
      if (!screenshots || screenshots.length === existing.length) return note;
      return withOptional(note, "screenshots", screenshots);
    });
  }, [updateNote]);

  const removeScreenshot = useCallback((sessionId: string, index: number) => {
    updateNote(sessionId, (current) => {
      if (!current.screenshots || index < 0 || index >= current.screenshots.length) return current;
      const screenshots = current.screenshots.filter((_, i) => i !== index);
      return withOptional(current, "screenshots", sanitizeScreenshots(screenshots));
    });
  }, [updateNote]);

  const getAllNotes = useCallback(() => notes, [notes]);

  const value = useMemo(
    () => ({
      getNote,
      setTags,
      setNote,
      setRating,
      setMood,
      setCompanions,
      addScreenshot,
      removeScreenshot,
      getAllNotes,
    }),
    [
      getNote,
      setTags,
      setNote,
      setRating,
      setMood,
      setCompanions,
      addScreenshot,
      removeScreenshot,
      getAllNotes,
    ]
  );

  return <SessionNotesContext.Provider value={value}>{children}</SessionNotesContext.Provider>;
}

export function useSessionNotes(): SessionNotesContextType {
  const ctx = useContext(SessionNotesContext);
  if (!ctx) {
    throw new Error("useSessionNotes must be used within a SessionNotesProvider");
  }
  return ctx;
}
