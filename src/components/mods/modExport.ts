import type { Game } from "../../types/game";
import { gameDisplayName } from "../../types/game";
import type { GameMod } from "../../types/mods";
import { exportModName, workshopItemId } from "./modNames";
import {
  toCsv,
  toHtmlTable,
  toPrettyJson,
  type ExportColumn,
  type ExportRow,
} from "../../export/serialize";

export type ModExportFormat =
  | "markdown"
  | "text"
  | "json"
  | "csv"
  | "html";

/** Table cells cannot carry pipes or newlines. */
function cell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

function sizeLabel(bytes?: number): string {
  return bytes ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : "";
}

export function buildModExport(
  game: Game,
  mods: GameMod[],
  format: ModExportFormat,
  workshopTitles: Record<string, string> = {},
): string {
  const names = mods.map((mod) => exportModName(mod, workshopTitles));
  const title = `${gameDisplayName(game)} — Mod Load Order (${mods.length} mods)`;

  if (format === "markdown") {
    const header = `### ${title}\n\n| # | Status | Mod Name | Version | Engine | Size |\n|---|---|---|---|---|---|`;
    const rows = mods.map((mod, index) => {
      const status = mod.enabled ? "✅ Enabled" : "❌ Disabled";
      const version = mod.version ? `v${mod.version}` : "—";
      const size = sizeLabel(mod.sizeBytes) || "—";
      return `| ${index + 1} | ${status} | ${cell(names[index])} | ${cell(version)} | ${cell(mod.engine)} | ${size} |`;
    });
    return [header, ...rows].join("\n");
  }

  if (format === "text") {
    const header = `=== ${title} ===\n`;
    const rows = mods.map((mod, index) => {
      const mark = mod.enabled ? "[x]" : "[ ]";
      const version = mod.version ? ` v${mod.version}` : "";
      return `${index + 1}. ${mark} ${cell(names[index])}${version} (${mod.engine})`;
    });
    return header + rows.join("\n");
  }

  const columns: ExportColumn[] = [
    { key: "index", label: "#" },
    { key: "enabled", label: "Enabled" },
    { key: "name", label: "Mod name" },
    { key: "version", label: "Version" },
    { key: "author", label: "Author" },
    { key: "engine", label: "Engine" },
    { key: "kind", label: "Kind" },
    { key: "size", label: "Size" },
    { key: "loadOrder", label: "Load order" },
  ];
  const rows: ExportRow[] = mods.map((mod, index) => ({
    index: index + 1,
    enabled: mod.enabled ? "yes" : "no",
    name: names[index],
    version: mod.version ?? "",
    author: mod.author ?? "",
    engine: mod.engine,
    kind: mod.kind,
    size: sizeLabel(mod.sizeBytes),
    loadOrder: mod.loadOrder,
  }));

  if (format === "csv") return toCsv({ columns, rows });
  if (format === "html") return toHtmlTable({ columns, rows }, title);

  return toPrettyJson({
    exportedAt: new Date().toISOString(),
    game: { id: game.id, name: gameDisplayName(game) },
    total: mods.length,
    mods: mods.map((mod, index) => ({
      order: index + 1,
      enabled: mod.enabled,
      name: names[index],
      version: mod.version ?? null,
      author: mod.author ?? null,
      engine: mod.engine,
      kind: mod.kind,
      sizeBytes: mod.sizeBytes ?? null,
      loadOrder: mod.loadOrder,
      // Same derivation as the display name: older rows only carry the id
      // as their folder name (no `workshop:<id>` note to regex).
      workshopItemId: workshopItemId(mod),
    })),
  });
}
