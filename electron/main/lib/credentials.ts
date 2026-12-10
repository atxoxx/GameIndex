/**
 * Runtime user credentials (keys the user enters in Settings).
 *
 * `lib/secrets.ts` holds build-time/injected API keys; this module holds the
 * mod-source API keys. They now live in the `kv` domain through
 * `lib/secureDocument.ts` (safeStorage-encrypted when the OS keyring is
 * available, plaintext payload only as that helper's documented fallback).
 * The legacy plaintext document (`mods` domain, `source-keys`) is upgraded
 * in place on first read/write and then cleared.
 */
import { createSqliteStore } from "../state/sqliteStore";
import { deleteSecret, readSecret, writeSecret } from "./secureDocument";
import { warnOnce } from "./warnOnce";

interface CredentialDocument {
  keys: Record<string, string>;
}

const SECRET_NAME = "mod-source-keys";

/** Legacy plaintext store, kept only to migrate existing keys forward. */
const legacyStore = createSqliteStore<CredentialDocument>({
  domain: "mods",
  document: "source-keys",
  createDefault: () => ({ keys: {} }),
  normalize: (value) => ({
    keys:
      value.keys && typeof value.keys === "object" && !Array.isArray(value.keys)
        ? Object.fromEntries(
            Object.entries(value.keys).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : {},
  }),
});

function validKeys(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = (value as { keys?: unknown }).keys;
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return null;
  return Object.fromEntries(
    Object.entries(keys as Record<string, unknown>).filter(
      (entry): entry is [string, string] =>
        typeof entry[0] === "string" && typeof entry[1] === "string" && entry[1].trim().length > 0,
    ),
  );
}

function readSecureKeys(): Record<string, string> | null {
  try {
    return validKeys(readSecret<CredentialDocument>(SECRET_NAME));
  } catch {
    return null;
  }
}

/** Legacy keys, upgraded into the encrypted store (and cleared) on success. */
function migrateLegacyKeys(): Record<string, string> {
  let legacy: Record<string, string> = {};
  try {
    legacy = validKeys(legacyStore.read()) ?? {};
  } catch {
    return {};
  }
  if (Object.keys(legacy).length === 0) return legacy;
  try {
    writeSecret(SECRET_NAME, { keys: legacy });
    legacyStore.write({ keys: {} });
  } catch (error) {
    warnOnce("credentials", "could not migrate legacy source keys", error);
  }
  return legacy;
}

function loadKeys(): Record<string, string> {
  return readSecureKeys() ?? migrateLegacyKeys();
}

/** Read a stored credential, or null when it is unset/blank. */
export function getStoredCredential(key: string): string | null {
  const value = loadKeys()[key]?.trim();
  return value ? value : null;
}

/** Store or clear a credential. Empty/blank values remove the entry. */
export function setStoredCredential(key: string, value: string): void {
  const keys = { ...loadKeys() };
  if (value.trim()) keys[key] = value.trim();
  else delete keys[key];
  try {
    if (Object.keys(keys).length > 0) writeSecret(SECRET_NAME, { keys });
    else deleteSecret(SECRET_NAME);
    // Any plaintext that predates this write must not linger behind.
    try {
      if (Object.keys(validKeys(legacyStore.read()) ?? {}).length > 0) {
        legacyStore.write({ keys: {} });
      }
    } catch {
      /* legacy cleanup is best-effort */
    }
  } catch (error) {
    warnOnce("credentials", "could not persist a credential", error);
  }
}
