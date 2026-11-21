/**
 * MangoHud log locations, shared by the compatibility launcher and the
 * telemetry log reader. Kept dependency-free in `lib` so the compatibility
 * feature does not have to import the telemetry feature just to find a folder.
 */
import os from "node:os";
import path from "node:path";

/** Sanitize a game id for use as a directory name. */
export function safeGameFolder(gameId: string): string {
  return gameId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/** Directory the compatibility launcher writes this game's MangoHud CSV to. */
export function mangohudLogDir(gameId?: string): string {
  const dataHome =
    process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), ".local", "share");
  const root = path.join(dataHome, "MangoHud", "GameIndex");
  return gameId ? path.join(root, safeGameFolder(gameId)) : root;
}
