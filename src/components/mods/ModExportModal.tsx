import { memo } from "react";
import { useLanguage } from "../../context/LanguageContext";
import type { Game } from "../../types/game";
import type { GameMod } from "../../types/mods";
import { ExportModal } from "../ui/ExportModal";
import { defaultExportBase, type ExportFormatId } from "../../export/types";
import { buildModExport, type ModExportFormat } from "./modExport";

interface ModExportModalProps {
  game: Game;
  mods: GameMod[];
  /** Workshop titles resolved by the workspace (see useWorkshopTitles). */
  workshopTitles?: Record<string, string>;
  resolvingTitles?: boolean;
  isOpen: boolean;
  onClose: () => void;
}

function ModExportModal({
  game,
  mods,
  workshopTitles = {},
  resolvingTitles = false,
  isOpen,
  onClose,
}: ModExportModalProps) {
  const { t } = useLanguage();

  const build = (format: ExportFormatId) =>
    buildModExport(
      game,
      mods,
      format as ModExportFormat,
      workshopTitles,
    );

  return (
    <ExportModal
      open={isOpen}
      onClose={onClose}
      title={t("mods.export.title")}
      subtitle={t("mods.export.subtitle")}
      defaultFormat="markdown"
      filenameBase={defaultExportBase(`mods-${game.name}`)}
      count={mods.length}
      disabled={mods.length === 0}
      renderOptions={() =>
        resolvingTitles ? (
          <p className="export-modal__hint" role="status">
            {t("mods.export.resolvingTitles")}
          </p>
        ) : null
      }
      preview={(format) => build(format)}
      onBuild={build}
    />
  );
}

export default memo(ModExportModal);
