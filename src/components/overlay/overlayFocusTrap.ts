import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])';

export interface OverlayFocusTrapOptions {
  /** Only trap while the dialog is mounted/open. */
  active?: boolean;
  /** Focusable selector; extend for media elements (video controls). */
  selector?: string;
}

/**
 * DetailDrawer-pattern focus trap for overlay dialogs: remembers the opener,
 * moves focus inside on mount, traps Tab within the container, and restores
 * focus to the opener on unmount/deactivate.
 */
export function useOverlayFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  options: OverlayFocusTrapOptions = {},
): void {
  const { active = true, selector = FOCUSABLE } = options;
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return undefined;
    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusFirst = window.setTimeout(() => {
      const panel = containerRef.current;
      if (!panel) return;
      if (panel.contains(document.activeElement)) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter(
        (node) => node.offsetParent !== null || node === document.activeElement,
      );
      (nodes[0] ?? panel).focus?.();
    }, 40);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const panel = containerRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter(
        (node) => node.offsetParent !== null || node === document.activeElement,
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || !panel.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);

    return () => {
      window.clearTimeout(focusFirst);
      document.removeEventListener("keydown", onKeyDown, true);
      const trigger = triggerRef.current;
      triggerRef.current = null;
      trigger?.focus?.();
    };
  }, [active, containerRef, selector]);
}
