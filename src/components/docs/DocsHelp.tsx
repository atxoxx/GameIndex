import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { HelpCircle } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useDocsDictionary } from "../../hooks/useDocsDictionary";
import { docsSummaryFromBody } from "../command-palette/commandPaletteSources";
import { findSubcategoryById, type DocSubcategory } from "./docsData";
import "./DocsHelp.css";

export type DocsHelpPlacement = "top" | "bottom" | "left" | "right";

export interface DocsHelpButtonProps {
  /** Docs article id from the registry (`ALL_SUBCATEGORIES`). Unknown ids render nothing. */
  articleId: string;
  /** Optional in-article heading slug (`&h=…` deep link), e.g. `supported-protocols`. */
  headingSlug?: string;
  /** Preferred card placement; flips near viewport edges like `Tooltip`. */
  placement?: DocsHelpPlacement;
  /** HelpCircle icon size in px (the button box is `size + 8`). */
  size?: number;
}

/**
 * DocsHelpButton — a small circular "?" that explains the surface it sits on.
 *
 * Hover/focus opens a floating card (title + first-paragraph excerpt +
 * "Open in Docs →" link); click pins it open for touch/keyboard users.
 * The docs language pack loads lazily on first open intent only — mounting
 * the button itself never triggers a pack import.
 */
export function DocsHelpButton({
  articleId,
  headingSlug,
  placement = "top",
  size = 18,
}: DocsHelpButtonProps) {
  const { t } = useLanguage();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Timestamped so the scroll-into-view a focus can trigger right after
  // opening doesn't immediately close the card again.
  const openedAtRef = useRef(0);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const cardId = `docs-help-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const sub = findSubcategoryById(articleId);
  const titleKey = `docs.${articleId}.title`;
  const localizedTitle = t(titleKey);
  const title =
    localizedTitle && localizedTitle !== titleKey
      ? localizedTitle
      : (sub?.title ?? articleId);

  const close = useCallback(() => {
    setOpen(false);
    setPinned(false);
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  // Escape closes and returns focus; outside mousedown, scrolling any
  // ancestor, or resizing closes outright (the card is viewport-fixed, so
  // following the anchor through scrolls/resizes is not attempted).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      buttonRef.current?.focus();
    };
    const onMouseDown = (e: globalThis.MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (buttonRef.current?.contains(target) || cardRef.current?.contains(target)) {
        return;
      }
      close();
    };
    const onScrollOrResize = () => {
      if (Date.now() - openedAtRef.current < 300) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open, close]);

  const handleMouseEnter = () => {
    clearCloseTimer();
    openedAtRef.current = Date.now();
    setOpen(true);
  };

  const handleMouseLeave = () => {
    if (pinned) return;
    // Small grace period so the pointer can travel the 8px gap to the card.
    closeTimerRef.current = setTimeout(() => setOpen(false), 150);
  };

  const handleFocus = () => {
    clearCloseTimer();
    openedAtRef.current = Date.now();
    setOpen(true);
  };

  const handleBlur = (e: FocusEvent) => {
    if (pinned) return;
    const next = e.relatedTarget as Node | null;
    if (
      next &&
      (buttonRef.current?.contains(next) || cardRef.current?.contains(next))
    ) {
      return;
    }
    setOpen(false);
  };

  const handleCardMouseEnter = () => {
    clearCloseTimer();
  };

  const handleCardMouseLeave = () => {
    if (!pinned) setOpen(false);
  };

  const handleClick = (e: MouseEvent) => {
    e.stopPropagation();
    if (pinned) {
      close();
    } else {
      clearCloseTimer();
      openedAtRef.current = Date.now();
      setPinned(true);
      setOpen(true);
    }
  };

  if (!sub) return null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="docs-help-btn"
        style={{ width: size + 8, height: size + 8 }}
        aria-label={`${title} (help)`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={open ? cardId : undefined}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onClick={handleClick}
      >
        <HelpCircle size={size} aria-hidden="true" />
      </button>
      {open && (
        <DocsHelpCard
          sub={sub}
          headingSlug={headingSlug}
          placement={placement}
          cardId={cardId}
          buttonRef={buttonRef}
          cardRef={cardRef}
          onMouseEnter={handleCardMouseEnter}
          onMouseLeave={handleCardMouseLeave}
          onBlur={handleBlur}
          onClose={close}
        />
      )}
    </>
  );
}

interface DocsHelpCardProps {
  sub: DocSubcategory;
  headingSlug?: string;
  placement: DocsHelpPlacement;
  cardId: string;
  buttonRef: RefObject<HTMLButtonElement | null>;
  cardRef: RefObject<HTMLDivElement | null>;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onBlur: (e: FocusEvent) => void;
  onClose: () => void;
}

/**
 * The floating card. Mounted only on open intent, so its
 * `useDocsDictionary()` call is what triggers the (cached, deduped) docs
 * pack load — never the button's own mount.
 */
function DocsHelpCard({
  sub,
  headingSlug,
  placement,
  cardId,
  buttonRef,
  cardRef,
  onMouseEnter,
  onMouseLeave,
  onBlur,
  onClose,
}: DocsHelpCardProps) {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const { ready } = useDocsDictionary();
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [flipped, setFlipped] = useState<DocsHelpPlacement>(placement);

  const titleKey = `docs.${sub.id}.title`;
  const localizedTitle = t(titleKey);
  const title =
    localizedTitle && localizedTitle !== titleKey ? localizedTitle : sub.title;

  const bodyKey = `docs.${sub.id}.body`;
  const localizedBody = t(bodyKey);
  const body =
    localizedBody && localizedBody !== bodyKey ? localizedBody : undefined;
  const rawSummary = docsSummaryFromBody(body, sub.summary);
  const excerpt =
    rawSummary.length > 260
      ? `${rawSummary.slice(0, 260).trimEnd()}…`
      : rawSummary;

  // Position the portal card from the button rect, mirroring Tooltip:
  // flip top↔bottom (or left↔right) when the bubble would overflow, clamp
  // horizontally into the viewport. Re-runs when the excerpt/title swap in
  // once the pack loads so the rect tracks the final bubble size.
  useLayoutEffect(() => {
    const card = cardRef.current;
    const trigger = buttonRef.current;
    if (!card || !trigger) return;

    const bubble = card.getBoundingClientRect();
    const rect = trigger.getBoundingClientRect();
    const margin = 8;

    let place: DocsHelpPlacement = placement;
    if (placement === "top" && rect.top < bubble.height + margin + 8) place = "bottom";
    if (placement === "bottom" && window.innerHeight - rect.bottom < bubble.height + margin + 8) {
      place = "top";
    }
    if (placement === "left" && rect.left < bubble.width + margin) place = "right";
    if (placement === "right" && window.innerWidth - rect.right < bubble.width + margin) {
      place = "left";
    }

    let x = rect.left + rect.width / 2;
    let y = rect.top - margin;

    if (place === "top" || place === "bottom") {
      const half = bubble.width / 2;
      x = Math.min(Math.max(x, margin + half), window.innerWidth - margin - half);
      y = place === "top" ? rect.top - margin : rect.bottom + margin;
    } else if (place === "left") {
      x = rect.left - margin;
      y = rect.top + rect.height / 2;
    } else {
      x = rect.right + margin;
      y = rect.top + rect.height / 2;
    }

    if (place === "left" || place === "right") {
      const half = bubble.height / 2;
      y = Math.min(Math.max(y, margin + half), window.innerHeight - margin - half);
    }
    if (place === "top") y = Math.max(y, bubble.height + margin);
    if (place === "bottom") y = Math.min(y, window.innerHeight - margin - bubble.height);

    setFlipped(place);
    setPos({ x, y });
  }, [placement, ready, title, excerpt, buttonRef, cardRef]);

  const openInDocs = () => {
    onClose();
    navigate(
      `/docs?article=${sub.id}${headingSlug ? `&h=${headingSlug}` : ""}`,
    );
  };

  return createPortal(
    <div
      ref={cardRef}
      id={cardId}
      role="dialog"
      aria-label={title}
      className={`docs-help-card docs-help-card--${flipped}`}
      style={{ left: pos.x, top: pos.y, maxWidth: 320 }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onBlur={onBlur}
    >
      <div className="docs-help-card__body">
        <h3 className="docs-help-card__title">{title}</h3>
        <p className="docs-help-card__excerpt">{excerpt}</p>
        <button
          type="button"
          className="docs-help-card__link"
          onClick={openInDocs}
        >
          Open in Docs <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
