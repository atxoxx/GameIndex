import { memo } from "react";
import type { PaletteItem } from "./commandPaletteTypes";
import { itemHasDrawerActions } from "./commandPaletteUtils";

interface CommandPaletteFooterProps {
  selectedItem: PaletteItem | null;
  itemCount: number;
  canPeek: boolean;
  t: (key: string, vars?: Record<string, unknown>) => string;
}

function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="cp-hint">
      <kbd className="cp-kbd">{keys}</kbd>
      <span>{label}</span>
    </span>
  );
}

function CommandPaletteFooterBase({
  selectedItem,
  itemCount,
  canPeek,
  t,
}: CommandPaletteFooterProps) {
  const canOpenActions = itemHasDrawerActions(selectedItem);
  const gameData = selectedItem?.gameData;
  const calcData = selectedItem?.calcData;

  return (
    <footer className="cp-footer">
      <div className="cp-hints">
        <Hint keys="↑↓" label={t("commandPalette.hintNavigate")} />
        <Hint keys="↵" label={t("commandPalette.hintSelect")} />
        {canPeek && <Hint keys="Ctrl+↵" label={t("commandPalette.hintPreview")} />}
        {canOpenActions && <Hint keys="Alt+↵" label={t("commandPalette.hintActions")} />}
        {gameData?.path && <Hint keys="Ctrl+O" label={t("commandPalette.openFolder")} />}
        {(gameData || calcData) && <Hint keys="Ctrl+C" label={t("commandPalette.copy")} />}
        {gameData && <Hint keys="Ctrl+Shift+C" label={t("commandPalette.copyTitle")} />}
        {selectedItem?.pinnable && <Hint keys="Ctrl+P" label={t("commandPalette.hintPin")} />}
        {selectedItem?.randomGameData && (
          <Hint keys="Ctrl+R" label={t("commandPalette.reroll")} />
        )}
        {selectedItem?.isRecent && (
          <Hint keys="Shift+Del" label={t("commandPalette.removeRecent")} />
        )}
        <Hint keys="Esc" label={t("commandPalette.hintClose")} />
      </div>

      <span className="cp-footer-count">
        {t("commandPalette.itemCount", { count: itemCount })}
      </span>
    </footer>
  );
}

export default memo(CommandPaletteFooterBase);
