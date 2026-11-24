/**
 * Atomic file writes for artwork and capture derivatives.
 *
 * The UI can request another read of the same path while a write is in flight,
 * so a partially-written image must never be visible under its final name.
 * Every write lands in a unique sibling temp file first, then renames over the
 * destination (an atomic replace on NTFS and POSIX). A failed write removes its
 * temp file and rethrows.
 */
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

function tempPathFor(destination: string): string {
  const suffix = crypto.randomBytes(6).toString("hex");
  return `${destination}.${process.pid}.${suffix}.tmp`;
}

export async function writeFileAtomic(
  destination: string,
  bytes: Uint8Array | string,
): Promise<void> {
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  const temp = tempPathFor(destination);
  try {
    await fsp.writeFile(temp, bytes);
    await fsp.rename(temp, destination);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function copyFileAtomic(source: string, destination: string): Promise<void> {
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  const temp = tempPathFor(destination);
  try {
    await fsp.copyFile(source, temp);
    await fsp.rename(temp, destination);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
