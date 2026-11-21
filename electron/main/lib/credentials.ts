/**
 * Runtime user credentials (keys the user enters in Settings).
 *
 * `lib/secrets.ts` holds build-time/injected API keys; this module holds the
 * small SQLite-backed key/value document that used to live inside the mod
 * source client. Keeping both in `lib` means features no longer each invent a
 * private credential store, and the on-disk layout stays stable
 * (`mods/source-keys.json` → `db/mods`) so existing keys survive the move.
 */
import { createSqliteStore } from "../state/sqliteStore";
import { warnOnce } from "./warnOnce";

interface CredentialDocument {
  keys: Record<string, string>;
}

const store = createSqliteStore<CredentialDocument>({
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

/** Read a stored credential, or null when it is unset/blank. */
export function getStoredCredential(key: string): string | null {
  const value = store.read().keys[key]?.trim();
  return value ? value : null;
}

/** Store or clear a credential. Empty/blank values remove the entry. */
export function setStoredCredential(key: string, value: string): void {
  const current = store.read();
  const keys = { ...current.keys };
  if (value.trim()) keys[key] = value.trim();
  else delete keys[key];
  try {
    store.write({ keys });
  } catch (error) {
    warnOnce("credentials", "could not persist a credential", error);
  }
}
