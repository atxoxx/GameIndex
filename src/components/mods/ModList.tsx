import { memo, useMemo, useRef, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { useVirtualCollection } from "../../hooks/useVirtualCollection";
import { Button } from "../ui";
import type { GameMod, ModConflict } from "../../types/mods";
import ModRow from "./ModRow";
import { buildModOrderIndex } from "./modOrder";

const getModKey = (mod: GameMod) => mod.id;

interface ModListProps {
  mods: GameMod[];
  sortedMods: GameMod[];
  /** Resolved Workshop titles, keyed by published file id. */
  workshopTitles: Record<string, string>;
  selectedId: string | null;
  onSelectMod: (id: string) => void;
  selectedIds: Set<string>;
  onToggleSelectMod: (id: string, shiftKey: boolean) => void;
  onToggleSelectAll: () => void;
  allSelected: boolean;
  onToggleEnabled: (mod: GameMod) => void;
  onReorder: (orderedIds: string[]) => void;
  conflictsByMod: Map<string, ModConflict[]>;
  engines: string[];
  supportsReorder: boolean;
  dragEnabled: boolean;
  bulkProcessing: boolean;
  onBulkEnable: () => void;
  onBulkDisable: () => void;
  onBulkDelete: () => void;
  onClearSelection: () => void;
  onClearFilters: () => void;
  onModContextMenu?: (e: React.MouseEvent, mod: GameMod) => void;
  /** Filter/sort identity; a new value returns the list to its top. */
  resetKey?: string;
}

function ModList({
  mods,
  sortedMods,
  workshopTitles,
  selectedId,
  onSelectMod,
  selectedIds,
  onToggleSelectMod,
  onToggleSelectAll,
  allSelected,
  onToggleEnabled,
  onReorder,
  conflictsByMod,
  engines,
  supportsReorder,
  dragEnabled,
  bulkProcessing,
  onBulkEnable,
  onBulkDisable,
  onBulkDelete,
  onClearSelection,
  onClearFilters,
  onModContextMenu,
  resetKey,
}: ModListProps) {
  const { t } = useLanguage();
  const dragId = useRef<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // Rows are memoised with a data-only comparator, so the callbacks they keep
  // from their last render can outlive the props passed here. Read both the
  // current array and the current handlers through refs: a drop then computes
  // the order from the live list instead of the one captured at render time.
  const modsRef = useRef(mods);
  modsRef.current = mods;
  const handlersRef = useRef({
    onSelectMod,
    onToggleSelectMod,
    onToggleEnabled,
    onReorder,
    onModContextMenu,
  });
  handlersRef.current = {
    onSelectMod,
    onToggleSelectMod,
    onToggleEnabled,
    onReorder,
    onModContextMenu,
  };

  const showEngine = engines.length > 1;

  // Load-order index is a per-row number, but `mods.indexOf(mod)` inside the
  // map made a 400-mod list O(n²) on every render (drag hover, selection,
  // filter change). Build it once per `mods` reference instead.
  const orderByModId = useMemo(() => buildModOrderIndex(mods), [mods]);

  // Drag reorder needs the full list mounted so a drop can target any row.
  // Every other mode can window a long load order.
  const virtual = useVirtualCollection({
    items: sortedMods,
    getItemKey: getModKey,
    estimateHeight: 64,
    threshold: dragEnabled ? Number.MAX_SAFE_INTEGER : 120,
    overscan: 4,
    scrollOwner: "self",
    resetKey,
  });
  // Drag reorder needs every row mounted to drop anywhere, which cannot be
  // windowed safely; bound it instead: cap mounted rows at 200 with Load more.
  const [dragCap, setDragCap] = useState(200);
  const renderedMods = virtual.active
    ? virtual.visibleItems
    : dragEnabled
      ? sortedMods.slice(0, dragCap)
      : sortedMods;

  const handleDrop = (targetId: string) => {
    const sourceId = dragId.current;
    dragId.current = null;
    setDragOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const ids = modsRef.current.map((m) => m.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    handlersRef.current.onReorder(ids);
  };

  if (sortedMods.length === 0) {
    return (
      <div className="mods-list-pane">
        <div className="mods-empty">
          <div className="mods-empty-glyph">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </div>
          <h3>{t("mods.noModsMatch")}</h3>
          <p>{t("mods.noModsMatchHint")}</p>
          <div className="mods-empty-actions">
            <Button variant="secondary" size="sm" onClick={onClearFilters}>
              {t("mods.clearFilter")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mods-list-pane">
      <div className="mods-list-header">
        <div className="mods-list-header-title">
          <label className="mods-list-header__check">
            <input
              type="checkbox"
              className="mods-header-checkbox"
              checked={allSelected}
              onChange={onToggleSelectAll}
              title={allSelected ? t("mods.deselectAll") : t("mods.selectAll")}
              aria-label={allSelected ? t("mods.deselectAll") : t("mods.selectAll")}
            />
          </label>
          <span className="mods-list-header__title">{t("mods.loadOrder")}</span>
        </div>
        <span className="mods-list-header-hint">
          {selectedIds.size > 0
            ? t("mods.selectedCount", { count: String(selectedIds.size) })
            : supportsReorder
              ? t("mods.loadOrderHint")
              : t("mods.loadOrderReadOnly")}
        </span>
      </div>

      {selectedIds.size > 0 && (
        <div
          className="mods-bulk-toolbar"
          role="toolbar"
          aria-label={t("mods.selectedCount", { count: String(selectedIds.size) })}
        >
          <span className="mods-bulk-count">
            {t("mods.selectedCount", { count: String(selectedIds.size) })}
          </span>
          <div className="mods-bulk-actions">
            <Button variant="secondary" size="sm" onClick={onBulkEnable} isLoading={bulkProcessing}>
              {t("mods.enable")}
            </Button>
            <Button variant="secondary" size="sm" onClick={onBulkDisable} isLoading={bulkProcessing}>
              {t("mods.disable")}
            </Button>
            <Button variant="danger" size="sm" onClick={onBulkDelete} isLoading={bulkProcessing}>
              {t("mods.delete")}
            </Button>
            <Button variant="ghost" size="sm" onClick={onClearSelection}>
              {t("mods.clearSelection")}
            </Button>
          </div>
        </div>
      )}

      <div
        ref={virtual.containerRef}
        className="mods-list"
        role="listbox"
        aria-multiselectable="true"
        aria-label={t("mods.loadOrder")}
      >
        {virtual.active && (
          <div
            className="mods-virtual-spacer"
            style={{ height: virtual.topSpacer }}
            aria-hidden="true"
          />
        )}
        {renderedMods.map((mod) => {
          const hasConflict = conflictsByMod.has(mod.id);
          const orderIndex = orderByModId.get(mod.id) ?? 0;
          const isMultiSelected = selectedIds.has(mod.id);
          return (
            <ModRow
              key={mod.id}
              mod={mod}
              workshopTitles={workshopTitles}
              orderIndex={orderIndex}
              isSelected={mod.id === selectedId}
              isMultiSelected={isMultiSelected}
              hasConflict={hasConflict}
              showEngine={showEngine}
              dragEnabled={dragEnabled}
              dragOver={dragOverId === mod.id}
              elementRef={virtual.active ? virtual.registerItem(mod.id) : undefined}
              onSelect={() => handlersRef.current.onSelectMod(mod.id)}
              onToggleSelect={(shift) => handlersRef.current.onToggleSelectMod(mod.id, shift)}
              onToggleEnabled={() => handlersRef.current.onToggleEnabled(mod)}
              onDragStart={() => {
                dragId.current = mod.id;
              }}
              onDragOver={(e) => {
                if (!dragEnabled) return;
                e.preventDefault();
                setDragOverId(mod.id);
              }}
              onDragLeave={() => setDragOverId((v) => (v === mod.id ? null : v))}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(mod.id);
              }}
              onContextMenu={
                onModContextMenu
                  ? (e) => handlersRef.current.onModContextMenu?.(e, mod)
                  : undefined
              }
            />
          );
        })}
        {virtual.active && (
          <div
            className="mods-virtual-spacer"
            style={{ height: virtual.bottomSpacer }}
            aria-hidden="true"
          />
        )}
      </div>
      {dragEnabled && sortedMods.length > dragCap && (
        <div className="mods-list-loadmore">
          <span>{t("mods.showingOfMods", { shown: dragCap, total: sortedMods.length })}</span>
          <Button variant="secondary" size="sm" onClick={() => setDragCap((n) => n + 200)}>
            {t("mods.discover.loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}

export default memo(ModList);
