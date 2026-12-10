// useFocusTrap — shared keyboard focus trap for modal dialogs.
//
// Contract: `useFocusTrap(active, onEscape)` returns a callback ref to
// attach to the dialog container. On activate it remembers the currently
// focused element, focuses the first focusable descendant (or the
// container itself), cycles Tab/Shift+Tab within the container, and
// routes Escape to `onEscape`. On deactivate/unmount it restores focus
// to the remembered element (when still connected).

import { useCallback, useEffect, useRef, useState } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0,
  );
}

export function useFocusTrap<T extends HTMLElement = HTMLDivElement>(
  active: boolean,
  onEscape?: () => void,
): (node: T | null) => void {
  const [node, setNode] = useState<T | null>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  const ref = useCallback((next: T | null) => {
    setNode(next);
  }, []);

  useEffect(() => {
    if (!active || !node) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;

    // Initial focus: first focusable descendant, else the container.
    const initial = focusableElements(node)[0];
    if (initial) {
      initial.focus();
    } else {
      if (!node.hasAttribute("tabindex")) node.tabIndex = -1;
      node.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onEscapeRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const focusables = focusableElements(node);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || document.activeElement === node) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [active, node]);

  return ref;
}
