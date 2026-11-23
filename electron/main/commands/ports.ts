/**
 * Ports catalogue commands (unofficial PC ports tab).
 *
 * `get_ports_catalog` answers from the merged cache instantly and
 * `refresh_ports_catalog` starts the multi-source sync, so the renderer can
 * paint the last catalog while refreshing in the background. The sync streams
 * `ports:sync` events (start/progress/source-done/done) with partial catalogs;
 * `get_ports_sync_status` exposes the same progress for a poll fallback.
 */
import { registerCommands, type CommandHandler } from "../ipc";
import {
  readFlag as flag,
  readKeyTrimmedString as text,
  readStringArray,
} from "../lib/args";
import { getPortCover, getPortCovers } from "../features/ports/covers";
import { fetchPortReadme, fetchPortRepoMeta } from "../features/ports/readme";
import {
  getPortsCatalog,
  getPortsSyncProgress,
  refreshPortsCatalog,
} from "../features/ports/sync";
import type { PortSourceId } from "../../../src/types/port";

export const portCommands: Record<string, CommandHandler> = {
  get_ports_catalog: () => getPortsCatalog(),

  // `sources` (optional string[]) retries only those sources; omitted means all.
  refresh_ports_catalog: (args) =>
    refreshPortsCatalog(
      flag(args, "force"),
      readStringArray(args.sources) as PortSourceId[],
    ),

  get_ports_sync_status: () => getPortsSyncProgress(),

  get_port_cover: (args) => {
    const name = text(args, "name");
    if (!name) throw new Error("get_port_cover requires a name");
    return getPortCover(name, flag(args, "refresh"));
  },

  get_port_covers: (args) => {
    const names = Array.isArray(args.names)
      ? args.names.map((value) => String(value)).filter(Boolean)
      : [];
    return getPortCovers(names);
  },

  get_port_readme: (args) => {
    const url = text(args, "url");
    if (!url) throw new Error("get_port_readme requires a url");
    return fetchPortReadme(url);
  },

  get_port_repo: (args) => fetchPortRepoMeta(text(args, "url")),
};

export function registerPortCommands(): void {
  registerCommands(portCommands);
}
