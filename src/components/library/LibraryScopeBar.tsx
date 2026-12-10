import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, EyeOff, Layers, Plus } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import type { PlayStatus } from "../../types/game";
import { shelfDisplayName, type Shelf } from "../../types/shelf";
import { ShelfIcon } from "../shelves/ShelfIcon";

export type LibraryScope = "all" | "installed" | PlayStatus | "hidden";

interface LibraryScopeBarProps {
  total: number;
  installed: number;
  playStatusCounts: Record<PlayStatus, number>;
  /** Scope facet values from the shared filter state. */
  status: "all" | "installed" | "not_installed";
  playStatus: PlayStatus | "all";
  /** How many library games the user has hidden. */
  hiddenCount?: number;
  /** True while the dedicated Hidden view is open. */
  hiddenOnly?: boolean;
  /** Shelves, when the feature is enabled. */
  shelves: Shelf[];
  activeShelf: Shelf | null;
  shelfCount: (id: string) => number;
  onSelectScope: (scope: LibraryScope) => void;
  onSelectShelf: (id: string) => void;
  onCreateShelf: () => void;
  /** Save the current filter view as a shelf (builder pre-filled from filters). */
  onSaveCurrentView?: () => void;
}

const SCOPE_ORDER: { id: LibraryScope; labelKey: string; dot?: string }[] = [
  { id: "all", labelKey: "common.all" },
  { id: "playing", labelKey: "game.status.playing", dot: "playing" },
  { id: "backlog", labelKey: "game.status.backlog", dot: "backlog" },
  { id: "completed", labelKey: "game.status.completed", dot: "completed" },
  { id: "installed", labelKey: "filter.installed", dot: "installed" },
];

/**
 * LibraryScopeBar — the top row of the command bar.
 *
 * Five live-count scopes cover the states people actually browse by, a Hidden
 * scope appears once the user hides something, and the Shelves menu holds the
 * named collections rather than repeating every stored shelf as a permanent
 * tab.
 */
export default function LibraryScopeBar({
  total,
  installed,
  playStatusCounts,
  status,
  playStatus,
  hiddenCount = 0,
  hiddenOnly = false,
  shelves,
  activeShelf,
  shelfCount,
  onSelectScope,
  onSelectShelf,
  onCreateShelf,
  onSaveCurrentView,
}: LibraryScopeBarProps) {
  const { t } = useLanguage();
  const [shelvesOpen, setShelvesOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!shelvesOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && rootRef.current?.contains(target)) return;
      setShelvesOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShelvesOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [shelvesOpen]);

  const countFor = (scope: LibraryScope): number => {
    if (scope === "all") return total;
    if (scope === "installed") return installed;
    if (scope === "hidden") return hiddenCount;
    return playStatusCounts[scope] ?? 0;
  };

  const isScopeActive = (scope: LibraryScope): boolean => {
    if (hiddenOnly) return scope === "hidden";
    if (scope === "hidden") return false;
    if (activeShelf) return false;
    if (scope === "all") return status === "all" && playStatus === "all";
    if (scope === "installed") return status === "installed";
    return status === "all" && playStatus === scope;
  };

  // Roving arrow-key handling like ui/SubTabs: ←/→ move + select, Home/End ends.
  const handleScopeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-scope]")
    );
    if (buttons.length === 0) return;
    const current = buttons.findIndex((b) => document.activeElement === b);
    if (current === -1) return;
    let next = current;
    if (event.key === "ArrowRight") next = (current + 1) % buttons.length;
    else if (event.key === "ArrowLeft") next = (current - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else return;
    event.preventDefault();
    const target = buttons[next];
    const scope = target.dataset.scope as LibraryScope | undefined;
    if (scope) onSelectScope(scope);
    target.focus();
  };

  return (
    <div className="library-scopes">
      <div
        className="library-scopes-list"
        role="tablist"
        aria-label={t("nav.library")}
        onKeyDown={handleScopeKeyDown}
      >
        {SCOPE_ORDER.map((scope) => {
          const active = isScopeActive(scope.id);
          return (
            <button
              key={scope.id}
              type="button"
              role="tab"
              data-scope={scope.id}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className={`library-scope${active ? " is-active" : ""}`}
              onClick={() => onSelectScope(scope.id)}
            >
              {scope.dot && (
                <span
                  className={`library-scope-dot library-scope-dot--${scope.dot}`}
                  aria-hidden="true"
                />
              )}
              <span className="library-scope-label">{t(scope.labelKey)}</span>
              <span className="library-scope-count">{countFor(scope.id)}</span>
            </button>
          );
        })}

        {/* Dedicated Hidden view: only offered once something is hidden (or
            while the view is open), so it never adds noise to a clean library. */}
        {(hiddenCount > 0 || hiddenOnly) && (
          <button
            type="button"
            role="tab"
            data-scope="hidden"
            aria-selected={hiddenOnly}
            tabIndex={hiddenOnly ? 0 : -1}
            className={`library-scope library-scope--hidden${hiddenOnly ? " is-active" : ""}`}
            onClick={() => onSelectScope("hidden")}
          >
            <EyeOff size={12} aria-hidden="true" />
            <span className="library-scope-label">{t("library.hiddenScope")}</span>
            <span className="library-scope-count">{hiddenCount}</span>
          </button>
        )}
      </div>

      {onSaveCurrentView && (
        <button
          type="button"
          className="library-scope library-scope--save-view"
          onClick={onSaveCurrentView}
          title={t("library.scope.saveCurrentViewTitle")}
        >
          <Plus size={13} aria-hidden="true" />
          <span className="library-scope-label">{t("library.scope.saveCurrentView")}</span>
        </button>
      )}

      {shelves.length > 0 && (
        <div className="library-scope-shelves" ref={rootRef}>
          <button
            type="button"
            className={`library-scope library-scope--shelves${activeShelf ? " is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={shelvesOpen}
            onClick={() => setShelvesOpen((open) => !open)}
          >
            <Layers size={13} aria-hidden="true" />
            <span className="library-scope-label">
              {activeShelf ? shelfDisplayName(activeShelf.name, t) : t("shelves.title")}
            </span>
            <ChevronDown size={13} className="library-scope-chevron" aria-hidden="true" />
          </button>

          {shelvesOpen && (
            <div className="library-shelves-menu" role="menu" aria-label={t("shelves.title")}>
              <div className="library-shelves-menu-list">
                {shelves.map((shelf) => {
                  const active = activeShelf?.id === shelf.id;
                  return (
                    <button
                      key={shelf.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      className={`library-shelves-item${active ? " is-active" : ""}`}
                      onClick={() => {
                        setShelvesOpen(false);
                        onSelectShelf(shelf.id);
                      }}
                    >
                      <span
                        className="library-shelves-item-icon"
                        style={{ ["--shelf-swatch" as string]: `var(--color-${shelf.color})` }}
                      >
                        <ShelfIcon name={shelf.icon} size={14} />
                      </span>
                      <span className="library-shelves-item-name">
                        {shelfDisplayName(shelf.name, t)}
                      </span>
                      <span className="library-shelves-item-count">{shelfCount(shelf.id)}</span>
                      {active && <Check size={13} className="library-shelves-item-check" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="library-shelves-create"
                onClick={() => {
                  setShelvesOpen(false);
                  onCreateShelf();
                }}
              >
                <Plus size={14} aria-hidden="true" />
                {t("shelves.create")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
