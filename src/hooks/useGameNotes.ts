import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameNote } from "../types/gameNote";
import { deriveNoteTitle, sortNotes } from "../utils/gameNotes";
import { readJson, writeJson } from "../utils/persistedJson";

/**
 * useGameNotes
 *
 *  Owns the note list for one game: loads it from the `game_notes`
 *  SQLite domain, exposes optimistic create / update / delete (each with
 *  rollback on failure), and keeps the list ordered (pinned first, then
 *  most recently updated).
 *
 *  Integrity:
 *   - Load failure is an explicit `error` state with `reload()` for Retry —
 *     never silently presented as an empty list.
 *   - The list reloads when the window regains focus (cross-window edits).
 *   - A per-note content hash remembered at load detects another window
 *     changing the same note underneath an open editor: `updateNote`
 *     re-fetches and throws `NoteConflictError` (carrying the stored note)
 *     instead of overwriting; pass `{ force: true }` after the user
 *     confirms the overwrite in the UI.
 *
 *  Legacy migration: games that predate the Notes tab only have the
 *  single-string `game.notes` field. On first load with no note rows,
 *  that string is promoted to a real note and the caller is asked to
 *  clear the old field, so the migration runs exactly once.
 *
 *  When the Tauri bridge is unavailable (frontend-only dev), notes
 *  fall back to a `localStorage` map keyed by game id so the tab still
 *  behaves during `npm run dev`.
 */

export interface GameNoteDraft {
  title: string;
  content: string;
  tags?: string[];
}

export interface UpdateNoteOptions {
  /** Skip the conflict guard (user confirmed the overwrite). */
  force?: boolean;
}

/** Thrown by `updateNote` when the stored note changed since load. */
export class NoteConflictError extends Error {
  readonly serverNote: GameNote;
  constructor(serverNote: GameNote) {
    super("note-conflict");
    this.name = "NoteConflictError";
    this.serverNote = serverNote;
  }
}

export interface UseGameNotesResult {
  notes: GameNote[];
  loading: boolean;
  /** Load failure message, or null. Retry via `reload`. */
  error: string | null;
  reload: () => Promise<void>;
  createNote: (draft: GameNoteDraft) => Promise<GameNote | null>;
  updateNote: (note: GameNote, options?: UpdateNoteOptions) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
}

const LOCAL_STORAGE_KEY = "gamelib-game-notes";

function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI__" in window;
}

function newNoteId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `note-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function readLocal(gameId: string): GameNote[] {
  const all = readJson<Record<string, GameNote[]>>(LOCAL_STORAGE_KEY, {});
  return Array.isArray(all[gameId]) ? all[gameId] : [];
}

function writeLocal(gameId: string, notes: GameNote[]): void {
  const all = readJson<Record<string, GameNote[]>>(LOCAL_STORAGE_KEY, {});
  all[gameId] = notes;
  writeJson(LOCAL_STORAGE_KEY, all);
}

/** Revision fingerprint for a note's editable content. */
function noteHash(note: GameNote): string {
  return JSON.stringify([
    note.title,
    note.content,
    [...(note.tags ?? [])].sort(),
    note.pinned,
    note.updatedAt,
  ]);
}

export function useGameNotes(
  gameId: string,
  legacyNotes?: string,
  onLegacyMigrated?: () => void,
): UseGameNotesResult {
  const [notes, setNotes] = useState<GameNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  // Loaded revision per note id, for the cross-window conflict guard.
  const loadedHashRef = useRef<Map<string, string>>(new Map());

  // Refs keep the load effect keyed on `gameId` alone while still
  // reading the latest legacy value / callback at migration time.
  const legacyRef = useRef(legacyNotes);
  legacyRef.current = legacyNotes;
  const migratedRef = useRef(onLegacyMigrated);
  migratedRef.current = onLegacyMigrated;

  const setSorted = useCallback((updater: (prev: GameNote[]) => GameNote[]) => {
    setNotes((prev) => sortNotes(updater(prev)));
  }, []);

  const rememberHashes = useCallback((rows: GameNote[]) => {
    const next = new Map<string, string>();
    for (const note of rows) next.set(note.id, noteHash(note));
    loadedHashRef.current = next;
  }, []);

  // Latest list for the localStorage fallback writers, which run from
  // callbacks that must not be re-created on every note change.
  const notesRef = useRef(notes);
  notesRef.current = notes;

  const persist = useCallback(
    async (note: GameNote): Promise<GameNote> => {
      if (!hasTauriRuntime()) return note;
      return invoke<GameNote>("save_game_note", { note });
    },
    [],
  );

  const reload = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    let rows: GameNote[] = [];
    try {
      if (hasTauriRuntime()) {
        rows = await invoke<GameNote[]>("load_game_notes", { gameId });
      } else {
        rows = readLocal(gameId);
      }
    } catch (err) {
      console.error("Failed to load game notes:", err);
      if (loadSeqRef.current === seq) {
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
      return;
    }

    if (loadSeqRef.current !== seq) return;

    const legacy = legacyRef.current?.trim();
    if (rows.length === 0 && legacy) {
      const migrated: GameNote = {
        id: newNoteId(),
        gameId,
        title: deriveNoteTitle(legacy, ""),
        content: legacy,
        tags: [],
        pinned: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      try {
        const saved = await persist(migrated);
        if (loadSeqRef.current !== seq) return;
        rows = [saved];
        if (!hasTauriRuntime()) writeLocal(gameId, rows);
        migratedRef.current?.();
      } catch (err) {
        console.error("Failed to migrate legacy game notes:", err);
        rows = [migrated];
      }
    }

    if (loadSeqRef.current !== seq) return;
    rememberHashes(rows);
    setNotes(sortNotes(rows));
    setLoading(false);
  }, [gameId, persist, rememberHashes]);

  useEffect(() => {
    void reload();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [reload]);

  // Cross-window freshness: another window may have edited notes while this
  // one was unfocused — reload on regain-focus (the conflict guard covers
  // the note currently open in an editor).
  useEffect(() => {
    const onFocus = () => {
      if (!document.hidden) void reload();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);

  const createNote = useCallback(
    async (draft: GameNoteDraft): Promise<GameNote | null> => {
      const now = Date.now();
      const draftNote: GameNote = {
        id: newNoteId(),
        gameId,
        title: draft.title.trim(),
        content: draft.content,
        tags: draft.tags ?? [],
        pinned: false,
        createdAt: now,
        updatedAt: now,
      };
      setSorted((prev) => [...prev, draftNote]);
      if (!hasTauriRuntime()) {
        writeLocal(gameId, sortNotes([...notesRef.current, draftNote]));
        loadedHashRef.current.set(draftNote.id, noteHash(draftNote));
        return draftNote;
      }
      try {
        const saved = await invoke<GameNote>("save_game_note", { note: draftNote });
        setSorted((prev) => prev.map((n) => (n.id === draftNote.id ? saved : n)));
        loadedHashRef.current.set(saved.id, noteHash(saved));
        return saved;
      } catch (err) {
        console.error("Failed to create game note:", err);
        setSorted((prev) => prev.filter((n) => n.id !== draftNote.id));
        return null;
      }
    },
    [gameId, setSorted],
  );

  const updateNote = useCallback(
    async (note: GameNote, options?: UpdateNoteOptions): Promise<void> => {
      const previous = notesRef.current.find((n) => n.id === note.id);
      const stamped: GameNote = { ...note, updatedAt: Date.now() };
      setSorted((prev) =>
        prev.some((n) => n.id === stamped.id)
          ? prev.map((n) => (n.id === stamped.id ? stamped : n))
          : [...prev, stamped],
      );
      const rollback = () => {
        setSorted((prev) =>
          previous
            ? prev.map((n) => (n.id === previous.id ? previous : n))
            : prev.filter((n) => n.id !== stamped.id),
        );
      };
      if (!hasTauriRuntime()) {
        const next = sortNotes(
          notesRef.current.some((n) => n.id === stamped.id)
            ? notesRef.current.map((n) => (n.id === stamped.id ? stamped : n))
            : [...notesRef.current, stamped],
        );
        writeLocal(gameId, next);
        loadedHashRef.current.set(stamped.id, noteHash(stamped));
        return;
      }
      try {
        // Conflict guard: if the stored revision moved since load (another
        // window saved first), refuse to clobber it silently.
        if (!options?.force) {
          const remembered = loadedHashRef.current.get(stamped.id);
          if (remembered) {
            const fresh = await invoke<GameNote[]>("load_game_notes", { gameId });
            const stored = (fresh ?? []).find((n) => n.id === stamped.id);
            if (stored && noteHash(stored) !== remembered) {
              rollback();
              throw new NoteConflictError(stored);
            }
          }
        }
        const saved = await invoke<GameNote>("save_game_note", { note: stamped });
        setSorted((prev) => prev.map((n) => (n.id === saved.id ? saved : n)));
        loadedHashRef.current.set(saved.id, noteHash(saved));
      } catch (err) {
        if (err instanceof NoteConflictError) throw err;
        console.error("Failed to update game note:", err);
        rollback();
        throw err;
      }
    },
    [gameId, setSorted],
  );

  const deleteNote = useCallback(
    async (id: string): Promise<void> => {
      const previous = notesRef.current.find((n) => n.id === id);
      setSorted((prev) => prev.filter((n) => n.id !== id));
      if (!hasTauriRuntime()) {
        writeLocal(gameId, sortNotes(notesRef.current.filter((n) => n.id !== id)));
        loadedHashRef.current.delete(id);
        return;
      }
      try {
        await invoke<number>("delete_game_note", { id });
        loadedHashRef.current.delete(id);
      } catch (err) {
        console.error("Failed to delete game note:", err);
        if (previous) setSorted((prev) => [...prev, previous]);
        throw err;
      }
    },
    [gameId, setSorted],
  );

  const sortedNotes = useMemo(() => sortNotes(notes), [notes]);

  return useMemo(
    () => ({ notes: sortedNotes, loading, error, reload, createNote, updateNote, deleteNote }),
    [sortedNotes, loading, error, reload, createNote, updateNote, deleteNote]
  );
}
