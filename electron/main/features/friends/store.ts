/**
 * Friends / Nostr persistence.
 *
 * The renderer keeps its own friend graph as an opaque JSON document and only
 * asks the backend to persist it, so this module is intentionally dumb about
 * the schema (`src/pages/friendsStorage.ts` owns it).
 *
 * The Nostr signing key is the one sensitive value: losing it rotates the
 * user's identity, so it is encrypted with Electron's `safeStorage` and
 * stored in `kv.db` (`documents`). Nothing is ever written to
 * `localStorage`.
 */
import { safeStorage } from "electron";
import {
  deleteDocument,
  readDocumentRow,
  readDocumentText,
  writeDocumentJson,
  writeDocumentText,
} from "../../state/db/documents";
import { userDataPath } from "../../lib/paths";
import type {
  NostrIdentityErrorResult,
  NostrPrivkeyLoadResult,
  NostrPrivkeySaveResult,
} from "../../../../shared/ipc-contract";

const DB_FILE = "friends-db.json";
const SECRET_DOCUMENT = "friends-secrets";
const ENCRYPTED_PREFIX = "enc:v1:";
const PRIVATE_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

interface SecretDocument {
  nostrPrivkey: string | null;
}

/** Location of the pre-SQLite renderer document (parked on first run). */
export function friendsDbPath(): string {
  return userDataPath(DB_FILE);
}

/** Raw JSON text, exactly as the renderer round-trips it. */
export function loadFriendsDb(): string {
  try {
    return readDocumentText("kv", "friends-db", "");
  } catch (error) {
    console.error("[friends] failed to read database:", error);
    return "";
  }
}

export function saveFriendsDb(content: unknown): void {
  const text = typeof content === "string" ? content : JSON.stringify(content ?? {});
  writeDocumentText("kv", "friends-db", text);
}

/** Drop the stored graph (used when the renderer resets friends). */
export function clearFriendsDb(): void {
  deleteDocument("kv", "friends-db");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function identityError(operation: "read" | "save", error: unknown): NostrIdentityErrorResult {
  console.error(`[friends] could not ${operation} the Nostr identity:`, error);
  return { status: "error", error: errorMessage(error) };
}

function readSecretDocument(): SecretDocument | null {
  // Use the strict row reader rather than sqliteStore.read(): that helper
  // deliberately converts read/parse failures into a default document, which
  // is indistinguishable from a genuinely missing identity and could rotate it.
  const raw = readDocumentRow("kv", SECRET_DOCUMENT);
  if (raw === null) return null;

  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("the stored identity document is invalid");
  }
  if (!("nostrPrivkey" in parsed)) {
    throw new Error("the stored identity document has no private-key field");
  }
  const nostrPrivkey = (parsed as Record<string, unknown>).nostrPrivkey;
  if (nostrPrivkey === null) return { nostrPrivkey: null };
  if (typeof nostrPrivkey !== "string" || nostrPrivkey.length === 0) {
    throw new Error("the stored private-key field is invalid");
  }
  return { nostrPrivkey };
}

/**
 * Load the Nostr private key without ever confusing a storage/decrypt failure
 * with a missing identity. Legacy plaintext keys remain readable, but all new
 * writes use safeStorage.
 */
export function getNostrPrivkey(): NostrPrivkeyLoadResult {
  try {
    const stored = readSecretDocument();
    if (!stored || stored.nostrPrivkey === null) return { status: "missing" };

    const payload = stored.nostrPrivkey;
    let privateKey = payload;
    if (payload.startsWith(ENCRYPTED_PREFIX)) {
      privateKey = safeStorage.decryptString(
        Buffer.from(payload.slice(ENCRYPTED_PREFIX.length), "base64"),
      );
    }
    if (!PRIVATE_KEY_PATTERN.test(privateKey)) {
      throw new Error("the decrypted private key is invalid");
    }
    return { status: "ok", privateKey };
  } catch (error) {
    return identityError("read", error);
  }
}

/** Persist a Nostr private key. A failure is reported, never downgraded to a
 * plaintext write or a successful result. */
export function setNostrPrivkey(hex: unknown): NostrPrivkeySaveResult {
  try {
    const value = String(hex ?? "").trim();
    if (!PRIVATE_KEY_PATTERN.test(value)) {
      throw new Error("A Nostr private key must be 64 hexadecimal characters.");
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Encrypted Nostr identity storage is unavailable.");
    }
    const payload = `${ENCRYPTED_PREFIX}${safeStorage.encryptString(value).toString("base64")}`;
    writeDocumentJson("kv", SECRET_DOCUMENT, { nostrPrivkey: payload } satisfies SecretDocument);
    return { status: "ok" };
  } catch (error) {
    return identityError("save", error);
  }
}
