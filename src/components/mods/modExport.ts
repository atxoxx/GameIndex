import type { Game } from "../../types/game";
import { gameDisplayName } from "../../types/game";
import type { GameMod } from "../../types/mods";

export type ModExportFormat = "markdown" | "text";

/**
 * Published file id of an installed Steam Workshop item. The scanner writes it
 * into `notes`; older rows only carry it as the folder name.
 */
export function workshopItemId(mod: GameMod): string | null {
  if (mod.engine !== "workshop") return null;
  const fromNotes = mod.notes?.match(/workshop:(\d+)/);
  if (fromNotes) return fromNotes[1];
  const fromPath = mod.path.match(/(\d+)(?:\.disabled)?[\\/]?$/);
  return fromPath ? fromPath[1] : null;
}

/** True while the scanner had no local manifest to read a title from. */
export function isWorkshopPlaceholder(name: string): boolean {
  return /^workshop #\d+$/i.test(name.trim());
}

/**
 * Export label for a mod. Workshop rows keep the id so readers can look the
 * item up, and gain the Steam title once it has been fetched.
 */
export function exportModName(mod: GameMod, titles: Record<string, string>): string {
  const id = workshopItemId(mod);
  if (!id || !isWorkshopPlaceholder(mod.name)) return mod.name;
  const title = titles[id]?.trim();
  return title ? `${title} (Workshop #${id})` : `Workshop #${id}`;
}

/** Table cells cannot carry pipes or newlines. */
function cell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

export function buildModExport(
  game: Game,
  mods: GameMod[],
  format: ModExportFormat,
  workshopTitles: Record<string, string> = {},
): string {
  const names = mods.map((mod) => exportModName(mod, workshopTitles));

  if (format === "markdown") {
    const header = `### ${gameDisplayName(game)} — Mod Load Order (${mods.length} mods)\n\n| # | Status | Mod Name | Version | Engine | Size |\n|---|---|---|---|---|---|`;
    const rows = mods.map((mod, index) => {
      const status = mod.enabled ? "✅ Enabled" : "❌ Disabled";
      const version = mod.version ? `v${mod.version}` : "—";
      const size = mod.sizeBytes ? `${(mod.sizeBytes / 1024 / 1024).toFixed(1)} MB` : "—";
      return `| ${index + 1} | ${status} | ${cell(names[index])} | ${cell(version)} | ${cell(mod.engine)} | ${size} |`;
    });
    return [header, ...rows].join("\n");
  }

  const header = `=== ${gameDisplayName(game)} Mod Load Order (${mods.length} mods) ===\n`;
  const rows = mods.map((mod, index) => {
    const mark = mod.enabled ? "[x]" : "[ ]";
    const version = mod.version ? ` v${mod.version}` : "";
    return `${index + 1}. ${mark} ${cell(names[index])}${version} (${mod.engine})`;
  });
  return header + rows.join("\n");
}
