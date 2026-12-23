import { formatPlayTime } from "../../types/game";

/** Fixed mood vocabulary; stored as a stable key and translated in the UI. */
export const SESSION_MOODS = [
  "great",
  "good",
  "okay",
  "tired",
  "frustrated",
  "relaxed",
] as const;

export type SessionMood = (typeof SESSION_MOODS)[number];

export const MAX_SESSION_NOTE_LENGTH = 20_000;
export const MAX_TAG_LENGTH = 32;
export const MAX_SESSION_TAGS = 12;
export const MAX_COMPANIONS_LENGTH = 80;
export const MAX_SESSION_SCREENSHOTS = 2;
export const MAX_SCREENSHOT_DATA_URL_LENGTH = 120_000;

const SCREENSHOT_DATA_URL = /^data:image\/(png|jpeg|jpg|webp);base64,[a-z0-9+/=]+$/i;

export function isSessionMood(value: unknown): value is SessionMood {
  return typeof value === "string" && (SESSION_MOODS as readonly string[]).includes(value);
}

export function sanitizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const clean = entry.trim().slice(0, MAX_TAG_LENGTH);
    if (!clean) continue;
    if (out.some((tag) => tag.toLowerCase() === clean.toLowerCase())) continue;
    out.push(clean);
    if (out.length >= MAX_SESSION_TAGS) break;
  }
  return out;
}

export function sanitizeRating(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return undefined;
  const rounded = Math.round(n);
  if (rounded < 1 || rounded > 5) return undefined;
  return rounded;
}

export function sanitizeMood(value: unknown): SessionMood | undefined {
  return isSessionMood(value) ? value : undefined;
}

export function sanitizeCompanions(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim().slice(0, MAX_COMPANIONS_LENGTH);
  return clean || undefined;
}

export function isValidScreenshotDataUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_SCREENSHOT_DATA_URL_LENGTH &&
    SCREENSHOT_DATA_URL.test(value)
  );
}

export function sanitizeScreenshots(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const entry of value) {
    if (!isValidScreenshotDataUrl(entry)) continue;
    if (out.includes(entry)) continue;
    out.push(entry);
    if (out.length >= MAX_SESSION_SCREENSHOTS) break;
  }
  return out.length > 0 ? out : undefined;
}

function readFileAsDataUrl(file: File, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const reader = new FileReader();
    let settled = false;
    const cleanup = () => {
      reader.onload = null;
      reader.onerror = null;
      reader.onabort = null;
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      try {
        reader.abort();
      } catch {
        /* already finished */
      }
      fail(new Error("aborted"));
    };
    reader.onload = () => {
      if (settled) return;
      if (typeof reader.result === "string") {
        settled = true;
        cleanup();
        resolve(reader.result);
      } else {
        fail(new Error("read failed"));
      }
    };
    reader.onerror = () => fail(reader.error ?? new Error("read failed"));
    reader.onabort = () => fail(new Error("aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const image = new Image();
    let settled = false;
    const cleanup = () => {
      image.onload = null;
      image.onerror = null;
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      image.src = "";
      reject(new Error("aborted"));
    };
    image.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(image);
    };
    image.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      image.src = "";
      reject(new Error("image decode failed"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    image.src = src;
  });
}

/**
 * Convert a picked screenshot into a small JPEG data URL. Images are capped by
 * pixel dimension and re-encoded at decreasing quality until the stored string
 * fits under `MAX_SCREENSHOT_DATA_URL_LENGTH` (~120 KB), keeping localStorage
 * usage bounded. Returns null when the file is not a usable raster image.
 */
export async function downscaleScreenshotFile(
  file: File,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!file || typeof file.type !== "string" || !file.type.startsWith("image/")) return null;
  if (file.type === "image/svg+xml") return null;
  if (file.size > 20 * 1024 * 1024) return null;
  if (typeof document === "undefined") return null;
  if (signal?.aborted) return null;
  try {
    const source = await readFileAsDataUrl(file, signal);
    if (signal?.aborted) return null;
    const image = await loadImage(source, signal);
    if (signal?.aborted) {
      image.src = "";
      return null;
    }
    if (!image.naturalWidth || !image.naturalHeight) {
      image.src = "";
      return null;
    }

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) {
      image.src = "";
      return null;
    }

    let maxSide = 960;
    let quality = 0.74;
    let last: string | null = null;
    try {
      for (let attempt = 0; attempt < 7; attempt += 1) {
        if (signal?.aborted) return null;
        const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.width = width;
        canvas.height = height;
        context.fillStyle = "rgb(255, 255, 255)";
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        last = dataUrl;
        if (isValidScreenshotDataUrl(dataUrl)) return dataUrl;
        maxSide = Math.round(maxSide * 0.8);
        quality = Math.max(0.4, quality - 0.06);
      }
      return last && isValidScreenshotDataUrl(last) ? last : null;
    } finally {
      // Release the decoded bitmap and the canvas backing store immediately
      // instead of waiting for GC.
      image.src = "";
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return null;
  }
}

// ─── Live session note queue ─────────────────────────────────────────────────
// Notes taken while a game is running are keyed by gameId + launch timestamp so
// they cannot leak from one launch into the next. They stay in localStorage as a
// copyable queue; they are not silently attached to a future DB session.

export interface LiveNoteEntry {
  id: string;
  gameId: string;
  gameName: string;
  launchAt: number;
  elapsedSeconds: number;
  text: string;
  createdAt: number;
}

export const LIVE_NOTES_KEY = "gamelib.activity.liveNotes.v1";
export const MAX_LIVE_NOTES = 120;
export const MAX_LIVE_NOTE_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeLiveNote(value: unknown): LiveNoteEntry | null {
  if (!isRecord(value)) return null;
  const gameId = typeof value.gameId === "string" ? value.gameId.trim() : "";
  const text = typeof value.text === "string" ? value.text.trim().slice(0, MAX_LIVE_NOTE_LENGTH) : "";
  const gameName = typeof value.gameName === "string" ? value.gameName.slice(0, 200) : "";
  const launchAt = typeof value.launchAt === "number" && Number.isFinite(value.launchAt) ? value.launchAt : 0;
  const elapsedSeconds =
    typeof value.elapsedSeconds === "number" && Number.isFinite(value.elapsedSeconds)
      ? Math.max(0, Math.round(value.elapsedSeconds))
      : 0;
  const createdAt =
    typeof value.createdAt === "number" && Number.isFinite(value.createdAt) ? value.createdAt : Date.now();
  const id = typeof value.id === "string" && value.id ? value.id : `${createdAt}-${Math.random()}`;
  if (!gameId || !text) return null;
  return { id, gameId, gameName, launchAt, elapsedSeconds, text, createdAt };
}

export function readLiveNotes(storage: Storage | undefined = globalThis.localStorage): LiveNoteEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(LIVE_NOTES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: LiveNoteEntry[] = [];
    for (const entry of parsed) {
      const clean = sanitizeLiveNote(entry);
      if (clean) out.push(clean);
    }
    return out.slice(-MAX_LIVE_NOTES);
  } catch {
    return [];
  }
}

function writeLiveNotes(
  notes: LiveNoteEntry[],
  storage: Storage | undefined = globalThis.localStorage,
): void {
  if (!storage) return;
  try {
    storage.setItem(LIVE_NOTES_KEY, JSON.stringify(notes.slice(-MAX_LIVE_NOTES)));
  } catch {
    /* quota/private mode — in-memory caller still holds the note */
  }
}

export function addLiveNote(
  input: Omit<LiveNoteEntry, "id" | "createdAt">,
  storage: Storage | undefined = globalThis.localStorage,
): LiveNoteEntry | null {
  const text = input.text.trim().slice(0, MAX_LIVE_NOTE_LENGTH);
  if (!text || !input.gameId) return null;
  const entry: LiveNoteEntry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    gameId: input.gameId,
    gameName: input.gameName,
    launchAt: input.launchAt,
    elapsedSeconds: Math.max(0, Math.round(input.elapsedSeconds)),
    text,
    createdAt: Date.now(),
  };
  writeLiveNotes([...readLiveNotes(storage), entry], storage);
  return entry;
}

export function clearLiveNotesForLaunch(
  gameId: string,
  launchAt: number,
  storage: Storage | undefined = globalThis.localStorage,
): void {
  const remaining = readLiveNotes(storage).filter(
    (entry) => !(entry.gameId === gameId && entry.launchAt === launchAt),
  );
  writeLiveNotes(remaining, storage);
}

export function liveNotesForLaunch(
  notes: LiveNoteEntry[],
  gameId: string,
  launchAt: number,
): LiveNoteEntry[] {
  return notes.filter((entry) => entry.gameId === gameId && entry.launchAt === launchAt);
}

export function formatLiveNotesForCopy(
  notes: LiveNoteEntry[],
  language: string,
  gameName: string,
): string {
  const header = gameName.trim() || notes[0]?.gameName || "";
  const lines = notes.map((entry) => {
    const elapsed = entry.elapsedSeconds < 60
      ? `${entry.elapsedSeconds}s`
      : formatPlayTime(Math.round(entry.elapsedSeconds / 60));
    const clock = new Date(entry.createdAt).toLocaleTimeString(language, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return `[${elapsed} · ${clock}] ${entry.text}`;
  });
  return [header, ...lines].filter(Boolean).join("\n");
}
