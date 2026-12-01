import type { ExportFormatId } from "../../export/types";
import {
  toCsv,
  toHtmlTable,
  toMarkdownTable,
  toPlainText,
  toPrettyJson,
  type ExportColumn,
  type ExportRow,
} from "../../export/serialize";
import { ExportModal } from "../ui/ExportModal";
import { useLanguage } from "../../context/LanguageContext";
import type { ModPreset } from "./ModPresetsModal";

interface ModPresetExportModalProps {
  open: boolean;
  onClose: () => void;
  preset: ModPreset | null;
  gameName: string;
}

const COLUMNS: ExportColumn[] = [
  { key: "mod", label: "Mod ID" },
  { key: "enabled", label: "Enabled" },
  { key: "order", label: "Load order" },
];

/** One load-order preset on the shared export dialog. */
export function ModPresetExportModal({
  open,
  onClose,
  preset,
  gameName,
}: ModPresetExportModalProps) {
  const { t } = useLanguage();

  const order = preset?.order ?? Object.keys(preset?.modStates ?? {});
  const rows: ExportRow[] = order.map((modId, index) => ({
    mod: modId,
    enabled: preset?.modStates[modId] ? "yes" : "no",
    order: index + 1,
  }));

  const build = (format: ExportFormatId): string => {
    if (!preset) return "";
    if (format === "json") return toPrettyJson({ ...preset, game: gameName });
    const table = { columns: COLUMNS, rows };
    if (format === "csv") return toCsv(table);
    if (format === "html") return toHtmlTable(table, preset.name);
    if (format === "text") return toPlainText(table);
    return [`# ${preset.name}`, "", `*${gameName}*`, "", toMarkdownTable(table), ""].join(
      "\n",
    );
  };

  return (
    <ExportModal
      open={open}
      onClose={onClose}
      title={t("mods.presets.export")}
      subtitle={preset?.name}
      formats={["json", "markdown", "csv", "html", "text"]}
      defaultFormat="json"
      filenameBase={`gameindex_preset_${preset?.name ?? "preset"}`}
      count={rows.length}
      disabled={!preset}
      onBuild={build}
    />
  );
}

export default ModPresetExportModal;
