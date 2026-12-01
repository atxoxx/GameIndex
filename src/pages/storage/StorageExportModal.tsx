import { useMemo } from "react";
import type { Game, SizeUnit } from "../../types/game";
import { formatSize } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";
import { formatDateTime } from "../../utils/localeFormat";
import { ExportModal } from "../../components/ui/ExportModal";
import { defaultExportBase, type ExportFormatId } from "../../export/types";
import {
  toHtmlTable,
  toMarkdownTable,
  toPlainText,
  type ExportColumn,
  type ExportRow,
} from "../../export/serialize";
import {
  driveOf,
  exportStorageReportCsv,
  exportStorageReportJson,
  gameTotalBytes,
} from "./utils";

interface StorageExportModalProps {
  open: boolean;
  onClose: () => void;
  games: Game[];
  unit: SizeUnit;
}

const COLUMNS: ExportColumn[] = [
  { key: "name", label: "Name" },
  { key: "platform", label: "Platform" },
  { key: "size", label: "Game size" },
  { key: "mods", label: "Mods size" },
  { key: "total", label: "Total footprint" },
  { key: "drive", label: "Drive" },
  { key: "installPath", label: "Install path" },
  { key: "modsPath", label: "Mods path" },
  { key: "detected", label: "Last detected" },
];

export function StorageExportModal({
  open,
  onClose,
  games,
  unit,
}: StorageExportModalProps) {
  const { t, language } = useLanguage();

  const rows = useMemo<ExportRow[]>(
    () =>
      games.map((game) => ({
        name: game.name,
        platform: game.platform ?? "",
        size: formatSize(game.sizeBytes ?? 0, unit),
        mods: formatSize(game.modsSizeBytes ?? 0, unit),
        total: formatSize(gameTotalBytes(game), unit),
        drive: driveOf(game.sizeRootPath),
        installPath: game.sizeRootPath || game.path || "",
        modsPath: game.modsFolder ?? "",
        detected: game.sizeDetectedAt
          ? formatDateTime(game.sizeDetectedAt, language)
          : "",
      })),
    [games, unit],
  );

  const build = (format: ExportFormatId): string => {
    if (format === "json") return exportStorageReportJson(games);
    if (format === "csv") return exportStorageReportCsv(games, unit);
    const table = { columns: COLUMNS, rows };
    if (format === "markdown") return toMarkdownTable(table);
    if (format === "html")
      return toHtmlTable(table, t("storage.batch.exportReport"));
    return toPlainText(table);
  };

  return (
    <ExportModal
      open={open}
      onClose={onClose}
      title={t("storage.batch.exportReport")}
      defaultFormat="csv"
      filenameBase={defaultExportBase("storage")}
      count={games.length}
      disabled={games.length === 0}
      onBuild={build}
    />
  );
}

export default StorageExportModal;
