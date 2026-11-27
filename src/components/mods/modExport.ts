import type { Game } from "../../types/game";
import { gameDisplayName } from "../../types/game";
import type { GameMod } from "../../types/mods";
import { exportModName } from "./modNames";

export type ModExportFormat = "markdown" | "text";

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
