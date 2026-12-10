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
import { fetchPortReadme, fetchPortRepoMeta, fetchPortReleases } from "../features/ports/readme";
import {
  applyRepoMetaToCatalog,
  cancelPortsSync,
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

  // Cooperative cancel: the running sync stops between pages and finishes as
  // a partial merge. Returns whether a run was active to cancel.
  cancel_ports_sync: () => cancelPortsSync(),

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

  get_port_repo: async (args) => {
    const url = text(args, "url");
    const meta = await fetchPortRepoMeta(url);
    // Fold the fresh facts into the merged catalog so the card improves
    // without waiting for the next sync. Best-effort: a patch failure must
    // never fail the lookup itself.
    if (meta) {
      try {
        applyRepoMetaToCatalog(url, meta);
      } catch (error) {
        console.warn("[ports] could not patch catalog from repo meta:", error);
      }
    }
    return meta;
  },

  get_port_releases: (args) => {
    const url = text(args, "url");
    if (!url) throw new Error("get_port_releases requires a url");
    return fetchPortReleases(url);
  },
};

export function registerPortCommands(): void {
  registerCommands(portCommands);
}
