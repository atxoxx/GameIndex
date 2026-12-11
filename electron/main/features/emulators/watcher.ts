/**
 * ROM-folder watcher.
 *
 * Ported from `src-tauri/src/emulation.rs` (`start_rom_watcher`): every 25 s
 * (300 s when no emulator has a ROM folder) compare a cheap top-level signature
 * of each configured folder; when it changes, emit `rom-folder-changed` with
 * `{ emulatorId, folder, autoScan }`. The Emulators page listens for exactly
 * that event and either rescans automatically or offers a toast.
 *
 * The timer is `unref`'d so it never keeps the process alive, and it is skipped
 * in the boot smoke test (a synthetic run must not emit watcher noise).
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { emit } from "../../ipc";
import { listEmulators } from "./store";

const ACTIVE_INTERVAL_MS = 60_000;
const IDLE_INTERVAL_MS = 300_000;
/** Every fifth tick stats every entry so in-place edits are still noticed. */
const FULL_SWEEP_EVERY = 5;

type Signature = Array<[string, number, number]>;

let started = false;
let stopped = false;
/** Pending tick timer (initial + rescheduled), cancelled by stopRomWatcher. */
let pendingTimer: NodeJS.Timeout | null = null;

async function folderSignature(folder: string): Promise<Signature | null> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(folder, { withFileTypes: true });
  } catch {
    return null;
  }
  // Stats are independent per entry, but a ROM folder can hold tens of
  // thousands of files: stat them in bounded chunks (like the library scan)
  // instead of queuing every entry on libuv at once. Chunk order and the
  // per-entry failure handling are unchanged.
  const CHUNK = 16;
  const signature: Signature = [];
  for (let start = 0; start < entries.length; start += CHUNK) {
    const statted = await Promise.all(
      entries.slice(start, start + CHUNK).map(
        async (entry): Promise<[string, number, number] | null> => {
          try {
            const stat = await fsp.stat(path.join(folder, entry.name));
            return [entry.name, stat.size, Math.floor(stat.mtimeMs)];
          } catch {
            return null;
          }
        },
      ),
    );
    for (const row of statted) {
      if (row !== null) signature.push(row);
    }
  }
  signature.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return signature;
}

function signaturesEqual(left: Signature | null, right: Signature | null): boolean {
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) return false;
  }
  return true;
}

/** Start the watcher once (idempotent). Safe to call from the registrar. */
export function startRomWatcher(): void {
  if (started || stopped) return;
  started = true;
  if (process.env.GI_SMOKE_TEST === "1") return;

  const lastSignatures = new Map<string, Signature | null>();
  /** Folder mtime at the last full sweep: unchanged ⇒ nothing to compare. */
  const folderStamps = new Map<string, number>();
  let hasTargets = true;
  let tickCount = 0;

  const tick = async (): Promise<void> => {
    tickCount += 1;
    const fullSweep = tickCount === 1 || tickCount % FULL_SWEEP_EVERY === 0;
    try {
      const emulators = listEmulators();
      let targets = 0;
      for (const emulator of emulators) {
        const folder = emulator.romFolder.trim();
        if (!folder) continue;
        targets += 1;
        // A directory mtime changes when ROMs are added, removed or renamed -
        // the common case. Stat-ing every file each tick only pays off for
        // in-place edits, so that full signature runs every few minutes.
        let stamp = 0;
        try {
          stamp = (await fsp.stat(folder)).mtimeMs;
        } catch {
          /* missing folder: folderSignature handles it below */
        }
        if (stamp > 0 && !fullSweep && folderStamps.get(folder) === stamp) {
          continue;
        }
        folderStamps.set(folder, stamp);
        const current = await folderSignature(folder);
        const previous = lastSignatures.get(emulator.id);
        if (previous === undefined) {
          lastSignatures.set(emulator.id, current);
          continue;
        }
        if (current && !signaturesEqual(previous, current)) {
          lastSignatures.set(emulator.id, current);
          emit("rom-folder-changed", {
            emulatorId: emulator.id,
            folder,
            autoScan: emulator.autoScan === true,
          });
        }
      }
      const live = new Set(emulators.map((emulator) => emulator.id));
      for (const id of [...lastSignatures.keys()]) {
        if (!live.has(id)) lastSignatures.delete(id);
      }
      const liveFolders = new Set(
        emulators.map((emulator) => emulator.romFolder.trim()).filter(Boolean),
      );
      for (const folder of [...folderStamps.keys()]) {
        if (!liveFolders.has(folder)) folderStamps.delete(folder);
      }
      hasTargets = targets > 0;
    } catch (error) {
      console.error("[emulators] ROM folder watcher failed:", error);
    } finally {
      if (!stopped) {
        pendingTimer = setTimeout(
          () => void tick(),
          hasTargets ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS,
        );
        pendingTimer.unref();
      }
    }
  };

  pendingTimer = setTimeout(() => void tick(), ACTIVE_INTERVAL_MS);
  pendingTimer.unref();
}

/** Stop the watcher (tests / app teardown). Cancels any pending tick. */
export function stopRomWatcher(): void {
  stopped = true;
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}
