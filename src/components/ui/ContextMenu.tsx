import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight } from "lucide-react";

const VIEWPORT_MARGIN = 8;
const SUBMENU_GAP = 4;

export interface ContextMenuAction {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  danger?: boolean;
  accent?: boolean;
  active?: boolean;
  /** Color dot rendered before the label (status-style submenu entries). */
  swatch?: string;
  submenu?: ContextMenuAction[];
}

export interface ContextMenuSeparator {
  id: string;
  separator: true;
}

export type ContextMenuItem = ContextMenuAction | ContextMenuSeparator;

export interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  /** Optional header content (title, badges, meta). */
  header?: ReactNode;
  ariaLabel?: string;
  className?: string;
}

export function isContextMenuSeparator(
  item: ContextMenuItem
): item is ContextMenuSeparator {
  return "separator" in item;
}

/**
 * ContextMenu
 * ───────────
 * Generic right-click menu: portaled to `document.body`, measured against
 * the viewport, scrollable on short screens, fully keyboard navigable and
 * with nested submenus. Callers supply a flat item list; the menu owns
 * dismissal, focus tracking and submenu placement.
 */
export default function ContextMenu({
  x,
  y,
  items,
  onClose,
  header,
  ariaLabel,
  className,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
  const [submenuIndex, setSubmenuIndex] = useState(0);
  // Latest onClose read through a ref so the dismissal listeners below stay
  // mounted for the menu's whole life even when callers pass an inline
  // onClose that is recreated on every parent render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const actions = useMemo(
    () => items.filter((item): item is ContextMenuAction => !isContextMenuSeparator(item)),
    [items],
  );

  // Remember the trigger so focus can return to it on close, and focus the
  // menu itself on open (roving-button pattern below then moves real focus
  // to the active item, which is what screen readers announce).
  useEffect(() => {
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    menuRef.current?.focus({ preventScroll: true });
    return () => {
      const trigger = previouslyFocusedRef.current;
      if (trigger && trigger.isConnected && trigger !== document.body) {
        trigger.focus({ preventScroll: true });
      }
    };
    // Mount-only: x/y changes reposition the same menu instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!activeId) return;
    itemRefs.current[activeId]?.focus({ preventScroll: true });
  }, [activeId]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let left = x;
    let top = y;
    if (left + rect.width > window.innerWidth - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, x - rect.width);
    }
    if (top + rect.height > window.innerHeight - VIEWPORT_MARGIN) {
      top = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
    }
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    const first = items.find(
      (item): item is ContextMenuAction => !isContextMenuSeparator(item) && !item.disabled
    );
    setActiveId(first?.id ?? null);
    setOpenSubmenu(null);
    setSubmenuIndex(0);
  }, [x, y]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (target.closest("[data-context-menu]")) return;
      onCloseRef.current();
    };
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-context-menu]")) return;
      onCloseRef.current();
    };
    const onScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && (menuRef.current?.contains(target) || target.closest?.("[data-context-menu]"))) {
        return;
      }
      onCloseRef.current();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("blur", onScroll);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("blur", onScroll);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  const activeSubmenu = actions.find((item) => item.id === openSubmenu)?.submenu ?? null;

  const openItemSubmenu = useCallback((item: ContextMenuAction) => {
    if (!item.submenu) return;
    setOpenSubmenu(item.id);
    const firstEnabled = item.submenu.findIndex((entry) => !entry.disabled);
    setSubmenuIndex(firstEnabled >= 0 ? firstEnabled : 0);
    setActiveId(item.id);
  }, []);

  // Stable per-item ref callbacks: an inline ref on every row is a new
  // callback identity per render, which makes React detach/reattach every
  // row ref on each active-item move. Cached by id, only the callback for a
  // row that actually mounts/unmounts ever changes identity.
  const itemRefCallbacks = useRef(new Map<string, (el: HTMLButtonElement | null) => void>());
  const getItemRef = useCallback((id: string) => {
    const cache = itemRefCallbacks.current;
    let callback = cache.get(id);
    if (!callback) {
      callback = (el) => {
        itemRefs.current[id] = el;
      };
      cache.set(id, callback);
    }
    return callback;
  }, []);

  const handleItemClick = useCallback(
    (item: ContextMenuAction) => {
      if (item.disabled) return;
      if (item.submenu) {
        if (openSubmenu === item.id) setOpenSubmenu(null);
        else openItemSubmenu(item);
      } else {
        item.onSelect?.();
      }
    },
    [openItemSubmenu, openSubmenu],
  );

  const handleItemHover = useCallback(
    (item: ContextMenuAction) => {
      setActiveId(item.id);
      if (item.submenu) openItemSubmenu(item);
      else setOpenSubmenu(null);
    },
    [openItemSubmenu],
  );

  const getTriggerElement = useCallback(
    () => (openSubmenu ? itemRefs.current[openSubmenu] : null),
    [openSubmenu],
  );

  const handleSubmenuSelect = useCallback((entry: ContextMenuAction) => {
    entry.onSelect?.();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        onCloseRef.current();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (openSubmenu) {
          setOpenSubmenu(null);
        } else {
          onCloseRef.current();
        }
        return;
      }

      const currentIndex = Math.max(
        0,
        actions.findIndex((item) => item.id === activeId)
      );

      if (activeSubmenu && openSubmenu) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (activeSubmenu.length === 0) return;
          const delta = e.key === "ArrowDown" ? 1 : -1;
          setSubmenuIndex((prev) => {
            for (let step = 1; step <= activeSubmenu.length; step++) {
              const next =
                ((prev + delta * step) % activeSubmenu.length + activeSubmenu.length) %
                activeSubmenu.length;
              if (!activeSubmenu[next].disabled) return next;
            }
            return prev;
          });
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setOpenSubmenu(null);
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          const entry = activeSubmenu[submenuIndex];
          if (entry && !entry.disabled) entry.onSelect?.();
          return;
        }
      }

      const move = (delta: number) => {
        e.preventDefault();
        if (actions.length === 0) return;
        if (!activeId) {
          const first = actions.find((item) => !item.disabled);
          if (!first) return;
          setActiveId(first.id);
          setOpenSubmenu(null);
          itemRefs.current[first.id]?.scrollIntoView({ block: "nearest" });
          return;
        }
        let next = currentIndex;
        for (let step = 0; step < actions.length; step++) {
          next = (next + delta + actions.length) % actions.length;
          if (!actions[next].disabled) break;
        }
        setActiveId(actions[next].id);
        setOpenSubmenu(null);
        itemRefs.current[actions[next].id]?.scrollIntoView({ block: "nearest" });
      };

      switch (e.key) {
        case "ArrowDown":
          move(1);
          break;
        case "ArrowUp":
          move(-1);
          break;
        case "Home":
          e.preventDefault();
          setActiveId(actions.find((item) => !item.disabled)?.id ?? null);
          setOpenSubmenu(null);
          break;
        case "End": {
          e.preventDefault();
          let last: ContextMenuAction | undefined;
          for (let i = actions.length - 1; i >= 0; i--) {
            if (!actions[i].disabled) {
              last = actions[i];
              break;
            }
          }
          setActiveId(last?.id ?? null);
          setOpenSubmenu(null);
          break;
        }
        case "ArrowRight": {
          const item = actions[currentIndex];
          if (item?.submenu) {
            e.preventDefault();
            openItemSubmenu(item);
          }
          break;
        }
        case "Enter":
        case " ": {
          const item = actions[currentIndex];
          if (!item || item.disabled) return;
          e.preventDefault();
          if (item.submenu) openItemSubmenu(item);
          else item.onSelect?.();
          break;
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [actions, activeId, activeSubmenu, openItemSubmenu, openSubmenu, submenuIndex]);

  return createPortal(
    <>
      <div
        ref={menuRef}
        className={`context-menu ctx-menu${className ? ` ${className}` : ""}`}
        data-context-menu="true"
        role="menu"
        aria-label={ariaLabel}
        tabIndex={-1}
        style={{ left: pos.left, top: pos.top }}
        onMouseDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        onScroll={() => setOpenSubmenu(null)}
      >
        {header && <div className="ctx-menu__header">{header}</div>}

        {items.map((item) =>
          isContextMenuSeparator(item) ? (
            <div key={item.id} className="context-menu-separator" role="separator" />
          ) : (
            <ContextMenuItemRow
              key={item.id}
              item={item}
              isActive={activeId === item.id}
              submenuOpen={openSubmenu === item.id}
              setRef={getItemRef(item.id)}
              onClick={handleItemClick}
              onHover={handleItemHover}
            />
          )
        )}
      </div>

      {activeSubmenu && openSubmenu && (
        <ContextSubmenu
          triggerRef={getTriggerElement}
          entries={activeSubmenu}
          activeIndex={submenuIndex}
          onHoverEntry={setSubmenuIndex}
          onSelect={handleSubmenuSelect}
        />
      )}
    </>,
    document.body
  );
}

const ContextMenuItemRow = memo(function ContextMenuItemRow({
  item,
  isActive,
  submenuOpen,
  setRef,
  onClick,
  onHover,
}: {
  item: ContextMenuAction;
  isActive: boolean;
  submenuOpen: boolean;
  setRef: (el: HTMLButtonElement | null) => void;
  onClick: (item: ContextMenuAction) => void;
  onHover: (item: ContextMenuAction) => void;
}) {
  return (
    <button
      type="button"
      ref={setRef}
      role="menuitem"
      tabIndex={isActive ? 0 : -1}
      disabled={item.disabled || undefined}
      aria-haspopup={item.submenu ? "menu" : undefined}
      aria-expanded={item.submenu ? submenuOpen : undefined}
      aria-disabled={item.disabled || undefined}
      className={`context-menu-item${item.accent ? " play-action" : ""}${
        item.danger ? " remove-action" : ""
      }${item.disabled ? " is-disabled" : ""}${isActive ? " is-active" : ""}${
        item.submenu ? " has-submenu" : ""
      }${submenuOpen ? " submenu-open" : ""}`}
      onClick={() => onClick(item)}
      onMouseEnter={() => onHover(item)}
    >
      <span className="ctx-icon">{item.icon}</span>
      <span className="ctx-label">{item.label}</span>
      {item.submenu && <ChevronRight className="ctx-chevron" size={13} aria-hidden="true" />}
    </button>
  );
});

const ContextSubmenu = memo(function ContextSubmenu({
  triggerRef,
  entries,
  activeIndex,
  onHoverEntry,
  onSelect,
}: {
  triggerRef: () => HTMLElement | null;
  entries: ContextMenuAction[];
  activeIndex: number;
  onHoverEntry: (index: number) => void;
  onSelect: (entry: ContextMenuAction) => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const computePosition = useCallback(() => {
    const trigger = triggerRef();
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    let left = rect.right + SUBMENU_GAP;
    if (left + width > window.innerWidth - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, rect.left - width - SUBMENU_GAP);
    }
    let top = rect.top - SUBMENU_GAP;
    if (top + height > window.innerHeight - VIEWPORT_MARGIN) {
      top = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
    }
    setPos({ left, top });
  }, [triggerRef]);

  useLayoutEffect(() => {
    computePosition();
  }, [computePosition, entries.length]);

  useEffect(() => {
    window.addEventListener("resize", computePosition);
    return () => window.removeEventListener("resize", computePosition);
  }, [computePosition]);

  // Roving focus for submenu entries (arrow keys move `activeIndex`).
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const active = panel.querySelector<HTMLElement>(
      `[data-submenu-index="${activeIndex}"]`
    );
    active?.focus({ preventScroll: true });
  }, [activeIndex]);

  return createPortal(
    <div
      ref={panelRef}
      className="context-menu ctx-menu ctx-submenu"
      data-context-menu="true"
      role="menu"
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? "visible" : "hidden",
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {entries.map((entry, index) => (
        <button
          key={entry.id}
          type="button"
          role="menuitem"
          tabIndex={index === activeIndex ? 0 : -1}
          data-submenu-index={index}
          disabled={entry.disabled || undefined}
          aria-disabled={entry.disabled || undefined}
          className={`context-menu-item ctx-submenu__item${
            index === activeIndex ? " is-active" : ""
          }${entry.active ? " is-selected" : ""}${entry.disabled ? " is-disabled" : ""}`}
          onClick={() => {
            if (!entry.disabled) onSelect(entry);
          }}
          onMouseEnter={() => onHoverEntry(index)}
        >
          {entry.swatch ? (
            <span className="ctx-swatch" style={{ background: entry.swatch }} aria-hidden="true" />
          ) : entry.icon ? (
            <span className="ctx-icon">{entry.icon}</span>
          ) : (
            <span className="ctx-icon" aria-hidden="true" />
          )}
          <span className="ctx-label">{entry.label}</span>
          {entry.active && <Check className="ctx-check" size={13} aria-hidden="true" />}
        </button>
      ))}
    </div>,
    document.body
  );
});
