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

  useEffect(() => {
    saveAll(notes);
  }, [notes]);

  // Latest notes behind a ref so `getNote` keeps a stable identity;
  // `getAllNotes` below still keys on `notes`, so the context value
  // changes (and consumers re-read) whenever any note changes.
  const notesRef = useRef(notes);
  notesRef.current = notes;

  const updateNote = useCallback(
    (sessionId: string, updater: (current: SessionNote) => SessionNote) => {
      setNotes((prev) => {
        const next = { ...prev };
        const current = next[sessionId] ?? EMPTY_SESSION_NOTE;
        next[sessionId] = updater(current);
        return next;
      });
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
    updateNote(sessionId, (current) => ({ ...current, tags: sanitizeTags(tags) }));
  }, [updateNote]);

  const setNote = useCallback((sessionId: string, note: string) => {
    updateNote(sessionId, (current) => ({
      ...current,
      note: typeof note === "string" ? note.slice(0, MAX_SESSION_NOTE_LENGTH) : "",
    }));
  }, [updateNote]);

  const setRating = useCallback((sessionId: string, rating: number | undefined) => {
    updateNote(sessionId, (current) =>
      withOptional(current, "rating", sanitizeRating(rating)),
    );
  }, [updateNote]);

  const setMood = useCallback((sessionId: string, mood: SessionMood | undefined) => {
    updateNote(sessionId, (current) => withOptional(current, "mood", sanitizeMood(mood)));
  }, [updateNote]);

  const setCompanions = useCallback((sessionId: string, companions: string) => {
    updateNote(sessionId, (current) =>
      withOptional(current, "companions", sanitizeCompanions(companions)),
    );
  }, [updateNote]);

  const addScreenshot = useCallback((sessionId: string, dataUrl: string): boolean => {
    if (!isValidScreenshotDataUrl(dataUrl)) return false;
    updateNote(sessionId, (note) => {
      const existing = note.screenshots ?? [];
      if (existing.length >= MAX_SESSION_SCREENSHOTS) return note;
      if (existing.includes(dataUrl)) return note;
      const screenshots = sanitizeScreenshots([...existing, dataUrl]);
      return withOptional(note, "screenshots", screenshots);
    });
    return true;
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
