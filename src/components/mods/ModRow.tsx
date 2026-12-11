import { memo } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { ENGINE_LABELS, type GameMod, type ModEngine } from "../../types/mods";
import { exportModName, isWorkshopPlaceholder, modDisplayName, workshopItemId } from "./modNames";

function formatModSize(bytes?: number): string {
  if (bytes == null || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

interface ModRowProps {
  mod: GameMod;
  workshopTitles: Record<string, string>;
  orderIndex: number;
  isSelected: boolean;
  isMultiSelected: boolean;
  hasConflict: boolean;
  showEngine: boolean;
  dragEnabled: boolean;
  dragOver: boolean;
  elementRef?: (element: HTMLDivElement | null) => void;
  onSelect: () => void;
  onToggleSelect: (shiftKey: boolean) => void;
  onToggleEnabled: () => void;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onContextMenu?: (e: React.MouseEvent, mod: GameMod) => void;
}

function ModRowBase({
  mod,
  workshopTitles,
  orderIndex,
  isSelected,
  isMultiSelected,
  hasConflict,
  showEngine,
  dragEnabled,
  dragOver,
  elementRef,
  onSelect,
  onToggleSelect,
  onToggleEnabled,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onContextMenu,
}: ModRowProps) {
  const { t } = useLanguage();
  const engineLabel = ENGINE_LABELS[mod.engine as ModEngine] ?? mod.engine;
  const displayName = modDisplayName(mod, workshopTitles);
  const fullName = exportModName(mod, workshopTitles);

  return (
    <div
      ref={elementRef}
      role="option"
      aria-selected={isSelected}
      tabIndex={0}
      className={[
        "mods-row",
        isSelected ? "selected" : "",
        isMultiSelected ? "multi-selected" : "",
        mod.enabled ? "" : "disabled",
        dragOver ? "drag-over" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={onSelect}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, mod) : undefined}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      draggable={dragEnabled}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        type="checkbox"
        className="mods-row-checkbox"
        checked={isMultiSelected}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => onToggleSelect((e.nativeEvent as MouseEvent).shiftKey)}
        title={t("mods.selectModTitle")}
        aria-label={t("mods.selectModTitle")}
      />

      {dragEnabled && (
        <span className="mods-drag-handle" aria-hidden title={t("mods.loadOrderHint")}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="5" r="1" />
            <circle cx="9" cy="12" r="1" />
            <circle cx="9" cy="19" r="1" />
            <circle cx="15" cy="5" r="1" />
            <circle cx="15" cy="12" r="1" />
            <circle cx="15" cy="19" r="1" />
          </svg>
        </span>
      )}

      <span className="mods-order-num">#{orderIndex + 1}</span>

      <label className="mods-toggle-switch" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          checked={mod.enabled}
          onChange={onToggleEnabled}
          aria-label={t("mods.toggleMod", {
            name: displayName,
            state: mod.enabled ? t("mods.disabled") : t("mods.enabled"),
          })}
        />
        <span className="mods-toggle-slider" />
      </label>

      <div className="mods-row-main">
        <span className="mods-row-name" title={fullName}>
          {displayName}
        </span>
        <div className="mods-row-sub">
          {mod.version && (
            <span className="mods-row-version" title={`v${mod.version}`}>
              v{mod.version}
            </span>
          )}
          {mod.author && (
            <span className="mods-row-author" title={mod.author}>
              <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
              <span>{mod.author}</span>
            </span>
          )}
        </div>
      </div>

      <div className="mods-row-badges">
        {mod.updateAvailable && (
          <span className="mods-badge mods-badge-update" title={t("mods.updateAvailable")}>
            ↑
          </span>
        )}
        {hasConflict && (
          <span className="mods-badge mods-badge-conflict" title={t("mods.filter.conflicts")}>
            ⚠
          </span>
        )}
        {showEngine && <span className="mods-engine-chip">{engineLabel}</span>}
        <span className="mods-row-size">{formatModSize(mod.sizeBytes)}</span>
      </div>
    </div>
  );
}

export default memo(ModRowBase, (prev, next) => {
  // Data-only comparison: the callbacks are row-local handlers from ModList
  // that read the current list and parent handlers through refs (so a stale
  // copy cannot act on an old array), and they are always invoked with the
  // row's own mod. Ignoring their identity is what lets a drag hover (which
  // rebuilds every lambda) repaint only the two affected rows.
  if (prev.mod !== next.mod) return false;
  // Whole-record identity would repaint every row when titles for a few
  // Workshop items land; only rows whose own resolved title changed repaint.
  let titlesEqual = prev.workshopTitles === next.workshopTitles;
  if (!titlesEqual && isWorkshopPlaceholder(next.mod.name)) {
    const id = workshopItemId(next.mod);
    titlesEqual = id == null || prev.workshopTitles[id] === next.workshopTitles[id];
  } else if (!titlesEqual) {
    titlesEqual = true;
  }
  return (
    titlesEqual &&
    prev.orderIndex === next.orderIndex &&
    prev.isSelected === next.isSelected &&
    prev.isMultiSelected === next.isMultiSelected &&
    prev.hasConflict === next.hasConflict &&
    prev.showEngine === next.showEngine &&
    prev.dragEnabled === next.dragEnabled &&
    prev.dragOver === next.dragOver &&
    prev.elementRef === next.elementRef
  );
});
